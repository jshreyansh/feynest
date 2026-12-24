/**
 * Feynest Local Worker Daemon Client (Phase 3).
 *
 * Connects Electron main to the detached local Worker Daemon over its owner-only
 * Unix domain socket, lazily spawning the daemon if none is running, and wraps
 * each daemonized worker in a `pty.IPty`-compatible handle that can detach
 * cleanly on app quit WITHOUT killing running workers.
 */

import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn as spawnChild } from "node:child_process";
import type * as pty from "node-pty";
import {
  isDaemonEvent,
  WORKER_DAEMON_PROTOCOL_VERSION,
  type DaemonEvent,
  type DaemonMetaFile,
  type DaemonRequest,
  type DaemonRequestPayload,
  type DaemonResponse,
  type DaemonServerFrame,
  type DaemonSessionInfo,
} from "./protocol";

export interface DaemonPtyHandle extends pty.IPty {
  readonly daemonized: true;
  readonly terminalId: string;
  /** Disconnects local listeners without killing the remote daemon worker process. */
  detach(): void;
}

export interface DaemonAttachResult {
  terminalId: string;
  pid: number;
  cols: number;
  rows: number;
  cwd: string;
  startedAt: number;
  alive: boolean;
  exitCode: number | null;
  exitedAt: number | null;
  replay: string;
}

export interface WorkerDaemonClientOptions {
  socketPath: string;
  metaPath: string;
  /** Absolute path to the bundled `dist-electron/worker-daemon.cjs` script. */
  daemonScriptPath?: string;
  /** Executable to spawn the daemon with (defaults to `process.execPath` with `ELECTRON_RUN_AS_NODE=1`). */
  execPath?: string;
  log?: (line: string) => void;
}

