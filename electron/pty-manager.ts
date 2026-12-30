import * as pty from "node-pty";
import fs from "fs";
import { buildLaunchSpec, type PtyLaunchOptions } from "./pty-launch.ts";
import { DEFAULT_PTY_SIZE, validPtySize } from "../shared/pty-size";
import { PtyReplay } from "./pty-replay.ts";
import {
  isDaemonPtyHandle,
  type DaemonAttachResult,
  type WorkerDaemonClient,
} from "./worker-daemon/client.ts";
import type { DaemonSessionMeta } from "./worker-daemon/protocol.ts";

export type PtyCreateOptions = PtyLaunchOptions & {
  /**
   * The tile's size, measured before the process starts. An agent that
   * draws its first screen at 80×24 and is resized while starting up can
   * leave its input box below the tile (SHR-95).
   */
  cols?: number;
  rows?: number;
  /**
   * Runs when this process exits, for any reason: put to sleep included,
   * which the terminal's own exit listeners never hear about. For what one
   * launch leaves behind (its temp files).
   */
  onProcessExit?: () => void;
  /**
   * When true and a local Worker Daemon is configured, host this worker inside
   * the detached daemon so it survives Feynest quits, crashes, and updates.
   */
  daemonize?: boolean;
  /** Kept with a daemonized worker, and given back when it's reattached after a restart. */
  daemonMeta?: DaemonSessionMeta;
  /** The tile already had a live worker in the daemon, which was taken instead of starting one. */
  onExistingWorker?: (meta: DaemonSessionMeta) => void;
};

/**
 * How a sleeping terminal starts again: its launch, prepared when it wakes
 * (fresh tool config, memory brief, resume of its current session).
 */
export type PtyWakeLaunch = () => Promise<PtyCreateOptions>;

/** A terminal with no process: what it was sent while asleep, kept for when it's up. */
interface Sleeper {
  launch: PtyWakeLaunch;
  pending: string[];
  waking: Promise<void> | null;
}

/**
 * A woken agent is taken to be ready for input once its output has been
 * quiet this long after it started printing (its screen is drawn)...
 */
export const WAKE_QUIET_MS = 800;
/** ...or after this long at most, so input is never held forever. */
export const WAKE_READY_MAX_MS = 25_000;
/** Between a waiting message and the Enter that sends it, as the composer gates it. */
const FLUSH_SETTLE_MS = 150;
const FLUSH_SETTLE_MAX_MS = 2000;
type PtySpawnFn = typeof pty.spawn;
type BuildLaunchSpecFn = typeof buildLaunchSpec;

/** Maximum total UTF-8 bytes retained per PTY in `outputBuffers` (256 KiB). */
export const MAX_OUTPUT_BUFFER_BYTES = 256 * 1024;
/** Maximum UTF-8 bytes retained for a single line in `outputBuffers` (bounds `\r`-overwriting TUIs). */
export const MAX_OUTPUT_LINE_BYTES = 4 * 1024;
/** Maximum replay characters kept while a PTY is asleep (64 KiB). */
export const SLEEP_REPLAY_CHARS = 64 * 1024;

/**
 * Collapses mid-line carriage-return overwrites (progress bars / TUI spinners)
 * to the latest overwritten segment while preserving normal CRLF trailing `\r`.
 */
export function collapseCarriageReturns(line: string): string {
  if (!line.includes("\r")) return line;
  const endsWithCr = line.endsWith("\r");
  let end = endsWithCr ? line.length - 1 : line.length;
  const lastCr = end > 0 ? line.lastIndexOf("\r", end - 1) : -1;
  if (lastCr < 0) return line;
  while (end > 0) {
    const prevCr = line.lastIndexOf("\r", end - 1);
    const segStart = prevCr + 1;
    if (segStart < end) {
      const segment = line.slice(segStart, end);
      return endsWithCr ? `${segment}\r` : segment;
    }
    if (prevCr < 0) break;
    end = prevCr;
  }
  return endsWithCr ? "\r" : "";
}

/**
 * Trims a string from its head so its UTF-8 byte length is strictly `<= maxBytes`
 * without splitting any multi-byte UTF-8 codepoint or UTF-16 surrogate pair.
 */
