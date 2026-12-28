/**
 * Feynest Local Worker Daemon Server (Protocol v3 — PTY + Pipe Sessions, Node fallback).
 *
 * Detached supervisor process that owns worker `node-pty` AND plain-pipe
 * `child_process` sessions over an authenticated owner-only Unix domain socket
 * (chmod 0600). Survives Feynest Desktop quits, crashes, and updates; buffers
 * scrollback / bounded sequence-numbered stdout+stderr rings for seamless
 * reattachment; records completed exits that happened while Feynest was closed;
 * and auto-exits after an idle period once no session, no client and no unread
 * exit record remains.
 */

import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn as spawnChild, type ChildProcess } from "node:child_process";
import * as pty from "node-pty";
import { PtyReplay } from "../pty-replay";
import {
  clampPipeRingBufferBytes,
  DEFAULT_PIPE_RING_BUFFER_BYTES,
  type PipeChunk,
  type PipeReplayCursor,
  type PipeSessionInfo,
  type PipeExitRecord,
  type PipeStreamKind,
} from "../../shared/daemon-pipe-protocol";
import {
  ALREADY_RUNNING_EXIT_CODE,
  WORKER_DAEMON_CAPABILITIES,
  WORKER_DAEMON_PROTOCOL_VERSION,
  type DaemonEvent,
  type DaemonMetaFile,
  type DaemonRequest,
  type DaemonResponse,
  type DaemonSessionInfo,
  type DaemonSessionMeta,
  type DaemonSpawnResult,
  type WorkerDaemonSessionMode,
} from "./protocol";

const DEFAULT_IDLE_SHUTDOWN_MS = 10 * 60_000;
const MAX_EXITED_RECORDS = 200;
const MAX_LINE_BYTES = 4 * 1024 * 1024;
const MAX_CLIENTS = 64;
const DEFAULT_AUTH_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_STDIN_QUEUE_BYTES = 4 * 1024 * 1024;
const DEFAULT_PIPE_STDERR_RING_BYTES = 256 * 1024;
/** How long a worker told to stop may take before it is killed. */
const KILL_GRACE_MS = 1_500;
/** After SIGKILL, how long its exit may take to be reported. */
const KILL_REPORT_MS = 1_000;
const KILL_POLL_MS = 50;
/**
 * Output waiting for one client. Past the first limit its PTY output frames are
 * dropped, and it gets each terminal's recent screen once it reads again. Past
 * the second it isn't reading at all, and is disconnected. Pipe sessions never
 * inject SCREEN_RESET; stalled pipe clients are disconnected to reattach cleanly.
 */
const MAX_CLIENT_BACKLOG_BYTES = 4 * 1024 * 1024;
const MAX_CLIENT_BACKLOG_HARD_BYTES = 16 * 1024 * 1024;
/** A start-up lock older than this was left by a start that died. */
const START_LOCK_STALE_MS = 10_000;
/** Clears the screen and scrollback before a terminal's recent output is sent again. */
const SCREEN_RESET = "\x1bc";

/** Another daemon already serves this socket; this one must not take it. */
export class WorkerDaemonAlreadyRunningError extends Error {
  constructor(socketPath: string) {
    super(`A worker daemon is already running on ${socketPath}`);
    this.name = "WorkerDaemonAlreadyRunningError";
  }
}

interface RingEntry {
  chunk: PipeChunk;
  byteLen: number;
  endsNewline: boolean;
}

class BoundedPipeRing {
  private readonly entries: RingEntry[] = [];
  private usedBytes = 0;

  constructor(
    readonly capBytes: number,
    private readonly lineBounded: boolean,
  ) {}

  get bytesLen(): number {
    return this.usedBytes;
  }

  get oldestSeq(): number {
    return this.entries.length > 0 ? this.entries[0]!.chunk.seq : 0;
  }

  push(chunk: PipeChunk, endsNewline: boolean): number {
    const byteLen = Buffer.byteLength(chunk.data, "utf8");
    if (byteLen === 0) return 0;
    let evicted = 0;
    if (byteLen > this.capBytes) {
      while (this.entries.length > 0) {
        const popped = this.entries.shift()!;
        this.usedBytes -= popped.byteLen;
        if (popped.chunk.seq > evicted) evicted = popped.chunk.seq;
      }
      return Math.max(evicted, chunk.seq);
    }
    while (this.entries.length > 0 && this.usedBytes + byteLen > this.capBytes) {
      evicted = Math.max(evicted, this.evictFrame());
    }
    this.entries.push({ chunk, byteLen, endsNewline });
    this.usedBytes += byteLen;
    return evicted;
  }

  private evictFrame(): number {
    let maxEvicted = 0;
    while (this.entries.length > 0) {
      const popped = this.entries.shift()!;
      this.usedBytes -= popped.byteLen;
      if (popped.chunk.seq > maxEvicted) maxEvicted = popped.chunk.seq;
      if (!this.lineBounded || popped.endsNewline) break;
    }
    return maxEvicted;
  }

  allChunks(): PipeChunk[] {
    return this.entries.map((e) => e.chunk);
  }
}

function mergeReplayChunks(outRing: BoundedPipeRing, errRing: BoundedPipeRing, afterSeq: number): PipeChunk[] {
  const a = outRing.allChunks();
  const b = errRing.allChunks();
  const res: PipeChunk[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    let pick: PipeChunk;
    if (i < a.length && j < b.length) {
      pick = a[i]!.seq <= b[j]!.seq ? a[i++]! : b[j++]!;
    } else if (i < a.length) {
      pick = a[i++]!;
    } else {
      pick = b[j++]!;
    }
    if (pick.seq > afterSeq) res.push(pick);
  }
  return res;
}

function computeCursor(
  outRing: BoundedPipeRing,
  errRing: BoundedPipeRing,
  lastSeq: number,
  evictedMaxSeq: number,
  afterSeq: number,
): { cursor: PipeReplayCursor; nextSeq: number; firstAvailableSeq: number } {
  const safeAfter = Number.isInteger(afterSeq) && afterSeq >= 0 ? afterSeq : 0;
  const o1 = outRing.oldestSeq;
  const o2 = errRing.oldestSeq;
  const oldestBufferedSeq = o1 > 0 && o2 > 0 ? Math.min(o1, o2) : (o1 || o2);
  const firstAvailableSeq =
    evictedMaxSeq > 0
      ? (evictedMaxSeq + 1 <= lastSeq ? evictedMaxSeq + 1 : 0)
      : oldestBufferedSeq;
  const evictedGap = evictedMaxSeq > 0 && safeAfter < evictedMaxSeq;
  const headGap = oldestBufferedSeq > 0 && (safeAfter > 0 ? safeAfter < oldestBufferedSeq - 1 : oldestBufferedSeq > 1);
  return {
    cursor: {
      afterSeq: safeAfter,
      oldestBufferedSeq,
      latestSeq: lastSeq,
      truncated: evictedGap || headGap,
    },
    nextSeq: lastSeq + 1,
    firstAvailableSeq,
  };
}

