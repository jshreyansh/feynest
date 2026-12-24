/**
 * Feynest Local Worker Daemon Server (Phase 3).
 *
 * Detached supervisor process that owns worker `node-pty` sessions over an
 * authenticated owner-only Unix domain socket (chmod 0600). Survives Feynest
 * Desktop quits, crashes, and updates; buffers scrollback for seamless UI
 * reattachment; records completed exits that happened while Feynest was closed;
 * and auto-exits after an idle period once no session, no client and no unread
 * exit record remains.
 */

import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import * as pty from "node-pty";
import { PtyReplay } from "../pty-replay";
import {
  ALREADY_RUNNING_EXIT_CODE,
  WORKER_DAEMON_PROTOCOL_VERSION,
  type DaemonEvent,
  type DaemonMetaFile,
  type DaemonRequest,
  type DaemonResponse,
  type DaemonSessionInfo,
  type DaemonSessionMeta,
  type DaemonSpawnResult,
} from "./protocol";

const DEFAULT_IDLE_SHUTDOWN_MS = 10 * 60_000;
const MAX_EXITED_RECORDS = 200;
const MAX_LINE_BYTES = 4 * 1024 * 1024;
/** How long a worker told to stop may take before it is killed. */
const KILL_GRACE_MS = 1_500;
/** After SIGKILL, how long its exit may take to be reported. */
const KILL_REPORT_MS = 1_000;
const KILL_POLL_MS = 50;
/**
 * Output waiting for one client. Past the first limit its output frames are
 * dropped, and it gets each terminal's recent screen once it reads again. Past
 * the second it isn't reading at all, and is disconnected.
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

interface LiveSession {
  terminalId: string;
  instanceId: string;
  meta: DaemonSessionMeta;
  proc: pty.IPty;
  replay: PtyReplay;
  cols: number;
  rows: number;
  cwd: string;
  startedAt: number;
  /** Set once node-pty reported its exit. */
  exited: boolean;
  /** Set once it was told to stop; resolves when nothing of it is left. */
  stopping: Promise<void> | null;
}

interface ExitedSession {
  terminalId: string;
  instanceId: string;
  meta: DaemonSessionMeta;
  pid: number;
  cols: number;
  rows: number;
  cwd: string;
  startedAt: number;
  exitCode: number;
  exitedAt: number;
  replay: string;
}

