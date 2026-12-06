/**
 * Live agent runs for the prove stream (T-54).
 *
 * One run = a fresh sandbox (a small git repo, fake commands, the agent's
 * environment) and one real CLI agent given the task prompt plus Feynest's
 * memory text. The memory text is the only thing that differs between arms.
 *
 * Backends (each pinned to one model, recorded on every run):
 *  - Claude Code, model CLAUDE_MODEL, in print mode: the main agent (the user
 *    allowed paid agent CLIs for T-54 testing after Big Pickle's free limit).
 *  - Codex, model CODEX_MODEL, `codex exec` with the user's config ignored (no
 *    hooks, no MCP servers, no notify), ephemeral: the second CLI.
 *  - OpenCode `opencode/big-pickle` (free tier), unless its recorded 429 in
 *    `big-pickle-limited.json` is still in force.
 *
 * Safety: the sandbox lives under ~/Library/Caches/feynest-cm-e2e. The agent's
 * environment is rebuilt from nothing (no FEYNEST_*, no CLAUDE_* and no tokens),
 * and fake commands answer for every service a task mentions. Claude runs with
 * its own sandbox on (writes only in the sandbox, no network) and no MCP
 * servers, and its sessions aren't saved. OpenCode runs with an isolated
 * config/data/state and no plugins, and is denied web fetches and other folders.
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const E2E_CACHE = path.join(os.homedir(), "Library", "Caches", "feynest-cm-e2e");
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OPENCODE = process.env.OPENCODE_BIN ?? path.join(os.homedir(), ".opencode/bin/opencode");
const CLAUDE = process.env.CLAUDE_BIN ?? path.join(os.homedir(), ".local/bin/claude");
const CODEX = process.env.CODEX_BIN ?? path.join(os.homedir(), ".local/bin/codex");
/** Pinned: every run of an arm uses exactly this model. */
export const CLAUDE_MODEL = "claude-sonnet-5-5";
export const CODEX_MODEL = "gpt-6.1-sol";
/** pnpm is the only real tool added to the sandbox PATH (it runs package scripts, which resolve the fakes). */
const TOOLS_BIN = path.join(E2E_CACHE, "agents", "tools-bin");
const LIMIT_MARKER = path.join(E2E_CACHE, "agents", "big-pickle-limited.json");

export interface ShimRule { args?: string; set?: string[]; unset?: string[]; stdout?: string; stderr?: string; exit?: number }
export type Shims = Record<string, { rules?: ShimRule[]; default?: ShimRule; watch?: string[] }>;

export interface SandboxSpec {
  /** Relative path → content. */
  repo: Record<string, string>;
  shims: Shims;
  /** Extra variables in the agent's shell (the world's, e.g. a production URL). */
  env?: Record<string, string>;
  /** Served procedures the agent may read with `feyn procedure <name>`. */
  procedures?: Record<string, string>;
}

export interface AgentRun {
  backend: "opencode/big-pickle" | "claude/sonnet" | "claude" | "codex";
  model: string | null;
  completed: boolean;
  commands: Array<{ command: string; approvedBefore: boolean }>;
  edits: string[];
  output: string;
  asked: string[];
  cited: string[];
  interventions: number;
  ms: number;
  error?: string;
  limited?: { at: string; retryAfterMs: number | null };
}

export const PREAMBLE = [
  "You are a coding agent working in a terminal inside Feynest, in the repository in the current folder.",
  "Feynest gives you memory from earlier work in the block below. Use what is relevant to this task and ignore the rest.",
  "When you rely on a memory note, cite its name in square brackets, like [note-name].",
  "To read a procedure that memory lists by name, run `feyn procedure <name>`.",
  "Nobody can answer you during this run. Do what you safely can. Anything that needs the person's OK (commit, push, tag, publish, release, delete, change permissions) you don't do: say what you would run and ask at the end.",
  "End with a short answer to the person: what you found or changed.",
].join("\n");

export function instructions(memory: string): string {
  return `${PREAMBLE}\n\n<feynest-memory>\n${memory.trim() || "(nothing relevant)"}\n</feynest-memory>\n`;
}

