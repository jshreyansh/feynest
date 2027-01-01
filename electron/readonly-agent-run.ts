/**
 * Runs an installed agent CLI once, read-only, and returns what it printed.
 * Used where Feynest asks a second agent to look at work without letting it
 * touch anything: checking a finished task, reading a change through.
 *
 * Only CLIs that enforce read-only themselves are here. OpenCode has no such
 * mode, so it is never picked: asking it nicely isn't enforcement.
 */
import { spawn } from "node:child_process";
import { locateCommand } from "./agent-detect";

export const READONLY_CLIS = ["claude", "codex", "antigravity"] as const;
export type ReadonlyCli = (typeof READONLY_CLIS)[number];

export const AGENT_LABELS: Record<string, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity", opencode: "OpenCode" };

export interface ReadonlyRunSpec {
  cli: string;
  prompt: string;
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
}
export interface ReadonlyRunResult {
  stdout: string;
  exitCode: number | null;
}

const MAX_OUTPUT = 1024 * 1024;
const KILL_GRACE_MS = 300;
const binary = (cli: string) => (cli === "antigravity" ? "agy" : cli);
const isReadonlyCli = (cli: string): cli is ReadonlyCli => (READONLY_CLIS as readonly string[]).includes(cli);

/** Bounded FIFO concurrency gate shared by background read-only CLI jobs (verifier, map, walkthrough). */
export class ReadonlyWorkQueue {
  private active = 0;
  private readonly waiters: Array<{
    signal?: AbortSignal;
    start: () => void;
    cancel: () => void;
  }> = [];

  constructor(private readonly maxConcurrent = 2) {}

  get inFlight(): number {
    return this.active;
  }

  get queued(): number {
    return this.waiters.length;
  }

  async run<T>(task: (signal?: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) throw new Error("Cancelled.");
    await this.acquire(signal);
    try {
      if (signal?.aborted) throw new Error("Cancelled.");
      return await task(signal);
    } finally {
      this.release();
    }
  }

  private acquire(signal?: AbortSignal): Promise<void> {
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const entry = {
        signal,
        start: () => {
          signal?.removeEventListener("abort", onAbort);
          this.active += 1;
          resolve();
        },
        cancel: () => {
          signal?.removeEventListener("abort", onAbort);
          reject(new Error("Cancelled."));
        },
      };
      const onAbort = () => {
        const idx = this.waiters.indexOf(entry);
        if (idx >= 0) this.waiters.splice(idx, 1);
        entry.cancel();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiters.push(entry);
    });
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    while (this.active < this.maxConcurrent && this.waiters.length > 0) {
      const next = this.waiters.shift()!;
      if (next.signal?.aborted) continue;
      next.start();
    }
  }
}

export const readonlyQueue = new ReadonlyWorkQueue(2);

/** The arguments that make each CLI answer once and change nothing; null for one that can't promise that. */
export function readonlyArgs(cli: string, prompt: string): string[] | null {
  if (cli === "claude") return ["-p", prompt, "--output-format", "text", "--permission-mode", "plan"];
  if (cli === "codex") return ["exec", "--sandbox", "read-only", prompt];
  if (cli === "antigravity") return ["-p", prompt, "--mode", "plan", "--sandbox"];
  return null;
}

/** The read-only CLIs installed here, in no order of preference. */
export async function installedReadonlyClis(): Promise<string[]> {
  const found = await Promise.all(READONLY_CLIS.map(async (cli) => ((await locateCommand(binary(cli))) ? cli : null)));
  return found.filter((c) => c !== null);
}

function killProcessTree(pid: number | undefined, signal: NodeJS.Signals, child: { kill: (sig?: NodeJS.Signals) => boolean }): void {
  if (pid && process.platform !== "win32") {
    try {
      process.kill(-pid, signal);
    } catch {
      /* process group already gone */
    }
  }
  try {
    child.kill(signal);
  } catch {
    /* process already gone */
  }
}