export interface WorkerDaemonServerOptions {
  socketPath: string;
  metaPath: string;
  token?: string;
  idleShutdownMs?: number;
  killGraceMs?: number;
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

interface ClientState {
  authed: boolean;
  /** Sessions it started or attached to: the only ones whose output it gets. */
  watching: Set<string>;
  /** Sessions whose output was dropped while it wasn't reading. */
  behind: Set<string>;
}

function cleanMeta(raw: unknown): DaemonSessionMeta {
  const meta = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const short = (v: unknown) => (typeof v === "string" && v.length > 0 && v.length <= 100 ? v : undefined);
  const provider = short(meta.provider);
  const toolPack = short(meta.toolPack);
  return { ...(provider ? { provider } : {}), ...(toolPack ? { toolPack } : {}) };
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

/** Two apps starting a daemon at once: only the holder may claim the socket. */
function takeStartLock(lockPath: string): (() => void) | null {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.closeSync(fs.openSync(lockPath, "wx", 0o600));
      return () => { try { fs.unlinkSync(lockPath); } catch {} };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        if (Date.now() - fs.statSync(lockPath).mtimeMs < START_LOCK_STALE_MS) return null;
        fs.unlinkSync(lockPath);
      } catch {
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
  const maxBacklog = options.maxClientBacklogBytes ?? MAX_CLIENT_BACKLOG_BYTES;
  const maxBacklogHard = Math.max(maxBacklog, MAX_CLIENT_BACKLOG_HARD_BYTES);
  const spawnPty = options.spawnPty ?? pty.spawn;

  fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(metaPath), { recursive: true, mode: 0o700 });

  /** Told to run, by tile. */
  const sessions = new Map<string, LiveSession>();
  /** Told to stop and not gone yet, by instance: still listed until they are. */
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

  const publishData = (session: LiveSession, data: string) => {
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

  /** What a client missed, as the terminal's recent output from a clear screen. */
  const catchUp = (socket: net.Socket, client: ClientState, session: LiveSession) => {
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

  const signal = (session: LiveSession, name: "SIGHUP" | "SIGKILL"): void => {
    const pid = session.proc.pid;
    if (pid > 1 && process.platform !== "win32") {
      try {
        process.kill(-pid, name);
        return;
      } catch {
        // No such group: the process itself, below.
      }
    }
    if (session.exited) return;
    try { session.proc.kill(process.platform === "win32" ? undefined : name); } catch {}
  };

  /** Whether anything of the worker is left, its own children included. */
  const isGone = (session: LiveSession): boolean => {
    if (!session.exited) return false;
    if (process.platform === "win32" || session.proc.pid <= 1) return true;
    try {
      process.kill(-session.proc.pid, 0);
      return false;
    } catch {
      return true;
    }
  };

  /** Asks the worker to stop, and kills it if it hasn't within the grace period. */
  const stopSession = (session: LiveSession): Promise<void> => {
    if (session.stopping) return session.stopping;
    if (sessions.get(session.terminalId) === session) sessions.delete(session.terminalId);
    stopping.set(session.instanceId, session);
    session.stopping = (async () => {
      const goneWithin = async (ms: number) => {
        const deadline = Date.now() + ms;
        while (!isGone(session)) {
          if (Date.now() >= deadline) return false;
          await new Promise((r) => setTimeout(r, KILL_POLL_MS));
        }
        return true;
      };
      signal(session, "SIGHUP");
      if (!(await goneWithin(killGraceMs))) {
        signal(session, "SIGKILL");
        await goneWithin(KILL_REPORT_MS);
      }
      stopping.delete(session.instanceId);
      resetIdleTimer();
    })();
    return session.stopping;
  };

  const infoOf = (s: LiveSession): DaemonSessionInfo => ({
    terminalId: s.terminalId,
    instanceId: s.instanceId,
    ...s.meta,
    pid: s.proc.pid,
    cols: s.cols,
    rows: s.rows,
    cwd: s.cwd,
    startedAt: s.startedAt,
    alive: true,
    exitCode: null,
    exitedAt: null,
    ...(s.stopping ? { closing: true } : {}),
  });

  const exitedInfoOf = (ex: ExitedSession): DaemonSessionInfo => ({
    terminalId: ex.terminalId,
    instanceId: ex.instanceId,
    ...ex.meta,
    pid: ex.pid,
    cols: ex.cols,
    rows: ex.rows,
    cwd: ex.cwd,
    startedAt: ex.startedAt,
    alive: false,
    exitCode: ex.exitCode,
    exitedAt: ex.exitedAt,
  });

  const listSessions = (): DaemonSessionInfo[] => [
    ...[...sessions.values()].map(infoOf),
    ...[...stopping.values()].map(infoOf),
    ...[...exited.values()].filter((ex) => !sessions.has(ex.terminalId)).map(exitedInfoOf),
  ];

  const spawnSession = (req: Extract<DaemonRequest, { op: "spawn" }>): LiveSession => {
    const cols = Math.max(20, Math.min(500, Math.floor(req.cols || 80)));
    const rows = Math.max(5, Math.min(200, Math.floor(req.rows || 24)));
    const proc = spawnPty(req.file, req.args, {
      name: "xterm-256color",
      cols,
      rows,
      cwd: req.cwd,
      env: req.env,
    });
    const session: LiveSession = {
      terminalId: req.terminalId,
      instanceId: crypto.randomUUID(),
      meta: cleanMeta(req.meta),
      proc,
      replay: new PtyReplay(),
      cols,
      rows,
      cwd: req.cwd,
      startedAt: Date.now(),
      exited: false,
      stopping: null,
    };
    proc.onData((data) => {
      session.replay.push(data);
      publishData(session, data);
    });
    proc.onExit(({ exitCode }) => {
      if (session.exited) return;
      session.exited = true;
      const exitedAt = Date.now();
      // One that ended by itself is a result to keep. One that was told to
      // stop, or replaced, has nobody waiting for it.
      if (sessions.get(session.terminalId) === session) {
        sessions.delete(session.terminalId);
        exited.set(session.terminalId, {
          terminalId: session.terminalId,
          instanceId: session.instanceId,
          meta: session.meta,
          pid: proc.pid,
          cols: session.cols,
          rows: session.rows,
          cwd: session.cwd,
          startedAt: session.startedAt,
          exitCode,
          exitedAt,
          replay: session.replay.text(),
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

  const handleRequest = (socket: net.Socket, client: ClientState, req: DaemonRequest): void => {
    const ok = (result?: unknown) => send(socket, { id: req.id, ok: true, ...(result === undefined ? {} : { result }) });
    const fail = (error: string) => send(socket, { id: req.id, ok: false, error });

    if (req.op === "auth") {
      if (typeof req.token === "string" && timingSafeEqualString(req.token, token)) {
        client.authed = true;
        resetIdleTimer();
        ok({ protocolVersion: WORKER_DAEMON_PROTOCOL_VERSION, pid: process.pid });
      } else {
        fail("Invalid daemon auth token");
        socket.end();
      }
      return;
    }

    if (!client.authed) {
      fail("Authentication required");
      socket.end();
      return;
    }

    /** The tile's worker, unless the caller means one that has been replaced. */
    const liveFor = (terminalId: string, instanceId?: string): LiveSession | undefined => {
      const live = sessions.get(terminalId);
      return live && (instanceId === undefined || live.instanceId === instanceId) ? live : undefined;
    };

    switch (req.op) {
      case "ping":
        return ok({ pid: process.pid, liveSessions: sessions.size });
      case "list":
        return ok({ sessions: listSessions() });
      case "spawn": {
        if (!req.terminalId || typeof req.terminalId !== "string") return fail("terminalId is required");
        if (closing) return fail("The worker daemon is shutting down");
        const live = sessions.get(req.terminalId);
        if (live && req.replace !== true) {
          client.watching.add(live.instanceId);
          return ok({
            terminalId: live.terminalId,
            instanceId: live.instanceId,
            ...live.meta,
            pid: live.proc.pid,
            cols: live.cols,
            rows: live.rows,
            existing: true,
            replay: live.replay.text(),
          } satisfies DaemonSpawnResult);
        }
        try {
          const session = spawnSession(req);
          if (live) void stopSession(live);
          exited.delete(req.terminalId);
          sessions.set(req.terminalId, session);
          client.watching.add(session.instanceId);
          resetIdleTimer();
          return ok({
            terminalId: session.terminalId,
            instanceId: session.instanceId,
            pid: session.proc.pid,
            cols: session.cols,
            rows: session.rows,
          } satisfies DaemonSpawnResult);
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      }
      case "attach": {
        const live = sessions.get(req.terminalId);
        if (live) {
          client.watching.add(live.instanceId);
          client.behind.delete(live.instanceId);
          return ok({ ...infoOf(live), replay: live.replay.text() });
        }
        const ex = exited.get(req.terminalId);
        if (ex) return ok({ ...exitedInfoOf(ex), replay: ex.replay });
        return fail("Session not found");
      }
      case "write": {
        const live = liveFor(req.terminalId, req.instanceId);
        if (!live) return fail("Session not running");
        live.proc.write(req.data);
        return ok();
      }
      case "resize": {
        const live = liveFor(req.terminalId, req.instanceId);
        if (!live) return fail("Session not running");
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
      case "kill": {
        const live = liveFor(req.terminalId, req.instanceId);
        const record = exited.get(req.terminalId);
        if (record && (req.instanceId === undefined || record.instanceId === req.instanceId)) exited.delete(req.terminalId);
        ok({ killed: live !== undefined });
        if (live) void stopSession(live);
        else resetIdleTimer();
        return;
      }
      case "clear_exited": {
        const record = exited.get(req.terminalId);
        if (record && (req.instanceId === undefined || record.instanceId === req.instanceId)) exited.delete(req.terminalId);
        resetIdleTimer();
        return ok();
      }
      case "shutdown":
        ok();
        void close();
        return;
    }
  };

  const server = net.createServer((socket) => {
    const client: ClientState = { authed: false, watching: new Set(), behind: new Set() };
    clients.set(socket, client);
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.length > MAX_LINE_BYTES) {
        socket.destroy();
        return;
      }
      let idx = buffer.indexOf("\n");
      while (idx >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line) {
          try {
            const req = JSON.parse(line) as DaemonRequest;
            if (req && typeof req === "object" && typeof req.id === "number" && typeof req.op === "string") {
              handleRequest(socket, client, req);
            }
          } catch {
            // Ignore malformed line.
          }
        }
        idx = buffer.indexOf("\n");
      }
    });
    socket.on("drain", () => {
      for (const instanceId of [...client.behind]) {
        const session = sessionByInstance(instanceId);
        if (session) catchUp(socket, client, session);
        else client.behind.delete(instanceId);
      }
    });
    const cleanup = () => {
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
    if (process.platform !== "win32" && fs.existsSync(socketPath)) {
      if (await socketAnswers(socketPath)) throw new WorkerDaemonAlreadyRunningError(socketPath);
      fs.unlinkSync(socketPath);
    }
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      // Owner-only from the moment it exists: the mode is set by the umask, as
      // a chmod afterwards would leave the socket open to others until then.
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

  const meta: DaemonMetaFile = {
    pid: process.pid,
    socketPath,
    token,
    startedAt: Date.now(),
    protocolVersion: WORKER_DAEMON_PROTOCOL_VERSION,
  };
  const tmpMeta = `${metaPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpMeta, JSON.stringify(meta), { mode: 0o600 });
  fs.renameSync(tmpMeta, metaPath);
  releaseLock();

  const close = (): Promise<void> => {
    closing ??= (async () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      // Workers first, so each one's exit still reaches whoever watches it and
      // none is left running with nothing to list it.
      await Promise.all([...sessions.values(), ...stopping.values()].map(stopSession));
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      for (const socket of [...clients.keys()]) {
        try { socket.end(); socket.destroySoon(); } catch {}
      }
      clients.clear();
      await closed;
      try {
        const current = JSON.parse(fs.readFileSync(metaPath, "utf8")) as Partial<DaemonMetaFile>;
        // Only its own: another daemon may have started since.
        if (current.token === token) fs.unlinkSync(metaPath);
      } catch {}
      options.onShutdown?.();
    })();
    return closing;
  };

  resetIdleTimer();
  return { socketPath, metaPath, token, close };
}

// Standalone daemon entrypoint when launched via `ELECTRON_RUN_AS_NODE=1`. It
// makes its own token and hands it over in the owner-only meta file: arguments
// can be read by every user on the Mac, with `ps`.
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
