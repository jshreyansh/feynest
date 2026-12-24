/**
 * Feynest Local Worker Daemon Server (Phase 3).
 *
 * Detached supervisor process that owns worker `node-pty` sessions over an
 * authenticated owner-only Unix domain socket (chmod 0600). Survives Feynest
 * Desktop quits, crashes, and updates; buffers scrollback for seamless UI
 * reattachment; records completed exits that happened while Feynest was closed;
 * and auto-exits after an idle period once zero sessions and clients remain.
 */

import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import * as pty from "node-pty";
import { PtyReplay } from "../pty-replay";
import {
  WORKER_DAEMON_PROTOCOL_VERSION,
  type DaemonEvent,
  type DaemonMetaFile,
  type DaemonRequest,
  type DaemonResponse,
  type DaemonSessionInfo,
} from "./protocol";

const DEFAULT_IDLE_SHUTDOWN_MS = 10 * 60_000;
const MAX_EXITED_RECORDS = 200;
const MAX_LINE_BYTES = 4 * 1024 * 1024;

interface LiveSession {
  terminalId: string;
  proc: pty.IPty;
  replay: PtyReplay;
  cols: number;
  rows: number;
  cwd: string;
  startedAt: number;
}

interface ExitedSession {
  terminalId: string;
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

function writeFrame(socket: net.Socket, frame: DaemonResponse | DaemonEvent): void {
  if (socket.destroyed || !socket.writable) return;
  try {
    socket.write(`${JSON.stringify(frame)}\n`);
  } catch {
    // Client gone.
  }
}

export async function startWorkerDaemonServer(
  options: WorkerDaemonServerOptions,
): Promise<WorkerDaemonServerHandle> {
  const socketPath = path.resolve(options.socketPath);
  const metaPath = path.resolve(options.metaPath);
  const token = options.token ?? crypto.randomBytes(32).toString("hex");
  const idleShutdownMs = options.idleShutdownMs ?? DEFAULT_IDLE_SHUTDOWN_MS;
  const spawnPty = options.spawnPty ?? pty.spawn;

  fs.mkdirSync(path.dirname(socketPath), { recursive: true });
  fs.mkdirSync(path.dirname(metaPath), { recursive: true });
  try {
    if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
  } catch {
    // Ignore stale socket cleanup failure.
  }

  const sessions = new Map<string, LiveSession>();
  const exited = new Map<string, ExitedSession>();
  const clients = new Set<net.Socket>();
  const authedClients = new Set<net.Socket>();
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let shuttingDown = false;

  const broadcast = (ev: DaemonEvent) => {
    for (const sock of authedClients) {
      writeFrame(sock, ev);
    }
  };

  const resetIdleTimer = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (shuttingDown || idleShutdownMs <= 0) return;
    if (sessions.size === 0 && authedClients.size === 0) {
      idleTimer = setTimeout(() => {
        if (sessions.size === 0 && authedClients.size === 0) {
          void close();
        }
      }, idleShutdownMs);
      idleTimer.unref?.();
    }
  };

  const killSession = (terminalId: string): boolean => {
    const live = sessions.get(terminalId);
    if (!live) return false;
    sessions.delete(terminalId);
    const pid = live.proc.pid;
    try {
      if (pid > 1 && process.platform !== "win32") {
        process.kill(-pid, "SIGHUP");
      } else {
        live.proc.kill();
      }
    } catch {
      try { live.proc.kill(); } catch {}
    }
    resetIdleTimer();
    return true;
  };

  const listSessions = (): DaemonSessionInfo[] => {
    const out: DaemonSessionInfo[] = [];
    for (const s of sessions.values()) {
      out.push({
        terminalId: s.terminalId,
        pid: s.proc.pid,
        cols: s.cols,
        rows: s.rows,
        cwd: s.cwd,
        startedAt: s.startedAt,
        alive: true,
        exitCode: null,
        exitedAt: null,
      });
    }
    for (const ex of exited.values()) {
      if (sessions.has(ex.terminalId)) continue;
      out.push({
        terminalId: ex.terminalId,
        pid: ex.pid,
        cols: ex.cols,
        rows: ex.rows,
        cwd: ex.cwd,
        startedAt: ex.startedAt,
        alive: false,
        exitCode: ex.exitCode,
        exitedAt: ex.exitedAt,
      });
    }
    return out;
  };

