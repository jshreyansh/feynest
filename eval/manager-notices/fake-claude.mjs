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
//   anything else (PTY)  says so, then logs each line typed to in-<terminal>.jsonl.
//   --mcp-config FILE    starts each MCP server in it, as Claude Code does, and
//                        keeps it running while this runs. Writes
//                        mcp-<terminal>.json: the command, the handshake, the
//                        tools listed and the server's pid. A message (or a
//                        typed line) `mcp:<tool> <json args>` calls that tool
//                        and logs the result (event "mcp").
//
// Every start writes env-<terminal>.json: the terminal id and credential Feynest
// gave it, so e2e.mjs can call Feynest's API as that terminal, as its tools do.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";

const dir = process.env.FAKE_CLAUDE_DIR;
const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("2.1.999 (Claude Code)\n");
  process.exit(0);
}
const id = process.env.FEYNEST_TERMINAL_ID ?? `unknown-${process.pid}`;
const chat = args.includes("-p");
if (dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `env-${id}.json`), JSON.stringify({
    id, token: process.env.FEYNEST_TERMINAL_TOKEN ?? null, portFile: process.env.FEYNEST_PORT_FILE ?? null,
    mode: chat ? "chat" : "terminal", pid: process.pid, startedAt: new Date().toISOString(), args,
  }, null, 2));
}
const log = (o) => dir && fs.appendFileSync(path.join(dir, `in-${id}.jsonl`), `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, ...o })}\n`);

// The MCP servers from --mcp-config, started as Claude Code starts them.
const mcp = (() => {
  const at = args.indexOf("--mcp-config");
  if (at < 0 || !args[at + 1]) return null;
  let config;
  try {
    const value = args[at + 1];
    config = JSON.parse(value.trim().startsWith("{") ? value : fs.readFileSync(value, "utf8"));
  } catch (error) {
    log({ event: "mcp-config-unreadable", error: String(error) });
    return null;
  }
  const [name, server] = Object.entries(config.mcpServers ?? {})[0] ?? [];
  if (!server) return null;
  const child = spawn(server.command, server.args ?? [], { env: { ...process.env, ...(server.env ?? {}) }, stdio: ["pipe", "pipe", "inherit"] });
  const pending = new Map();
  let next = 1;
  let buffered = "";
  child.stdout.on("data", (chunk) => {
    buffered += chunk;
    let nl;
    while ((nl = buffered.indexOf("\n")) >= 0) {
      const line = buffered.slice(0, nl);
      buffered = buffered.slice(nl + 1);
      try {
        const msg = JSON.parse(line);
        pending.get(msg.id)?.(msg);
        pending.delete(msg.id);
      } catch {}
    }
  });
  const request = (method, params) => new Promise((resolve) => {
    const rid = next++;
    pending.set(rid, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: rid, method, params })}\n`);
  });
  const ready = (async () => {
    const init = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-claude", version: "0" } });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    const listed = await request("tools/list", {});
    const report = {
      name, command: server.command, args: server.args ?? [], serverPid: child.pid,
      serverInfo: init.result?.serverInfo ?? null, initError: init.error ?? null,
      instructions: init.result?.instructions?.slice(0, 200) ?? null,
      tools: (listed.result?.tools ?? []).map((t) => t.name),
    };
    if (dir) fs.writeFileSync(path.join(dir, `mcp-${id}.json`), JSON.stringify(report, null, 2));
    return report;
  })();
  const call = async (text) => {
    const m = /^mcp:(\S+)\s*(.*)$/s.exec(text.trim());
    if (!m) return null;
    await ready;
    let argsObj = {};
    try { argsObj = m[2] ? JSON.parse(m[2]) : {}; } catch {}
    const answer = await request("tools/call", { name: m[1], arguments: argsObj });
    const result = { tool: m[1], isError: !!answer.result?.isError || !!answer.error, text: answer.result?.content?.map((c) => c.text).join("\n") ?? answer.error?.message ?? "" };
    log({ event: "mcp", ...result });
    return result;
  };
  return { call, child };
})();

if (!chat) {
  process.stdout.write("fake claude (terminal mode)\r\n");
  // What's typed into the terminal, line by line: a prompt Feynest delivers lands here.
  let typed = "";
  process.stdin.on("data", (chunk) => {
    typed += chunk.toString("utf8").replace(/\x1b\[20[01]~/g, "");
    let end;
    while ((end = typed.search(/[\r\n]/)) >= 0) {
      const line = typed.slice(0, end);
      typed = typed.slice(end + 1);
      if (!line.trim()) continue;
      log({ event: "typed", text: line });
      process.stdout.write(`got: ${line.slice(0, 60)}\r\n`);
      void mcp?.call(line);
    }
  });
  process.stdin.resume();
  setInterval(() => {}, 1 << 30);
} else {
  const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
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
    const called = await mcp?.call(text);
    const reply = called ? `${called.isError ? "Tool error" : "Tool result"}: ${called.text.slice(0, 400)}` : `Noted: ${text.slice(0, 40)}`;
    out({ type: "result", subtype: "success", is_error: false, result: reply, duration_ms: 5, session_id: session });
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
