import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type {
  PipeChunk,
  PipeDataEncoding,
  PipeExitRecord,
  PipeSessionInfo,
  PipeSignal,
} from "../../shared/daemon-pipe-protocol";
import type {
  DaemonPipeAttachInfo,
  DaemonPipeDataEvent,
  DaemonPipeExitEvent,
  DaemonPipeHandle,
} from "../worker-daemon/client";
import type { DaemonSessionMeta } from "../worker-daemon/protocol";
import { chatStateFile } from "./chat-state-file";

/**
 * Pipe-Hosted Immortal Chat Process Wrapper & Reattach Pointer Persistence
 * (Featherweight Feynest Wave 2 — Track T4).
 *
 * Wraps `WorkerDaemonClient.spawnPipeSession()` / `attachPipeSession()` (Protocol v3)
 * behind a `ChildProcessWithoutNullStreams`-compatible interface so every existing chat
 * driver (Claude, Codex, OpenCode, Antigravity, Custom ACP) can run inside the detached
 * C worker daemon and survive Electron quits/reopens with exact `afterSeq` cursor replay
 * (zero duplicates, zero lost lines, zero `\x1bc` screen resets).
 */

/** Maximum buffered pre-connect stdin bytes before backpressure rejects writes. */
const MAX_PRECONNECT_STDIN_BYTES = 4 * 1024 * 1024;

export interface DaemonPipeClient {
  spawnPipeSession(opts: {
    terminalId?: string;
    sessionId?: string;
    file: string;
    args: string[];
    cwd: string;
    env: Record<string, string>;
    meta?: DaemonSessionMeta;
    ringBufferBytes?: number;
    stderrRingBufferBytes?: number;
    replace?: boolean;
    takeControl?: boolean;
  }): Promise<DaemonPipeHandle>;
  attachPipeSession(
    sessionId: string,
    opts?: { instanceId?: string; afterSeq?: number; takeControl?: boolean },
  ): Promise<{ info: DaemonPipeAttachInfo; handle: DaemonPipeHandle | null }>;
  listPipeSessions?(includeExited?: boolean): Promise<{ sessions: PipeSessionInfo[]; exited: PipeExitRecord[] }>;
  clearExited?(terminalId: string, instanceId?: string): Promise<void>;
}

export interface DaemonPipeSpawnOptions {
  terminalId: string;
  file: string;
  args: readonly string[];
  cwd: string;
  env: Record<string, string>;
  meta?: DaemonSessionMeta;
  ringBufferBytes?: number;
  stderrRingBufferBytes?: number;
  replace?: boolean;
  takeControl?: boolean;
  onReady?: (info: { instanceId: string; pid: number; controllerEpoch: number; truncated: boolean }) => void;
  onSeqAdvance?: (instanceId: string, lastSeq: number) => void;
  onTruncated?: (instanceId: string) => void;
  log?: (line: string) => void;
}

export interface DaemonPipeAttachOptions {
  terminalId: string;
  instanceId?: string;
  afterSeq?: number;
  takeControl?: boolean;
  onSeqAdvance?: (instanceId: string, lastSeq: number) => void;
  onTruncated?: (instanceId: string) => void;
  log?: (line: string) => void;
}

interface QueuedStdinWrite {
  data: string;
  cb: (error?: Error | null) => void;
}

function decodePipeChunk(data: string, encoding: PipeDataEncoding): Buffer {
  return encoding === "base64" ? Buffer.from(data, "base64") : Buffer.from(data, "utf8");
}

/**
 * `ChildProcessWithoutNullStreams`-compatible process wrapper backed by a
 * `DaemonPipeHandle` from `WorkerDaemonClient` (Protocol v3).
 */
export class DaemonPipeProcess extends EventEmitter {
  readonly daemonized = true as const;
  readonly terminalId: string;
  readonly stdout = new PassThrough({ highWaterMark: 4 * 1024 * 1024 });
  readonly stderr = new PassThrough({ highWaterMark: 1 * 1024 * 1024 });
  readonly stdin: Writable;

