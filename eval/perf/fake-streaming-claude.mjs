// A stand-in for the `claude` CLI that writes a lot, for chat-stress-bench.mjs:
// no model, no sign-in, no cost. A message is a command:
//   stream <pieces a second> <seconds> [letters a piece] [letters at once first]   text, as a model streams it
//   tools <count> [output letters] [calls a second]        tool calls with results
//   huge <letters>                                         one tool result of that size
//   ask                                                    asks to run a command, and says what was answered
import readline from "node:readline";
import { randomUUID } from "node:crypto";
import { markdown } from "./fake-session.mjs";

const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("2.1.999 (Claude Code)"); process.exit(0); }
if (!args.includes("-p")) {
  // Terminal mode: redraws a status line and adds output, as a busy TUI does.
  let n = 0;
  process.stdin.resume();
  setInterval(() => process.stdout.write(`\r\x1b[2K* Working ${++n}${n % 3 ? "" : `\r\n  \x1b[32m+\x1b[0m const line${n} = compute(${n});`}`), 33);
} else {
  const session = randomUUID();
  const out = (o) => process.stdout.write(`${JSON.stringify({ ...o, session_id: session })}\n`);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let turnNo = 0;
  const asked = new Map();
  const turn = async (line) => {
    const id = `msg_${process.pid}_${++turnNo}`;
    const [cmd, a, b, c, d] = line.trim().split(/\s+/);
    out({ type: "system", subtype: "init", model: "fake", slash_commands: [] });
    const call = (n, size) => {
      const use = `${id}_u${n}`;
      out({ type: "assistant", message: { id: `${id}_${n}`, role: "assistant", model: "fake", content: [{ type: "tool_use", id: use, name: n % 2 ? "Bash" : "Read", input: n % 2 ? { command: `ls src/${n}` } : { file_path: `/repo/src/file${n}.ts` } }] } });
      out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: use, content: "line of output\n".repeat(Math.ceil(size / 15)) }] } });
    };
    if (cmd === "stream") {
      const letters = Number(c) || 5, rate = Number(a), text = Array.from({ length: 400 }, (_, i) => markdown(i)).join("");
      const event = (e) => out({ type: "stream_event", event: e });
      event({ type: "message_start", message: { id } });
      event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      const start = Date.now();
      let sent = 0;
      if (Number(d)) event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: text.repeat(4).slice(0, Number(d)) } });
      while (Date.now() - start < Number(b) * 1000) {
        for (const due = Math.floor(((Date.now() - start) / 1000) * rate); sent < due; sent++) event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: text.slice(sent * letters, (sent + 1) * letters) } });
        await wait(10);
      }
      event({ type: "content_block_stop", index: 0 });
    } else if (cmd === "tools") {
      for (let i = 0; i < Number(a); i++) { call(i, Number(b) || 1000); if (Number(c)) await wait(1000 / Number(c)); }
    } else if (cmd === "huge") call(0, Number(a));
    else if (cmd === "ask") {
      const request_id = randomUUID();
      const answer = new Promise((r) => asked.set(request_id, r));
      out({ type: "control_request", request_id, request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "echo asked" }, tool_use_id: `${id}_ask` } });
      const got = await answer;
      out({ type: "assistant", message: { id: `${id}_t`, role: "assistant", model: "fake", content: [{ type: "text", text: `answered ${got?.behavior}` }] } });
    }
    else out({ type: "assistant", message: { id: `${id}_t`, role: "assistant", model: "fake", content: [{ type: "text", text: "ok" }] } });
    out({ type: "result", subtype: "success", is_error: false, result: "", duration_ms: 5 });
  };
  let last = Promise.resolve();
  readline.createInterface({ input: process.stdin }).on("line", (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.type === "control_request") out({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: m.request?.subtype === "initialize" ? { commands: [], models: [] } : {} } });
    else if (m.type === "control_response") asked.get(m.response?.request_id)?.(m.response?.response);
    else if (m.type === "user") {
      const c = m.message?.content;
      last = last.then(() => turn(typeof c === "string" ? c : (c ?? []).map((p) => p?.text ?? "").join("\n")));
    }
  }).on("close", () => process.exit(0));
}