export function trimHeadToMaxUtf8Bytes(input: string, maxBytes: number): string {
  if (!Number.isFinite(maxBytes)) {
    return maxBytes === Number.POSITIVE_INFINITY ? input : "";
  }
  const cap = Math.max(0, Math.floor(maxBytes));
  if (cap === 0 || input.length === 0) return "";
  // Fast upper bound: each UTF-16 code unit encodes to at most 3 UTF-8 bytes
  // (surrogate pairs are 2 code units -> 4 bytes = 2 bytes/unit).
  if (input.length * 3 <= cap) return input;
  if (input.length <= cap && Buffer.byteLength(input, "utf8") <= cap) return input;

  // Every UTF-16 code unit encodes to >= 1 UTF-8 byte, so the trailing `cap`
  // UTF-8 bytes always fit inside the last `cap` UTF-16 code units.
  let sliceStart = Math.max(0, input.length - cap);
  const firstUnit = input.charCodeAt(sliceStart);
  if (firstUnit >= 0xdc00 && firstUnit <= 0xdfff && sliceStart < input.length) {
    // Avoid starting on a dangling UTF-16 low surrogate.
    sliceStart += 1;
  }
  if (sliceStart >= input.length) return "";
  const buf = Buffer.from(sliceStart > 0 ? input.slice(sliceStart) : input, "utf8");
  if (buf.length <= cap) return buf.toString("utf8");

  let start = buf.length - cap;
  // Advance past any UTF-8 continuation bytes (10xxxxxx) to land cleanly on a
  // codepoint boundary.
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) {
    start += 1;
  }
  return buf.subarray(start).toString("utf8");
}

interface OutputBufferState {
  lines: string[];
  lineBytes: number[];
  /** Sum of UTF-8 byte lengths of all entries in `lines` (excluding `\n` separators). */
  totalBytes: number;
}

export interface PtyManagerDeps {
  spawn: PtySpawnFn;
  buildLaunchSpec: BuildLaunchSpecFn;
  daemon?: WorkerDaemonClient;
  /**
   * Opt-in Featherweight flag (`daemonUserTerminals`, default `false`).
   * When enabled alongside `daemon`, user-opened terminals (plain shells,
   * dev servers, REPLs) spawn and reattach inside the detached Worker Daemon
   * unless explicitly opted out with `daemonize: false`.
   */
  daemonUserTerminals?: boolean;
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

/** Longer than the daemon takes to hang up a worker, then kill it (worker-daemon/server.ts). */
const DAEMON_STOP_MS = 3_000;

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

export const EPHEMERAL_FALLBACK_SURVIVAL_NOTICE =
  "This terminal ends if Feynest quits";

export interface PtySessionMetadata {
  id: number;
  terminalId?: string;
  pid?: number;
  daemonized: boolean;
  /** True ONLY when daemon hosting was requested/enabled and fell back to a local PTY. */
  ephemeralFallback: boolean;
  ephemeralFallbackReason?: string;
  /** Quiet UI copy shown ONLY when `ephemeralFallback` is true; null otherwise. */
  survivalNotice: string | null;
}

export class PtyManager {
  private instances = new Map<number, pty.IPty>();
  /**
   * Terminals put to sleep (or restored asleep): no process, the same id.
   * Everything that writes to one (a prompt, a wire, the composer, typing)
   * wakes it, and gets its input delivered once it's up. So nothing that
   * talks to a terminal has to know about sleep.
   */
  private sleepers = new Map<number, Sleeper>();
  private dataListeners = new Map<number, Set<(data: string) => void>>();
  private exitListeners = new Map<number, Set<(exitCode: number) => void>>();
  /** Processes stopped to sleep: their exit is not the terminal's. */
  private quietExits = new WeakSet<pty.IPty>();
  private wakeListeners = new Set<(id: number, pid: number) => void>();
  private sleepListeners = new Set<(id: number) => void>();
  private wakeFailedListeners = new Set<(id: number, error: string) => void>();
  /** Latest input or output per terminal, and when its current process started: for idle sleep. */
  private activity = new Map<number, number>();
  private startedAt = new Map<number, number>();
  private outputBuffers = new Map<number, OutputBufferState>();
  /** PTYs that asked for daemon persistence but fell back to a local PTY. */
  private ephemeralFallbacks = new Set<number>();
  private ephemeralFallbackReasons = new Map<number, string>();
  private readonly MAX_OUTPUT_LINES = 1000;
  private readonly maxOutputBufferBytes = MAX_OUTPUT_BUFFER_BYTES;
  private daemonUserTerminalsEnabled: boolean;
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
    this.daemonUserTerminalsEnabled = deps.daemonUserTerminals === true;
  }

