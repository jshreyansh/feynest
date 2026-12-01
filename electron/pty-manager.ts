import * as pty from "node-pty";
import fs from "fs";
import { buildLaunchSpec, type PtyLaunchOptions } from "./pty-launch.ts";
import { DEFAULT_PTY_SIZE, validPtySize } from "../shared/pty-size";
import { PtyReplay } from "./pty-replay.ts";

export type PtyCreateOptions = PtyLaunchOptions & {
  /**
   * The tile's size, measured before the process starts. An agent that
   * draws its first screen at 80×24 and is resized while starting up can
   * leave its input box below the tile (SHR-95).
   */
  cols?: number;
  rows?: number;
};
type PtySpawnFn = typeof pty.spawn;
type BuildLaunchSpecFn = typeof buildLaunchSpec;

interface PtyManagerDeps {
  spawn: PtySpawnFn;
  buildLaunchSpec: BuildLaunchSpecFn;
}

const RETRYABLE_PTY_SPAWN_ERRORS = [
  /posix_spawnp failed/i,
  /forkpty\(3\) failed/i,
  /device not configured/i,
];
const MAX_PTY_CREATE_ATTEMPTS = 3;

function isRetryablePtySpawnError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return RETRYABLE_PTY_SPAWN_ERRORS.some((pattern) => pattern.test(message));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * How long a process that's gone gets to have its exit reported, before
 * quitting goes ahead anyway; node-pty's hand-off is normally a few ms.
 */
const EXIT_REPORT_GRACE_MS = 1000;