  pid = 0;
  instanceId = "";
  lastSeq = 0;
  controllerEpoch = 0;
  truncated = false;
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;

  private handle: DaemonPipeHandle | null = null;
  private dataSub: { dispose(): void } | null = null;
  private exitSub: { dispose(): void } | null = null;
  private detached = false;
  private exited = false;
  private pendingWrites: QueuedStdinWrite[] = [];
  private pendingWriteBytes = 0;
  private pendingCloseStdin = false;
  private pendingKill: PipeSignal | "TERM_GRACE" | null = null;
  private flushingWrites = false;
  private readonly readyPromise: Promise<void>;
  private resolveReady!: () => void;
  private rejectReady!: (err: Error) => void;

  private constructor(
    terminalId: string,
    private readonly hooks: {
      onReady?: (info: { instanceId: string; pid: number; controllerEpoch: number; truncated: boolean }) => void;
      onSeqAdvance?: (instanceId: string, lastSeq: number) => void;
      onTruncated?: (instanceId: string) => void;
      log?: (line: string) => void;
    },
  ) {
    super();
    this.terminalId = terminalId;
    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    // Prevent unhandled rejection warnings when callers listen to `error` event instead of `ready`.
    this.readyPromise.catch(() => {});

    this.stdin = new Writable({
      write: (chunk, _encoding, callback) => {
        if (this.detached || this.exited) {
          callback();
          return;
        }
        const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
        const bytes = Buffer.byteLength(text, "utf8");
        if (this.stdin.writableLength + this.pendingWriteBytes + bytes > MAX_PRECONNECT_STDIN_BYTES) {
          callback(new Error("DaemonPipeProcess stdin buffer limit exceeded"));
          return;
        }
        this.pendingWriteBytes += bytes;
        this.pendingWrites.push({ data: text, cb: callback });
        this.drainWrites();
      },
      final: (callback) => {
        if (this.detached || this.exited) {
          callback();
          return;
        }
        this.pendingCloseStdin = true;
        this.drainWrites();
        callback();
      },
    });
    // Avoid uncaught stream errors when writing right as a process exits.
    this.stdin.on("error", (err) => {
      this.hooks.log?.(`[daemon-pipe] stdin error on ${this.terminalId}: ${err.message}`);
    });
  }

  /** Resolves once the underlying daemon pipe session is bound (or rejects if spawn failed). */
  get ready(): Promise<void> {
    return this.readyPromise;
  }

  get isDetached(): boolean {
    return this.detached;
  }

  get isExited(): boolean {
    return this.exited;
  }

  /**
   * Synchronously returns a `DaemonPipeProcess` that spawns a pipe session in the
   * detached worker daemon. Stdin writes made immediately by chat drivers are
   * ordered and flushed once the daemon responds.
   */
  static spawn(client: DaemonPipeClient, opts: DaemonPipeSpawnOptions): DaemonPipeProcess {
    const proc = new DaemonPipeProcess(opts.terminalId, {
      onReady: opts.onReady,
      onSeqAdvance: opts.onSeqAdvance,
      onTruncated: opts.onTruncated,
      log: opts.log,
    });
    void client
      .spawnPipeSession({
        terminalId: opts.terminalId,
        file: opts.file,
        args: [...opts.args],
        cwd: opts.cwd,
        env: opts.env,
        meta: opts.meta,
        ringBufferBytes: opts.ringBufferBytes,
        stderrRingBufferBytes: opts.stderrRingBufferBytes,
        replace: opts.replace,
        takeControl: opts.takeControl !== false,
      })
      .then((handle) => {
        proc.bindHandle(handle, handle.existing?.replayChunks ?? [], handle.existing?.truncated ?? false);
        proc.resolveReady();
      })
      .catch((error) => {
        const err = error instanceof Error ? error : new Error(String(error));
        proc.failAllPendingWrites(err);
        proc.rejectReady(err);
        if (!proc.detached && !proc.exited) {
          proc.exited = true;
          proc.emit("error", err);
        }
      });
    return proc;
  }