  /**
   * Toggles whether plain/user-opened terminals default to hosting inside the
   * detached Worker Daemon (Featherweight `daemonUserTerminals` switch).
   * Defaults to `false` for exact legacy `node-pty` rollback parity.
   */
  setDaemonUserTerminalsEnabled(enabled: boolean): void {
    this.daemonUserTerminalsEnabled = enabled === true;
  }

  /** True when user-opened terminals default to spawning in the detached Worker Daemon. */
  isDaemonUserTerminalsEnabled(): boolean {
    return this.daemonUserTerminalsEnabled;
  }

  create(options: PtyCreateOptions): Promise<number> {
    return this.replacing(options.terminalId, () => this.createProcess(options));
  }

  /**
   * A terminal with no process yet: it starts when something is written to
   * it, or on {@link wake}. For restoring a workdesk without starting every
   * agent in it.
   */
  createAsleep(options: { terminalId: string; cols?: number; rows?: number }, launch: PtyWakeLaunch): Promise<number> {
    return this.replacing(options.terminalId, async () => {
      const id = this.nextId++;
      this.sleepers.set(id, { launch, pending: [], waking: null });
      this.sizes.set(id, validPtySize(options.cols, options.rows) ?? DEFAULT_PTY_SIZE);
      this.replays.set(id, new PtyReplay());
      this.owners.set(id, options.terminalId);
      return id;
    });
  }

  private replacing(owner: string | undefined, start: () => Promise<number>): Promise<number> {
    if (!owner) return start();
    // IPC requests can overlap while launch setup or an old process's exit
    // is awaited. Keep replacement atomic for each tile, across all callers.
    const replace = async () => {
      const previous = this.findByTerminal(owner);
      if (previous !== undefined) await this.destroy(previous);
      return start();
    };
    const pending = (this.creates.get(owner) ?? Promise.resolve()).then(replace, replace);
    this.creates.set(owner, pending);
    const clear = () => { if (this.creates.get(owner) === pending) this.creates.delete(owner); };
    void pending.then(clear, clear);
    return pending;
  }

  private async createProcess(options: PtyCreateOptions): Promise<number> {
    const { proc: ptyProcess, ephemeralFallback, ephemeralFallbackReason } =
      await this.spawnProcess(options);
    const id = this.nextId++;
    this.sizes.set(id, validPtySize(options.cols, options.rows) ?? DEFAULT_PTY_SIZE);
    const replay = new PtyReplay();
    this.replays.set(id, replay);
    if (options.terminalId) this.owners.set(id, options.terminalId);
    if (ephemeralFallback) {
      this.ephemeralFallbacks.add(id);
      if (ephemeralFallbackReason) {
        this.ephemeralFallbackReasons.set(id, ephemeralFallbackReason);
      }
    }
    this.adopt(id, ptyProcess, options.onProcessExit);
    if (isDaemonPtyHandle(ptyProcess) && ptyProcess.existing) {
      const { replay: printed, ...meta } = ptyProcess.existing;
      replay.push(printed);
      options.onExistingWorker?.(meta);
    }
    return id;
  }

  /**
   * Makes `proc` the terminal's process: its output and its exit reach the
   * terminal's listeners, however many processes the terminal has had.
   */
  private adopt(id: number, proc: pty.IPty, onProcessExit?: () => void): void {
    this.instances.set(id, proc);
    this.startedAt.set(id, Date.now());
    proc.onData((data) => {
      if (this.instances.get(id) !== proc) return;
      this.activity.set(id, Date.now());
      for (const listener of this.dataListeners.get(id) ?? []) listener(data);
    });
    proc.onExit(({ exitCode }) => {
      try {
        onProcessExit?.();
      } catch (error) {
        console.warn(`[PtyManager] cleanup after pty ${id} failed: ${String(error)}`);
      }
      if (this.quietExits.has(proc)) return;
      const listeners = [...(this.exitListeners.get(id) ?? [])];
      this.forget(id);
      this.dataListeners.delete(id);
      this.exitListeners.delete(id);
      for (const listener of listeners) listener(exitCode);
      // Heard and dealt with: the daemon needn't keep it for the next start.
      if (isDaemonPtyHandle(proc)) void this.deps.daemon?.clearExited(proc.terminalId, proc.instanceId);
    });
  }

