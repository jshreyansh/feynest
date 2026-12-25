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
import { spawn as spawnChild } from "node:child_process";
import type * as pty from "node-pty";
import {
  ALREADY_RUNNING_EXIT_CODE,
  isDaemonEvent,
  WORKER_DAEMON_PROTOCOL_VERSION,
  type DaemonEvent,
  type DaemonMetaFile,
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

/**
 * Strips Electron/Node injection env vars before launching the native helper so
 * no parent-process `ELECTRON_RUN_AS_NODE` or `NODE_OPTIONS` leaks into it.
 */
function sanitizedHelperEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  delete env.DYLD_INSERT_LIBRARIES;
  return env;
}

const RPC_TIMEOUT_MS = 10_000;
const STOP_TIMEOUT_MS = 5_000;
/**
 * How long a daemon that's still starting is waited for; one that ends or can't
 * start is noticed at once. macOS checks a newly installed helper before its
 * first run, which can take several seconds. Giving up meanwhile would open the
 * worker as an ordinary terminal, which ends with the app.
 */
const SPAWN_READY_TIMEOUT_MS = 30_000;
/** Exit code given for a worker lost with its daemon: nobody saw how it ended. */
export const LOST_WORKER_EXIT_CODE = -1;
/** Clears the screen and scrollback before a worker's recent output is written again. */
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
      await connection.request({ op: "auth", token: meta.token });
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
        continue; // Not a frame.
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

/** Where a handle's events go in; what the app listens to comes out of the handle. */
interface HandleFeed {
  terminalId: string;
  data(chunk: string): void;
  exit(exitCode: number): void;
}

export class WorkerDaemonClient {
  private connection: DaemonConnection | null = null;
  /** The one attempt to reach a running daemon, shared by everyone who asks meanwhile. */
  private probing: Promise<boolean> | null = null;
  /** The one attempt to reach or start a daemon. */
  private connecting: Promise<void> | null = null;
  /** Goes up on {@link disconnect}, so an attempt under way then doesn't leave a socket behind. */
  private epoch = 0;
  /** The app's workers, by the process they stand for. */
  private readonly feeds = new Map<string, HandleFeed>();

  constructor(private readonly options: WorkerDaemonClientOptions) {}

  isConnected(): boolean {
    return this.connection !== null && this.connection.alive;
  }

  /** Connects to an already-running daemon if one exists; does NOT spawn a new one. */
  async connectIfRunning(): Promise<boolean> {
    if (this.isConnected()) return true;
    this.probing ??= this.tryConnect().finally(() => {
      this.probing = null;
    });
    return this.probing;
  }

  private async tryConnect(): Promise<boolean> {
    const meta = this.runningMeta();
    if (!meta || meta.protocolVersion !== WORKER_DAEMON_PROTOCOL_VERSION) return false;
    const epoch = this.epoch;
    try {
      const connection = await DaemonConnection.open(meta);
      if (epoch !== this.epoch) {
        connection.close();
        return false;
      }
      connection.onEvent = (event) => this.dispatchEvent(event);
      connection.onClose = () => this.onConnectionLost(connection);
      this.connection = connection;
      return true;
    } catch (error) {
      this.options.log?.(`[worker-daemon] existing daemon unreachable: ${messageOf(error)}`);
      return false;
    }
  }