  /**
   * Atomically reattaches to an existing pipe session in the detached worker daemon
   * starting strictly after `afterSeq` (zero duplicates, zero lost lines, zero `\x1bc`).
   *
   * Replay chunks are buffered into `stdout`/`stderr` immediately so a driver created
   * right after `attach()` receives every missed line in order before live stream events.
   */
  static async attach(
    client: DaemonPipeClient,
    opts: DaemonPipeAttachOptions,
  ): Promise<{ process: DaemonPipeProcess; info: DaemonPipeAttachInfo; alive: boolean }> {
    const { info, handle } = await client.attachPipeSession(opts.terminalId, {
      instanceId: opts.instanceId,
      afterSeq: opts.afterSeq,
      takeControl: opts.takeControl !== false,
    });
    const proc = new DaemonPipeProcess(opts.terminalId, {
      onSeqAdvance: opts.onSeqAdvance,
      onTruncated: opts.onTruncated,
      log: opts.log,
    });
    proc.instanceId = info.instanceId;
    proc.pid = info.pid;
    proc.controllerEpoch = info.controllerEpoch ?? 1;
    proc.lastSeq = Math.max(0, opts.afterSeq ?? 0);
    proc.truncated = Boolean(info.truncated || info.cursor?.truncated);

    const replayChunks = [...(info.replayChunks ?? [])].sort((a, b) => a.seq - b.seq);
    if (handle && info.alive) {
      proc.bindHandle(handle, replayChunks, proc.truncated);
      proc.resolveReady();
    } else {
      // Exited while detached: deliver final replay chunks first, then emit exit once listeners attach.
      for (const chunk of replayChunks) {
        proc.deliverChunk(chunk);
      }
      if (proc.truncated) proc.hooks.onTruncated?.(proc.instanceId);
      const exitEvent: DaemonPipeExitEvent = {
        exitCode: info.exitCode ?? null,
        signal: info.signal ?? null,
        exitedAt: info.exitedAt ?? Date.now(),
        lastSeq: Math.max(proc.lastSeq, info.lastSeq ?? 0),
      };
      proc.resolveReady();
      // Yield one turn so caller can instantiate the driver and attach `stdout`/`exit` listeners first.
      setImmediate(() => {
        proc.handleRemoteExit(exitEvent);
      });
    }
    return { process: proc, info, alive: info.alive };
  }

  /**
   * Detaches local listeners from the daemon WITHOUT killing the remote agent
   * process, WITHOUT closing remote stdin, and WITHOUT emitting `"exit"`.
   */
  detach(): void {
    if (this.detached) return;
    this.detached = true;
    this.dataSub?.dispose();
    this.dataSub = null;
    this.exitSub?.dispose();
    this.exitSub = null;
    const handle = this.handle;
    this.handle = null;
    handle?.detach();
    // Flush any queued callbacks cleanly so no writer promise hangs on shutdown.
    const pending = this.pendingWrites.splice(0);
    this.pendingWriteBytes = 0;
    for (const item of pending) item.cb();
  }

  /** Sends a signal or graceful kill to the remote daemonized pipe process. */
  kill(signal?: NodeJS.Signals | number): boolean {
    if (this.detached || this.exited) return false;
    this.killed = true;
    const normalized: PipeSignal | "TERM_GRACE" =
      signal === "SIGKILL" || signal === 9
        ? "SIGKILL"
        : signal === "SIGINT" || signal === 2
          ? "SIGINT"
          : "TERM_GRACE";
    if (!this.handle) {
      this.pendingKill = normalized;
      return true;
    }
    this.dispatchKill(this.handle, normalized);
    return true;
  }

  /** Cast helper for passing into `SpawnFn` without repeating casts at call sites. */
  asChildProcess(): ChildProcessWithoutNullStreams {
    return this as unknown as ChildProcessWithoutNullStreams;
  }

