import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

/**
 * The commands an ACP agent asks Feynest to run (T-3): `terminal/create`,
 * `terminal/output`, `terminal/wait_for_exit`, `terminal/kill` and
 * `terminal/release`, for one chat's agent only. Feynest owns each process,
 * so a job's state is exact and Stop always works.
 *
 * Narrow on purpose: a command and its arguments are spawned as given,
 * never through a shell string; it runs in the chat's folder or below;
 * its output is kept within the byte limit the agent asked for (and
 * Feynest's own cap); and every process is ended on release, when the chat's
 * agent stops, and when Feynest quits. Each runs in a process group of its
 * own, so what it starts (a dev server's workers) ends with it.
 *
 * Plain pipes, not a pty: the output goes back to the agent as text, so
 * it shouldn't carry a terminal's escape codes.
 */

export type TerminalSpawn = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

export interface AcpExitStatus {
  exitCode: number | null;
  signal: string | null;
}

/** Who ended a command that didn't end by itself. */
export type AcpTerminalEnder = "agent" | "feynest";

/** A request refused, with its JSON-RPC error code. */
export class AcpTerminalError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

/** Output kept when the agent names no limit, and the most kept whatever it names. */
export const DEFAULT_OUTPUT_LIMIT = 256 * 1024;
export const MAX_OUTPUT_LIMIT = 1024 * 1024;
/** Commands one chat's agent may have at once, running or not yet released. */
export const MAX_TERMINALS = 32;
/** How long a command gets to end after SIGTERM before SIGKILL. */
export const KILL_GRACE_MS = 2000;

const MAX_COMMAND = 4096;
const MAX_ARGS = 1024;
const MAX_ARG = 128 * 1024;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const TERMINAL_ID = /^term-[0-9a-f-]{36}$/;

export interface AcpTerminalsOptions {
  /** The chat's folder: every command runs in it or below it. */
  root: string;
  /** The session the chat's agent runs: a request for any other is refused. */
  sessionId: () => string | null;
  /** The environment the agent itself has; a command's own variables go over it. */
  env: Record<string, string>;
  spawn?: TerminalSpawn;
  /** A command started. */
  onStart?: (id: string, command: string, args: readonly string[]) => void;
  /** A command ended: by itself, or killed by the agent or Feynest. */
  onExit?: (id: string, status: AcpExitStatus, endedBy: AcpTerminalEnder | null) => void;
}

interface Terminal {
  id: string;
  child: ChildProcess;
  output: string;
  bytes: number;
  limit: number;
  truncated: boolean;
  exit: AcpExitStatus | null;
  waiters: Array<(status: AcpExitStatus) => void>;
  endedBy: AcpTerminalEnder | null;
  killTimer: ReturnType<typeof setTimeout> | null;
}

/** Process groups still running, killed outright if Feynest exits before they end. */
const liveGroups = new Set<number>();
let exitHooked = false;
function hookExit(): void {
  if (exitHooked) return;
  exitHooked = true;
  process.once("exit", () => {
    for (const pid of liveGroups) signalGroup(pid, "SIGKILL");
  });
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(process.platform === "win32" ? pid : -pid, signal);
  } catch {
    // Already gone.
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalid(message: string): AcpTerminalError {
  return new AcpTerminalError(INVALID_PARAMS, message);
}

function plainString(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max && !value.includes("\0");
}

/** Keeps the last `limit` bytes, cut at a character boundary as the protocol asks. */
export function keepTail(text: string, limit: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= limit) return text;
  let start = buf.length - limit;
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++;
  return buf.subarray(start).toString("utf8");
}

