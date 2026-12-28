/**
 * Feynest Local Worker Daemon Client (Protocol v3 — PTY + Pipe Sessions).
 *
 * Connects Electron main to the detached local Worker Daemon over its owner-only
 * Unix domain socket, lazily spawning the daemon if none is running, and wraps
 * each daemonized worker in either:
 * - a `pty.IPty`-compatible `DaemonPtyHandle` (mode: "pty"), or
 * - a sequence-numbered, single-writer `DaemonPipeHandle` (mode: "pipe")
 * that can detach cleanly on app quit WITHOUT killing running workers.
 *
 * Version-skew safety (v2 -> v3):
 * If an older v2 daemon is still running live PTY workers, the v3 client NEVER
 * kills it. Instead it keeps a drain connection to v2 so existing PTY workers
 * stay interactive and visible, spawns v3 side-by-side on a versioned socket
 * (`*-v3.sock` / `*-v3.json`) for new pipe & PTY sessions, aggregates status
 * across both, and retires v2 automatically once v2 reaches 0 live workers and
 * 0 unread exits.
 */

import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { spawn as spawnChild } from "node:child_process";
import type * as pty from "node-pty";
import type {
  DaemonPipeHelloResult,
  DaemonPipeListResult,
  PipeChunk,
  PipeDataEncoding,
  PipeReplayCursor,
  PipeSignal,
  PipeStreamKind,
} from "../../shared/daemon-pipe-protocol";
import {
  ALREADY_RUNNING_EXIT_CODE,
  isDaemonEvent,
  WORKER_DAEMON_LEGACY_V2_PROTOCOL_VERSION,
  WORKER_DAEMON_PROTOCOL_VERSION,
  type DaemonAuthResult,
  type DaemonEvent,
  type DaemonMetaFile,
  type DaemonPingResult,
  type DaemonRequest,
  type DaemonRequestPayload,
  type DaemonServerFrame,
  type DaemonSessionInfo,
  type DaemonSessionMeta,
  type DaemonSpawnResult,
} from "./protocol";

export interface DaemonPtyHandle extends pty.IPty {
  readonly daemonized: true;
  readonly terminalId: string;
  /** The one process this handle stands for; a later one for the tile has another. */
  readonly instanceId: string;
  /** Set when the tile already had a live worker and this is that one. */
  readonly existing?: { replay: string } & DaemonSessionMeta;
  /** Disconnects local listeners without killing the remote daemon worker process. */
  detach(): void;
}

export interface DaemonPipeDataEvent {
  seq: number;
  stream: PipeStreamKind;
  encoding: PipeDataEncoding;
  data: string;
  at: number;
}

export interface DaemonPipeExitEvent {
  exitCode: number | null;
  signal: string | null;
  exitedAt: number;
  lastSeq: number;
}

export interface DaemonPipeAttachInfo extends DaemonSessionInfo {
  mode: "pipe";
  controllerEpoch: number;
  nextSeq: number;
  lastSeq: number;
  firstAvailableSeq: number;
  oldestBufferedSeq: number;
  truncated: boolean;
  cursor: PipeReplayCursor;
  replayChunks: PipeChunk[];
}

export interface DaemonPipeHandle {
  readonly daemonized: true;
  readonly mode: "pipe";
  readonly terminalId: string;
  readonly sessionId: string;
  readonly instanceId: string;
  readonly pid: number;
  readonly controllerEpoch: number;
  readonly existing?: {
    replayChunks: PipeChunk[];
    cursor: PipeReplayCursor;
    truncated: boolean;
    firstAvailableSeq: number;
    nextSeq: number;
  } & DaemonSessionMeta;
  write(data: string, opts?: { encoding?: PipeDataEncoding; closeStdin?: boolean }): Promise<void>;
  closeStdin(): Promise<void>;
  signal(sig: PipeSignal): Promise<void>;
  kill(graceMs?: number): Promise<void>;
  onData(listener: (event: DaemonPipeDataEvent) => void): { dispose(): void };
  onExit(listener: (event: DaemonPipeExitEvent) => void): { dispose(): void };
  detach(): void;
}

export interface DaemonAttachResult extends DaemonSessionInfo {
  replay: string;
}

/** A daemon from another version: its workers run, but can't be driven from here. */
export interface IncompatibleDaemon {
  pid: number;
  protocolVersion: number;
  liveCount: number;
}

export interface WorkerDaemonClientOptions {
  socketPath: string;
  metaPath: string;
  /**
   * Optional explicit socket/meta paths for a side-by-side v3 daemon when a
   * legacy v2 daemon still holds live workers on `socketPath` / `metaPath`.
   * Defaults to inserting `-v3` before the extension (e.g. `worker-daemon-v3.sock`).
   */
  v3SocketPath?: string;
  v3MetaPath?: string;
  /**
   * Absolute path to the signed native `feynest-worker-daemon` helper binary.
   * Preferred on macOS because `Feynest.app` disables Electron's `runAsNode`
   * fuse for Keychain security. Never uses `ELECTRON_RUN_AS_NODE=1`.
   */
  helperBinaryPath?: string;
  /** Absolute path to the bundled `dist-electron/worker-daemon.cjs` script (fallback when no native helper). */
  daemonScriptPath?: string;
  /** Executable to spawn `daemonScriptPath` with (defaults to `process.execPath` with `ELECTRON_RUN_AS_NODE=1` in dev/non-macOS). */
  execPath?: string;
  /** When true on macOS, refuses to fall back to `process.execPath` with `ELECTRON_RUN_AS_NODE=1`. */
  isPackaged?: boolean;
  /** Extra CLI flags passed when launching the native helper (e.g. test timing overrides). */
  helperArgs?: string[];
  log?: (line: string) => void;
}

/**
 * Resolves the native macOS Worker Daemon helper binary path for both packaged
 * `.app` bundles (`Contents/Resources/worker-daemon/feynest-worker-daemon`) and
 * dev builds (`dist-electron/feynest-worker-daemon`).
 */
export function resolveWorkerDaemonHelperPath(opts: {
  isPackaged: boolean;
  resourcesPath?: string;
  distElectronDir: string;
  platform?: NodeJS.Platform;
}): string | undefined {
  if ((opts.platform ?? process.platform) !== "darwin") return undefined;
  const candidate = opts.isPackaged
    ? path.join(opts.resourcesPath ?? "", "worker-daemon", "feynest-worker-daemon")
    : path.join(opts.distElectronDir, "feynest-worker-daemon");
  try {
    const stat = fs.statSync(candidate);
    if (stat.isFile() && (stat.mode & 0o111) !== 0) return candidate;
  } catch {
    // Helper binary not present.
  }
  return undefined;
}