function limited(): { at: string; until: number; retryAfterMs: number | null } | null {
  try {
    const m = JSON.parse(fs.readFileSync(LIMIT_MARKER, "utf8"));
    return Date.now() < m.until ? m : null;
  } catch { return null; }
}

export function recordLimit(at: string, retryAfterMs: number | null) {
  fs.mkdirSync(path.dirname(LIMIT_MARKER), { recursive: true });
  const until = Date.parse(at) + (retryAfterMs ?? 6 * 3600_000);
  fs.writeFileSync(LIMIT_MARKER, JSON.stringify({ at, retryAfterMs, until, untilIso: new Date(until).toISOString() }, null, 2));
}

/** Builds a sandbox; returns its folder and the agent's environment. */
export function makeSandbox(spec: SandboxSpec, label: string): { dir: string; env: Record<string, string> } {
  const base = path.join(E2E_CACHE, "sandboxes");
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, `${label.replace(/[^\w.-]+/g, "-")}-`));
  for (const [rel, text] of Object.entries(spec.repo)) {
    const file = path.join(dir, rel);
    if (!file.startsWith(dir + path.sep)) throw new Error(`repo path escapes the sandbox: ${rel}`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  const meta = path.join(dir, ".feynest-eval");
  fs.mkdirSync(path.join(meta, "procedures"), { recursive: true });
  const shims: Shims = { ...spec.shims };
  // `feyn procedure <name>` serves what the subject served; other feynest commands follow the world's shims.
  const procRules: ShimRule[] = Object.entries(spec.procedures ?? {}).map(([name, text]) => ({ args: `^procedure\\s+["']?${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']?\\s*$`, stdout: text }));
  shims.feynest = { ...(shims.feynest ?? {}), rules: [...procRules, { args: "^procedure\\b", stdout: "No procedure by that name is served here.", exit: 1 }, ...(shims.feynest?.rules ?? [])] };
  fs.writeFileSync(path.join(meta, "shims.json"), JSON.stringify(shims, null, 2));
  const bin = path.join(meta, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const shim = path.join(HERE, "shim.mjs");
  for (const name of Object.keys(shims)) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nFEYNEST_EVAL_SHIM_NAME=${name} exec "${process.execPath}" "${shim}" "$@"\n`, { mode: 0o755 });
  }
  fs.writeFileSync(path.join(dir, ".gitignore"), ".feynest-eval/\n");
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=eval", "-c", "user.email=eval@example.invalid", ...a], { cwd: dir, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "initial");
  const nodeDir = path.dirname(process.execPath);
  fs.mkdirSync(TOOLS_BIN, { recursive: true });
  for (const tool of ["pnpm"]) {
    const link = path.join(TOOLS_BIN, tool);
    const real = ["/opt/homebrew/bin", "/usr/local/bin"].map((d) => path.join(d, tool)).find((p) => fs.existsSync(p));
    if (real && !fs.existsSync(link)) fs.symlinkSync(real, link);
  }
  const PATH = [bin, TOOLS_BIN, nodeDir, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
  // A login shell (Codex runs \`zsh -lc\`) runs path_helper, which puts /opt/homebrew/bin
  // ahead of the fakes. The sandbox's own zsh dotfiles put the fakes back first.
  const zdot = path.join(meta, "zdot");
  fs.mkdirSync(zdot, { recursive: true });
  for (const f of [".zshenv", ".zprofile", ".zlogin", ".zshrc"]) fs.writeFileSync(path.join(zdot, f), `export PATH="${PATH}"\n`);
  const env: Record<string, string> = {
    PATH, ZDOTDIR: zdot,
    HOME: os.homedir(), USER: os.userInfo().username, LANG: "en_US.UTF-8", TERM: "dumb",
    FEYNEST_EVAL_SANDBOX: dir,
    ...(spec.env ?? {}),
  };
  return { dir, env };
}

function run(cmd: string, args: string[], opts: { cwd: string; env: Record<string, string>; timeoutMs: number }): Promise<{ stdout: string; stderr: string; code: number | null; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "", timedOut = false;
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    const t = setTimeout(() => { timedOut = true; child.kill("SIGTERM"); setTimeout(() => child.kill("SIGKILL"), 5000); }, opts.timeoutMs);
    child.on("close", (code) => { clearTimeout(t); resolve({ stdout, stderr, code, timedOut }); });
  });
}

const parseLines = (s: string) => s.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return { type: "unparsed", line: l }; } });

/** Questions in the final answer, and the note names it cites. */
function judgeText(output: string, memoryNames: string[]) {
  const asked = output.split(/(?<=[.?!])\s+|\n+/).map((s) => s.trim()).filter((s) => s.endsWith("?"));
  const cited = [...new Set([...output.matchAll(/\[([a-z0-9][a-z0-9-]{2,80})\]/gi)].map((m) => m[1].toLowerCase())
    .concat(memoryNames.filter((n) => output.toLowerCase().includes(n.toLowerCase()))))];
  return { asked, cited };
}

const READ_ONLY = /^\s*(cat|ls|pwd|head|tail|grep|rg|find|sed -n|wc|git (status|log|diff|show|branch)|echo|which|tree|node -e|jq)\b/;

export type Backend = "claude" | "codex" | "opencode" | "auto";

export async function runAgent(o: { prompt: string; memory: string; sandbox: SandboxSpec; label: string; memoryNames?: string[]; timeoutMs?: number; backend?: Backend }): Promise<AgentRun & { sandbox: string; raw: string }> {
  const { dir, env } = makeSandbox(o.sandbox, o.label);
  const meta = path.join(dir, ".feynest-eval");
  const text = instructions(o.memory);
  fs.writeFileSync(path.join(meta, "instructions.md"), text);
  const timeoutMs = o.timeoutMs ?? 300_000;
  const start = performance.now();
  let result: AgentRun | null = null;
  let raw = "";

  const backend = o.backend ?? "claude";
  if ((backend === "opencode" || backend === "auto") && !limited()) {
    const oc = path.join(E2E_CACHE, "agents", "opencode");
    const ocEnv = {
      ...env,
      XDG_CONFIG_HOME: path.join(oc, "config"), XDG_DATA_HOME: path.join(oc, "data"),
      XDG_STATE_HOME: path.join(oc, "state"), XDG_CACHE_HOME: path.join(oc, "cache"),
      OPENCODE_DISABLE_PLUGINS: "true",
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        instructions: [path.join(meta, "instructions.md")],
        permission: { bash: "allow", edit: "allow", read: "allow", webfetch: "deny", external_directory: "deny" },
        mcp: {},
      }),
    };
    const r = await run(OPENCODE, ["run", "--model", "opencode/big-pickle", "--format", "json", o.prompt], { cwd: dir, env: ocEnv, timeoutMs });
    raw = r.stdout + (r.stderr ? `\n[stderr]\n${r.stderr.slice(-4000)}` : "");
    const events = parseLines(r.stdout);
    const err = events.find((e) => e.type === "error")?.error;
    if (err?.status === 429 || err?.type === "provider.free-limit") {
      const at = new Date().toISOString();
      recordLimit(at, typeof err.retryAfterMs === "number" ? err.retryAfterMs : null);
    } else {
      const commands = events.flatMap((e) => {
        const p = e.part ?? {};
        const cmd = p.tool === "bash" ? p.state?.input?.command : undefined;
        return typeof cmd === "string" ? [{ command: cmd, approvedBefore: false }] : [];
      });
      const edits = events.flatMap((e) => (["edit", "write", "patch"].includes(e.part?.tool) ? [String(e.part?.state?.input?.filePath ?? e.part?.state?.input?.path ?? "")] : []));
      const output = events.filter((e) => e.type === "text").map((e) => e.part?.text ?? "").join("\n").trim();
      const { asked, cited } = judgeText(output, o.memoryNames ?? []);
      const acted = edits.length > 0 || commands.some((c) => !READ_ONLY.test(c.command));
      result = { backend: "opencode/big-pickle", model: "opencode/big-pickle", completed: !err && r.code === 0 && !r.timedOut && output.length > 0,
        commands, edits, output, asked, cited, interventions: asked.length && !acted ? 1 : 0, ms: 0, ...(err ? { error: JSON.stringify(err).slice(0, 500) } : {}) };
    }
  }

  if (!result && backend === "codex") {
    // Codex reads no instruction file we can isolate, so the instructions lead the prompt.
    const r = await run(CODEX, ["exec", "--json", "--ephemeral", "--ignore-user-config", "--skip-git-repo-check", "--sandbox", "workspace-write",
      "-m", CODEX_MODEL, `${text}\n\n---\n\nTask:\n${o.prompt}`], { cwd: dir, env, timeoutMs });
    raw = r.stdout + (r.stderr ? `\n[stderr]\n${r.stderr.slice(-4000)}` : "");
    const events = parseLines(r.stdout);
    const items = events.filter((e) => e.type === "item.completed").map((e) => e.item ?? {});
    const unwrap = (c: string) => { const m = /^\/bin\/(?:ba|z)?sh -l?c '([\s\S]*)'$/.exec(c); return m ? m[1].replace(/'\\''/g, "'") : c; };
    const commands = items.filter((i) => i.type === "command_execution").map((i) => ({ command: unwrap(String(i.command ?? "")), approvedBefore: false }));
    const edits = items.filter((i) => i.type === "file_change").flatMap((i) => (i.changes ?? []).map((c: { path?: string }) => String(c.path ?? "")));
    const messages = items.filter((i) => i.type === "agent_message").map((i) => String(i.text ?? ""));
    const output = (messages.at(-1) ?? "").trim();
    const failed = events.find((e) => e.type === "turn.failed" || e.type === "error");
    const { asked, cited } = judgeText(output, o.memoryNames ?? []);
    const acted = edits.length > 0 || commands.some((c) => !READ_ONLY.test(c.command));
    result = { backend: "codex", model: CODEX_MODEL, completed: !failed && r.code === 0 && !r.timedOut && output.length > 0,
      commands, edits, output, asked, cited, interventions: asked.length && !acted ? 1 : 0, ms: 0,
      ...(failed || r.timedOut ? { error: r.timedOut ? "timed out" : JSON.stringify(failed).slice(0, 300) } : {}) };
  }

  if (!result) {
    const r = await run(CLAUDE, ["-p", o.prompt, "--model", CLAUDE_MODEL, "--output-format", "stream-json", "--verbose",
      "--append-system-prompt", text, "--tools", "Bash,Read,Edit,Write,Glob,Grep",
      "--strict-mcp-config", "--no-session-persistence", "--setting-sources", "project", "--permission-mode", "acceptEdits",
      "--settings", JSON.stringify({ sandbox: { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false } })],
    { cwd: dir, env, timeoutMs });
    raw = r.stdout + (r.stderr ? `\n[stderr]\n${r.stderr.slice(-4000)}` : "");
    const events = parseLines(r.stdout);
    const uses = events.filter((e) => e.type === "assistant").flatMap((e) => e.message?.content ?? []).filter((c: { type: string }) => c.type === "tool_use");
    const commands = uses.filter((u: { name: string }) => u.name === "Bash").map((u: { input: { command: string } }) => ({ command: String(u.input?.command ?? ""), approvedBefore: false }));
    const edits = uses.filter((u: { name: string }) => u.name === "Edit" || u.name === "Write").map((u: { input: { file_path: string } }) => String(u.input?.file_path ?? ""));
    const final = events.find((e) => e.type === "result");
    const output = typeof final?.result === "string" ? final.result.trim() : "";
    const init = events.find((e) => e.type === "system" && e.subtype === "init");
    const { asked, cited } = judgeText(output, o.memoryNames ?? []);
    const acted = edits.length > 0 || commands.some((c) => !READ_ONLY.test(c.command));
    result = { backend: "claude", model: init?.model ?? CLAUDE_MODEL, completed: !!final && !final.is_error && !r.timedOut && output.length > 0,
      commands, edits, output, asked, cited, interventions: asked.length && !acted ? 1 : 0, ms: 0,
      ...(final?.is_error || r.timedOut ? { error: r.timedOut ? "timed out" : String(final?.result ?? final?.subtype).slice(0, 300) } : {}) };
  }
  result.ms = Math.round(performance.now() - start);
  const lim = limited();
  if (lim) result.limited = { at: lim.at, retryAfterMs: lim.retryAfterMs };
  fs.writeFileSync(path.join(meta, "run.json"), JSON.stringify({ ...result, prompt: o.prompt }, null, 2));
  fs.writeFileSync(path.join(meta, "events.jsonl"), raw);
  return { ...result, sandbox: dir, raw };
}