interface LiveSession {
  terminalId: string;
  instanceId: string;
  mode: WorkerDaemonSessionMode;
  meta: DaemonSessionMeta;
  pid: number;
  proc?: pty.IPty;
  child?: ChildProcess;
  replay?: PtyReplay;
  stdoutRing?: BoundedPipeRing;
  stderrRing?: BoundedPipeRing;
  stdoutMidLine?: boolean;
  lastSeq: number;
  evictedMaxSeq: number;
  stdinClosed: boolean;
  controller: net.Socket | null;
  controllerEpoch: number;
  cols: number;
  rows: number;
  cwd: string;
  startedAt: number;
  /** Set once process reported its exit. */
  exited: boolean;
  /** Set once it was told to stop; resolves when nothing of it is left. */
  stopping: Promise<void> | null;
}

interface ExitedSession {
  terminalId: string;
  instanceId: string;
  mode: WorkerDaemonSessionMode;
  meta: DaemonSessionMeta;
  pid: number;
  cols: number;
  rows: number;
  cwd: string;
  startedAt: number;
  exitCode: number | null;
  signal: string | null;
  exitedAt: number;
  replay?: string;
  stdoutRing?: BoundedPipeRing;
  stderrRing?: BoundedPipeRing;
  lastSeq: number;
  evictedMaxSeq: number;
}

export interface WorkerDaemonServerOptions {
  socketPath: string;
  metaPath: string;
  token?: string;
  idleShutdownMs?: number;
  killGraceMs?: number;
  authTimeoutMs?: number;
  maxStdinBytes?: number;
  maxClientBacklogBytes?: number;
  spawnPty?: typeof pty.spawn;
  onShutdown?: () => void;
}

export interface WorkerDaemonServerHandle {
  socketPath: string;
  metaPath: string;
  token: string;
  close: () => Promise<void>;
}

function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function hasNul(s: unknown): boolean {
  return typeof s === "string" && s.includes("\0");
}

function isBlockedEnvKey(k: string): boolean {
  if (!k || k.includes("=") || k.includes("\0")) return true;
  if (k.startsWith("DYLD_")) return true;
  return (
    k === "LD_PRELOAD" ||
    k === "LD_LIBRARY_PATH" ||
    k === "ELECTRON_RUN_AS_NODE" ||
    k === "NODE_OPTIONS" ||
    k === "FEYNEST_WORKER_DAEMON_TOKEN"
  );
}

function sanitizeSpawnEnv(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== "string") continue;
    if (hasNul(k) || hasNul(v)) return null;
    if (isBlockedEnvKey(k)) continue;
    out[k] = v;
  }
  return out;
}

interface ClientState {
  authed: boolean;
  closing: boolean;
  authTimer: ReturnType<typeof setTimeout> | null;
  /** Sessions it started or attached to: the only ones whose output it gets. */
  watching: Set<string>;
  /** PTY sessions whose output was dropped while it wasn't reading. */
  behind: Set<string>;
}

function cleanMeta(raw: unknown): DaemonSessionMeta {
  const meta = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const short = (v: unknown, max = 100) =>
    typeof v === "string" && v.length > 0 && v.length <= max && !v.includes("\0") ? v : undefined;
  const provider = short(meta.provider, 100);
  const toolPack = short(meta.toolPack, 100);
  const workdeskId = short(meta.workdeskId, 128);
  const chatId = short(meta.chatId, 128);
  const agentSessionId = short(meta.agentSessionId, 128);
  const label = short(meta.label, 160);
  return {
    ...(provider ? { provider } : {}),
    ...(toolPack ? { toolPack } : {}),
    ...(workdeskId ? { workdeskId } : {}),
    ...(chatId ? { chatId } : {}),
    ...(agentSessionId ? { agentSessionId } : {}),
    ...(label ? { label } : {}),
  };
}

/** Whether something answers on the socket now. */
function socketAnswers(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createConnection(socketPath);
    const done = (answers: boolean) => {
      clearTimeout(timer);
      probe.destroy();
      resolve(answers);
    };
    const timer = setTimeout(() => done(true), 1_000);
    probe.once("connect", () => done(true));
    probe.once("error", () => done(false));
  });
}

function verifyParentDirSafe(filePath: string): void {
  if (process.platform === "win32") return;
  const dir = path.dirname(filePath);
  const st = fs.statSync(dir);
  if (!st.isDirectory()) throw new Error(`Parent path is not a directory: ${dir}`);
  if (typeof process.geteuid === "function" && st.uid !== process.geteuid()) {
    throw new Error(`Parent directory is not owned by current user: ${dir}`);
  }
  if ((st.mode & 0o022) !== 0) {
    throw new Error(`Parent directory is group/world-writable: ${dir}`);
  }
}

/** Two apps starting a daemon at once: only the holder may claim the socket. */
function takeStartLock(lockPath: string): (() => void) | null {
  const noFollow = fs.constants.O_NOFOLLOW ?? 0;
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollow;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.closeSync(fs.openSync(lockPath, flags, 0o600));
      return () => { try { fs.unlinkSync(lockPath); } catch {} };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        const st = fs.lstatSync(lockPath);
        if (st.isSymbolicLink()) throw new Error(`Refusing symlink lock file: ${lockPath}`);
        if (Date.now() - st.mtimeMs < START_LOCK_STALE_MS) return null;
        fs.unlinkSync(lockPath);
      } catch (e) {
        if (e instanceof Error && e.message.startsWith("Refusing symlink")) throw e;
        // Released meanwhile: try again.
      }
    }
  }
  return null;
}