/** A path is the folder or inside it, both resolved through links. */
function inside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export class AcpTerminals {
  private readonly terminals = new Map<string, Terminal>();
  private readonly spawn: TerminalSpawn;
  private closed = false;

  constructor(private readonly options: AcpTerminalsOptions) {
    this.spawn = options.spawn ?? nodeSpawn;
  }

  /** `terminal/create`: starts the command; answers once it has started, or refuses. */
  async create(params: unknown): Promise<{ terminalId: string }> {
    if (this.closed) throw new AcpTerminalError(INTERNAL_ERROR, "The chat's agent has stopped.");
    if (!isObject(params)) throw invalid("Expected an object.");
    this.checkSession(params);
    if (!plainString(params.command, MAX_COMMAND) || !params.command.trim()) throw invalid("command must be a non-empty string.");
    const args = params.args ?? [];
    if (!Array.isArray(args) || args.length > MAX_ARGS || !args.every((a) => plainString(a, MAX_ARG))) throw invalid("args must be a list of strings.");
    const env = this.envOf(params.env);
    const cwd = this.cwdOf(params.cwd);
    const limit = this.limitOf(params.outputByteLimit);
    if (this.terminals.size >= MAX_TERMINALS) throw new AcpTerminalError(INTERNAL_ERROR, `At most ${MAX_TERMINALS} commands at once; release one first.`);

    const command = params.command;
    const child = this.spawn(command, args as string[], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      // Its own process group, so killing it ends what it started too.
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        child.off("spawn", onSpawn);
        reject(new AcpTerminalError(INTERNAL_ERROR, `Couldn't start ${command}: ${error.message}`));
      };
      const onSpawn = () => {
        child.off("error", onError);
        resolve();
      };
      child.once("error", onError);
      child.once("spawn", onSpawn);
    });
    // A late error (a pipe) is not a crash of Feynest.
    child.on("error", () => {});

    const id = `term-${randomUUID()}`;
    const term: Terminal = { id, child, output: "", bytes: 0, limit, truncated: false, exit: null, waiters: [], endedBy: null, killTimer: null };
    this.terminals.set(id, term);
    if (child.pid) {
      liveGroups.add(child.pid);
      hookExit();
    }
    for (const stream of [child.stdout, child.stderr]) {
      if (!stream) continue;
      const decoder = new StringDecoder("utf8");
      stream.on("data", (chunk: Buffer) => this.append(term, decoder.write(chunk)));
      stream.on("end", () => this.append(term, decoder.end()));
    }
    child.once("close", (code: number | null, signal: NodeJS.Signals | null) => {
      if (child.pid) liveGroups.delete(child.pid);
      if (term.killTimer) clearTimeout(term.killTimer);
      term.killTimer = null;
      term.exit = { exitCode: code, signal: signal ?? null };
      for (const resolve of term.waiters.splice(0)) resolve(term.exit);
      this.options.onExit?.(id, term.exit, term.endedBy);
    });
    this.options.onStart?.(id, command, args as string[]);
    return { terminalId: id };
  }

  /** `terminal/output`: what it printed so far, and how it ended if it has. */
  output(params: unknown): { output: string; truncated: boolean; exitStatus?: AcpExitStatus } {
    const term = this.find(params);
    return { output: term.output, truncated: term.truncated, ...(term.exit ? { exitStatus: term.exit } : {}) };
  }

  /** `terminal/wait_for_exit`: answers when the command ends. */
  waitForExit(params: unknown): Promise<AcpExitStatus> {
    const term = this.find(params);
    if (term.exit) return Promise.resolve(term.exit);
    return new Promise((resolve) => term.waiters.push(resolve));
  }

  /** `terminal/kill`: ends the command; the terminal stays, for its output. */
  kill(params: unknown): Record<string, never> {
    this.end(this.find(params), "agent");
    return {};
  }

  /** `terminal/release`: ends the command if it still runs and forgets it. */
  release(params: unknown): Record<string, never> {
    const term = this.find(params);
    this.end(term, "agent");
    this.terminals.delete(term.id);
    return {};
  }

  /** Feynest's Stop on a job: ends the command; the agent still holds its terminal. */
  stop(id: string): boolean {
    const term = this.terminals.get(id);
    if (!term || term.exit) return false;
    this.end(term, "feynest");
    return true;
  }

  /** The last `bytes` of a command's output, or null for a terminal this chat doesn't hold. */
  tail(id: string, bytes: number): string | null {
    const term = this.terminals.get(id);
    return term ? keepTail(term.output, bytes) : null;
  }

  has(id: string): boolean {
    return this.terminals.has(id);
  }

  /** The chat's agent stopped: every command ends, and no more start. */
  releaseAll(): void {
    this.closed = true;
    for (const term of this.terminals.values()) this.end(term, "feynest");
    this.terminals.clear();
  }

  private end(term: Terminal, by: AcpTerminalEnder): void {
    if (term.exit || term.killTimer) return;
    term.endedBy = by;
    const pid = term.child.pid;
    if (!pid) return;
    signalGroup(pid, "SIGTERM");
    term.killTimer = setTimeout(() => {
      term.killTimer = null;
      if (!term.exit) signalGroup(pid, "SIGKILL");
    }, KILL_GRACE_MS);
    term.killTimer.unref?.();
  }

  private append(term: Terminal, text: string): void {
    if (!text) return;
    term.output += text;
    term.bytes += Buffer.byteLength(text, "utf8");
    if (term.bytes <= term.limit) return;
    term.output = keepTail(term.output, term.limit);
    term.bytes = Buffer.byteLength(term.output, "utf8");
    term.truncated = true;
  }

  private checkSession(params: Record<string, unknown>): void {
    const current = this.options.sessionId();
    if (!current || params.sessionId !== current) throw invalid("Not this chat's session.");
  }

  private find(params: unknown): Terminal {
    if (!isObject(params)) throw invalid("Expected an object.");
    this.checkSession(params);
    const id = params.terminalId;
    const term = typeof id === "string" && TERMINAL_ID.test(id) ? this.terminals.get(id) : undefined;
    if (!term) throw invalid("No such terminal.");
    return term;
  }

  private envOf(value: unknown): Record<string, string> {
    const env = { ...this.options.env };
    if (value === undefined || value === null) return env;
    if (!Array.isArray(value) || value.length > 256) throw invalid("env must be a list of { name, value }.");
    for (const v of value) {
      if (!isObject(v) || typeof v.name !== "string" || !ENV_NAME.test(v.name) || !plainString(v.value, MAX_ARG)) throw invalid("env must be a list of { name, value }.");
      env[v.name] = v.value;
    }
    return env;
  }

  /** The folder to run in: the chat's own, or one inside it, links resolved. */
  private cwdOf(value: unknown): string {
    let root: string;
    try {
      root = fs.realpathSync(this.options.root);
    } catch {
      throw new AcpTerminalError(INTERNAL_ERROR, "The chat's folder is missing.");
    }
    if (value === undefined || value === null) return root;
    if (!plainString(value, 4096) || !path.isAbsolute(value)) throw invalid("cwd must be an absolute path.");
    let real: string;
    try {
      real = fs.realpathSync(value);
    } catch {
      throw invalid(`No such folder: ${value}`);
    }
    if (!inside(root, real)) throw invalid("cwd must be inside the chat's folder.");
    if (!fs.statSync(real).isDirectory()) throw invalid(`Not a folder: ${value}`);
    return real;
  }

  private limitOf(value: unknown): number {
    if (value === undefined || value === null) return DEFAULT_OUTPUT_LIMIT;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw invalid("outputByteLimit must be a whole number of bytes.");
    return Math.min(value, MAX_OUTPUT_LIMIT);
  }
}

/** A job's name for a command: a shell's `-c` script as itself, otherwise the command and its arguments. */
export function commandLabel(command: string, args: readonly string[]): string {
  const shell = /(^|\/)(ba|z|da|k)?sh$/.test(command);
  if (shell && args.length === 2 && /^-l?c$|^-cl$/.test(args[0])) return args[1];
  const quote = (a: string) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);
  return [command, ...args.map(quote)].join(" ");
}