/** Derives a side-by-side versioned path (e.g. `worker-daemon.sock` -> `worker-daemon-v3.sock`). */
export function deriveVersionedDaemonPath(basePath: string, versionTag = "v3"): string {
  const dir = path.dirname(basePath);
  const ext = path.extname(basePath);
  const stem = path.basename(basePath, ext);
  if (stem.endsWith(`-${versionTag}`)) return basePath;
  return path.join(dir, `${stem}-${versionTag}${ext}`);
}

/**
 * Strips Electron/Node/dynamic-loader injection env vars before launching the
 * native helper so none leak into it.
 */
function sanitizedHelperEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue;
    if (k.startsWith("DYLD_")) continue;
    if (
      k === "ELECTRON_RUN_AS_NODE" ||
      k === "NODE_OPTIONS" ||
      k === "LD_PRELOAD" ||
      k === "LD_LIBRARY_PATH" ||
      k === "FEYNEST_WORKER_DAEMON_TOKEN"
    ) {
      continue;
    }
    env[k] = v;
  }
  return env;
}

const RPC_TIMEOUT_MS = 10_000;
const STOP_TIMEOUT_MS = 5_000;
const SPAWN_READY_TIMEOUT_MS = 30_000;
/** Exit code given for a worker lost with its daemon: nobody saw how it ended. */
export const LOST_WORKER_EXIT_CODE = -1;
/** Clears the screen and scrollback before a PTY worker's recent output is written again. */
const SCREEN_RESET = "\x1bc";

class DaemonTimeoutError extends Error {}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** One authenticated socket to a daemon: requests out, answers and events in. */
class DaemonConnection {
  private nextReqId = 1;
  private buffer = "";
  private readonly pending = new Map<
    number,
    { settle: (result: unknown) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  authResult: DaemonAuthResult | null = null;
  onEvent: (event: DaemonEvent) => void = () => {};
  onClose: () => void = () => {};

  private constructor(private readonly socket: net.Socket) {
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => this.onChunk(chunk));
    socket.on("error", () => {});
    socket.on("close", () => {
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(new Error("Disconnected from worker daemon"));
      }
      this.pending.clear();
      this.onClose();
    });
  }

  static async open(meta: DaemonMetaFile): Promise<DaemonConnection> {
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const sock = net.createConnection(meta.socketPath);
      sock.once("error", (error) => {
        sock.destroy();
        reject(error);
      });
      sock.once("connect", () => resolve(sock));
    });
    const connection = new DaemonConnection(socket);
    try {
      connection.authResult = await connection.request<DaemonAuthResult>({ op: "auth", token: meta.token });
    } catch (error) {
      connection.close();
      throw error;
    }
    return connection;
  }

  get alive(): boolean {
    return !this.socket.destroyed;
  }

  close(): void {
    this.socket.destroy();
  }

  /**
   * `onResult` runs as the answer is read, before any event that follows it in
   * the same read: a handle made there misses none of its worker's output.
   */
  request<T = unknown>(payload: DaemonRequestPayload, onResult?: (result: T) => void): Promise<T> {
    if (!this.alive) return Promise.reject(new Error("Not connected to worker daemon"));
    const id = this.nextReqId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new DaemonTimeoutError(`Worker daemon request '${payload.op}' timed out`));
      }, RPC_TIMEOUT_MS);
      timer.unref?.();
      this.pending.set(id, {
        settle: (result) => {
          onResult?.(result as T);
          resolve(result as T);
        },
        reject,
        timer,
      });
      this.socket.write(`${JSON.stringify({ id, ...payload } as DaemonRequest)}\n`);
    });
  }

  private onChunk(chunk: string): void {
    this.buffer += chunk;
    let start = 0;
    let idx = this.buffer.indexOf("\n");
    while (idx >= 0) {
      const line = this.buffer.slice(start, idx);
      start = idx + 1;
      idx = this.buffer.indexOf("\n", start);
      let frame: DaemonServerFrame;
      try {
        frame = JSON.parse(line) as DaemonServerFrame;
      } catch {
        continue;
      }
      if (isDaemonEvent(frame)) {
        this.onEvent(frame);
        continue;
      }
      const entry = this.pending.get(frame.id);
      if (!entry) continue;
      this.pending.delete(frame.id);
      clearTimeout(entry.timer);
      if (frame.ok) entry.settle(frame.result);
      else entry.reject(new Error(frame.error));
    }
    this.buffer = this.buffer.slice(start);
  }
}

interface PtyFeed {
  kind: "pty";
  source: "v3" | "v2";
  terminalId: string;
  data(chunk: string): void;
  exit(exitCode: number): void;
}

interface PipeFeed {
  kind: "pipe";
  source: "v3";
  terminalId: string;
  takeControl: boolean;
  lastSeq: number;
  setControllerEpoch(epoch: number): void;
  data(event: DaemonPipeDataEvent): void;
  exit(event: DaemonPipeExitEvent): void;
}

type HandleFeed = PtyFeed | PipeFeed;

export class WorkerDaemonClient {
  private connection: DaemonConnection | null = null;
  /** Drain connection to a live legacy v2 daemon running side-by-side. */
  private v2Connection: DaemonConnection | null = null;
  private v2Meta: DaemonMetaFile | null = null;
  private readonly v2Instances = new Set<string>();
  private readonly v2Terminals = new Set<string>();
  private retiringV2 = false;

  /** The one attempt to reach a running daemon, shared by everyone who asks meanwhile. */
  private probing: Promise<boolean> | null = null;
  /** The one attempt to reach or start a v3 daemon. */
  private connecting: Promise<void> | null = null;
  /** Goes up on {@link disconnect}, so an attempt under way then doesn't leave a socket behind. */
  private epoch = 0;
  /** The app's workers, by the process they stand for. */
  private readonly feeds = new Map<string, HandleFeed>();

  private readonly v3SocketPath: string;
  private readonly v3MetaPath: string;

  constructor(private readonly options: WorkerDaemonClientOptions) {
    this.v3SocketPath = options.v3SocketPath ?? deriveVersionedDaemonPath(options.socketPath, "v3");
    this.v3MetaPath = options.v3MetaPath ?? deriveVersionedDaemonPath(options.metaPath, "v3");
  }