  /** Connects to a running daemon or spawns a detached one on demand. */
  async ensureConnected(): Promise<void> {
    if (this.isConnected()) return;
    this.connecting ??= this.connectOrStart().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async connectOrStart(): Promise<void> {
    if (await this.connectIfRunning()) return;
    await this.retireIncompatible();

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

    fs.mkdirSync(path.dirname(this.options.socketPath), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.dirname(this.options.metaPath), { recursive: true, mode: 0o700 });

    const child = useNativeHelper
      ? spawnChild(
          helper!,
          [
            "--feynest-worker-daemon",
            "--socket",
            this.options.socketPath,
            "--meta",
            this.options.metaPath,
            ...(this.options.helperArgs ?? []),
          ],
          { detached: true, stdio: "ignore", env: sanitizedHelperEnv() },
        )
      : spawnChild(
          this.options.execPath ?? process.execPath,
          [script!, "--feynest-worker-daemon", "--socket", this.options.socketPath, "--meta", this.options.metaPath],
          { detached: true, stdio: "ignore", env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } },
        );
    let ended: string | null = null;
    child.once("error", (error) => { ended = error.message; });
    child.once("exit", (code) => {
      // Another app's daemon won the start: that's the one to connect to.
      if (code !== ALREADY_RUNNING_EXIT_CODE) ended = `it exited with ${code}`;
    });
    child.unref();

    const deadline = Date.now() + SPAWN_READY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (await this.connectIfRunning()) return;
      if (ended !== null) throw new Error(`Worker daemon did not start: ${ended}`);
      await new Promise((r) => setTimeout(r, 60));
    }
    throw new Error("Timed out waiting for worker daemon to start");
  }

  /** The meta file of a daemon that still runs, whatever its version. */
  private runningMeta(): DaemonMetaFile | null {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.options.metaPath, "utf8")) as Partial<DaemonMetaFile>;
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

  /** `auth`, `list` and `shutdown` are the same in every version, so any daemon can be asked. */
  private async withIncompatible<T>(
    run: (connection: DaemonConnection, meta: DaemonMetaFile, sessions: DaemonSessionInfo[]) => Promise<T>,
  ): Promise<T | null> {
    const meta = this.runningMeta();
    if (!meta || meta.protocolVersion === WORKER_DAEMON_PROTOCOL_VERSION) return null;
    let connection: DaemonConnection;
    try {
      connection = await DaemonConnection.open(meta);
    } catch {
      return null; // Its process id now belongs to something else.
    }
    try {
      const { sessions } = await connection.request<{ sessions: DaemonSessionInfo[] }>({ op: "list" });
      return await run(connection, meta, sessions);
    } finally {
      connection.close();
    }
  }

  /** The daemon of another version that still runs, if there is one. */
  incompatibleDaemon(): Promise<IncompatibleDaemon | null> {
    return this.withIncompatible(async (_connection, meta, sessions) => ({
      pid: meta.pid,
      protocolVersion: meta.protocolVersion,
      liveCount: sessions.filter((s) => s.alive).length,
    }));
  }

  /**
   * Makes way for this version's daemon. One of another version with live
   * workers is left alone, and this throws: starting over it would leave them
   * running with nothing that lists or stops them.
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

  private dispatchEvent(event: DaemonEvent): void {
    const feed = this.feeds.get(event.instanceId);
    if (!feed) return;
    if (event.event === "data") {
      feed.data(event.data);
    } else {
      this.feeds.delete(event.instanceId);
      feed.exit(event.exitCode);
    }
  }

  private onConnectionLost(connection: DaemonConnection): void {
    if (this.connection !== connection) return;
    this.connection = null;
    void this.recover();
  }

  /**
   * After the socket closed by itself. If the daemon still runs, the workers
   * are picked up where they are; if it's gone they went with it, and each one's
   * exit is reported, so no terminal looks alive with nothing behind it.
   */
  private async recover(): Promise<void> {
    if (this.feeds.size === 0) return;
    const reachable = await this.connectIfRunning();
    await Promise.all([...this.feeds].map(async ([instanceId, feed]) => {
      const end = (exitCode: number) => {
        if (this.feeds.delete(instanceId)) feed.exit(exitCode);
      };
      const connection = this.connection;
      if (!reachable || !connection) return end(LOST_WORKER_EXIT_CODE);
      try {
        await connection.request<DaemonAttachResult>({ op: "attach", terminalId: feed.terminalId }, (info) => {
          if (info.instanceId !== instanceId) end(LOST_WORKER_EXIT_CODE);
          else if (!info.alive) end(info.exitCode ?? LOST_WORKER_EXIT_CODE);
          else feed.data(SCREEN_RESET + info.replay);
        });
      } catch {
        // Lost again: the new connection's own close reports what's left.
        if (this.connection === connection) end(LOST_WORKER_EXIT_CODE);
      }
    }));
  }

  private request<T = unknown>(payload: DaemonRequestPayload, onResult?: (result: T) => void): Promise<T> {
    return this.connection
      ? this.connection.request(payload, onResult)
      : Promise.reject(new Error("Not connected to worker daemon"));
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

  /**
   * Starts a worker. If the tile already has a live one, that one is returned,
   * with `existing` set, unless `replace` asks for it to be stopped first.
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
    let handle: DaemonPtyHandle | null = null;
    try {
      await this.request<DaemonSpawnResult>({ op: "spawn", ...opts }, (res) => {
        handle = this.createHandle(res, res.existing
          ? { replay: res.replay ?? "", provider: res.provider, toolPack: res.toolPack }
          : undefined);
      });
    } catch (error) {
      // It may still start after the caller has given up and started another.
      if (error instanceof DaemonTimeoutError) void this.killSession(opts.terminalId);
      throw error;
    }
    return handle!;
  }

  async attachSession(terminalId: string): Promise<{ info: DaemonAttachResult; handle: DaemonPtyHandle | null }> {
    await this.ensureConnected();
    let handle: DaemonPtyHandle | null = null;
    const info = await this.request<DaemonAttachResult>({ op: "attach", terminalId }, (res) => {
      if (res.alive) handle = this.createHandle(res);
    });
    return { info, handle };
  }

  /** Drops an exit record. Call it once what the record says has been saved. */
  async clearExited(terminalId: string, instanceId?: string): Promise<void> {
    if (!this.isConnected()) return;
    await this.request({ op: "clear_exited", terminalId, instanceId }).catch(() => {});
  }

  async killSession(terminalId: string, instanceId?: string): Promise<void> {
    if (!this.isConnected()) return;
    await this.request({ op: "kill", terminalId, instanceId }).catch(() => {});
  }

  /** Disconnects from the daemon WITHOUT killing any running worker processes. */
  disconnect(): void {
    this.epoch += 1;
    this.feeds.clear();
    const connection = this.connection;
    this.connection = null;
    connection?.close();
  }

  /** Explicitly stops the daemon and all its hosted worker sessions, one of another version included. */
  async shutdown(): Promise<void> {
    if (await this.connectIfRunning()) {
      // It answers, stops every worker (their exits arrive meanwhile), then closes the socket.
      const connection = this.connection;
      await this.request({ op: "shutdown" }).catch(() => {});
      const deadline = Date.now() + STOP_TIMEOUT_MS;
      while (connection?.alive && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
      if (this.connection === connection) this.disconnect();
      return;
    }
    await this.withIncompatible((connection) => connection.request({ op: "shutdown" }).catch(() => {}));
  }

  private createHandle(
    session: { terminalId: string; instanceId: string; pid: number; cols: number; rows: number },
    existing?: DaemonPtyHandle["existing"],
  ): DaemonPtyHandle {
    const { terminalId, instanceId, pid } = session;
    let { cols, rows } = session;
    const localData = new Set<(data: string) => void>();
    const localExit = new Set<(e: { exitCode: number; signal?: number }) => void>();
    // What arrives before anyone listens is kept, then delivered in order.
    let early: string[] | null = [];
    let ended: number | null = null;
    let exitDelivered = false;

    const deliverExit = () => {
      if (ended === null || exitDelivered || early !== null || localExit.size === 0) return;
      exitDelivered = true;
      for (const cb of [...localExit]) cb({ exitCode: ended });
    };
    let flushing = false;
    const flushSoon = () => {
      if (early === null || flushing) return;
      flushing = true;
      // After the caller has finished setting up its own listeners.
      setImmediate(() => {
        const held = early ?? [];
        early = null;
        for (const chunk of held) for (const cb of [...localData]) cb(chunk);
        deliverExit();
      });
    };

    this.feeds.set(instanceId, {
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
        void this.request({ op: "write", terminalId, instanceId, data }).catch(() => {});
      },
      resize: (nextCols: number, nextRows: number) => {
        cols = nextCols;
        rows = nextRows;
        void this.request({ op: "resize", terminalId, instanceId, cols: nextCols, rows: nextRows }).catch(() => {});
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
}

export function isDaemonPtyHandle(proc: pty.IPty | undefined): proc is DaemonPtyHandle {
  return Boolean(proc && (proc as Partial<DaemonPtyHandle>).daemonized === true);
}
