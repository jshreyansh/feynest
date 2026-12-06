#!/usr/bin/env node
// Stand-in for llama-cli so curator-evidence-blind.ts can run hosted
// baselines with the same prompts and checks. The backend comes from the
// basename of -m: `big-pickle` (OpenCode free model) or `claude-sonnet`
// (Claude Code print mode, user-approved fallback when Big Pickle is limited).
// Neither backend has grammar-constrained decoding, so the runner's
// --json-schema is appended to the prompt as an instruction. Synthetic
// fixtures only; no tools, plugins, MCP servers or saved sessions.
//
// Try once: after a provider error (e.g. HTTP 429 free-usage limit) the shim
// writes <backend>-limited.json in the eval cache and refuses every later
// call without contacting the provider.
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { tmpdir } from "node:os";

const args = process.argv.slice(2);
const arg = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
const prompt = arg("-p");
const schema = arg("--json-schema");
const backend = basename(arg("-m") ?? "");
if (!prompt || !schema) { console.error("shim needs -p and --json-schema"); process.exit(64); }
if (!["big-pickle", "claude-sonnet"].includes(backend)) { console.error(`unknown backend ${backend}`); process.exit(64); }
const cache = resolve(process.env.FEYNEST_CURATOR_EVAL_CACHE ?? join(tmpdir(), "feynest-curator-eval"));
const marker = join(cache, `${backend}-limited.json`);
if (existsSync(marker)) { console.error(`skipped: provider limited earlier (${marker})`); process.exit(3); }

const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("FEYNEST_") && key !== "CLAUDECODE" && !key.startsWith("CLAUDE_CODE_")));
const full = `${prompt}\nRespond with only one JSON object matching this JSON Schema, and nothing else:\n${schema}`;
const at = new Date().toISOString();
let proc, text, error;
if (backend === "big-pickle") {
  Object.assign(env, {
    XDG_CONFIG_HOME: join(cache, "config"), XDG_DATA_HOME: join(cache, "data"),
    XDG_STATE_HOME: join(cache, "state"), XDG_CACHE_HOME: join(cache, "opencode-cache"),
    OPENCODE_DISABLE_PLUGINS: "true", OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission: { "*": "deny" } }),
  });
  const opencode = process.env.OPENCODE_BIN ?? join(process.env.HOME ?? "", ".opencode/bin/opencode");
  proc = spawnSync(opencode, ["run", "--model", "opencode/big-pickle", "--format", "json", full],
    { env, encoding: "utf8", timeout: 55_000, maxBuffer: 1024 * 1024 });
  const events = (proc.stdout ?? "").trim().split("\n").filter(Boolean)
    .map((line) => { try { return JSON.parse(line); } catch { return { type: "unparsed", line }; } });
  error = events.find((event) => event.type === "error")?.error;
  text = events.filter((event) => event.type === "text").map((event) => event.part?.text ?? "").join("");
} else {
  const claude = process.env.CLAUDE_BIN ?? join(process.env.HOME ?? "", ".local/bin/claude");
  proc = spawnSync(claude, ["-p", full, "--model", "sonnet", "--output-format", "json", "--tools", "",
    "--strict-mcp-config", "--no-session-persistence", "--setting-sources", "project",
    "--system-prompt", "You extract text from synthetic data for an evaluation. Reply with JSON only."],
    { env, encoding: "utf8", timeout: 55_000, maxBuffer: 1024 * 1024 });
  let result = {};
  try { result = JSON.parse(proc.stdout ?? ""); } catch { result = { is_error: true, unparsed: (proc.stdout ?? "").slice(-2000) }; }
  if (result.is_error) error = result;
  text = typeof result.result === "string" ? result.result : "";
  if (result.modelUsage) process.stderr.write(`models: ${Object.keys(result.modelUsage).join(",")}\n`);
}
if (error || proc.status !== 0) {
  const detail = error ?? { status: proc.status, signal: proc.signal, stderr: (proc.stderr ?? "").slice(-2000) };
  writeFileSync(marker, JSON.stringify({ at, backend, error: detail }, null, 2), { mode: 0o600 });
  console.error(JSON.stringify(detail));
  process.exit(2);
}
text = text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
const json = text.match(/\{[\s\S]*\}/)?.[0] ?? text;
// Same frame llama-cli prints: an echoed prompt line, a blank line, the reply.
process.stdout.write(`\n> (prompt)\n\n${json.replace(/\s*\n\s*/g, " ")}\n`);
