/**
 * Runs an installed agent CLI once, read-only, and returns what it printed.
 * Used where Feynest asks a second agent to look at work without letting it
 * touch anything: checking a finished task, reading a change through.
 *
 * Only CLIs that enforce read-only themselves are here. OpenCode has no such
 * mode, so it is never picked: asking it nicely isn't enforcement.
 */
import { execFile } from "node:child_process";
import { locateCommand } from "./agent-detect";

export const READONLY_CLIS = ["claude", "codex", "antigravity"] as const;
export type ReadonlyCli = (typeof READONLY_CLIS)[number];

export const AGENT_LABELS: Record<string, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity", opencode: "OpenCode" };

export interface ReadonlyRunSpec {
  cli: string;
  prompt: string;
  cwd: string;
  timeoutMs: number;
}
export interface ReadonlyRunResult {
  stdout: string;
  exitCode: number | null;
}

const MAX_OUTPUT = 1024 * 1024;
const binary = (cli: string) => (cli === "antigravity" ? "agy" : cli);
const isReadonlyCli = (cli: string): cli is ReadonlyCli => (READONLY_CLIS as readonly string[]).includes(cli);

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

export async function runReadonlyAgent(spec: ReadonlyRunSpec): Promise<ReadonlyRunResult> {
  const args = readonlyArgs(spec.cli, spec.prompt);
  if (!args || !isReadonlyCli(spec.cli)) throw new Error(`${AGENT_LABELS[spec.cli] ?? spec.cli} can't be held to read-only.`);
  const located = await locateCommand(binary(spec.cli));
  if (!located) throw new Error(`${AGENT_LABELS[spec.cli]} isn't installed.`);
  return new Promise((resolve, reject) => {
    const child = execFile(
      located.path,
      [...located.prefixArgs, ...args],
      { cwd: spec.cwd, env: located.env, timeout: spec.timeoutMs, maxBuffer: MAX_OUTPUT, encoding: "utf8" },
      (error, stdout) => {
        if (error?.killed) reject(new Error(`It took longer than ${Math.round(spec.timeoutMs / 60_000)} minutes.`));
        else if (error && typeof error.code !== "number") reject(error);
        else resolve({ stdout, exitCode: error ? Number(error.code) : 0 });
      },
    );
    // Codex waits on an open stdin for more of the prompt.
    child.stdin?.end();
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
