import fs from "node:fs";
import { execFile } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import { isAllowedVendorCloudUrl, type CloudFollowUpResult, type CloudTeleportResult } from "../../shared/execution-target";

export interface ClaudeCloudPtyOptions { prompt?: string; selfHostedPool?: string; useLocalBundle?: boolean; model?: string; effort?: string }
export function buildClaudeCloudPtyLaunch(options: ClaudeCloudPtyOptions) {
  const prompt = options.prompt?.trim();
  const model = options.model?.trim();
  const effort = options.effort?.trim();
  if (options.selfHostedPool && !/^ccpool_[A-Za-z0-9_-]+$/.test(options.selfHostedPool)) throw new Error("Invalid self-hosted Claude pool");
  if (!options.selfHostedPool && !prompt) throw new Error("Claude Cloud requires a short task description before starting.");
  const flagArgs = [
    ...(model && model !== "default" ? ["--model", model] : []),
    ...(effort ? ["--effort", effort] : []),
  ];
  // A self-hosted pool dispatch cannot be combined with --cloud <task>.
  const args = options.selfHostedPool
    ? [...flagArgs, "--environment", options.selfHostedPool, ...(prompt ? [prompt] : [])]
    : [...flagArgs, "--cloud", prompt!];
  return { args, env: options.useLocalBundle ? { CCR_FORCE_BUNDLE: "1" } : {} as Record<string, string> };
}
const SESSION = /^session_[A-Za-z0-9_-]+$/;
export function parseClaudeCloudOutput(chunk: string): {
  sessionId?: string;
  url?: string;
  teleportCommand?: string;
  authExpired?: boolean;
  needsConsent?: boolean;
  errorMessage?: string;
} {
  const clean = stripVTControlCharacters(chunk);
  const result: ReturnType<typeof parseClaudeCloudOutput> = {};
  for (const raw of clean.match(/https:\/\/[^\s<>"']+/g) ?? []) {
    const value = raw.replace(/[),.;]+$/, "");
    if (!isAllowedVendorCloudUrl(value)) continue;
    const parsed = new URL(value);
    if (parsed.hostname !== "claude.ai" || parsed.username || parsed.password || (parsed.port && parsed.port !== "443")) continue;
    const match = /^\/code\/(session_[A-Za-z0-9_-]+)\/?$/.exec(parsed.pathname);
    if (match) { result.sessionId = match[1]; result.url = value; }
  }
  const teleport = /\bclaude\s+--teleport\s+(session_[A-Za-z0-9_-]+)/.exec(clean);
  if (teleport) { result.sessionId ??= teleport[1]; result.teleportCommand = `claude --teleport ${teleport[1]}`; }
  if (/auth(?:entication)?[^\n]*(?:expired|expir(?:es|y))|oauth[^\n]*(?:expired|expir)|(?:sign|log)\s*in again|claude auth login/i.test(clean)) result.authExpired = true;
  if (/Upload this repository to Anthropic\?|Do you trust the (?:files|contents) in this folder\?|Yes,\s*upload it|Yes,\s*I trust/i.test(clean)) result.needsConsent = true;
  const noBranch = /Error:\s*Repository has no local branch[^\n]*/i.exec(clean);
  if (noBranch) {
    result.errorMessage = "This folder has no git commits yet. Commit your files first (git add . && git commit -m \"initial\"), then retry.";
  } else {
    const errLine = /^Error:\s*(.+)$/m.exec(clean);
    if (errLine && errLine[1].trim()) result.errorMessage = errLine[1].trim();
  }
  return result;
}

/**
 * Preflights a folder before starting Claude Cloud so folders without a git
 * repo or without an initial commit fail immediately with an actionable
 * message instead of opening a terminal that drops to shell.
 */
export async function checkClaudeCloudRepoReady(cwd: string, runner: ClaudeCloudRunner = run): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await runner("git", ["rev-parse", "--show-toplevel"], { cwd, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
  } catch {
    return { ok: false, error: "Claude Cloud requires a git repository with at least one commit. Initialize git and make a first commit in this folder, then retry." };
  }
  try {
    await runner("git", ["rev-parse", "--verify", "HEAD"], { cwd, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
    return { ok: true };
  } catch {
    return { ok: false, error: "This folder has no git commits yet. Make a first commit (git add . && git commit -m \"initial\") so Claude Cloud can seed your code, then retry." };
  }
}

export type ClaudeCloudRunner = (command: string, args: readonly string[], options: { cwd: string; env?: NodeJS.ProcessEnv }) => Promise<{ stdout: string; stderr: string }>;
const run: ClaudeCloudRunner = (command, args, options) => new Promise((resolve, reject) => {
  const proc = execFile(command, [...args], { ...options, timeout: 180_000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (error) reject(new Error(stderr.trim() || error.message)); else resolve({ stdout, stderr });
  });
  proc.stdin?.end();
});
export interface ClaudeCloudOperationOptions { sessionId: string; cwd: string; command?: string; env?: NodeJS.ProcessEnv; runner?: ClaudeCloudRunner }
function validSession(sessionId: string) { if (!SESSION.test(sessionId)) throw new Error("Invalid Claude cloud session ID"); }
function response(output: string): Record<string, any> {
  const decoded = JSON.parse(output.trim());
  if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) throw new Error("Invalid Claude Cloud response");
  return decoded;
}
function safeUrl(url: unknown): string | undefined {
  if (url === undefined) return undefined;
  if (typeof url !== "string" || !isAllowedVendorCloudUrl(url)) throw new Error("Claude returned an unsafe cloud URL");
  const parsed = new URL(url);
  if (parsed.hostname !== "claude.ai" || parsed.username || parsed.password || (parsed.port && parsed.port !== "443")) throw new Error("Claude returned an unsafe cloud URL");
  return url;
}
export async function sendClaudeCloudFollowUp(options: ClaudeCloudOperationOptions & { text: string }): Promise<CloudFollowUpResult> {
  try {
    validSession(options.sessionId);
    if (!options.text.trim() || options.text.length > 100_000) throw new Error("Invalid follow-up text");
    const output = await (options.runner ?? run)(options.command ?? "claude", ["-p", options.text, "--cloud", options.sessionId, "--output-format", "json"], { cwd: options.cwd, env: options.env });
    const data = response(output.stdout);
    if (data.ok !== true) return { ok: false, error: typeof data.error === "string" ? data.error : "Claude did not queue the follow-up" };
    const sessionId = data.session_id ?? options.sessionId; validSession(sessionId);
    if (sessionId !== options.sessionId) throw new Error("Claude returned a different cloud session ID");
    return { ok: true, status: "queued", sessionId, ...(data.url ? { url: safeUrl(data.url) } : {}) };
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
}
export async function teleportClaudeCloudSession(options: ClaudeCloudOperationOptions): Promise<CloudTeleportResult> {
  const warning = "Bring to Mac runs a model turn and consumes your Claude plan quota. Code is available only when the cloud branch was pushed.";
  try {
    validSession(options.sessionId);
    if (!fs.statSync(options.cwd).isDirectory()) throw new Error("The local repository does not exist");
    const runner = options.runner ?? run;
    await runner("git", ["rev-parse", "--show-toplevel"], { cwd: options.cwd });
    const status = await runner("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: options.cwd, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
    if (status.stdout.trim()) return { ok: false, warning, error: "Bring to Mac requires a clean git checkout. Commit or stash your changes first." };
    const result = await runner(options.command ?? "claude", ["--teleport", options.sessionId, "-p", "Summarize the current state and files changed so we can continue locally.", "--output-format", "json"], { cwd: options.cwd, env: options.env });
    const data = response(result.stdout);
    if (data.is_error === true || data.ok === false) return { ok: false, warning, error: data.error ?? data.result ?? "Claude could not bring this session to Mac" };
    return { ok: true, sessionId: options.sessionId, warning, ...(data.url ? { url: safeUrl(data.url) } : {}) };
  } catch (error) { return { ok: false, warning, error: error instanceof Error ? error.message : String(error) }; }
}