  private dispatchKill(handle: DaemonPipeHandle, kind: PipeSignal | "TERM_GRACE"): void {
    if (kind === "SIGKILL") {
      void handle.kill(0).catch(() => {});
    } else if (kind === "SIGINT") {
      void handle.signal("SIGINT").catch(() => {});
    } else {
      void handle.kill().catch(() => {});
    }
  }

  private bindHandle(
    handle: DaemonPipeHandle,
    replayChunks: readonly PipeChunk[],
    truncated: boolean,
  ): void {
    this.instanceId = handle.instanceId;
    this.pid = handle.pid;
    this.controllerEpoch = handle.controllerEpoch;
    this.truncated = this.truncated || truncated;

    if (this.detached) {
      handle.detach();
      return;
    }
    this.handle = handle;

    // Buffer live events received while replay chunks are being pushed so ordering is strictly monotonic.
    let replaying = true;
    const liveQueue: DaemonPipeDataEvent[] = [];

    this.dataSub = handle.onData((ev) => {
      if (this.detached || this.exited) return;
      if (replaying) {
        liveQueue.push(ev);
        return;
      }
      this.deliverChunk(ev);
    });

    this.exitSub = handle.onExit((ev) => {
      if (this.detached) return;
      if (replaying) {
        setImmediate(() => this.handleRemoteExit(ev));
        return;
      }
      this.handleRemoteExit(ev);
    });

    // B3: Fire onReady BEFORE delivering replayChunks / liveQueue so ChatEngine
    // finalizes `session.instanceId` before any replayed ask is recorded!
    this.hooks.onReady?.({
      instanceId: this.instanceId,
      pid: this.pid,
      controllerEpoch: this.controllerEpoch,
      truncated: this.truncated,
    });

    for (const chunk of replayChunks) {
      this.deliverChunk(chunk);
    }
    replaying = false;

    for (const ev of liveQueue) {
      this.deliverChunk(ev);
    }

    if (this.truncated) {
      this.hooks.onTruncated?.(this.instanceId);
      this.emit("truncated", { instanceId: this.instanceId, lastSeq: this.lastSeq });
    }

    if (this.pendingKill) {
      const killKind = this.pendingKill;
      this.pendingKill = null;
      this.dispatchKill(handle, killKind);
      return;
    }

    this.drainWrites();
  }

  private deliverChunk(chunk: Pick<PipeChunk, "seq" | "stream" | "encoding" | "data">): void {
    if (this.detached) return;
    // Strict sequence deduplication: never deliver a seq <= lastSeq twice.
    if (chunk.seq <= this.lastSeq) return;
    this.lastSeq = chunk.seq;
    if (this.instanceId) {
      this.hooks.onSeqAdvance?.(this.instanceId, this.lastSeq);
    }
    const buf = decodePipeChunk(chunk.data, chunk.encoding);
    if (chunk.stream === "stderr") {
      this.stderr.write(buf);
    } else {
      this.stdout.write(buf);
    }
  }

  private handleRemoteExit(ev: DaemonPipeExitEvent): void {
    if (this.detached || this.exited) return;
    this.exited = true;
    this.lastSeq = Math.max(this.lastSeq, ev.lastSeq);
    if (this.instanceId) {
      this.hooks.onSeqAdvance?.(this.instanceId, this.lastSeq);
    }
    this.exitCode = ev.exitCode;
    this.signalCode = (ev.signal as NodeJS.Signals | null) ?? null;
    this.dataSub?.dispose();
    this.dataSub = null;
    this.exitSub?.dispose();
    this.exitSub = null;
    this.handle = null;
    this.failAllPendingWrites(new Error("Daemon pipe session exited"));
    let emitted = false;
    const emitExit = () => {
      if (this.detached || emitted) return;
      emitted = true;
      this.emit("exit", this.exitCode, this.signalCode);
      this.emit("close", this.exitCode, this.signalCode);
    };
    const waitStdout = this.stdout.readableLength > 0 && this.stdout.listenerCount("data") > 0;
    const waitStderr = this.stderr.readableLength > 0 && this.stderr.listenerCount("data") > 0;
    let remaining = (waitStdout ? 1 : 0) + (waitStderr ? 1 : 0);
    if (remaining > 0) {
      const onStreamEnd = () => {
        remaining -= 1;
        if (remaining <= 0) emitExit();
      };
      if (waitStdout) this.stdout.once("end", onStreamEnd);
      if (waitStderr) this.stderr.once("end", onStreamEnd);
      this.stdout.end();
      this.stderr.end();
    } else {
      this.stdout.end();
      this.stderr.end();
      emitExit();
    }
  }

