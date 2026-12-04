// A stand-in for the `claude` CLI, for e2e.mjs: no model, no sign-in, no cost.
//
// The app runs it exactly as it runs Claude Code (same resolution on PATH,
// same `--version` check, same flags and environment), so the real ChatEngine
// and Claude stream-json driver talk to it. What it does:
//
//   --version            prints a version, as Claude Code does
//   -p (chat mode)       speaks stream-json: answers `initialize`, and for each
//                        user line logs it to in-<terminal>.jsonl, then replies
//                        (system init, one assistant text, a success result).
//                        While hold-<terminal> exists, a turn stays open until
//                        the file is removed, like an agent still working.
//   anything else (PTY)  says so and waits.
//
// Every start writes env-<terminal>.json: the terminal id and credential Tacit
// gave it, so e2e.mjs can call Tacit's API as that terminal, as its tools do.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { randomUUID } from "node:crypto";

const dir = process.env.FAKE_CLAUDE_DIR;
const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("2.1.999 (Claude Code)\n");
  process.exit(0);
}
const id = process.env.TACIT_TERMINAL_ID ?? `unknown-${process.pid}`;
const chat = args.includes("-p");
if (dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `env-${id}.json`), JSON.stringify({
    id, token: process.env.TACIT_TERMINAL_TOKEN ?? null, portFile: process.env.TACIT_PORT_FILE ?? null,
    mode: chat ? "chat" : "terminal", pid: process.pid, startedAt: new Date().toISOString(), args,
  }, null, 2));
}
if (!chat) {
  process.stdout.write("fake claude (terminal mode)\r\n");
  process.stdin.resume();
  setInterval(() => {}, 1 << 30);
} else {
  const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
  const log = (o) => dir && fs.appendFileSync(path.join(dir, `in-${id}.jsonl`), `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, ...o })}\n`);
  const session = randomUUID();
  let n = 0;
  // One turn at a time, like Claude Code: what arrives mid-turn is its own next turn.
  const queue = [];
  let busy = false;
  const textOf = (msg) => {
    const c = msg?.message?.content;
    return typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => p?.text ?? "").join("\n") : "";
  };
  const turn = async (text) => {
    const m = `msg_fake_${process.pid}_${++n}`;
    out({ type: "system", subtype: "init", session_id: session, model: "fake", slash_commands: [] });
    out({ type: "assistant", message: { id: m, role: "assistant", model: "fake", content: [{ type: "text", text: "On it." }] }, session_id: session });
    const hold = dir && path.join(dir, `hold-${id}`);
    if (hold && fs.existsSync(hold)) {
      log({ event: "holding" });
      while (fs.existsSync(hold)) await new Promise((r) => setTimeout(r, 150));
      log({ event: "released" });
    }
    out({ type: "result", subtype: "success", is_error: false, result: `Noted: ${text.slice(0, 40)}`, duration_ms: 5, session_id: session });
  };
  const pump = async () => {
    if (busy) return;
    busy = true;
    while (queue.length) await turn(queue.shift());
    busy = false;
  };
  readline.createInterface({ input: process.stdin }).on("line", (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.type === "control_request") {
      const subtype = msg.request?.subtype;
      out({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: subtype === "initialize" ? { commands: [], models: [] } : {} } });
      return;
    }
    if (msg.type === "user") {
      const text = textOf(msg);
      log({ event: "user", text, queued: busy });
      queue.push(text);
      void pump();
    }
  }).on("close", () => process.exit(0));
}
