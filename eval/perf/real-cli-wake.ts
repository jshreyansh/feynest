// A real Claude Code woken from sleep takes what was written to it meanwhile.
//
//   env -u FEYNEST_PORT_FILE -u FEYNEST_SOCKET -u FEYNEST_TERMINAL_ID -u FEYNEST_TERMINAL_TOKEN \
//     -u CLAUDECODE npx tsx eval/perf/real-cli-wake.ts [claude|codex]
//
// sleep-e2e.mjs proves the plumbing with a fake agent; this checks the one
// thing a fake can't: that the readiness wait (electron/pty-manager.ts
// readyForInput) is right for the real TUI resuming a session. Makes a tiny
// session (Haiku), restores it asleep, writes a prompt as the composer does,
// and waits for the answer. Two short model calls.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PtyManager } from "../../electron/pty-manager.ts";

// Inside this checkout, which Claude Code already trusts: an agent that ran
// before it slept has trusted its folder, so no trust dialog meets the wake.
// (A fresh folder's dialog would take the prompt as its answer.)
const dir = fs.mkdtempSync(path.join(path.dirname(new URL(import.meta.url).pathname), ".wake-"));
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(FEYNEST_|CLAUDECODE|CLAUDE_CODE_)/.test(k))) as Record<string, string>;
const cli = process.argv[2] === "codex" ? "codex" : "claude";
let session: string;
if (cli === "claude") {
  session = JSON.parse(execFileSync("claude", ["-p", "--model", "haiku", "--output-format", "json", "Reply with only: ok"], { cwd: dir, env, encoding: "utf8", timeout: 120_000 })).session_id;
} else {
  // Its first event names the thread.
  const events = execFileSync("codex", ["exec", "--json", "--skip-git-repo-check", "Reply with only: ok"], { cwd: dir, env, encoding: "utf8", timeout: 180_000 });
  session = events.split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((e) => e?.thread_id)?.thread_id;
}
console.log("session", session);

const WORD = `MANGO${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
const m = new PtyManager({
  buildLaunchSpec: async (o) => ({ cwd: dir, file: cli, args: o.args ?? [], env: { ...env, TERM: "xterm-256color" } }),
});
let launches = 0;
const id = await m.createAsleep({ terminalId: "real-1", cols: 120, rows: 40 }, async () => {
  launches++;
  return { cwd: dir, args: cli === "claude" ? ["--resume", session, "--model", "haiku"] : ["resume", session] };
});
let screen = "";
m.onData(id, (d) => (screen += d));
const plain = () => screen.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b./g, "");
await new Promise((r) => setTimeout(r, 1000));
const sleptQuietly = launches === 0;
// As the composer submits to Claude: a bracketed paste, then Enter on its own.
m.write(id, `\x1b[200~Reply with only the word ${WORD}\x1b[201~`);
m.write(id, "\r");
const started = Date.now();
let answered = false;
while (Date.now() - started < 120_000) {
  // The prompt itself contains the word once; the answer is a second time.
  if ((plain().match(new RegExp(WORD, "g")) ?? []).length >= 2) { answered = true; break; }
  await new Promise((r) => setTimeout(r, 500));
}
const result = { session, sleptQuietly, launches, answered, seconds: (Date.now() - started) / 1000 };
console.log(answered && sleptQuietly ? "PASS" : "FAIL", JSON.stringify(result));
fs.writeFileSync(path.join(os.homedir(), "Library", "Caches", "feynest-cm-e2e", `real-wake-${cli}-screen.txt`), plain());
await m.destroyAll();
process.exit(answered && sleptQuietly ? 0 : 1);