  private failAllPendingWrites(error: Error): void {
    const items = this.pendingWrites.splice(0);
    this.pendingWriteBytes = 0;
    for (const item of items) item.cb(error);
  }

  private drainWrites(): void {
    if (this.flushingWrites || !this.handle || this.detached || this.exited) return;
    this.flushingWrites = true;
    void (async () => {
      try {
        while (this.handle && !this.detached && !this.exited && this.pendingWrites.length > 0) {
          const item = this.pendingWrites.shift()!;
          this.pendingWriteBytes = Math.max(0, this.pendingWriteBytes - Buffer.byteLength(item.data, "utf8"));
          try {
            await this.handle.write(item.data, { encoding: "utf8" });
            item.cb();
          } catch (error) {
            const err = error instanceof Error ? error : new Error(String(error));
            this.hooks.log?.(`[daemon-pipe] write failed on ${this.terminalId}: ${err.message}`);
            item.cb(err);
          }
        }
        if (this.pendingCloseStdin && this.handle && !this.detached && !this.exited) {
          this.pendingCloseStdin = false;
          await this.handle.closeStdin().catch((error) => {
            this.hooks.log?.(`[daemon-pipe] closeStdin failed on ${this.terminalId}: ${String(error)}`);
          });
        }
      } finally {
        this.flushingWrites = false;
        if (this.handle && !this.detached && !this.exited && (this.pendingWrites.length > 0 || this.pendingCloseStdin)) {
          this.drainWrites();
        }
      }
    })();
  }
}

export function isDaemonPipeProcess(value: unknown): value is DaemonPipeProcess {
  return Boolean(
    value &&
      typeof value === "object" &&
      (value as Partial<DaemonPipeProcess>).daemonized === true &&
      typeof (value as Partial<DaemonPipeProcess>).detach === "function",
  );
}

// ── Persisted Minimal Reattach Pointers ──────────────────────────────────────

export type PipeChatAgent = "claude" | "codex" | "opencode" | "antigravity" | "custom";

export interface PipeChatPointer {
  terminalId: string;
  instanceId: string;
  lastSeq: number;
  agent: PipeChatAgent;
  cwd: string;
  sessionId: string | null;
  profileId?: string;
  customAgentId?: string;
  accountId?: string;
  fullAccess?: boolean;
  /** True when the agent had a turn in progress at detach time (B4 ACP reattach). */
  inTurn?: boolean;
  updatedAt: string;
}

export interface PipeChatPointerStore {
  get(terminalId: string): PipeChatPointer | null;
  list(): PipeChatPointer[];
  set(pointer: PipeChatPointer): void;
  updateSeq(terminalId: string, instanceId: string, lastSeq: number): void;
  delete(terminalId: string): void;
  flush(): Promise<void>;
  flushSync(): void;
}

const VALID_AGENTS: ReadonlySet<string> = new Set(["claude", "codex", "opencode", "antigravity", "custom"]);