const RPC_TIMEOUT_MS = 10_000;
const SPAWN_READY_TIMEOUT_MS = 5_000;

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export class WorkerDaemonClient {
  private socket: net.Socket | null = null;
  private connecting: Promise<void> | null = null;
  private nextReqId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (val: unknown) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private readonly dataListeners = new Map<string, Set<(data: string) => void>>();
  private readonly exitListeners = new Map<string, Set<(exitCode: number) => void>>();
  private buffer = "";

  constructor(private readonly options: WorkerDaemonClientOptions) {}

  isConnected(): boolean {
    return this.socket !== null && !this.socket.destroyed;
  }

  /** Connects to an already-running daemon if one exists; does NOT spawn a new one. */
  async connectIfRunning(): Promise<boolean> {
    if (this.isConnected()) return true;
    const meta = this.readMeta();
    if (!meta || !isPidAlive(meta.pid) || !fs.existsSync(meta.socketPath)) {
      return false;
    }
    try {
      await this.connectWithMeta(meta);
      return true;
    } catch (error) {
      this.options.log?.(`[worker-daemon] existing daemon unreachable: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /** Connects to a running daemon or spawns a detached one on demand. */
  async ensureConnected(): Promise<void> {
    if (this.isConnected()) return;
    if (this.connecting) return this.connecting;

    this.connecting = (async () => {
      if (await this.connectIfRunning()) return;
      if (!this.options.daemonScriptPath || !fs.existsSync(this.options.daemonScriptPath)) {
        throw new Error("Worker daemon script is unavailable");
      }
      const token = crypto.randomBytes(32).toString("hex");
      fs.mkdirSync(path.dirname(this.options.socketPath), { recursive: true });
      fs.mkdirSync(path.dirname(this.options.metaPath), { recursive: true });
      const child = spawnChild(
        this.options.execPath ?? process.execPath,
        [
          this.options.daemonScriptPath,
          "--feynest-worker-daemon",
          "--socket",
          this.options.socketPath,
          "--meta",
          this.options.metaPath,
          "--token",
          token,
        ],
        {
          detached: true,
          stdio: "ignore",
          env: {
            ...process.env,
            ELECTRON_RUN_AS_NODE: "1",
          },
        },
      );
      child.unref();

      const deadline = Date.now() + SPAWN_READY_TIMEOUT_MS;
      while (Date.now() < deadline) {
        const meta = this.readMeta();
        if (meta && meta.token === token && fs.existsSync(meta.socketPath)) {
          try {
            await this.connectWithMeta(meta);
            return;
          } catch {
            // Socket still binding.
          }
        }
        await new Promise((r) => setTimeout(r, 60));
      }
      throw new Error("Timed out waiting for worker daemon to start");
    })().finally(() => {
      this.connecting = null;
    });

    return this.connecting;
  }

  private readMeta(): DaemonMetaFile | null {
    try {
      if (!fs.existsSync(this.options.metaPath)) return null;
      const parsed = JSON.parse(fs.readFileSync(this.options.metaPath, "utf8")) as Partial<DaemonMetaFile>;
      if (
        typeof parsed.pid !== "number" ||
        typeof parsed.socketPath !== "string" ||
        typeof parsed.token !== "string" ||
        parsed.protocolVersion !== WORKER_DAEMON_PROTOCOL_VERSION
      ) {
        return null;
      }
      return parsed as DaemonMetaFile;
    } catch {
      return null;
    }
  }

  private async connectWithMeta(meta: DaemonMetaFile): Promise<void> {
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const sock = net.createConnection(meta.socketPath);
      const onError = (err: Error) => {
        sock.destroy();
        reject(err);
      };
      sock.once("error", onError);
      sock.once("connect", () => {
        sock.off("error", onError);
        resolve(sock);
      });
    });

    this.socket = socket;
    this.buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => this.onChunk(chunk));
    socket.on("close", () => this.onDisconnect(socket));
    socket.on("error", () => this.onDisconnect(socket));

    try {
      await this.request({ op: "auth", token: meta.token });
    } catch (err) {
      this.disconnect();
      throw err;
    }
  }

  private onChunk(chunk: string): void {
    this.buffer += chunk;
    let idx = this.buffer.indexOf("\n");
    while (idx >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (line) {
        try {
          const frame = JSON.parse(line) as DaemonServerFrame;
          if (isDaemonEvent(frame)) {
            this.dispatchEvent(frame);
          } else {
            this.dispatchResponse(frame);
          }
        } catch {
          // Ignore malformed frame.
        }
      }
      idx = this.buffer.indexOf("\n");
    }
  }

  private dispatchResponse(res: DaemonResponse): void {
    const entry = this.pending.get(res.id);
    if (!entry) return;
    this.pending.delete(res.id);
    clearTimeout(entry.timer);
    if (res.ok) entry.resolve(res.result);
    else entry.reject(new Error(res.error));
  }

  private dispatchEvent(ev: DaemonEvent): void {
    if (ev.event === "data") {
      for (const listener of this.dataListeners.get(ev.terminalId) ?? []) {
        listener(ev.data);
      }
      return;
    }
    if (ev.event === "exit") {
      const listeners = [...(this.exitListeners.get(ev.terminalId) ?? [])];
      this.dataListeners.delete(ev.terminalId);
      this.exitListeners.delete(ev.terminalId);
      for (const listener of listeners) {
        listener(ev.exitCode);
      }
    }
  }

  private onDisconnect(sock: net.Socket): void {
    if (this.socket !== sock) return;
    this.socket = null;
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error("Disconnected from worker daemon"));
      this.pending.delete(id);
    }
  }

  private request<T = unknown>(payload: DaemonRequestPayload): Promise<T> {
    const sock = this.socket;
    if (!sock || sock.destroyed) {
      return Promise.reject(new Error("Not connected to worker daemon"));
    }
    const id = this.nextReqId++;
    const req = { id, ...payload } as DaemonRequest;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Worker daemon request '${payload.op}' timed out`));
      }, RPC_TIMEOUT_MS);
      timer.unref?.();
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      try {
        sock.write(`${JSON.stringify(req)}\n`);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async ping(): Promise<{ pid: number; liveSessions: number }> {
    await this.ensureConnected();
    return this.request({ op: "ping" });
  }

  async listSessions(): Promise<DaemonSessionInfo[]> {
    const connected = await this.connectIfRunning();
    if (!connected) return [];
    const res = await this.request<{ sessions: DaemonSessionInfo[] }>({ op: "list" });
    return res?.sessions ?? [];
  }

  async spawnSession(opts: {
    terminalId: string;
    file: string;
    args: string[];
    cwd: string;
    env: Record<string, string>;
    cols: number;
    rows: number;
  }): Promise<DaemonPtyHandle> {
    await this.ensureConnected();
    const res = await this.request<{ terminalId: string; pid: number; cols: number; rows: number }>({
      op: "spawn",
      ...opts,
    });
    return this.createHandle(opts.terminalId, res.pid, res.cols, res.rows);
  }

  async attachSession(terminalId: string): Promise<{ info: DaemonAttachResult; handle: DaemonPtyHandle | null }> {
    await this.ensureConnected();
    const info = await this.request<DaemonAttachResult>({ op: "attach", terminalId });
    const handle = info.alive ? this.createHandle(info.terminalId, info.pid, info.cols, info.rows) : null;
    return { info, handle };
  }

  async clearExited(terminalId: string): Promise<void> {
    if (!this.isConnected()) return;
    await this.request({ op: "clear_exited", terminalId }).catch(() => {});
  }

  async killSession(terminalId: string): Promise<void> {
    if (!this.isConnected()) return;
    await this.request({ op: "kill", terminalId }).catch(() => {});
  }

  /** Disconnects from the daemon WITHOUT killing any running worker processes. */
  disconnect(): void {
    this.dataListeners.clear();
    this.exitListeners.clear();
    const sock = this.socket;
    this.socket = null;
    if (sock && !sock.destroyed) {
      try { sock.end(); sock.destroy(); } catch {}
    }
  }

  /** Explicitly stops the daemon and all its hosted worker sessions. */
  async shutdown(): Promise<void> {
    if (!this.isConnected()) {
      const ok = await this.connectIfRunning();
      if (!ok) return;
    }
    try {
      await this.request({ op: "shutdown" });
    } catch {
      // Daemon may close socket immediately on shutdown.
    }
    this.disconnect();
  }

  private createHandle(terminalId: string, pid: number, initialCols: number, initialRows: number): DaemonPtyHandle {
    let cols = initialCols;
    let rows = initialRows;
    const localData = new Set<(data: string) => void>();
    const localExit = new Set<(e: { exitCode: number; signal?: number }) => void>();

    const onDataForward = (data: string) => {
      for (const cb of localData) cb(data);
    };
    const onExitForward = (exitCode: number) => {
      for (const cb of localExit) cb({ exitCode });
    };

    const dataSet = this.dataListeners.get(terminalId) ?? new Set();
    dataSet.add(onDataForward);
    this.dataListeners.set(terminalId, dataSet);

    const exitSet = this.exitListeners.get(terminalId) ?? new Set();
    exitSet.add(onExitForward);
    this.exitListeners.set(terminalId, exitSet);

    const detach = () => {
      this.dataListeners.get(terminalId)?.delete(onDataForward);
      this.exitListeners.get(terminalId)?.delete(onExitForward);
      localData.clear();
      localExit.clear();
    };

    return {
      daemonized: true,
      terminalId,
      pid,
      get cols() { return cols; },
      get rows() { return rows; },
      process: "feynest-worker-daemon",
      handleFlowControl: false,
      write: (data: string) => {
        void this.request({ op: "write", terminalId, data }).catch(() => {});
      },
      resize: (nextCols: number, nextRows: number) => {
        cols = nextCols;
        rows = nextRows;
        void this.request({ op: "resize", terminalId, cols: nextCols, rows: nextRows }).catch(() => {});
      },
      clear: () => {},
      pause: () => {},
      resume: () => {},
      kill: () => {
        void this.killSession(terminalId);
      },
      onData: (listener: (data: string) => void) => {
        localData.add(listener);
        return { dispose: () => { localData.delete(listener); } };
      },
      onExit: (listener: (e: { exitCode: number; signal?: number }) => void) => {
        localExit.add(listener);
        return { dispose: () => { localExit.delete(listener); } };
      },
      detach,
    };
  }
}

export function isDaemonPtyHandle(proc: pty.IPty | undefined): proc is DaemonPtyHandle {
  return Boolean(proc && (proc as Partial<DaemonPtyHandle>).daemonized === true);
}