export async function startWorkerDaemonServer(
  options: WorkerDaemonServerOptions,
): Promise<WorkerDaemonServerHandle> {
  const socketPath = path.resolve(options.socketPath);
  const metaPath = path.resolve(options.metaPath);
  const token = options.token ?? crypto.randomBytes(32).toString("hex");
  const idleShutdownMs = options.idleShutdownMs ?? DEFAULT_IDLE_SHUTDOWN_MS;
  const killGraceMs = options.killGraceMs ?? KILL_GRACE_MS;
  const authTimeoutMs = options.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  const maxStdinBytes = options.maxStdinBytes ?? DEFAULT_MAX_STDIN_QUEUE_BYTES;
  const maxBacklog = options.maxClientBacklogBytes ?? MAX_CLIENT_BACKLOG_BYTES;
  const maxBacklogHard = Math.max(maxBacklog, MAX_CLIENT_BACKLOG_HARD_BYTES);
  const spawnPty = options.spawnPty ?? pty.spawn;
  const daemonStartedAt = Date.now();

  fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(metaPath), { recursive: true, mode: 0o700 });
  verifyParentDirSafe(socketPath);
  verifyParentDirSafe(metaPath);

  const sessions = new Map<string, LiveSession>();
  const stopping = new Map<string, LiveSession>();
  const exited = new Map<string, ExitedSession>();
  const clients = new Map<net.Socket, ClientState>();
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let closing: Promise<void> | null = null;

  const hasAuthedClient = () => [...clients.values()].some((c) => c.authed);

  const send = (socket: net.Socket, frame: DaemonResponse | DaemonEvent): void => {
    if (socket.destroyed || !socket.writable) return;
    if (socket.writableLength > maxBacklogHard) {
      socket.destroy();
      return;
    }
    try {
      socket.write(`${JSON.stringify(frame)}\n`);
    } catch {
      // Client gone.
    }
  };

  const publishPtyData = (session: LiveSession, data: string) => {
    for (const [socket, client] of clients) {
      if (!client.authed || !client.watching.has(session.instanceId)) continue;
      if (client.behind.has(session.instanceId)) continue;
      if (socket.writableLength > maxBacklog) {
        client.behind.add(session.instanceId);
        continue;
      }
      send(socket, { event: "data", terminalId: session.terminalId, instanceId: session.instanceId, data });
    }
  };

  const publishPipeChunk = (session: LiveSession, chunk: PipeChunk) => {
    for (const [socket, client] of clients) {
      if (!client.authed || !client.watching.has(session.instanceId)) continue;
      if (socket.writableLength > maxBacklog) {
        // Pipe backpressure: never silently drop or inject SCREEN_RESET; disconnect to reattach cleanly.
        socket.destroy();
        continue;
      }
      send(socket, {
        event: "pipe_data",
        terminalId: session.terminalId,
        sessionId: session.terminalId,
        instanceId: session.instanceId,
        seq: chunk.seq,
        stream: chunk.stream,
        encoding: chunk.encoding,
        data: chunk.data,
        at: chunk.at,
      });
    }
  };

  const catchUp = (socket: net.Socket, client: ClientState, session: LiveSession) => {
    if (session.mode !== "pty" || !session.replay) return;
    if (!client.behind.delete(session.instanceId)) return;
    send(socket, {
      event: "data",
      terminalId: session.terminalId,
      instanceId: session.instanceId,
      data: SCREEN_RESET + session.replay.text(),
    });
  };

  const sessionByInstance = (instanceId: string): LiveSession | undefined =>
    stopping.get(instanceId) ?? [...sessions.values()].find((s) => s.instanceId === instanceId);

  const resetIdleTimer = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    const idle = () => sessions.size === 0 && stopping.size === 0 && exited.size === 0 && !hasAuthedClient();
    if (closing || idleShutdownMs <= 0 || !idle()) return;
    idleTimer = setTimeout(() => {
      if (idle()) void close();
    }, idleShutdownMs);
    idleTimer.unref?.();
  };

  const signalProcess = (session: LiveSession, name: NodeJS.Signals): void => {
    const pid = session.pid;
    if (pid > 1 && process.platform !== "win32") {
      try {
        process.kill(-pid, name);
        return;
      } catch {
        // No such group: try the process itself.
      }
    }
    if (session.exited) return;
    try {
      if (session.proc) session.proc.kill(process.platform === "win32" ? undefined : name);
      else if (session.child) session.child.kill(name);
    } catch {}
  };

  const isGone = (session: LiveSession): boolean => {
    if (!session.exited) return false;
    if (process.platform === "win32" || session.pid <= 1) return true;
    try {
      process.kill(-session.pid, 0);
      return false;
    } catch {
      return true;
    }
  };

  const stopSession = (session: LiveSession, customGraceMs?: number): Promise<void> => {
    if (session.stopping) return session.stopping;
    if (sessions.get(session.terminalId) === session) sessions.delete(session.terminalId);
    stopping.set(session.instanceId, session);
    const grace = typeof customGraceMs === "number" && Number.isFinite(customGraceMs)
      ? Math.max(50, Math.min(30_000, Math.floor(customGraceMs)))
      : killGraceMs;
    session.stopping = (async () => {
      const goneWithin = async (ms: number) => {
        const deadline = Date.now() + ms;
        while (!isGone(session)) {
          if (Date.now() >= deadline) return false;
          await new Promise((r) => setTimeout(r, KILL_POLL_MS));
        }
        return true;
      };
      if (session.mode === "pipe") {
        session.stdinClosed = true;
        try { session.child?.stdin?.end(); session.child?.stdin?.destroy(); } catch {}
        signalProcess(session, "SIGTERM");
      } else {
        signalProcess(session, "SIGHUP");
      }
      if (!(await goneWithin(grace))) {
        signalProcess(session, "SIGKILL");
        await goneWithin(KILL_REPORT_MS);
      }
      stopping.delete(session.instanceId);
      resetIdleTimer();
    })();
    return session.stopping;
  };

  const infoOf = (s: LiveSession): DaemonSessionInfo => {
    const base: DaemonSessionInfo = {
      terminalId: s.terminalId,
      instanceId: s.instanceId,
      mode: s.mode,
      ...s.meta,
      pid: s.pid,
      cols: s.cols,
      rows: s.rows,
      cwd: s.cwd,
      startedAt: s.startedAt,
      alive: true,
      exitCode: null,
      signal: null,
      exitedAt: null,
      ...(s.stopping ? { closing: true } : {}),
    };
    if (s.mode === "pipe" && s.stdoutRing && s.stderrRing) {
      const { cursor } = computeCursor(s.stdoutRing, s.stderrRing, s.lastSeq, s.evictedMaxSeq, 0);
      base.lastSeq = s.lastSeq;
      base.oldestBufferedSeq = cursor.oldestBufferedSeq;
      base.bufferedBytes = s.stdoutRing.bytesLen + s.stderrRing.bytesLen;
      base.controllerEpoch = s.controllerEpoch;
      base.stdinClosed = s.stdinClosed;
    }
    return base;
  };

  const pipeSessionInfoOf = (s: LiveSession): PipeSessionInfo & { terminalId: string; mode: "pipe"; controllerEpoch: number; stdinClosed: boolean } => {
    const outRing = s.stdoutRing!;
    const errRing = s.stderrRing!;
    const { cursor } = computeCursor(outRing, errRing, s.lastSeq, s.evictedMaxSeq, 0);
    return {
      sessionId: s.terminalId,
      terminalId: s.terminalId,
      instanceId: s.instanceId,
      mode: "pipe",
      pid: s.pid,
      cwd: s.cwd,
      argv: [],
      startedAt: s.startedAt,
      status: s.stopping ? "closing" : "running",
      alive: true,
      ...(s.stopping ? { closing: true } : {}),
      exitCode: null,
      signal: null,
      exitedAt: null,
      lastSeq: s.lastSeq,
      oldestBufferedSeq: cursor.oldestBufferedSeq,
      bufferedBytes: outRing.bytesLen + errRing.bytesLen,
      controllerEpoch: s.controllerEpoch,
      stdinClosed: s.stdinClosed,
      pendingApprovals: [],
      ...(Object.keys(s.meta).length > 0 ? { meta: s.meta } : {}),
    };
  };

  const exitedInfoOf = (ex: ExitedSession): DaemonSessionInfo => {
    const base: DaemonSessionInfo = {
      terminalId: ex.terminalId,
      instanceId: ex.instanceId,
      mode: ex.mode,
      ...ex.meta,
      pid: ex.pid,
      cols: ex.cols,
      rows: ex.rows,
      cwd: ex.cwd,
      startedAt: ex.startedAt,
      alive: false,
      exitCode: ex.exitCode,
      signal: ex.signal,
      exitedAt: ex.exitedAt,
    };
    if (ex.mode === "pipe" && ex.stdoutRing && ex.stderrRing) {
      const { cursor } = computeCursor(ex.stdoutRing, ex.stderrRing, ex.lastSeq, ex.evictedMaxSeq, 0);
      base.lastSeq = ex.lastSeq;
      base.oldestBufferedSeq = cursor.oldestBufferedSeq;
      base.bufferedBytes = ex.stdoutRing.bytesLen + ex.stderrRing.bytesLen;
    }
    return base;
  };

  const pipeExitRecordOf = (ex: ExitedSession): PipeExitRecord => ({
    sessionId: ex.terminalId,
    instanceId: ex.instanceId,
    pid: ex.pid,
    exitCode: ex.exitCode,
    signal: ex.signal,
    startedAt: ex.startedAt,
    exitedAt: ex.exitedAt,
    lastSeq: ex.lastSeq,
    ...(Object.keys(ex.meta).length > 0 ? { meta: ex.meta } : {}),
  });

  const listSessions = (): DaemonSessionInfo[] => [
    ...[...sessions.values()].map(infoOf),
    ...[...stopping.values()].map(infoOf),
    ...[...exited.values()].filter((ex) => !sessions.has(ex.terminalId)).map(exitedInfoOf),
  ];

  const emitPipeSegment = (session: LiveSession, stream: PipeStreamKind, data: string, endsNewline: boolean) => {
    if (!data) return;
    const seq = ++session.lastSeq;
    const chunk: PipeChunk = { seq, stream, encoding: "utf8", data, at: Date.now() };
    const ring = stream === "stdout" ? session.stdoutRing! : session.stderrRing!;
    const evicted = ring.push(chunk, endsNewline);
    if (evicted > session.evictedMaxSeq) session.evictedMaxSeq = evicted;
    publishPipeChunk(session, chunk);
  };

  const ingestPipeText = (session: LiveSession, stream: PipeStreamKind, text: string) => {
    if (!text) return;
    if (stream === "stderr") {
      emitPipeSegment(session, "stderr", text, text.endsWith("\n"));
      return;
    }
    let rem = text;
    if (session.stdoutMidLine && rem.length > 0) {
      const nl = rem.indexOf("\n");
      if (nl >= 0) {
        emitPipeSegment(session, "stdout", rem.slice(0, nl + 1), true);
        session.stdoutMidLine = false;
        rem = rem.slice(nl + 1);
      } else {
        emitPipeSegment(session, "stdout", rem, false);
        return;
      }
    }
    if (rem.length > 0) {
      const lastNl = rem.lastIndexOf("\n");
      if (lastNl >= 0) {
        emitPipeSegment(session, "stdout", rem.slice(0, lastNl + 1), true);
        rem = rem.slice(lastNl + 1);
      }
      if (rem.length > 0) {
        emitPipeSegment(session, "stdout", rem, false);
        session.stdoutMidLine = true;
      }
    }
  };

  const spawnPtySession = (
    terminalId: string,
    file: string,
    args: string[],
    cwd: string,
    env: Record<string, string>,
    colsRaw: number | undefined,
    rowsRaw: number | undefined,
    meta: DaemonSessionMeta,
  ): LiveSession => {
    const cols = Math.max(20, Math.min(500, Math.floor(colsRaw || 80)));
    const rows = Math.max(5, Math.min(200, Math.floor(rowsRaw || 24)));
    const proc = spawnPty(file, args, {
      name: "xterm-256color",
      cols,
      rows,
      cwd,
      env,
    });
    const session: LiveSession = {
      terminalId,
      instanceId: crypto.randomUUID(),
      mode: "pty",
      meta,
      pid: proc.pid,
      proc,
      replay: new PtyReplay(),
      lastSeq: 0,
      evictedMaxSeq: 0,
      stdinClosed: false,
      controller: null,
      controllerEpoch: 0,
      cols,
      rows,
      cwd,
      startedAt: Date.now(),
      exited: false,
      stopping: null,
    };
    proc.onData((data) => {
      session.replay!.push(data);
      publishPtyData(session, data);
    });
    proc.onExit(({ exitCode }) => {
      if (session.exited) return;
      session.exited = true;
      const exitedAt = Date.now();
      if (sessions.get(session.terminalId) === session) {
        sessions.delete(session.terminalId);
        exited.set(session.terminalId, {
          terminalId: session.terminalId,
          instanceId: session.instanceId,
          mode: "pty",
          meta: session.meta,
          pid: proc.pid,
          cols: session.cols,
          rows: session.rows,
          cwd: session.cwd,
          startedAt: session.startedAt,
          exitCode,
          signal: null,
          exitedAt,
          replay: session.replay!.text(),
          lastSeq: 0,
          evictedMaxSeq: 0,
        });
        while (exited.size > MAX_EXITED_RECORDS) {
          const oldest = exited.keys().next().value;
          if (oldest !== undefined) exited.delete(oldest);
        }
      }
      for (const [socket, client] of clients) {
        if (!client.authed || !client.watching.delete(session.instanceId)) continue;
        catchUp(socket, client, session);
        send(socket, { event: "exit", terminalId: session.terminalId, instanceId: session.instanceId, exitCode, exitedAt });
      }
      resetIdleTimer();
    });
    return session;
  };

  const spawnPipeSession = (
    terminalId: string,
    file: string,
    args: string[],
    cwd: string,
    env: Record<string, string>,
    meta: DaemonSessionMeta,
    controller: net.Socket,
    ringBufferBytes?: number,
    stderrRingBufferBytes?: number,
  ): Promise<LiveSession> => {
    const stdoutCap = clampPipeRingBufferBytes(ringBufferBytes ?? DEFAULT_PIPE_RING_BUFFER_BYTES);
    const stderrCap = clampPipeRingBufferBytes(stderrRingBufferBytes ?? DEFAULT_PIPE_STDERR_RING_BYTES);
    return new Promise<LiveSession>((resolve, reject) => {
      const child = spawnChild(file, args, {
        cwd,
        env,
        detached: process.platform !== "win32",
        stdio: ["pipe", "pipe", "pipe"],
      });
      let settled = false;
      child.once("error", (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
      child.once("spawn", () => {
        if (settled) return;
        settled = true;
        const session: LiveSession = {
          terminalId,
          instanceId: crypto.randomUUID(),
          mode: "pipe",
          meta,
          pid: child.pid!,
          child,
          stdoutRing: new BoundedPipeRing(stdoutCap, true),
          stderrRing: new BoundedPipeRing(stderrCap, false),
          stdoutMidLine: false,
          lastSeq: 0,
          evictedMaxSeq: 0,
          stdinClosed: false,
          controller,
          controllerEpoch: 1,
          cols: 0,
          rows: 0,
          cwd,
          startedAt: Date.now(),
          exited: false,
          stopping: null,
        };
        child.stdin?.on("error", () => {
          session.stdinClosed = true;
          try { child.stdin?.destroy(); } catch {}
        });
        child.stdin?.on("close", () => {
          session.stdinClosed = true;
        });
        child.stdout?.setEncoding("utf8");
        child.stderr?.setEncoding("utf8");
        child.stdout?.on("data", (chunk: string) => ingestPipeText(session, "stdout", chunk));
        child.stderr?.on("data", (chunk: string) => ingestPipeText(session, "stderr", chunk));
        // "close" fires only after stdout and stderr have completely drained to EOF.
        child.on("close", (code, sig) => {
          if (session.exited) return;
          session.exited = true;
          session.stdinClosed = true;
          const exitedAt = Date.now();
          const exitCode = typeof code === "number" ? code : null;
          const signal = sig ?? null;
          if (sessions.get(session.terminalId) === session) {
            sessions.delete(session.terminalId);
            exited.set(session.terminalId, {
              terminalId: session.terminalId,
              instanceId: session.instanceId,
              mode: "pipe",
              meta: session.meta,
              pid: session.pid,
              cols: 0,
              rows: 0,
              cwd: session.cwd,
              startedAt: session.startedAt,
              exitCode,
              signal,
              exitedAt,
              stdoutRing: session.stdoutRing,
              stderrRing: session.stderrRing,
              lastSeq: session.lastSeq,
              evictedMaxSeq: session.evictedMaxSeq,
            });
            while (exited.size > MAX_EXITED_RECORDS) {
              const oldest = exited.keys().next().value;
              if (oldest !== undefined) exited.delete(oldest);
            }
          }
          for (const [socket, client] of clients) {
            if (!client.authed || !client.watching.delete(session.instanceId)) continue;
            send(socket, {
              event: "pipe_exit",
              terminalId: session.terminalId,
              sessionId: session.terminalId,
              instanceId: session.instanceId,
              exitCode,
              signal,
              exitedAt,
              lastSeq: session.lastSeq,
            });
          }
          resetIdleTimer();
        });
        resolve(session);
      });
    });
  };

  const checkController = (socket: net.Socket, session: LiveSession, controllerEpoch?: unknown): boolean => {
    if (session.mode !== "pipe") return true;
    if (session.controller !== socket) return false;
    if (controllerEpoch !== undefined) {
      if (typeof controllerEpoch !== "number" || !Number.isFinite(controllerEpoch) || controllerEpoch !== session.controllerEpoch) {
        return false;
      }
    }
    return true;
  };

  const handleRequest = async (socket: net.Socket, client: ClientState, req: DaemonRequest): Promise<void> => {
    if (client.closing) return;
    const ok = (result?: unknown) => send(socket, { id: req.id, ok: true, ...(result === undefined ? {} : { result }) });
    const fail = (error: string, code?: string) =>
      send(socket, { id: req.id, ok: false, error, ...(code ? { code } : {}) });

    if (req.op === "auth") {
      if (typeof req.token === "string" && !hasNul(req.token) && timingSafeEqualString(req.token, token)) {
        client.authed = true;
        if (client.authTimer) {
          clearTimeout(client.authTimer);
          client.authTimer = null;
        }
        resetIdleTimer();
        ok({
          protocolVersion: WORKER_DAEMON_PROTOCOL_VERSION,
          minSupportedProtocolVersion: 2,
          pid: process.pid,
          startedAt: daemonStartedAt,
          capabilities: [...WORKER_DAEMON_CAPABILITIES],
        });
      } else {
        client.closing = true;
        fail("Invalid daemon auth token", "unauthorized");
        socket.end();
      }
      return;
    }

    if (!client.authed) {
      client.closing = true;
      fail("Authentication required", "unauthorized");
      socket.end();
      return;
    }

    const liveFor = (terminalId: string, instanceId?: string): LiveSession | undefined => {
      const live = sessions.get(terminalId);
      return live && (instanceId === undefined || live.instanceId === instanceId) ? live : undefined;
    };

    switch (req.op) {
      case "ping":
        return ok({
          pid: process.pid,
          liveSessions: sessions.size,
          protocolVersion: WORKER_DAEMON_PROTOCOL_VERSION,
          capabilities: [...WORKER_DAEMON_CAPABILITIES],
        });
      case "pipe_hello":
        return ok({
          protocolVersion: WORKER_DAEMON_PROTOCOL_VERSION,
          minSupportedProtocolVersion: WORKER_DAEMON_PROTOCOL_VERSION,
          capabilities: [...WORKER_DAEMON_CAPABILITIES],
          pid: process.pid,
          startedAt: daemonStartedAt,
        });
      case "list":
        return ok({ sessions: listSessions() });
      case "pipe_list": {
        const includeExited = req.includeExited !== false;
        const pipeSessions = [...sessions.values(), ...stopping.values()]
          .filter((s) => s.mode === "pipe")
          .map(pipeSessionInfoOf);
        const pipeExited = includeExited
          ? [...exited.values()]
              .filter((ex) => ex.mode === "pipe" && !sessions.has(ex.terminalId))
              .map(pipeExitRecordOf)
          : [];
        return ok({ sessions: pipeSessions, exited: pipeExited });
      }
      case "spawn":
      case "pipe_spawn": {
        const isPipeOp = req.op === "pipe_spawn";
        const tid = isPipeOp ? req.sessionId : req.terminalId;
        if (hasNul(tid)) return fail("Invalid NUL byte in terminalId", "invalid_request");
        if (!tid || typeof tid !== "string") return fail("terminalId is required", "invalid_request");
        if (closing) return fail("The worker daemon is shutting down");

        const mode: WorkerDaemonSessionMode = isPipeOp
          ? "pipe"
          : (req.mode ?? "pty");
        if (mode !== "pty" && mode !== "pipe") return fail("Unsupported session mode", "invalid_request");

        const live = sessions.get(tid);
        if (live && req.replace !== true) {
          client.watching.add(live.instanceId);
          if (live.mode === "pipe") {
            const hasTc = typeof req.takeControl === "boolean";
            if ((hasTc && req.takeControl) || (!hasTc && live.controller === null)) {
              if (live.controller !== socket || hasTc) {
                live.controller = socket;
                live.controllerEpoch += 1;
              }
            }
            const { cursor, nextSeq, firstAvailableSeq } = computeCursor(
              live.stdoutRing!,
              live.stderrRing!,
              live.lastSeq,
              live.evictedMaxSeq,
              0,
            );
            const replayChunks = mergeReplayChunks(live.stdoutRing!, live.stderrRing!, 0);
            if (isPipeOp) {
              return ok({
                session: pipeSessionInfoOf(live),
                existing: true,
                controllerEpoch: live.controllerEpoch,
                replay: replayChunks,
                cursor,
              });
            }
            return ok({
              terminalId: live.terminalId,
              instanceId: live.instanceId,
              mode: "pipe",
              ...live.meta,
              pid: live.pid,
              cols: 0,
              rows: 0,
              existing: true,
              controllerEpoch: live.controllerEpoch,
              nextSeq,
              lastSeq: cursor.latestSeq,
              firstAvailableSeq,
              oldestBufferedSeq: cursor.oldestBufferedSeq,
              truncated: cursor.truncated,
              cursor,
              replayChunks,
            } satisfies DaemonSpawnResult);
          }
          return ok({
            terminalId: live.terminalId,
            instanceId: live.instanceId,
            mode: "pty",
            ...live.meta,
            pid: live.pid,
            cols: live.cols,
            rows: live.rows,
            existing: true,
            replay: live.replay!.text(),
          } satisfies DaemonSpawnResult);
        }

        if (hasNul(req.file) || hasNul(req.cwd)) return fail("Invalid NUL byte in path", "invalid_request");
        if (!req.file || typeof req.file !== "string") return fail("file is required", "invalid_request");
        const args = Array.isArray(req.args) ? req.args : [];
        if (args.some((a) => typeof a !== "string" || hasNul(a))) {
          return fail("Invalid NUL byte in args", "invalid_request");
        }
        const env = sanitizeSpawnEnv(req.env);
        if (!env) return fail("Invalid character in env", "invalid_request");
        const cwd = typeof req.cwd === "string" && req.cwd ? req.cwd : "/";
        const meta = cleanMeta(req.meta);

        try {
          const session = mode === "pipe"
            ? await spawnPipeSession(
                tid,
                req.file,
                args,
                cwd,
                env,
                meta,
                socket,
                req.ringBufferBytes,
                req.stderrRingBufferBytes,
              )
            : spawnPtySession(
                tid,
                req.file,
                args,
                cwd,
                env,
                isPipeOp ? undefined : req.cols,
                isPipeOp ? undefined : req.rows,
                meta,
              );
          if (live) void stopSession(live);
          exited.delete(tid);
          sessions.set(tid, session);
          client.watching.add(session.instanceId);
          resetIdleTimer();
          if (isPipeOp) {
            return ok({
              session: pipeSessionInfoOf(session),
              existing: false,
              controllerEpoch: session.controllerEpoch,
            });
          }
          return ok({
            terminalId: session.terminalId,
            instanceId: session.instanceId,
            mode: session.mode,
            pid: session.pid,
            cols: session.cols,
            rows: session.rows,
            ...(session.mode === "pipe" ? { controllerEpoch: session.controllerEpoch } : {}),
          } satisfies DaemonSpawnResult);
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error), "spawn_failed");
        }
      }
      case "attach":
      case "pipe_attach": {
        const isPipeOp = req.op === "pipe_attach";
        const tid = isPipeOp ? req.sessionId : req.terminalId;
        if (hasNul(tid) || hasNul(req.instanceId)) return fail("Invalid NUL byte in attach", "invalid_request");
        if (!tid || typeof tid !== "string") return fail("Session not found", "session_not_found");
        if (req.afterSeq !== undefined && (typeof req.afterSeq !== "number" || !Number.isFinite(req.afterSeq) || req.afterSeq < 0)) {
          return fail("Invalid afterSeq", "invalid_request");
        }
        const afterSeq = typeof req.afterSeq === "number" ? Math.floor(req.afterSeq) : 0;

        const live = sessions.get(tid);
        if (live) {
          if (req.instanceId && live.instanceId !== req.instanceId) {
            return fail("instance_mismatch", "instance_mismatch");
          }
          client.watching.add(live.instanceId);
          client.behind.delete(live.instanceId);
          if (live.mode === "pipe") {
            const hasTc = typeof req.takeControl === "boolean";
            if (hasTc) {
              if (req.takeControl) {
                live.controller = socket;
                live.controllerEpoch += 1;
              }
            } else if (live.controller === null) {
              live.controller = socket;
              live.controllerEpoch += 1;
            }
            const { cursor, nextSeq, firstAvailableSeq } = computeCursor(
              live.stdoutRing!,
              live.stderrRing!,
              live.lastSeq,
              live.evictedMaxSeq,
              afterSeq,
            );
            const replayChunks = mergeReplayChunks(live.stdoutRing!, live.stderrRing!, afterSeq);
            if (isPipeOp) {
              return ok({
                session: pipeSessionInfoOf(live),
                replay: replayChunks,
                cursor,
                controllerEpoch: live.controllerEpoch,
                nextSeq,
                firstAvailableSeq,
                truncated: cursor.truncated,
              });
            }
            return ok({
              ...infoOf(live),
              controllerEpoch: live.controllerEpoch,
              nextSeq,
              lastSeq: cursor.latestSeq,
              firstAvailableSeq,
              oldestBufferedSeq: cursor.oldestBufferedSeq,
              truncated: cursor.truncated,
              cursor,
              replayChunks,
            });
          }
          return ok({ ...infoOf(live), replay: live.replay!.text() });
        }

        const ex = exited.get(tid);
        if (ex) {
          if (req.instanceId && ex.instanceId !== req.instanceId) {
            return fail("instance_mismatch", "instance_mismatch");
          }
          if (ex.mode === "pipe" && ex.stdoutRing && ex.stderrRing) {
            const { cursor, nextSeq, firstAvailableSeq } = computeCursor(
              ex.stdoutRing,
              ex.stderrRing,
              ex.lastSeq,
              ex.evictedMaxSeq,
              afterSeq,
            );
            const replayChunks = mergeReplayChunks(ex.stdoutRing, ex.stderrRing, afterSeq);
            if (isPipeOp) {
              return ok({
                session: exitedInfoOf(ex),
                replay: replayChunks,
                cursor,
                nextSeq,
                firstAvailableSeq,
                truncated: cursor.truncated,
              });
            }
            return ok({
              ...exitedInfoOf(ex),
              nextSeq,
              lastSeq: cursor.latestSeq,
              firstAvailableSeq,
              oldestBufferedSeq: cursor.oldestBufferedSeq,
              truncated: cursor.truncated,
              cursor,
              replayChunks,
            });
          }
          return ok({ ...exitedInfoOf(ex), replay: ex.replay ?? "" });
        }
        return fail("Session not found", "session_not_found");
      }
      case "detach":
      case "pipe_detach": {
        const tid = req.terminalId ?? req.sessionId;
        if (hasNul(tid) || hasNul(req.instanceId)) return fail("Invalid NUL byte in detach", "invalid_request");
        const live = tid ? liveFor(tid, req.instanceId) : undefined;
        if (live) {
          client.watching.delete(live.instanceId);
          client.behind.delete(live.instanceId);
          if (live.mode === "pipe" && live.controller === socket) {
            live.controller = null;
          }
        }
        return ok();
      }
      case "write":
      case "pipe_write": {
        const tid = req.op === "pipe_write" ? req.sessionId : req.terminalId;
        if (hasNul(tid) || hasNul(req.instanceId) || hasNul(req.encoding)) {
          return fail("Invalid NUL byte in write", "invalid_request");
        }
        const live = tid ? liveFor(tid, req.instanceId) : undefined;
        if (!live) return fail("Session not running", "session_not_found");

        if (live.mode === "pty") {
          if (typeof req.data === "string" && Buffer.byteLength(req.data, "utf8") > maxStdinBytes) {
            return fail("stdin_backpressure");
          }
          live.proc!.write(req.data);
          return ok();
        }

        if (!checkController(socket, live, req.controllerEpoch)) {
          return fail("not_controller");
        }
        if (live.stdinClosed || !live.child?.stdin || live.child.stdin.destroyed || live.child.stdin.writableEnded) {
          return fail("stdin_closed");
        }
        let payload: Buffer;
        if (req.encoding === "base64") {
          if (typeof req.data !== "string" || hasNul(req.data) || req.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(req.data)) {
            return fail("Invalid base64 payload", "invalid_request");
          }
          payload = Buffer.from(req.data, "base64");
        } else if (req.encoding !== undefined && req.encoding !== "utf8") {
          return fail("Unsupported encoding", "invalid_request");
        } else {
          payload = Buffer.from(typeof req.data === "string" ? req.data : "", "utf8");
        }

        const pending = live.child.stdin.writableLength;
        if (payload.length > maxStdinBytes || pending + payload.length > maxStdinBytes) {
          return fail("stdin_backpressure");
        }
        if (payload.length > 0) {
          live.child.stdin.write(payload);
        }
        if (req.closeStdin === true) {
          live.stdinClosed = true;
          live.child.stdin.end();
        }
        return ok();
      }
      case "close_stdin": {
        const tid = req.terminalId ?? req.sessionId;
        if (hasNul(tid) || hasNul(req.instanceId)) return fail("Invalid NUL byte in close_stdin", "invalid_request");
        const live = tid ? liveFor(tid, req.instanceId) : undefined;
        if (!live) return fail("Session not running", "session_not_found");
        if (live.mode !== "pipe") return fail("close_stdin is only supported for pipe sessions", "invalid_request");
        if (!checkController(socket, live, req.controllerEpoch)) return fail("not_controller");
        live.stdinClosed = true;
        try { live.child?.stdin?.end(); } catch {}
        return ok();
      }
      case "resize": {
        if (hasNul(req.terminalId) || hasNul(req.instanceId)) return fail("Invalid NUL byte in resize", "invalid_request");
        if (!Number.isFinite(req.cols) || !Number.isFinite(req.rows)) {
          return fail("Invalid cols or rows", "invalid_request");
        }
        const live = liveFor(req.terminalId, req.instanceId);
        if (!live || live.mode !== "pty" || !live.proc) return fail("Session not running");
        try {
          const cols = Math.max(20, Math.min(500, Math.floor(req.cols)));
          const rows = Math.max(5, Math.min(200, Math.floor(req.rows)));
          live.proc.resize(cols, rows);
          live.cols = cols;
          live.rows = rows;
          return ok();
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      }
      case "signal":
      case "pipe_signal": {
        const tid = req.terminalId ?? req.sessionId;
        if (hasNul(tid) || hasNul(req.instanceId) || hasNul(req.signal)) {
          return fail("Invalid NUL byte in signal", "invalid_request");
        }
        if (!["SIGINT", "SIGTERM", "SIGKILL", "SIGHUP"].includes(req.signal)) {
          return fail("Unsupported signal", "invalid_request");
        }
        const live = tid ? liveFor(tid, req.instanceId) : undefined;
        if (!live) return fail("Session not running", "session_not_found");
        signalProcess(live, req.signal);
        return ok();
      }
      case "kill":
      case "pipe_kill": {
        const tid = req.op === "pipe_kill" ? req.sessionId : req.terminalId;
        if (hasNul(tid) || hasNul(req.instanceId)) return fail("Invalid NUL byte in kill", "invalid_request");
        const live = tid ? liveFor(tid, req.instanceId) : undefined;
        const record = tid ? exited.get(tid) : undefined;
        if (tid && record && (req.instanceId === undefined || record.instanceId === req.instanceId)) {
          exited.delete(tid);
        }
        ok({ killed: live !== undefined });
        if (live) void stopSession(live, req.graceMs);
        else resetIdleTimer();
        return;
      }
      case "clear_exited":
      case "pipe_clear_exited": {
        const tid = req.op === "pipe_clear_exited" ? req.sessionId : req.terminalId;
        if (hasNul(tid) || hasNul(req.instanceId)) return fail("Invalid NUL byte in clear_exited", "invalid_request");
        const record = tid ? exited.get(tid) : undefined;
        if (tid && record && (req.instanceId === undefined || record.instanceId === req.instanceId)) {
          exited.delete(tid);
        }
        resetIdleTimer();
        return ok();
      }
      case "shutdown":
        ok();
        void close();
        return;
      default:
        return fail("Unknown operation", "invalid_request");
    }
  };

  const server = net.createServer((socket) => {
    if (clients.size >= MAX_CLIENTS) {
      socket.destroy();
      return;
    }
    const client: ClientState = { authed: false, closing: false, authTimer: null, watching: new Set(), behind: new Set() };
    if (authTimeoutMs > 0) {
      client.authTimer = setTimeout(() => {
        if (!client.authed) socket.destroy();
      }, authTimeoutMs);
      client.authTimer.unref?.();
    }
    clients.set(socket, client);
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      if (client.closing) return;
      buffer += chunk;
      if (buffer.length > MAX_LINE_BYTES) {
        socket.destroy();
        return;
      }
      let idx = buffer.indexOf("\n");
      while (idx >= 0) {
        if (client.closing) break;
        const rawLine = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        if (!rawLine.includes("\0")) {
          const line = rawLine.trim();
          if (line) {
            try {
              const req = JSON.parse(line) as DaemonRequest;
              if (
                req &&
                typeof req === "object" &&
                typeof req.id === "number" &&
                Number.isFinite(req.id) &&
                typeof req.op === "string"
              ) {
                void handleRequest(socket, client, req);
                if (client.closing) break;
              }
            } catch {
              // Ignore malformed line.
            }
          }
        }
        idx = buffer.indexOf("\n");
      }
    });
    socket.on("drain", () => {
      for (const instanceId of [...client.behind]) {
        const session = sessionByInstance(instanceId);
        if (session && session.mode === "pty") catchUp(socket, client, session);
        else client.behind.delete(instanceId);
      }
    });
    const cleanup = () => {
      if (client.authTimer) {
        clearTimeout(client.authTimer);
        client.authTimer = null;
      }
      for (const s of sessions.values()) {
        if (s.controller === socket) s.controller = null;
      }
      clients.delete(socket);
      resetIdleTimer();
    };
    socket.on("close", cleanup);
    socket.on("error", cleanup);
  });

  const lockPath = `${socketPath}.lock`;
  const releaseLock = takeStartLock(lockPath);
  if (!releaseLock) throw new WorkerDaemonAlreadyRunningError(socketPath);
  try {
    if (process.platform !== "win32") {
      try {
        const st = fs.lstatSync(socketPath);
        if (st.isSymbolicLink()) throw new Error(`Refusing symlink socket path: ${socketPath}`);
        if (await socketAnswers(socketPath)) throw new WorkerDaemonAlreadyRunningError(socketPath);
        fs.unlinkSync(socketPath);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
    }
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      const previousUmask = process.umask(0o077);
      try {
        server.listen(socketPath, () => {
          server.off("error", reject);
          resolve();
        });
      } finally {
        process.umask(previousUmask);
      }
    });
    if (process.platform !== "win32") fs.chmodSync(socketPath, 0o600);
  } catch (error) {
    releaseLock();
    throw error;
  }

  try {
    const mst = fs.lstatSync(metaPath);
    if (mst.isSymbolicLink()) {
      releaseLock();
      server.close();
      throw new Error(`Refusing symlink meta path: ${metaPath}`);
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }

  const meta: DaemonMetaFile = {
    pid: process.pid,
    socketPath,
    token,
    startedAt: daemonStartedAt,
    protocolVersion: WORKER_DAEMON_PROTOCOL_VERSION,
  };
  const tmpMeta = `${metaPath}.${process.pid}.tmp`;
  const noFollow = fs.constants.O_NOFOLLOW ?? 0;
  const metaFd = fs.openSync(tmpMeta, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollow, 0o600);
  try {
    fs.writeSync(metaFd, JSON.stringify(meta));
    fs.fsyncSync(metaFd);
  } finally {
    fs.closeSync(metaFd);
  }
  fs.renameSync(tmpMeta, metaPath);
  releaseLock();

  const close = (): Promise<void> => {
    closing ??= (async () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      await Promise.all([...sessions.values(), ...stopping.values()].map((s) => stopSession(s)));
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      for (const [socket, client] of [...clients.entries()]) {
        if (client.authTimer) {
          clearTimeout(client.authTimer);
          client.authTimer = null;
        }
        try { socket.end(); socket.destroySoon(); } catch {}
      }
      clients.clear();
      await closed;
      try {
        const current = JSON.parse(fs.readFileSync(metaPath, "utf8")) as Partial<DaemonMetaFile>;
        if (current.token === token) fs.unlinkSync(metaPath);
      } catch {}
      options.onShutdown?.();
    })();
    return closing;
  };

  resetIdleTimer();
  return { socketPath, metaPath, token, close };
}

// Standalone daemon entrypoint when launched via `ELECTRON_RUN_AS_NODE=1`.
const isStandaloneEntry =
  typeof process !== "undefined" &&
  process.argv.includes("--feynest-worker-daemon");

if (isStandaloneEntry) {
  const argAfter = (flag: string): string | undefined => {
    const idx = process.argv.indexOf(flag);
    return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : undefined;
  };
  const socketPath = argAfter("--socket");
  const metaPath = argAfter("--meta");
  if (!socketPath || !metaPath) {
    process.exit(2);
  }
  void startWorkerDaemonServer({
    socketPath,
    metaPath,
    onShutdown: () => process.exit(0),
  }).then((handle) => {
    const shutdown = () => {
      void handle.close().finally(() => process.exit(0));
    };
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
  }).catch((error) => {
    process.exit(error instanceof WorkerDaemonAlreadyRunningError ? ALREADY_RUNNING_EXIT_CODE : 1);
  });
}