function parsePointer(value: unknown): PipeChatPointer | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (
    typeof r.terminalId !== "string" ||
    !r.terminalId ||
    typeof r.instanceId !== "string" ||
    !r.instanceId ||
    typeof r.lastSeq !== "number" ||
    !Number.isInteger(r.lastSeq) ||
    r.lastSeq < 0 ||
    typeof r.agent !== "string" ||
    !VALID_AGENTS.has(r.agent) ||
    typeof r.cwd !== "string" ||
    !r.cwd ||
    (r.sessionId !== null && typeof r.sessionId !== "string")
  ) {
    return null;
  }
  return {
    terminalId: r.terminalId,
    instanceId: r.instanceId,
    lastSeq: r.lastSeq,
    agent: r.agent as PipeChatAgent,
    cwd: r.cwd,
    sessionId: r.sessionId,
    ...(typeof r.profileId === "string" ? { profileId: r.profileId } : {}),
    ...(typeof r.customAgentId === "string" ? { customAgentId: r.customAgentId } : {}),
    ...(typeof r.accountId === "string" ? { accountId: r.accountId } : {}),
    ...(typeof r.fullAccess === "boolean" ? { fullAccess: r.fullAccess } : {}),
    ...(typeof r.inTurn === "boolean" ? { inTurn: r.inTurn } : {}),
    updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : new Date(0).toISOString(),
  };
}

const MAX_PIPE_POINTERS = 200;

/**
 * Atomic 0o600 disk-backed store for pipe chat reattach pointers.
 * Persists minimal metadata (`terminalId`, `instanceId`, `lastSeq`, `agent`, `cwd`, `sessionId`)
 * so Electron can quit and cleanly reattach with `afterSeq` cursor replay.
 */
export function pipeChatPointerStore(file: string, log: (line: string) => void = () => {}): PipeChatPointerStore {
  const tracked = new Map<string, PipeChatPointer>();
  const putTracked = (copy: PipeChatPointer) => {
    tracked.delete(copy.terminalId);
    tracked.set(copy.terminalId, copy);
    while (tracked.size > MAX_PIPE_POINTERS) {
      const oldest = tracked.keys().next().value;
      if (oldest === undefined) break;
      tracked.delete(oldest);
    }
  };
  const stateFile = chatStateFile<PipeChatPointer>({
    file,
    what: "pipe-chat-pointers",
    log,
    parse: (raw) => {
      const parsed = parsePointer(raw);
      if (parsed) putTracked(parsed);
      return parsed;
    },
    spare: () => true,
    max: MAX_PIPE_POINTERS,
  });

  return {
    get: (terminalId) => {
      const p = stateFile.get(terminalId);
      return p ? { ...p } : null;
    },
    list: () => [...tracked.values()].map((p) => ({ ...p })),
    set: (pointer) => {
      const copy: PipeChatPointer = { ...pointer };
      // Mutate `tracked` ONLY after `stateFile.set` succeeds, pruned in lockstep with `max`.
      stateFile.set(copy.terminalId, copy);
      putTracked(copy);
    },
    updateSeq: (terminalId, instanceId, lastSeq) => {
      const existing = stateFile.get(terminalId);
      if (!existing || existing.instanceId !== instanceId || lastSeq <= existing.lastSeq) return;
      const updated: PipeChatPointer = { ...existing, lastSeq, updatedAt: new Date().toISOString() };
      stateFile.set(terminalId, updated);
      putTracked(updated);
    },
    delete: (terminalId) => {
      tracked.delete(terminalId);
      stateFile.delete(terminalId);
    },
    flush: () => stateFile.flush(),
    flushSync: () => stateFile.flushSync(),
  };
}

/** In-memory pointer store for unit tests or ephemeral sessions. */
export function memoryPipeChatPointerStore(): PipeChatPointerStore {
  const map = new Map<string, PipeChatPointer>();
  return {
    get: (id) => {
      const p = map.get(id);
      return p ? { ...p } : null;
    },
    list: () => [...map.values()].map((p) => ({ ...p })),
    set: (pointer) => {
      map.set(pointer.terminalId, { ...pointer });
    },
    updateSeq: (terminalId, instanceId, lastSeq) => {
      const existing = map.get(terminalId);
      if (!existing || existing.instanceId !== instanceId || lastSeq <= existing.lastSeq) return;
      map.set(terminalId, { ...existing, lastSeq, updatedAt: new Date().toISOString() });
    },
    delete: (terminalId) => {
      map.delete(terminalId);
    },
    flush: async () => {},
    flushSync: () => {},
  };
}