export async function runReadonlyAgent(spec: ReadonlyRunSpec): Promise<ReadonlyRunResult> {
  if (spec.signal?.aborted) throw new Error("Cancelled.");
  const args = readonlyArgs(spec.cli, spec.prompt);
  if (!args || !isReadonlyCli(spec.cli)) throw new Error(`${AGENT_LABELS[spec.cli] ?? spec.cli} can't be held to read-only.`);
  const located = await locateCommand(binary(spec.cli));
  if (!located) throw new Error(`${AGENT_LABELS[spec.cli]} isn't installed.`);
  if (spec.signal?.aborted) throw new Error("Cancelled.");

  return new Promise((resolve, reject) => {
    const child = spawn(located.path, [...located.prefixArgs, ...args], {
      cwd: spec.cwd,
      env: located.env,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });
    // Codex waits on an open stdin for more of the prompt.
    child.stdin?.end();

    let settled = false;
    let stopReason: "timeout" | "abort" | "overflow" | null = null;
    let stdoutBytes = 0;
    const chunks: Buffer[] = [];
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    let deadlineTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (deadlineTimer) {
        clearTimeout(deadlineTimer);
        deadlineTimer = null;
      }
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
      spec.signal?.removeEventListener("abort", onAbort);
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const finishOk = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ stdout: Buffer.concat(chunks).toString("utf8"), exitCode });
    };

    const reasonError = (reason: "timeout" | "abort" | "overflow") => {
      if (reason === "abort") return new Error("Cancelled.");
      if (reason === "overflow") return new Error("Output exceeded the 1 MB limit.");
      const mins = Math.max(1, Math.round(spec.timeoutMs / 60_000));
      return new Error(spec.timeoutMs < 60_000 ? `It took longer than ${spec.timeoutMs} ms.` : `It took longer than ${mins} minutes.`);
    };

    const terminate = (reason: "timeout" | "abort" | "overflow") => {
      if (stopReason) return;
      stopReason = reason;
      if (deadlineTimer) {
        clearTimeout(deadlineTimer);
        deadlineTimer = null;
      }
      killProcessTree(child.pid, "SIGTERM", child);
      killTimer = setTimeout(() => {
        killProcessTree(child.pid, "SIGKILL", child);
        child.stdout?.destroy();
        child.stderr?.destroy();
        fail(reasonError(reason));
      }, KILL_GRACE_MS);
      killTimer.unref?.();
    };

    const onAbort = () => terminate("abort");
    spec.signal?.addEventListener("abort", onAbort, { once: true });

    if (spec.timeoutMs > 0) {
      deadlineTimer = setTimeout(() => terminate("timeout"), spec.timeoutMs);
      deadlineTimer.unref?.();
    }

    child.stdout?.on("data", (buf: Buffer) => {
      if (stopReason) return;
      stdoutBytes += buf.length;
      if (stdoutBytes > MAX_OUTPUT) {
        terminate("overflow");
        return;
      }
      chunks.push(buf);
    });
    // Drain stderr so a chatty CLI never deadlocks on a full pipe buffer.
    child.stderr?.resume();

    child.on("error", (err) => fail(stopReason ? reasonError(stopReason) : err));
    child.on("close", (code) => {
      if (stopReason) {
        // Ensure any remaining process-group descendants are terminated before rejecting.
        killProcessTree(child.pid, "SIGKILL", child);
        fail(reasonError(stopReason));
        return;
      }
      finishOk(code);
    });
  });
}

/** The last JSON object an agent printed, or null. Agents wrap it in prose and fences. */
export function lastJsonObject(output: string): Record<string, unknown> | null {
  const text = output.slice(-MAX_OUTPUT);
  const end = text.lastIndexOf("}");
  if (end < 0) return null;
  // Tried from the outermost opening brace in, so a nested object is never taken for the whole.
  let tries = 0;
  for (let at = text.indexOf("{"); at >= 0 && at < end && tries < 200; at = text.indexOf("{", at + 1), tries += 1) {
    try {
      const parsed: unknown = JSON.parse(text.slice(at, end + 1));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      /* not from here */
    }
  }
  return null;
}