  const handleRequest = (socket: net.Socket, req: DaemonRequest): void => {
    if (req.op === "auth") {
      if (typeof req.token === "string" && timingSafeEqualString(req.token, token)) {
        authedClients.add(socket);
        resetIdleTimer();
        writeFrame(socket, { id: req.id, ok: true, result: { protocolVersion: WORKER_DAEMON_PROTOCOL_VERSION, pid: process.pid } });
      } else {
        writeFrame(socket, { id: req.id, ok: false, error: "Invalid daemon auth token" });
        socket.end();
      }
      return;
    }

    if (!authedClients.has(socket)) {
      writeFrame(socket, { id: req.id, ok: false, error: "Authentication required" });
      socket.end();
      return;
    }

    switch (req.op) {
      case "ping": {
        writeFrame(socket, { id: req.id, ok: true, result: { pid: process.pid, liveSessions: sessions.size } });
        return;
      }
      case "list": {
        writeFrame(socket, { id: req.id, ok: true, result: { sessions: listSessions() } });
        return;
      }
      case "spawn": {
        if (!req.terminalId || typeof req.terminalId !== "string") {
          writeFrame(socket, { id: req.id, ok: false, error: "terminalId is required" });
          return;
        }
        if (sessions.has(req.terminalId)) {
          killSession(req.terminalId);
        }
        exited.delete(req.terminalId);
        try {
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
            proc,
            replay: new PtyReplay(),
            cols,
            rows,
            cwd: req.cwd,
            startedAt: Date.now(),
          };
          sessions.set(req.terminalId, session);
          proc.onData((data) => {
            session.replay.push(data);
            broadcast({ event: "data", terminalId: session.terminalId, data });
          });
          proc.onExit(({ exitCode }) => {
            const exitedAt = Date.now();
            if (sessions.get(session.terminalId) === session) {
              sessions.delete(session.terminalId);
              exited.set(session.terminalId, {
                terminalId: session.terminalId,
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
            broadcast({ event: "exit", terminalId: session.terminalId, exitCode, exitedAt });
            resetIdleTimer();
          });
          resetIdleTimer();
          writeFrame(socket, {
            id: req.id,
            ok: true,
            result: { terminalId: session.terminalId, pid: proc.pid, cols, rows },
          });
        } catch (error) {
          writeFrame(socket, {
            id: req.id,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return;
      }
      case "attach": {
        const live = sessions.get(req.terminalId);
        if (live) {
          writeFrame(socket, {
            id: req.id,
            ok: true,
            result: {
              terminalId: live.terminalId,
              pid: live.proc.pid,
              cols: live.cols,
              rows: live.rows,
              cwd: live.cwd,
              startedAt: live.startedAt,
              alive: true,
              exitCode: null,
              exitedAt: null,
              replay: live.replay.text(),
            },
          });
          return;
        }
        const ex = exited.get(req.terminalId);
        if (ex) {
          writeFrame(socket, {
            id: req.id,
            ok: true,
            result: {
              terminalId: ex.terminalId,
              pid: ex.pid,
              cols: ex.cols,
              rows: ex.rows,
              cwd: ex.cwd,
              startedAt: ex.startedAt,
              alive: false,
              exitCode: ex.exitCode,
              exitedAt: ex.exitedAt,
              replay: ex.replay,
            },
          });
          return;
        }
        writeFrame(socket, { id: req.id, ok: false, error: "Session not found" });
        return;
      }
      case "write": {
        const live = sessions.get(req.terminalId);
        if (!live) {
          writeFrame(socket, { id: req.id, ok: false, error: "Session not running" });
          return;
        }
        live.proc.write(req.data);
        writeFrame(socket, { id: req.id, ok: true });
        return;
      }
      case "resize": {
        const live = sessions.get(req.terminalId);
        if (!live) {
          writeFrame(socket, { id: req.id, ok: false, error: "Session not running" });
          return;
        }
        try {
          const cols = Math.max(20, Math.min(500, Math.floor(req.cols)));
          const rows = Math.max(5, Math.min(200, Math.floor(req.rows)));
          live.proc.resize(cols, rows);
          live.cols = cols;
          live.rows = rows;
          writeFrame(socket, { id: req.id, ok: true });
        } catch (error) {
          writeFrame(socket, { id: req.id, ok: false, error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      case "kill": {
        const killed = killSession(req.terminalId);
        exited.delete(req.terminalId);
        writeFrame(socket, { id: req.id, ok: true, result: { killed } });
        return;
      }
      case "clear_exited": {
        exited.delete(req.terminalId);
        writeFrame(socket, { id: req.id, ok: true });
        return;
      }
      case "shutdown": {
        writeFrame(socket, { id: req.id, ok: true });
        void close();
        return;
      }
    }
  };

  const server = net.createServer((socket) => {
    clients.add(socket);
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
              handleRequest(socket, req);
            }
          } catch {
            // Ignore malformed line.
          }
        }
        idx = buffer.indexOf("\n");
      }
    });
    const cleanup = () => {
      clients.delete(socket);
      authedClients.delete(socket);
      resetIdleTimer();
    };
    socket.on("close", cleanup);
    socket.on("error", cleanup);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.off("error", reject);
      resolve();
    });
  });

  if (process.platform !== "win32") {
    try {
      fs.chmodSync(socketPath, 0o600);
    } catch {
      // Best-effort owner-only permissions.
    }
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

  const close = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    for (const tid of [...sessions.keys()]) {
      killSession(tid);
    }
    for (const sock of [...clients]) {
      try { sock.destroy(); } catch {}
    }
    clients.clear();
    authedClients.clear();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    try { if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath); } catch {}
    try {
      const current = JSON.parse(fs.readFileSync(metaPath, "utf8")) as Partial<DaemonMetaFile>;
      if (current.pid === process.pid) fs.unlinkSync(metaPath);
    } catch {}
    options.onShutdown?.();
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
  const token = argAfter("--token");
  if (!socketPath || !metaPath) {
    process.exit(2);
  }
  void startWorkerDaemonServer({
    socketPath,
    metaPath,
    token,
    onShutdown: () => process.exit(0),
  }).then((handle) => {
    const shutdown = () => {
      void handle.close().finally(() => process.exit(0));
    };
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
  }).catch(() => {
    process.exit(1);
  });
}