  private async spawnProcess(options: PtyCreateOptions): Promise<{
    proc: pty.IPty;
    ephemeralFallback: boolean;
    ephemeralFallbackReason?: string;
  }> {
    if (!fs.existsSync(options.cwd)) {
      throw new Error(`Directory does not exist: ${options.cwd}`);
    }

    const launch = await this.deps.buildLaunchSpec(options);
    const size = validPtySize(options.cols, options.rows) ?? DEFAULT_PTY_SIZE;

    const shouldDaemonize =
      Boolean(options.terminalId && this.deps.daemon) &&
      (options.daemonize === true ||
        (options.daemonize !== false && this.daemonUserTerminalsEnabled));

    let ephemeralFallback = false;
    let ephemeralFallbackReason: string | undefined;

    if (shouldDaemonize && options.terminalId && this.deps.daemon) {
      const daemonMeta: DaemonSessionMeta | undefined =
        options.daemonMeta ??
        (options.daemonize !== true
          ? { provider: options.terminalType ?? "shell" }
          : undefined);
      try {
        const daemonProc = await this.deps.daemon.spawnSession({
          terminalId: options.terminalId,
          file: launch.file,
          args: launch.args,
          cwd: launch.cwd,
          env: launch.env,
          cols: size.cols,
          rows: size.rows,
          ...(daemonMeta ? { meta: daemonMeta } : {}),
        });
        return { proc: daemonProc, ephemeralFallback: false };
      } catch (error) {
        ephemeralFallback = true;
        ephemeralFallbackReason =
          error instanceof Error ? error.message : String(error);
        console.warn(
          `[PtyManager] worker daemon unavailable for ${options.terminalId}, falling back to local PTY: ${ephemeralFallbackReason}`,
        );
      }
    }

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
    return {
      proc: ptyProcess,
      ephemeralFallback,
      ...(ephemeralFallbackReason ? { ephemeralFallbackReason } : {}),
    };
  }

  /** A terminal that exists: running, or asleep. */
  isAlive(id: number): boolean {
    return this.instances.has(id) || this.sleepers.has(id);
  }

  /** True while the terminal has no process of its own (asleep, or still waking). */
  isAsleep(id: number): boolean {
    return this.sleepers.has(id);
  }

  /** The terminal that belongs to this tile, running or asleep, if there is one. */
  findByTerminal(terminalId: string): number | undefined {
    for (const [id, owner] of this.owners) {
      if (owner === terminalId && this.isAlive(id)) return id;
    }
    return undefined;
  }

  /** Marks a terminal as shown by the window load `generation`. */
  claim(id: number, generation: number): void {
    if (this.isAlive(id)) this.claims.set(id, generation);
  }

  /**
   * Terminals no window load since `generation` has started or reattached:
   * their tiles are gone, so nobody sees them.
   */
  unclaimedSince(generation: number): number[] {
    return this.runningIds().filter((id) => (this.claims.get(id) ?? -1) < generation);
  }

  /** Every terminal still there, asleep ones included. */
  runningIds(): number[] {
    return [...new Set([...this.instances.keys(), ...this.sleepers.keys()])];
  }

  /** Terminals with a process of their own. */
  awakeIds(): number[] {
    return [...this.instances.keys()].filter((id) => !this.sleepers.has(id));
  }

  /** Its latest input or output (ms since epoch), or null when none since it started. */
  lastActivityAt(id: number): number | null {
    return this.activity.get(id) ?? null;
  }

  /** When its current process started (ms since epoch). */
  processStartedAt(id: number): number | null {
    return this.startedAt.get(id) ?? null;
  }

  onWake(listener: (id: number, pid: number) => void): () => void {
    this.wakeListeners.add(listener);
    return () => this.wakeListeners.delete(listener);
  }

