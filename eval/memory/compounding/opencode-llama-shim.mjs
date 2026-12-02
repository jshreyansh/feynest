#!/usr/bin/env node
// Stand-in for llama-cli so curator-evidence-blind.ts can run the OpenCode
// Big Pickle baseline with the same prompts and checks. OpenCode has no
// grammar-constrained decoding, so the runner's --json-schema is appended to
// the prompt as an instruction. Synthetic fixtures only; all tool permissions
// are denied and plugins are off.
//
// Try once: after a provider error (e.g. HTTP 429 free-usage limit) the shim
// writes big-pickle-limited.json in the eval cache and refuses every later
// call without contacting the provider.
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const args = process.argv.slice(2);
const arg = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
const prompt = arg("-p");
const schema = arg("--json-schema");
if (!prompt || !schema) { console.error("shim needs -p and --json-schema"); process.exit(64); }
const cache = resolve(process.env.TACIT_CURATOR_EVAL_CACHE ?? join(tmpdir(), "tacit-curator-eval"));
const marker = join(cache, "big-pickle-limited.json");
if (existsSync(marker)) { console.error(`skipped: provider limited earlier (${marker})`); process.exit(3); }

const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("TACIT_")));
Object.assign(env, {
  XDG_CONFIG_HOME: join(cache, "config"), XDG_DATA_HOME: join(cache, "data"),
  XDG_STATE_HOME: join(cache, "state"), XDG_CACHE_HOME: join(cache, "opencode-cache"),
  OPENCODE_DISABLE_PLUGINS: "true", OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission: { "*": "deny" } }),
});
const opencode = process.env.OPENCODE_BIN ?? join(process.env.HOME ?? "", ".opencode/bin/opencode");
const full = `${prompt}\nRespond with only one JSON object matching this JSON Schema, and nothing else:\n${schema}`;
const at = new Date().toISOString();
const proc = spawnSync(opencode, ["run", "--model", "opencode/big-pickle", "--format", "json", full],
  { env, encoding: "utf8", timeout: 55_000, maxBuffer: 1024 * 1024 });
const lines = (proc.stdout ?? "").trim().split("\n").filter(Boolean);
const events = lines.map((line) => { try { return JSON.parse(line); } catch { return { type: "unparsed", line }; } });
const error = events.find((event) => event.type === "error");
if (error || proc.status !== 0) {
  const detail = error?.error ?? { status: proc.status, signal: proc.signal, stderr: (proc.stderr ?? "").slice(-2000) };
  writeFileSync(marker, JSON.stringify({ at, error: detail }, null, 2), { mode: 0o600 });
  console.error(JSON.stringify(detail));
  process.exit(2);
}
const text = events.filter((event) => event.type === "text").map((event) => event.part?.text ?? "").join("")
  .replace(/<think>[\s\S]*?<\/think>/g, "").trim();
const json = text.match(/\{[\s\S]*\}/)?.[0] ?? text;
// Same frame llama-cli prints: an echoed prompt line, a blank line, the reply.
process.stdout.write(`\n> (prompt)\n\n${json.replace(/\s*\n\s*/g, " ")}\n`);