  isConnected(): boolean {
    return (
      (this.connection !== null && this.connection.alive) ||
      (this.v2Connection !== null && this.v2Connection.alive)
    );
  }

  isV3Connected(): boolean {
    return this.connection !== null && this.connection.alive;
  }

  capabilities(): string[] {
    return this.connection?.authResult?.capabilities ? [...this.connection.authResult.capabilities] : [];
  }

  /** Connects to an already-running daemon (v3 and/or draining v2); does NOT spawn a new one. */
  async connectIfRunning(): Promise<boolean> {
    const v2NeedsConnect =
      !this.v2Connection?.alive &&
      this.runningMetaAt(this.options.metaPath)?.protocolVersion === WORKER_DAEMON_LEGACY_V2_PROTOCOL_VERSION;
    if (this.isV3Connected() && !v2NeedsConnect) return true;
    this.probing ??= this.tryConnect().finally(() => {
      this.probing = null;
    });
    return this.probing;
  }

  private async openV3(meta: DaemonMetaFile, epoch: number): Promise<boolean> {
    if (this.isV3Connected()) return true;
    try {
      const connection = await DaemonConnection.open(meta);
      if (epoch !== this.epoch || this.isV3Connected()) {
        connection.close();
        return this.isV3Connected();
      }
      connection.onEvent = (event) => this.dispatchEvent(event, "v3");
      connection.onClose = () => this.onConnectionLost(connection);
      this.connection = connection;
      return true;
    } catch (error) {
      this.options.log?.(`[worker-daemon] existing v3 daemon unreachable: ${messageOf(error)}`);
      return false;
    }
  }

  private async openV2Drain(meta: DaemonMetaFile, epoch: number): Promise<boolean> {
    if (this.v2Connection?.alive && this.v2Meta?.socketPath === meta.socketPath) return true;
    try {
      const connection = await DaemonConnection.open(meta);
      if (epoch !== this.epoch) {
        connection.close();
        return false;
      }
      const { sessions } = await connection.request<{ sessions: DaemonSessionInfo[] }>({ op: "list" });
      if (sessions.length === 0) {
        // Already drained: do not keep a drain connection open.
        connection.close();
        return false;
      }
      this.v2Instances.clear();
      this.v2Terminals.clear();
      for (const s of sessions) {
        this.v2Instances.add(s.instanceId);
        this.v2Terminals.add(s.terminalId);
      }
      connection.onEvent = (event) => this.dispatchEvent(event, "v2");
      connection.onClose = () => this.onV2ConnectionLost(connection);
      this.v2Connection = connection;
      this.v2Meta = meta;
      return true;
    } catch (error) {
      this.options.log?.(`[worker-daemon] legacy v2 daemon unreachable: ${messageOf(error)}`);
      return false;
    }
  }

  private async tryConnect(): Promise<boolean> {
    const epoch = this.epoch;
    const primaryMeta = this.runningMetaAt(this.options.metaPath);
    const sideV3Meta =
      this.v3MetaPath !== this.options.metaPath ? this.runningMetaAt(this.v3MetaPath) : null;

    if (primaryMeta?.protocolVersion === WORKER_DAEMON_PROTOCOL_VERSION) {
      if (this.isV3Connected()) return true;
      return this.openV3(primaryMeta, epoch);
    }

    let connectedAny = this.isV3Connected();
    if (primaryMeta?.protocolVersion === WORKER_DAEMON_LEGACY_V2_PROTOCOL_VERSION) {
      if (await this.openV2Drain(primaryMeta, epoch)) {
        connectedAny = true;
      }
    }

    if (sideV3Meta?.protocolVersion === WORKER_DAEMON_PROTOCOL_VERSION) {
      if (!this.isV3Connected() && (await this.openV3(sideV3Meta, epoch))) {
        connectedAny = true;
      }
    }

    return connectedAny;
  }