/** True if `promise` settles within `ms`. */
async function settles(promise: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([promise.then(() => true as const), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/** How long a redraw keeps the terminal one row shorter; see {@link PtyManager.redraw}. */
const REDRAW_NUDGE_MS = 150;

export class PtyManager {
  private instances = new Map<number, pty.IPty>();
  private outputBuffers = new Map<number, string[]>();
  private readonly MAX_OUTPUT_LINES = 1000;
  private nextId = 1;
  /**
   * The tile each terminal belongs to. A terminal outlives its window, and
   * a new window finds it again by this id rather than starting another
   * (T-22, `terminal:attach` in main.ts).
   */
  private owners = new Map<number, string>();
  private replays = new Map<number, PtyReplay>();
  /** The window load that last started or reattached each terminal. */
  private claims = new Map<number, number>();
  /** The size the window asked for, which a redraw returns to. */
  private sizes = new Map<number, { cols: number; rows: number }>();
  private creates = new Map<string, Promise<number>>();
  private readonly deps: PtyManagerDeps;

  constructor(deps: Partial<PtyManagerDeps> = {}) {
    this.deps = {
      spawn: pty.spawn,
      buildLaunchSpec,
      ...deps,
    };
  }

  create(options: PtyCreateOptions): Promise<number> {
    const owner = options.terminalId;
    if (!owner) return this.createProcess(options);
    // IPC requests can overlap while launch setup or an old process's exit
    // is awaited. Keep replacement atomic for each tile, across all callers.
    const replace = async () => {
      const previous = this.findByTerminal(owner);
      if (previous !== undefined) await this.destroy(previous);
      return this.createProcess(options);
    };
    const pending = (this.creates.get(owner) ?? Promise.resolve()).then(replace, replace);
    this.creates.set(owner, pending);
    const clear = () => { if (this.creates.get(owner) === pending) this.creates.delete(owner); };
    void pending.then(clear, clear);
    return pending;
  }

  private async createProcess(options: PtyCreateOptions): Promise<number> {
    if (!fs.existsSync(options.cwd)) {
      throw new Error(`Directory does not exist: ${options.cwd}`);
    }

    const launch = await this.deps.buildLaunchSpec(options);
    const size = validPtySize(options.cols, options.rows) ?? DEFAULT_PTY_SIZE;

    let ptyProcess: pty.IPty | null = null;
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= MAX_PTY_CREATE_ATTEMPTS; attempt += 1) {
      try {
        ptyProcess = this.deps.spawn(launch.file, launch.args, {
          name: "xterm-256color",
          cols: size.cols,
          rows: size.rows,
          cwd: launch.cwd,
          env: launch.env,
        });
        break;
      } catch (error) {
        lastError = error;
        if (
          attempt >= MAX_PTY_CREATE_ATTEMPTS ||
          !isRetryablePtySpawnError(error)
        ) {
          throw new Error(
            `Failed to spawn "${launch.file}" in "${launch.cwd}": ${String(error)}`,
          );
        }

        console.warn(
          `[PtyManager] transient PTY spawn failure on attempt ${attempt}/${MAX_PTY_CREATE_ATTEMPTS}: ${String(error)}`,
        );
        await sleep(attempt * 50);
      }
    }

    if (!ptyProcess) {
      throw new Error(
        `Failed to spawn "${launch.file}" in "${launch.cwd}": ${String(lastError)}`,
      );
    }

    const id = this.nextId++;
    this.instances.set(id, ptyProcess);
    this.sizes.set(id, size);
    this.replays.set(id, new PtyReplay());
    if (options.terminalId) this.owners.set(id, options.terminalId);
    return id;
  }

  /** The running terminal that belongs to this tile, if there is one. */
  findByTerminal(terminalId: string): number | undefined {
    for (const [id, owner] of this.owners) {
      if (owner === terminalId && this.instances.has(id)) return id;
    }
    return undefined;
  }

  /** Marks a terminal as shown by the window load `generation`. */
  claim(id: number, generation: number): void {
    if (this.instances.has(id)) this.claims.set(id, generation);
  }

  /**
   * Terminals no window load since `generation` has started or reattached:
   * their tiles are gone, so nobody sees them.
   */
  unclaimedSince(generation: number): number[] {
    return [...this.instances.keys()].filter((id) => (this.claims.get(id) ?? -1) < generation);
  }

  /** Every terminal still running. */
  runningIds(): number[] {
    return [...this.instances.keys()];
  }

  /** The tile a terminal belongs to. */
  ownerOf(id: number): string | undefined {
    return this.owners.get(id);
  }

  /** What a new window writes into its xterm before going live. */
  getReplay(id: number): string {
    return this.replays.get(id)?.text() ?? "";
  }

  getSize(id: number): { cols: number; rows: number } | undefined {
    return this.instances.has(id) ? this.sizes.get(id) : undefined;
  }

  /**
   * Makes the program draw its whole screen again, for a window that has
   * just reattached and only has its recent output. A signal alone isn't
   * enough: Node-based agents (Claude Code) only redraw when the size has
   * actually changed. So the terminal is one row shorter for a moment, then
   * back at the size the window asked for.
   */
  redraw(id: number): void {
    const inst = this.instances.get(id);
    const size = this.sizes.get(id);
    if (!inst || !size || size.rows < 3) return;
    try {
      inst.resize(size.cols, size.rows - 1);
    } catch {
      return;
    }
    const timer = setTimeout(() => {
      const now = this.sizes.get(id);
      if (!now || this.instances.get(id) !== inst) return;
      try {
        inst.resize(now.cols, now.rows);
      } catch {
        // Exited meanwhile; its exit is reported as usual.
      }
    }, REDRAW_NUDGE_MS);
    timer.unref?.();
  }

  getPid(id: number): number | undefined {
    return this.instances.get(id)?.pid;
  }

  write(id: number, data: string) {
    this.instances.get(id)?.write(data);
  }

  /**
   * Resolves when PTY output settles (no new output for {@link settleMs}),
   * or after {@link timeoutMs} at most.
   * Used to gate the submit key (\r) until the CLI has finished processing
   * and rendering a paste.
   */
  waitForOutput(id: number, timeoutMs: number, settleMs = 50): Promise<void> {
    return new Promise((resolve) => {
      const instance = this.instances.get(id);
      if (!instance) {
        resolve();
        return;
      }
      let settleTimer: ReturnType<typeof setTimeout> | null = null;
      const maxTimer = setTimeout(() => {
        if (settleTimer) clearTimeout(settleTimer);
        disposable.dispose();
        resolve();
      }, timeoutMs);
      const disposable = instance.onData(() => {
        if (settleTimer) clearTimeout(settleTimer);
        settleTimer = setTimeout(() => {
          clearTimeout(maxTimer);
          disposable.dispose();
          resolve();
        }, settleMs);
      });
    });
  }

  resize(id: number, cols: number, rows: number) {
    if (!validPtySize(cols, rows)) return;
    try {
      const inst = this.instances.get(id);
      if (!inst) return;
      inst.resize(cols, rows);
      this.sizes.set(id, { cols, rows });
    } catch {
      // Kill the process group before removing from map to prevent orphans.
      const inst = this.instances.get(id);
      if (inst && inst.pid > 1) {
        try {
          process.kill(-inst.pid, "SIGHUP");
        } catch {
          // Process group may already be gone.
        }
      }
      this.forget(id);
    }
  }

  notifyThemeChanged(id: number) {
    const pid = this.instances.get(id)?.pid;
    if (!pid) return;

    if (process.platform === "win32") {
      return;
    }

    try {
      process.kill(pid, "SIGWINCH");
    } catch {}
  }

  onData(id: number, callback: (data: string) => void) {
    this.instances.get(id)?.onData(callback);
  }

  onExit(id: number, callback: (exitCode: number) => void) {
    this.instances.get(id)?.onExit(({ exitCode }) => {
      this.forget(id);
      callback(exitCode);
    });
  }

  captureOutput(id: number, data: string) {
    this.replays.get(id)?.push(data);
    let buffer = this.outputBuffers.get(id);
    if (!buffer) {
      buffer = [];
      this.outputBuffers.set(id, buffer);
    }
    const lines = data.split("\n");
    for (const line of lines) {
      buffer.push(line);
    }
    if (buffer.length > this.MAX_OUTPUT_LINES) {
      buffer.splice(0, buffer.length - this.MAX_OUTPUT_LINES);
    }
  }

  getOutput(id: number, lineCount: number = 50): string[] {
    const buffer = this.outputBuffers.get(id) ?? [];
    return buffer.slice(-lineCount);
  }

  async destroy(id: number): Promise<void> {
    const instance = this.instances.get(id);
    if (!instance) {
      this.forget(id);
      return;
    }

    const pid = instance.pid;
    this.forget(id);

    // Done means node-pty has reported the exit, not just that the process is
    // gone. node-pty reaps the child on its own thread and hands the exit to
    // JavaScript a moment later; if the app quits in between, that hand-off
    // runs during Node's shutdown, the call into JavaScript fails, and
    // node-pty aborts the whole app (the crash dialog on quit and restart).
    const reported = new Promise<void>((resolve) => {
      const listener = instance.onExit(() => {
        listener.dispose();
        resolve();
      });
    });

    // Send SIGHUP to the entire process group (shell + CLI + MCP servers).
    // the master PTY FD close triggers SIGHUP to the session, giving
    if (pid > 1) {
      try {
        process.kill(-pid, "SIGHUP");
      } catch {
        // Process group already gone; its exit may still be on its way.
        await settles(reported, EXIT_REPORT_GRACE_MS);
        return;
      }
    }

    if (await settles(reported, 5000)) return;

    // Last resort: force kill the entire process group.
    if (pid > 1) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // Process group exited while the timeout elapsed.
      }
    }
    if (!(await settles(reported, EXIT_REPORT_GRACE_MS))) {
      console.warn(`[PtyManager] pty ${id} (pid ${pid}) never reported its exit`);
    }
  }

  private forget(id: number): void {
    this.instances.delete(id);
    this.outputBuffers.delete(id);
    this.owners.delete(id);
    this.replays.delete(id);
    this.claims.delete(id);
    this.sizes.delete(id);
  }

  async destroyAll(): Promise<void> {
    const ids = [...this.instances.keys()];
    await Promise.all(ids.map((id) => this.destroy(id)));
  }
}

export class OutputBatcher {
  private pending = new Map<number, string[]>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private flushCallback: (ptyId: number, data: string) => void;

  constructor(flushCallback: (ptyId: number, data: string) => void) {
    this.flushCallback = flushCallback;
  }

  push(ptyId: number, data: string) {
    let buf = this.pending.get(ptyId);
    if (!buf) {
      buf = [];
      this.pending.set(ptyId, buf);
    }
    buf.push(data);
    if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), 8);
    }
  }

  flush() {
    this.timer = null;
    for (const [ptyId, chunks] of this.pending) {
      this.flushCallback(ptyId, chunks.join(""));
    }
    this.pending.clear();
  }

  dispose() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.flush();
  }
}