  onSleep(listener: (id: number) => void): () => void {
    this.sleepListeners.add(listener);
    return () => this.sleepListeners.delete(listener);
  }

  onWakeFailed(listener: (id: number, error: string) => void): () => void {
    this.wakeFailedListeners.add(listener);
    return () => this.wakeFailedListeners.delete(listener);
  }

  /**
   * Stops the terminal's process but keeps the terminal: same id, screen
   * and listeners. It starts again from `launch` when written to or woken.
   * False when there's no process to stop (already asleep, or gone).
   */
  async sleep(id: number, launch: PtyWakeLaunch, unlessActiveSince?: number): Promise<boolean> {
    const proc = this.instances.get(id);
    if (!proc || this.sleepers.has(id)) return false;
    // Something was sent to it, or it printed, after it was judged idle.
    if (unlessActiveSince !== undefined && (this.activity.get(id) ?? 0) > unlessActiveSince) return false;
    this.quietExits.add(proc);
    this.sleepers.set(id, { launch, pending: [], waking: null });
    this.instances.delete(id);
    this.replays.get(id)?.shrinkTo(SLEEP_REPLAY_CHARS);
    const reported = new Promise<void>((resolve) => {
      const listener = proc.onExit(() => {
        listener.dispose();
        resolve();
      });
    });
    await this.stopProcess(proc, reported);
    for (const listener of this.sleepListeners) listener(id);
    return true;
  }