  /** Connects to a running v3 daemon or spawns a detached v3 daemon on demand. */
  async ensureConnected(): Promise<void> {
    if (this.isV3Connected()) return;
    this.connecting ??= this.connectOrStart().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async connectOrStart(): Promise<void> {
    await this.connectIfRunning();
    if (this.isV3Connected()) return;

    // Decide whether a live v2 daemon occupies the default socketPath/metaPath.
    let targetSocket = this.options.socketPath;
    let targetMeta = this.options.metaPath;

    const primaryMeta = this.runningMetaAt(this.options.metaPath);
    if (primaryMeta?.protocolVersion === WORKER_DAEMON_LEGACY_V2_PROTOCOL_VERSION) {
      const stillHasSessions = await this.checkOrRetireIdleV2(primaryMeta);
      if (stillHasSessions) {
        // Side-by-side drain: leave v2 alive and spawn v3 on its versioned socket/meta pair.
        targetSocket = this.v3SocketPath;
        targetMeta = this.v3MetaPath;
      }
    } else {
      await this.retireIncompatible();
    }

    await this.spawnDaemonAt(targetSocket, targetMeta);
  }

  /**
   * Returns true if v2 still has live workers or unread exits (and attaches a
   * drain connection to it); returns false if v2 was completely idle and has
   * been retired cleanly.
   */
  private async checkOrRetireIdleV2(meta: DaemonMetaFile): Promise<boolean> {
    const epoch = this.epoch;
    let conn = this.v2Connection?.alive ? this.v2Connection : null;
    let owned = false;
    if (!conn) {
      try {
        conn = await DaemonConnection.open(meta);
        owned = true;
      } catch {
        return false;
      }
    }
    let sessions: DaemonSessionInfo[] = [];
    try {
      const listed = await conn.request<{ sessions: DaemonSessionInfo[] }>({ op: "list" });
      sessions = listed?.sessions ?? [];
    } catch {
      if (owned) conn.close();
      return false;
    }

    if (sessions.length > 0) {
      if (owned) {
        if (epoch !== this.epoch) {
          conn.close();
          return true;
        }
        conn.onEvent = (event) => this.dispatchEvent(event, "v2");
        conn.onClose = () => this.onV2ConnectionLost(conn!);
        this.v2Connection = conn;
        this.v2Meta = meta;
      }
      this.v2Instances.clear();
      this.v2Terminals.clear();
      for (const s of sessions) {
        this.v2Instances.add(s.instanceId);
        this.v2Terminals.add(s.terminalId);
      }
      return true;
    }

    // 0 live workers and 0 unread exits -> retire v2 cleanly so v3 can take the primary socket.
    await conn.request({ op: "shutdown" }).catch(() => {});
    conn.close();
    if (!owned) {
      this.v2Connection = null;
      this.v2Meta = null;
    }
    const deadline = Date.now() + STOP_TIMEOUT_MS;
    while (isPidAlive(meta.pid) && fs.existsSync(meta.socketPath) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 40));
    }
    try {
      if (!isPidAlive(meta.pid) && fs.existsSync(this.options.metaPath)) {
        const cur = JSON.parse(fs.readFileSync(this.options.metaPath, "utf8")) as Partial<DaemonMetaFile>;
        if (cur.token === meta.token) fs.unlinkSync(this.options.metaPath);
      }
    } catch {}
    return false;
  }

  private async maybeRetireDrainedV2(): Promise<void> {
    if (this.retiringV2 || !this.v2Connection?.alive || !this.v2Meta) return;
    this.retiringV2 = true;
    try {
      const { sessions } = await this.v2Connection.request<{ sessions: DaemonSessionInfo[] }>({ op: "list" });
      this.v2Instances.clear();
      this.v2Terminals.clear();
      for (const s of sessions) {
        this.v2Instances.add(s.instanceId);
        this.v2Terminals.add(s.terminalId);
      }
      if (sessions.length === 0) {
        const meta = this.v2Meta;
        const conn = this.v2Connection;
        this.v2Connection = null;
        this.v2Meta = null;
        await conn.request({ op: "shutdown" }).catch(() => {});
        conn.close();
        const deadline = Date.now() + STOP_TIMEOUT_MS;
        while (isPidAlive(meta.pid) && fs.existsSync(meta.socketPath) && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 40));
        }
        try {
          if (!isPidAlive(meta.pid) && fs.existsSync(this.options.metaPath)) {
            const cur = JSON.parse(fs.readFileSync(this.options.metaPath, "utf8")) as Partial<DaemonMetaFile>;
            if (cur.token === meta.token) fs.unlinkSync(this.options.metaPath);
          }
        } catch {}
      }
    } catch {
      // v2 already exited on its own.
    } finally {
      this.retiringV2 = false;
    }
  }

  private async spawnDaemonAt(socketPath: string, metaPath: string): Promise<void> {
    const helper = this.options.helperBinaryPath;
    const useNativeHelper = Boolean(helper && fs.existsSync(helper));
    const script = this.options.daemonScriptPath;

    if (!useNativeHelper) {
      if (this.options.isPackaged && process.platform === "darwin" && !this.options.execPath) {
        throw new Error("Worker daemon native helper binary is unavailable");
      }
      if (!script || !fs.existsSync(script)) {
        throw new Error("Worker daemon script is unavailable");
      }
    }

    fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.dirname(metaPath), { recursive: true, mode: 0o700 });

    const child = useNativeHelper
      ? spawnChild(
          helper!,
          [
            "--feynest-worker-daemon",
            "--socket",
            socketPath,
            "--meta",
            metaPath,
            ...(this.options.helperArgs ?? []),
          ],
          { detached: true, stdio: "ignore", env: sanitizedHelperEnv() },
        )
      : spawnChild(
          this.options.execPath ?? process.execPath,
          [script!, "--feynest-worker-daemon", "--socket", socketPath, "--meta", metaPath],
          { detached: true, stdio: "ignore", env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } },
        );
    let ended: string | null = null;
    child.once("error", (error) => { ended = error.message; });
    child.once("exit", (code) => {
      if (code !== ALREADY_RUNNING_EXIT_CODE) ended = `it exited with ${code}`;
    });
    child.unref();

    const epoch = this.epoch;
    const deadline = Date.now() + SPAWN_READY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const meta = this.runningMetaAt(metaPath);
      if (meta?.protocolVersion === WORKER_DAEMON_PROTOCOL_VERSION) {
        if (await this.openV3(meta, epoch)) return;
      }
      if (ended !== null) throw new Error(`Worker daemon did not start: ${ended}`);
      await new Promise((r) => setTimeout(r, 60));
    }
    throw new Error("Timed out waiting for worker daemon to start");
  }

  /** The meta file of a daemon that still runs at `metaPath`, whatever its version. */
  private runningMetaAt(metaPath: string): DaemonMetaFile | null {
    try {
      const parsed = JSON.parse(fs.readFileSync(metaPath, "utf8")) as Partial<DaemonMetaFile>;
      if (
        typeof parsed.pid !== "number" ||
        typeof parsed.socketPath !== "string" ||
        typeof parsed.token !== "string" ||
        typeof parsed.protocolVersion !== "number"
      ) {
        return null;
      }
      return isPidAlive(parsed.pid) && fs.existsSync(parsed.socketPath) ? (parsed as DaemonMetaFile) : null;
    } catch {
      return null;
    }
  }

  /** `auth`, `list` and `shutdown` are the same in every version, so any truly incompatible daemon (not v2/v3) can be asked. */
  private async withIncompatible<T>(
    run: (connection: DaemonConnection, meta: DaemonMetaFile, sessions: DaemonSessionInfo[]) => Promise<T>,
  ): Promise<T | null> {
    const meta = this.runningMetaAt(this.options.metaPath);
    if (
      !meta ||
      meta.protocolVersion === WORKER_DAEMON_PROTOCOL_VERSION ||
      meta.protocolVersion === WORKER_DAEMON_LEGACY_V2_PROTOCOL_VERSION
    ) {
      return null;
    }
    let connection: DaemonConnection;
    try {
      connection = await DaemonConnection.open(meta);
    } catch {
      return null;
    }
    try {
      const { sessions } = await connection.request<{ sessions: DaemonSessionInfo[] }>({ op: "list" });
      return await run(connection, meta, sessions);
    } finally {
      connection.close();
    }
  }

  /** The daemon of an unsupported version (e.g. v1 or future v4+) that still runs, if any. */
  incompatibleDaemon(): Promise<IncompatibleDaemon | null> {
    return this.withIncompatible(async (_connection, meta, sessions) => ({
      pid: meta.pid,
      protocolVersion: meta.protocolVersion,
      liveCount: sessions.filter((s) => s.alive).length,
    }));
  }

  /** A legacy v2 daemon currently draining live workers side-by-side with v3, if any. */
  async drainingLegacyDaemon(): Promise<IncompatibleDaemon | null> {
    const meta = this.runningMetaAt(this.options.metaPath);
    if (!meta || meta.protocolVersion !== WORKER_DAEMON_LEGACY_V2_PROTOCOL_VERSION) return null;
    if (this.v2Connection?.alive) {
      try {
        const { sessions } = await this.v2Connection.request<{ sessions: DaemonSessionInfo[] }>({ op: "list" });
        return {
          pid: meta.pid,
          protocolVersion: meta.protocolVersion,
          liveCount: sessions.filter((s) => s.alive).length,
        };
      } catch {
        return null;
      }
    }
    let conn: DaemonConnection;
    try {
      conn = await DaemonConnection.open(meta);
    } catch {
      return null;
    }
    try {
      const { sessions } = await conn.request<{ sessions: DaemonSessionInfo[] }>({ op: "list" });
      return {
        pid: meta.pid,
        protocolVersion: meta.protocolVersion,
        liveCount: sessions.filter((s) => s.alive).length,
      };
    } finally {
      conn.close();
    }
  }

  /**
   * Makes way for this version's daemon when an unsupported version (v1 or v4+)
   * holds the socket. Live workers on unsupported versions are never killed.
   */
  private async retireIncompatible(): Promise<void> {
    await this.withIncompatible(async (connection, meta, sessions) => {
      const live = sessions.filter((s) => s.alive).length;
      if (live > 0) {
        throw new Error(
          `A worker daemon of another version (protocol ${meta.protocolVersion}, pid ${meta.pid}) still runs ${live} worker(s)`,
        );
      }
      await connection.request({ op: "shutdown" }).catch(() => {});
      const deadline = Date.now() + STOP_TIMEOUT_MS;
      while (isPidAlive(meta.pid) && fs.existsSync(meta.socketPath) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
    });
  }

  private dispatchEvent(event: DaemonEvent, source: "v3" | "v2"): void {
    const feed = this.feeds.get(event.instanceId);
    if (event.event === "data") {
      if (feed?.kind === "pty") feed.data(event.data);
      return;
    }
    if (event.event === "exit") {
      if (feed?.kind === "pty") {
        this.feeds.delete(event.instanceId);
        feed.exit(event.exitCode);
      }
      if (source === "v2") void this.maybeRetireDrainedV2();
      return;
    }
    if (event.event === "pipe_data") {
      if (feed?.kind === "pipe") {
        if (event.seq <= feed.lastSeq) return; // Strict deduplication
        feed.lastSeq = event.seq;
        feed.data({
          seq: event.seq,
          stream: event.stream,
          encoding: event.encoding,
          data: event.data,
          at: event.at,
        });
      }
      return;
    }
    if (event.event === "pipe_exit") {
      if (feed?.kind === "pipe") {
        this.feeds.delete(event.instanceId);
        feed.exit({
          exitCode: event.exitCode,
          signal: event.signal,
          exitedAt: event.exitedAt,
          lastSeq: event.lastSeq,
        });
      }
    }
  }

  private onConnectionLost(connection: DaemonConnection): void {
    if (this.connection !== connection) return;
    this.connection = null;
    void this.recover("v3");
  }

  private onV2ConnectionLost(connection: DaemonConnection): void {
    if (this.v2Connection !== connection) return;
    this.v2Connection = null;
    void this.recover("v2");
  }

  /**
   * After the socket closed by itself. If the daemon still runs, the workers
   * are picked up where they are (PTY via replay + SCREEN_RESET; pipe via
   * cursor `attach(afterSeq)` with ZERO `\x1bc` injection); if it's gone they
   * went with it, and each one's exit is reported.
   */
  private async recover(source: "v3" | "v2"): Promise<void> {
    const affected = [...this.feeds.entries()].filter(([, feed]) => feed.source === source);
    if (affected.length === 0) return;

    const reachable = await this.connectIfRunning();
    const conn = source === "v3" ? this.connection : this.v2Connection;

    await Promise.all(affected.map(async ([instanceId, feed]) => {
      const endPty = (exitCode: number) => {
        if (feed.kind === "pty" && this.feeds.delete(instanceId)) feed.exit(exitCode);
      };
      const endPipe = (exitCode: number | null, signal: string | null, exitedAt: number, lastSeq: number) => {
        if (feed.kind === "pipe" && this.feeds.delete(instanceId)) {
          feed.exit({ exitCode, signal, exitedAt, lastSeq });
        }
      };

      if (!reachable || !conn) {
        if (feed.kind === "pty") endPty(LOST_WORKER_EXIT_CODE);
        else endPipe(LOST_WORKER_EXIT_CODE, null, Date.now(), feed.lastSeq);
        return;
      }

      if (feed.kind === "pty") {
        try {
          await conn.request<DaemonAttachResult>({ op: "attach", terminalId: feed.terminalId }, (info) => {
            if (info.instanceId !== instanceId) endPty(LOST_WORKER_EXIT_CODE);
            else if (!info.alive) endPty(info.exitCode ?? LOST_WORKER_EXIT_CODE);
            else feed.data(SCREEN_RESET + info.replay);
          });
        } catch {
          if ((source === "v3" ? this.connection : this.v2Connection) === conn) endPty(LOST_WORKER_EXIT_CODE);
        }
        return;
      }

      // Pipe session: atomic cursor reattach with afterSeq, NEVER injecting SCREEN_RESET.
      try {
        await conn.request<DaemonPipeAttachInfo>(
          { op: "attach", terminalId: feed.terminalId, instanceId, afterSeq: feed.lastSeq, takeControl: feed.takeControl },
          (info) => {
            if (info.instanceId !== instanceId) {
              endPipe(LOST_WORKER_EXIT_CODE, null, Date.now(), feed.lastSeq);
              return;
            }
            if (feed.takeControl && typeof info.controllerEpoch === "number") {
              feed.setControllerEpoch(info.controllerEpoch);
            }
            for (const chunk of info.replayChunks ?? []) {
              if (chunk.seq <= feed.lastSeq) continue;
              feed.lastSeq = chunk.seq;
              feed.data({
                seq: chunk.seq,
                stream: chunk.stream,
                encoding: chunk.encoding,
                data: chunk.data,
                at: chunk.at,
              });
            }
            if (!info.alive) {
              endPipe(info.exitCode ?? null, info.signal ?? null, info.exitedAt ?? Date.now(), info.lastSeq ?? feed.lastSeq);
            }
          },
        );
      } catch {
        if (this.connection === conn) endPipe(LOST_WORKER_EXIT_CODE, null, Date.now(), feed.lastSeq);
      }
    }));
  }

  private request<T = unknown>(payload: DaemonRequestPayload, onResult?: (result: T) => void): Promise<T> {
    return this.connection
      ? this.connection.request(payload, onResult)
      : Promise.reject(new Error("Not connected to worker daemon"));
  }

  private requestOn<T = unknown>(
    conn: DaemonConnection | null,
    payload: DaemonRequestPayload,
    onResult?: (result: T) => void,
  ): Promise<T> {
    return conn
      ? conn.request(payload, onResult)
      : Promise.reject(new Error("Not connected to worker daemon"));
  }

  async ping(): Promise<DaemonPingResult> {
    await this.ensureConnected();
    return this.request<DaemonPingResult>({ op: "ping" });
  }

  async pipeHello(): Promise<DaemonPipeHelloResult> {
    await this.ensureConnected();
    return this.request<DaemonPipeHelloResult>({
      op: "pipe_hello",
      clientProtocolVersion: WORKER_DAEMON_PROTOCOL_VERSION,
    });
  }

  async listSessions(): Promise<DaemonSessionInfo[]> {
    const connected = await this.connectIfRunning();
    if (!connected) return [];

    const combined: DaemonSessionInfo[] = [];
    const seen = new Set<string>();

    if (this.connection?.alive) {
      const res = await this.connection.request<{ sessions: DaemonSessionInfo[] }>({ op: "list" }).catch(() => ({ sessions: [] }));
      for (const s of res?.sessions ?? []) {
        seen.add(s.instanceId);
        combined.push(s);
      }
    }

    if (this.v2Connection?.alive) {
      const res = await this.v2Connection.request<{ sessions: DaemonSessionInfo[] }>({ op: "list" }).catch(() => ({ sessions: [] }));
      const v2List = res?.sessions ?? [];
      this.v2Instances.clear();
      this.v2Terminals.clear();
      for (const s of v2List) {
        this.v2Instances.add(s.instanceId);
        this.v2Terminals.add(s.terminalId);
        if (!seen.has(s.instanceId)) {
          seen.add(s.instanceId);
          combined.push({ ...s, mode: s.mode ?? "pty" });
        }
      }
      if (v2List.length === 0) {
        void this.maybeRetireDrainedV2();
      }
    }

    return combined;
  }

  async listPipeSessions(includeExited = true): Promise<DaemonPipeListResult> {
    const connected = await this.connectIfRunning();
    if (!connected || !this.connection?.alive) return { sessions: [], exited: [] };
    return this.request<DaemonPipeListResult>({ op: "pipe_list", includeExited });
  }

  /**
   * Starts a PTY worker. If the tile already has a live one (on v3 or draining v2),
   * that one is returned with `existing` set, unless `replace` asks for it to be stopped first.
   */
  async spawnSession(opts: {
    terminalId: string;
    file: string;
    args: string[];
    cwd: string;
    env: Record<string, string>;
    cols: number;
    rows: number;
    meta?: DaemonSessionMeta;
    replace?: boolean;
  }): Promise<DaemonPtyHandle> {
    await this.ensureConnected();

    // Check if the tile already has a live worker on a draining v2 daemon.
    if (this.v2Connection?.alive) {
      const v2Listed = await this.v2Connection
        .request<{ sessions: DaemonSessionInfo[] }>({ op: "list" })
        .catch(() => ({ sessions: [] }));
      const v2Live = v2Listed.sessions.find((s) => s.alive && !s.closing && s.terminalId === opts.terminalId);
      if (v2Live) {
        if (!opts.replace) {
          let handle: DaemonPtyHandle | null = null;
          await this.v2Connection.request<DaemonAttachResult>({ op: "attach", terminalId: opts.terminalId }, (res) => {
            handle = this.createPtyHandle(
              res,
              "v2",
              { replay: res.replay ?? "", provider: res.provider, toolPack: res.toolPack },
            );
          });
          return handle!;
        }
        await this.v2Connection.request({ op: "kill", terminalId: opts.terminalId, instanceId: v2Live.instanceId }).catch(() => {});
        void this.maybeRetireDrainedV2();
      }
    }

    let handle: DaemonPtyHandle | null = null;
    try {
      await this.request<DaemonSpawnResult>({ op: "spawn", mode: "pty", ...opts }, (res) => {
        handle = this.createPtyHandle(
          res,
          "v3",
          res.existing ? { replay: res.replay ?? "", provider: res.provider, toolPack: res.toolPack } : undefined,
        );
      });
    } catch (error) {
      if (error instanceof DaemonTimeoutError) void this.killSession(opts.terminalId);
      throw error;
    }
    return handle!;
  }

  /**
   * Starts a plain-pipe worker session (mode: "pipe") on the v3 daemon.
   * Returns a single-writer, sequence-numbered `DaemonPipeHandle`.
   */
  async spawnPipeSession(opts: {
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
  }): Promise<DaemonPipeHandle> {
    const terminalId = opts.terminalId ?? opts.sessionId;
    if (!terminalId) throw new Error("terminalId or sessionId is required");
    await this.ensureConnected();
    let handle: DaemonPipeHandle | null = null;
    try {
      await this.request<DaemonSpawnResult>(
        {
          op: "spawn",
          mode: "pipe",
          terminalId,
          file: opts.file,
          args: opts.args,
          cwd: opts.cwd,
          env: opts.env,
          meta: opts.meta,
          ringBufferBytes: opts.ringBufferBytes,
          stderrRingBufferBytes: opts.stderrRingBufferBytes,
          replace: opts.replace,
          takeControl: opts.takeControl,
        },
        (res) => {
          const replayChunks = res.replayChunks ?? [];
          const cursor: PipeReplayCursor = res.cursor ?? {
            afterSeq: 0,
            oldestBufferedSeq: res.oldestBufferedSeq ?? 0,
            latestSeq: res.lastSeq ?? 0,
            truncated: res.truncated ?? false,
          };
          handle = this.createPipeHandle(
            {
              terminalId: res.terminalId,
              instanceId: res.instanceId,
              pid: res.pid,
              controllerEpoch: res.controllerEpoch ?? 1,
              initialSeq: res.lastSeq ?? 0,
              takeControl: opts.takeControl !== false,
            },
            res.existing
              ? {
                  replayChunks,
                  cursor,
                  truncated: cursor.truncated,
                  firstAvailableSeq: res.firstAvailableSeq ?? cursor.oldestBufferedSeq,
                  nextSeq: res.nextSeq ?? cursor.latestSeq + 1,
                  provider: res.provider,
                  toolPack: res.toolPack,
                  workdeskId: res.workdeskId,
                  chatId: res.chatId,
                  agentSessionId: res.agentSessionId,
                  label: res.label,
                }
              : undefined,
          );
        },
      );
    } catch (error) {
      if (error instanceof DaemonTimeoutError) void this.killSession(terminalId);
      throw error;
    }
    return handle!;
  }

  async attachSession(terminalId: string): Promise<{ info: DaemonAttachResult; handle: DaemonPtyHandle | null }> {
    await this.connectIfRunning();
    // If session is hosted on the draining v2 daemon, attach directly to v2.
    if (this.v2Connection?.alive) {
      try {
        let v2Handle: DaemonPtyHandle | null = null;
        const v2Info = await this.v2Connection.request<DaemonAttachResult>({ op: "attach", terminalId }, (res) => {
          this.v2Instances.add(res.instanceId);
          this.v2Terminals.add(res.terminalId);
          if (res.alive) v2Handle = this.createPtyHandle(res, "v2");
        });
        return { info: { ...v2Info, mode: v2Info.mode ?? "pty" }, handle: v2Handle };
      } catch {
        // Not on v2; fall through to v3.
      }
    }

    await this.ensureConnected();
    let handle: DaemonPtyHandle | null = null;
    const info = await this.request<DaemonAttachResult>({ op: "attach", terminalId }, (res) => {
      if (res.alive) handle = this.createPtyHandle(res, "v3");
    });
    return { info, handle };
  }

  /**
   * Atomically attaches to a pipe session with optional `afterSeq` cursor and
   * `takeControl` lock acquisition. Guarantees zero gaps and zero duplicates
   * between `info.replayChunks` and subsequent `handle.onData` events.
   */
  async attachPipeSession(
    sessionId: string,
    opts?: { instanceId?: string; afterSeq?: number; takeControl?: boolean },
  ): Promise<{ info: DaemonPipeAttachInfo; handle: DaemonPipeHandle | null }> {
    await this.ensureConnected();
    let handle: DaemonPipeHandle | null = null;
    const info = await this.request<DaemonPipeAttachInfo>(
      {
        op: "attach",
        terminalId: sessionId,
        instanceId: opts?.instanceId,
        afterSeq: opts?.afterSeq,
        takeControl: opts?.takeControl,
      },
      (res) => {
        if (res.alive) {
          const initialSeq = Math.max(opts?.afterSeq ?? 0, res.lastSeq ?? 0);
          handle = this.createPipeHandle({
            terminalId: res.terminalId,
            instanceId: res.instanceId,
            pid: res.pid,
            controllerEpoch: res.controllerEpoch ?? 1,
            initialSeq,
            takeControl: opts?.takeControl === true,
          });
        }
      },
    );
    return { info, handle };
  }

  async writePipe(
    sessionId: string,
    data: string,
    opts?: { instanceId?: string; encoding?: PipeDataEncoding; closeStdin?: boolean; controllerEpoch?: number },
  ): Promise<void> {
    await this.ensureConnected();
    await this.request({
      op: "write",
      terminalId: sessionId,
      instanceId: opts?.instanceId,
      data,
      encoding: opts?.encoding,
      closeStdin: opts?.closeStdin,
      controllerEpoch: opts?.controllerEpoch,
    });
  }

  async closeStdin(
    sessionId: string,
    opts?: { instanceId?: string; controllerEpoch?: number },
  ): Promise<void> {
    await this.ensureConnected();
    await this.request({
      op: "close_stdin",
      terminalId: sessionId,
      instanceId: opts?.instanceId,
      controllerEpoch: opts?.controllerEpoch,
    });
  }

  async signalSession(sessionId: string, signal: PipeSignal | "SIGHUP", instanceId?: string): Promise<void> {
    await this.ensureConnected();
    await this.request({ op: "signal", terminalId: sessionId, instanceId, signal });
  }

  /** Drops an exit record. Call it once what the record says has been saved. */
  async clearExited(terminalId: string, instanceId?: string): Promise<void> {
    if (this.connection?.alive) {
      await this.connection.request({ op: "clear_exited", terminalId, instanceId }).catch(() => {});
    }
    if (this.v2Connection?.alive) {
      await this.v2Connection.request({ op: "clear_exited", terminalId, instanceId }).catch(() => {});
      await this.maybeRetireDrainedV2();
    }
  }

  async killSession(terminalId: string, instanceId?: string, graceMs?: number): Promise<void> {
    const onV2 =
      this.v2Connection?.alive &&
      ((instanceId !== undefined && this.v2Instances.has(instanceId)) ||
        (instanceId === undefined && this.v2Terminals.has(terminalId)));
    if (onV2 && this.v2Connection?.alive) {
      await this.v2Connection.request({ op: "kill", terminalId, instanceId }).catch(() => {});
      void this.maybeRetireDrainedV2();
    }
    if (this.connection?.alive) {
      await this.connection.request({ op: "kill", terminalId, instanceId, graceMs }).catch(() => {});
    }
  }

  /** Disconnects from all daemons WITHOUT killing any running worker processes. */
  disconnect(): void {
    this.epoch += 1;
    this.feeds.clear();
    const connection = this.connection;
    const v2Connection = this.v2Connection;
    this.connection = null;
    this.v2Connection = null;
    this.v2Meta = null;
    this.v2Instances.clear();
    this.v2Terminals.clear();
    connection?.close();
    v2Connection?.close();
  }

  /** Explicitly stops the daemon(s) and all hosted worker sessions, including draining v2 or incompatible versions. */
  async shutdown(): Promise<void> {
    await this.connectIfRunning();

    const stopConn = async (conn: DaemonConnection | null) => {
      if (!conn?.alive) return;
      await conn.request({ op: "shutdown" }).catch(() => {});
      const deadline = Date.now() + STOP_TIMEOUT_MS;
      while (conn.alive && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    };

    const hadActive = Boolean(this.connection?.alive || this.v2Connection?.alive);
    await Promise.all([stopConn(this.connection), stopConn(this.v2Connection)]);
    if (hadActive) this.disconnect();

    await this.withIncompatible((connection) => connection.request({ op: "shutdown" }).catch(() => {}));
  }

  private createPtyHandle(
    session: { terminalId: string; instanceId: string; pid: number; cols: number; rows: number },
    source: "v3" | "v2",
    existing?: DaemonPtyHandle["existing"],
  ): DaemonPtyHandle {
    const { terminalId, instanceId, pid } = session;
    let { cols, rows } = session;
    const localData = new Set<(data: string) => void>();
    const localExit = new Set<(e: { exitCode: number; signal?: number }) => void>();
    let early: string[] | null = [];
    let ended: number | null = null;
    let exitDelivered = false;

    const targetConn = () => (source === "v2" ? this.v2Connection : this.connection);

    const deliverExit = () => {
      if (ended === null || exitDelivered || early !== null || localExit.size === 0) return;
      exitDelivered = true;
      for (const cb of [...localExit]) cb({ exitCode: ended });
    };
    let flushing = false;
    const flushSoon = () => {
      if (early === null || flushing) return;
      flushing = true;
      setImmediate(() => {
        const held = early ?? [];
        early = null;
        for (const chunk of held) for (const cb of [...localData]) cb(chunk);
        deliverExit();
      });
    };

    this.feeds.set(instanceId, {
      kind: "pty",
      source,
      terminalId,
      data: (chunk) => {
        if (early) early.push(chunk);
        else for (const cb of [...localData]) cb(chunk);
      },
      exit: (exitCode) => {
        ended = exitCode;
        deliverExit();
      },
    });

    return {
      daemonized: true,
      terminalId,
      instanceId,
      ...(existing ? { existing } : {}),
      pid,
      get cols() { return cols; },
      get rows() { return rows; },
      process: "feynest-worker-daemon",
      handleFlowControl: false,
      write: (data: string) => {
        void this.requestOn(targetConn(), { op: "write", terminalId, instanceId, data }).catch(() => {});
      },
      resize: (nextCols: number, nextRows: number) => {
        cols = nextCols;
        rows = nextRows;
        void this.requestOn(targetConn(), { op: "resize", terminalId, instanceId, cols: nextCols, rows: nextRows }).catch(() => {});
      },
      clear: () => {},
      pause: () => {},
      resume: () => {},
      kill: () => {
        void this.killSession(terminalId, instanceId);
      },
      onData: (listener: (data: string) => void) => {
        localData.add(listener);
        flushSoon();
        return { dispose: () => { localData.delete(listener); } };
      },
      onExit: (listener: (e: { exitCode: number; signal?: number }) => void) => {
        localExit.add(listener);
        flushSoon();
        return { dispose: () => { localExit.delete(listener); } };
      },
      detach: () => {
        this.feeds.delete(instanceId);
        localData.clear();
        localExit.clear();
      },
    };
  }

  private createPipeHandle(
    session: { terminalId: string; instanceId: string; pid: number; controllerEpoch: number; initialSeq: number; takeControl: boolean },
    existing?: DaemonPipeHandle["existing"],
  ): DaemonPipeHandle {
    const { terminalId, instanceId, pid, takeControl } = session;
    let controllerEpoch = session.controllerEpoch;
    const localData = new Set<(event: DaemonPipeDataEvent) => void>();
    const localExit = new Set<(event: DaemonPipeExitEvent) => void>();
    let early: DaemonPipeDataEvent[] | null = [];
    let ended: DaemonPipeExitEvent | null = null;
    let exitDelivered = false;

    const deliverExit = () => {
      if (ended === null || exitDelivered || early !== null || localExit.size === 0) return;
      exitDelivered = true;
      for (const cb of [...localExit]) cb(ended);
    };
    let flushing = false;
    const flushSoon = () => {
      if (early === null || flushing) return;
      flushing = true;
      setImmediate(() => {
        const held = early ?? [];
        early = null;
        for (const ev of held) for (const cb of [...localData]) cb(ev);
        deliverExit();
      });
    };

    const feed: PipeFeed = {
      kind: "pipe",
      source: "v3",
      terminalId,
      takeControl,
      lastSeq: session.initialSeq,
      setControllerEpoch: (nextEpoch) => {
        controllerEpoch = nextEpoch;
      },
      data: (event) => {
        if (early) early.push(event);
        else for (const cb of [...localData]) cb(event);
      },
      exit: (event) => {
        ended = event;
        deliverExit();
      },
    };
    this.feeds.set(instanceId, feed);

    return {
      daemonized: true,
      mode: "pipe",
      terminalId,
      sessionId: terminalId,
      instanceId,
      pid,
      get controllerEpoch() { return controllerEpoch; },
      ...(existing ? { existing } : {}),
      write: async (data: string, opts?: { encoding?: PipeDataEncoding; closeStdin?: boolean }) => {
        await this.request({
          op: "write",
          terminalId,
          instanceId,
          data,
          encoding: opts?.encoding,
          closeStdin: opts?.closeStdin,
          controllerEpoch,
        });
      },
      closeStdin: async () => {
        await this.request({ op: "close_stdin", terminalId, instanceId, controllerEpoch });
      },
      signal: async (sig: PipeSignal) => {
        await this.request({ op: "signal", terminalId, instanceId, signal: sig });
      },
      kill: async (graceMs?: number) => {
        await this.killSession(terminalId, instanceId, graceMs);
      },
      onData: (listener: (event: DaemonPipeDataEvent) => void) => {
        localData.add(listener);
        flushSoon();
        return { dispose: () => { localData.delete(listener); } };
      },
      onExit: (listener: (event: DaemonPipeExitEvent) => void) => {
        localExit.add(listener);
        flushSoon();
        return { dispose: () => { localExit.delete(listener); } };
      },
      detach: () => {
        this.feeds.delete(instanceId);
        localData.clear();
        localExit.clear();
        if (this.connection?.alive) {
          void this.connection.request({ op: "pipe_detach", sessionId: terminalId, instanceId }).catch(() => {});
        }
      },
    };
  }
}

export function isDaemonPtyHandle(proc: pty.IPty | undefined): proc is DaemonPtyHandle {
  return Boolean(proc && (proc as Partial<DaemonPtyHandle>).daemonized === true);
}

export function isDaemonPipeHandle(handle: unknown): handle is DaemonPipeHandle {
  return Boolean(
    handle &&
    typeof handle === "object" &&
    (handle as Partial<DaemonPipeHandle>).daemonized === true &&
    (handle as Partial<DaemonPipeHandle>).mode === "pipe",
  );
}