  /**
   * Starts a sleeping terminal's process, then delivers what was written to
   * it meanwhile, once the program is ready for it. Resolves when it has.
   */
  wake(id: number): Promise<void> {
    const sleeper = this.sleepers.get(id);
    if (!sleeper) return Promise.resolve();
    if (!sleeper.waking) {
      sleeper.waking = this.startAgain(id, sleeper).catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`[PtyManager] pty ${id} could not wake: ${message}`);
        sleeper.waking = null;
        // What it was sent can't be delivered; a later write tries again.
        sleeper.pending = [];
        for (const listener of this.wakeFailedListeners) listener(id, message);
      });
    }
    return sleeper.waking;
  }

  private async startAgain(id: number, sleeper: Sleeper): Promise<void> {
    const options = await sleeper.launch();
    const size = this.sizes.get(id) ?? DEFAULT_PTY_SIZE;
    const { proc, ephemeralFallback, ephemeralFallbackReason } =
      await this.spawnProcess({ ...options, cols: size.cols, rows: size.rows });
    if (this.sleepers.get(id) !== sleeper) {
      // Closed while it was starting.
      this.quietExits.add(proc);
      await this.stopProcess(proc, new Promise((resolve) => proc.onExit(() => resolve())));
      options.onProcessExit?.();
      return;
    }
    if (ephemeralFallback) {
      this.ephemeralFallbacks.add(id);
      if (ephemeralFallbackReason) {
        this.ephemeralFallbackReasons.set(id, ephemeralFallbackReason);
      }
    } else {
      this.ephemeralFallbacks.delete(id);
      this.ephemeralFallbackReasons.delete(id);
    }
    const ready = readyForInput(proc);
    this.adopt(id, proc, options.onProcessExit);
    for (const listener of this.wakeListeners) listener(id, proc.pid);
    await ready;
    // In order, each message settled before the Enter after it, as the
    // composer would have sent them; the terminal is awake once all are in.
    while (sleeper.pending.length && this.instances.get(id) === proc) {
      const units = flushUnits(sleeper.pending.splice(0));
      for (const [index, unit] of units.entries()) {
        if (index > 0) await this.waitForOutput(id, FLUSH_SETTLE_MAX_MS, FLUSH_SETTLE_MS);
        if (this.instances.get(id) !== proc) break;
        proc.write(unit);
      }
    }
    if (this.sleepers.get(id) === sleeper) this.sleepers.delete(id);
  }

  /** The tile a terminal belongs to. */
  ownerOf(id: number): string | undefined {
    return this.owners.get(id);
  }

  /** What a new window writes into its xterm before going live. */
  getReplay(id: number): string {
    return this.replays.get(id)?.text() ?? "";
  }

  /** Whether a reattached terminal needs a redraw nudge (truncated or alt-screen TUI). */
  needsRedraw(id: number): boolean {
    return this.replays.get(id)?.needsRedraw() ?? false;
  }

  getSize(id: number): { cols: number; rows: number } | undefined {
    return this.isAlive(id) ? this.sizes.get(id) : undefined;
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
    this.activity.set(id, Date.now());
    const sleeper = this.sleepers.get(id);
    if (sleeper) {
      // A window's terminal answering a query from the screen it replayed,
      // or a focus report, isn't anyone talking to the agent: it would wake
      // every restored agent at once.
      if (isTerminalChatter(data)) return;
      sleeper.pending.push(data);
      void this.wake(id);
      return;
    }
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
    if (this.sleepers.has(id) && !this.instances.has(id)) {
      // It starts at this size when it wakes.
      this.sizes.set(id, { cols, rows });
      return;
    }
    try {
      const inst = this.instances.get(id);
      if (!inst) return;
      inst.resize(cols, rows);
      this.sizes.set(id, { cols, rows });
    } catch {
      // Kill the process group before removing from map to prevent orphans.
      const inst = this.instances.get(id);
      if (isDaemonPtyHandle(inst)) {
        inst.kill();
      } else if (inst && inst.pid > 1) {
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
    if (!this.isAlive(id)) return;
    const set = this.dataListeners.get(id) ?? new Set();
    set.add(callback);
    this.dataListeners.set(id, set);
  }

  /** The terminal's end: its process exiting, not being put to sleep. */
  onExit(id: number, callback: (exitCode: number) => void) {
    if (!this.isAlive(id)) return;
    const set = this.exitListeners.get(id) ?? new Set();
    set.add(callback);
    this.exitListeners.set(id, set);
  }

  captureOutput(id: number, data: string) {
    if (!this.isAlive(id)) return;
    this.replays.get(id)?.push(data);
    let state = this.outputBuffers.get(id);
    if (!state) {
      state = { lines: [], lineBytes: [], totalBytes: 0 };
      this.outputBuffers.set(id, state);
    }
    const maxLineBytes = Math.min(MAX_OUTPUT_LINE_BYTES, this.maxOutputBufferBytes);
    const lines = data.split("\n");
    for (const rawLine of lines) {
      const collapsed = collapseCarriageReturns(rawLine);
      const bounded = trimHeadToMaxUtf8Bytes(collapsed, maxLineBytes);
      const bytes = Buffer.byteLength(bounded, "utf8");
      state.lines.push(bounded);
      state.lineBytes.push(bytes);
      state.totalBytes += bytes;
    }

    // Head-trim oldest lines in one batch so both line count and total UTF-8
    // byte budget (including `\n` line separators) stay strictly bounded.
    let dropCount = 0;
    let remainingLines = state.lines.length;
    let remainingBytes = state.totalBytes;
    while (
      remainingLines > 0 &&
      (remainingLines > this.MAX_OUTPUT_LINES ||
        remainingBytes + Math.max(0, remainingLines - 1) > this.maxOutputBufferBytes)
    ) {
      remainingBytes -= state.lineBytes[dropCount];
      dropCount += 1;
      remainingLines -= 1;
    }
    if (dropCount > 0) {
      state.lines.splice(0, dropCount);
      state.lineBytes.splice(0, dropCount);
      state.totalBytes = remainingBytes;
    }
  }

  getOutput(id: number, lineCount: number = 50): string[] {
    const state = this.outputBuffers.get(id);
    if (!state) return [];
    return state.lines.slice(-lineCount);
  }

  /** Total UTF-8 bytes currently retained in `outputBuffers` for `id` (including line breaks). */
  getOutputBufferBytes(id: number): number {
    const state = this.outputBuffers.get(id);
    if (!state || state.lines.length === 0) return 0;
    return state.totalBytes + Math.max(0, state.lines.length - 1);
  }

  /** True when an `outputBuffers` entry is currently retained for `id`. */
  hasOutputBuffer(id: number): boolean {
    return this.outputBuffers.has(id);
  }

  async destroy(id: number): Promise<void> {
    const instance = this.instances.get(id);
    if (!instance) {
      this.forget(id);
      this.dataListeners.delete(id);
      this.exitListeners.delete(id);
      return;
    }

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
    try {
      await this.stopProcess(instance, reported);
    } finally {
      // Guarantee zero residual buffers or listeners even if exit timed out.
      this.forget(id);
      this.dataListeners.delete(id);
      this.exitListeners.delete(id);
    }
  }

  /** True when the given PTY is hosted by the detached local Worker Daemon. */
  isDaemonized(id: number): boolean {
    return isDaemonPtyHandle(this.instances.get(id));
  }

  /**
   * True ONLY when this PTY requested daemon persistence and fell back to a
   * local PTY because the daemon was unavailable.
   */
  isEphemeralFallback(id: number): boolean {
    return this.isAlive(id) && this.ephemeralFallbacks.has(id);
  }

  /**
   * Structured session metadata for UI survival marks.
   * Exposes `survivalNotice: "This terminal ends if Feynest quits"` ONLY for
   * fallback terminals.
   */
  getSessionMetadata(id: number): PtySessionMetadata | null {
    if (!this.isAlive(id)) return null;
    const ephemeralFallback = this.ephemeralFallbacks.has(id);
    const reason = this.ephemeralFallbackReasons.get(id);
    const terminalId = this.owners.get(id);
    const pid = this.getPid(id);
    return {
      id,
      ...(terminalId ? { terminalId } : {}),
      ...(pid !== undefined ? { pid } : {}),
      daemonized: this.isDaemonized(id),
      ephemeralFallback,
      ...(ephemeralFallback && reason ? { ephemeralFallbackReason: reason } : {}),
      survivalNotice: ephemeralFallback ? EPHEMERAL_FALLBACK_SURVIVAL_NOTICE : null,
    };
  }

  getSessionMetadataByTerminal(terminalId: string): PtySessionMetadata | null {
    const id = this.findByTerminal(terminalId);
    return id !== undefined ? this.getSessionMetadata(id) : null;
  }

  /**
   * Reattaches live worker sessions that survived a previous app quit/restart
   * inside the detached local Worker Daemon, and reports any sessions that
   * exited while Feynest was closed. The daemon keeps those exits until
   * `forgetExits` is called: do that once they've been saved, or a crash in
   * between loses them.
   */
  async reattachFromDaemon(
    onReattached?: (ptyId: number, info: DaemonAttachResult) => void,
  ): Promise<{
    aliveTerminalIds: Set<string>;
    exitedTargets: Map<string, { exitCode: number | null; exitedAt?: number }>;
    forgetExits: () => Promise<void>;
  }> {
    const aliveTerminalIds = new Set<string>();
    const exitedTargets = new Map<string, { exitCode: number | null; exitedAt?: number }>();
    const daemon = this.deps.daemon;
    const exits: Array<{ terminalId: string; instanceId: string }> = [];
    const forgetExits = async () => {
      await Promise.all(exits.splice(0).map((e) => daemon?.clearExited(e.terminalId, e.instanceId)));
    };
    const result = { aliveTerminalIds, exitedTargets, forgetExits };
    if (!daemon) return result;

    let sessions;
    try {
      sessions = await daemon.listSessions();
    } catch {
      return result;
    }

    for (const session of sessions) {
      if (session.mode === "pipe") continue;
      if (session.closing) continue;
      if (!session.alive) {
        exitedTargets.set(session.terminalId, {
          exitCode: session.exitCode,
          ...(session.exitedAt !== null ? { exitedAt: session.exitedAt } : {}),
        });
        exits.push(session);
        continue;
      }
      if (this.findByTerminal(session.terminalId) !== undefined) {
        aliveTerminalIds.add(session.terminalId);
        continue;
      }
      try {
        const { info, handle } = await daemon.attachSession(session.terminalId);
        if (!handle || !info.alive) {
          exitedTargets.set(session.terminalId, {
            exitCode: info.exitCode,
            ...(info.exitedAt !== null ? { exitedAt: info.exitedAt } : {}),
          });
          exits.push(info);
          continue;
        }
        const id = this.nextId++;
        this.sizes.set(id, validPtySize(info.cols, info.rows) ?? DEFAULT_PTY_SIZE);
        const replay = new PtyReplay();
        if (info.replay) replay.push(info.replay);
        this.replays.set(id, replay);
        this.owners.set(id, info.terminalId);
        this.adopt(id, handle);
        aliveTerminalIds.add(info.terminalId);
        onReattached?.(id, info);
      } catch (error) {
        console.warn(
          `[PtyManager] could not reattach daemon session ${session.terminalId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    return result;
  }

  /**
   * Detaches all daemonized PTY sessions (agent workers and daemonized user
   * terminals) on normal window/app shutdown so their processes keep running
   * inside the Worker Daemon without being killed.
   */
  detachDaemonSessions(): number {
    return this.detachAllDaemonized();
  }

  /**
   * Detaches all daemonized workers on normal app quit/update so their
   * processes keep running inside the Worker Daemon without being killed.
   */
  detachAllDaemonized(): number {
    let detached = 0;
    for (const [id, inst] of [...this.instances.entries()]) {
      if (!isDaemonPtyHandle(inst)) continue;
      this.quietExits.add(inst);
      inst.detach();
      this.forget(id);
      this.dataListeners.delete(id);
      this.exitListeners.delete(id);
      detached += 1;
    }
    this.deps.daemon?.disconnect();
    return detached;
  }

  /** Hangs up the process group, then kills it if it won't go; done when its exit is reported. */
  private async stopProcess(instance: pty.IPty, reported: Promise<void>): Promise<void> {
    if (isDaemonPtyHandle(instance)) {
      instance.kill();
      await settles(reported, DAEMON_STOP_MS);
      instance.detach();
      return;
    }
    const pid = instance.pid;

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
      console.warn(`[PtyManager] pid ${pid} never reported its exit`);
    }
  }

  private forget(id: number): void {
    this.instances.delete(id);
    this.sleepers.delete(id);
    this.activity.delete(id);
    this.startedAt.delete(id);
    this.outputBuffers.delete(id);
    this.ephemeralFallbacks.delete(id);
    this.ephemeralFallbackReasons.delete(id);
    this.owners.delete(id);
    this.replays.delete(id);
    this.claims.delete(id);
    this.sizes.delete(id);
  }

  async destroyAll(): Promise<void> {
    const ids = this.runningIds();
    await Promise.all(ids.map((id) => this.destroy(id)));
  }
}

/**
 * Resolves once a freshly started program looks ready for input: it has
 * printed, then been quiet for {@link WAKE_QUIET_MS}. An agent resuming a
 * session draws its history and its input box, then waits.
 */
function readyForInput(proc: pty.IPty, quietMs = WAKE_QUIET_MS, maxMs = WAKE_READY_MAX_MS): Promise<void> {
  return new Promise((resolve) => {
    let quiet: ReturnType<typeof setTimeout> | null = null;
    const done = () => {
      if (quiet) clearTimeout(quiet);
      clearTimeout(max);
      data.dispose();
      exit.dispose();
      resolve();
    };
    const max = setTimeout(done, maxMs);
    const data = proc.onData(() => {
      if (quiet) clearTimeout(quiet);
      quiet = setTimeout(done, quietMs);
    });
    const exit = proc.onExit(done);
  });
}

/** CSI and OSC sequences, SS3 keys, and ESC with one character. */
const ESCAPE_SEQUENCE = /\x1b(?:\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]|\][^\x07\x1b]*(?:\x07|\x1b\\)|O.|[\s\S])?/g;

/**
 * True when what's written holds nothing a person or agent said: only escape
 * sequences (a terminal's reports, focus events, arrow keys) and control
 * characters other than Enter and Tab. Such input to a sleeping agent is
 * dropped rather than waking it; there's nothing yet for it to act on.
 */
export function isTerminalChatter(data: string): boolean {
  const rest = data.replace(ESCAPE_SEQUENCE, "");
  // eslint-disable-next-line no-control-regex
  return !/[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(rest);
}

/**
 * What was written to a sleeping terminal, as it will be written once it's
 * up: runs of text joined, and each Enter that sends one on its own, so
 * it's written after the text before it has settled, and the next text
 * after the Enter has.
 */
export function flushUnits(chunks: string[]): string[] {
  const units: string[] = [];
  let current = "";
  for (const chunk of chunks) {
    if (chunk === "\r" || chunk === "\n") {
      if (current) units.push(current);
      units.push(chunk);
      current = "";
      continue;
    }
    current += chunk;
  }
  if (current) units.push(current);
  return units;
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
