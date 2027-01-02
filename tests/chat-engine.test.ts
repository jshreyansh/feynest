import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { ChatEngine, appendEvent, chatAgentCommand, chatSettingsChange, keptMode, mergeDiskAndLiveTranscript, type ChatEngineDeps } from "../electron/manager-chat/chat-engine";
import { FALLBACK_DISABLED } from "../shared/chat-failure";
import type { ChatEvent } from "../shared/chat-events";
import type { ChatJob } from "../shared/chat-jobs";
import type { ChatTurn } from "../shared/agent-activity";
import { replayChat } from "../shared/chat-transcript";

/** What Feynest wrote to Claude after asking what it offers (the initialize request it sends at start). */
function sentToClaude(child: { written: string[] }): Array<Record<string, any>> {
  return child.written.map((l) => JSON.parse(l)).filter((m) => !(m.type === "control_request" && m.request?.subtype === "initialize"));
}

/** A stand-in agent process: what Feynest writes is kept, what it prints is ours to feed. */
class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  written: string[] = [];
  killed = false;
  onWrite: (line: string) => void = () => {};
  stdin = new Writable({
    write: (chunk, _enc, done) => {
      for (const line of chunk.toString().split("\n").filter(Boolean)) {
        this.written.push(line);
        this.onWrite(line);
      }
      done();
    },
  });
  kill() {
    this.killed = true;
    this.emit("exit", null);
    return true;
  }
  print(line: string | object) {
    this.stdout.write(`${typeof line === "string" ? line : JSON.stringify(line)}\n`);
  }
}

function setup(
  agent: "claude" | "codex" | "opencode",
  sessionId: string | null = null,
  loadHistory?: (agent: "claude" | "codex" | "opencode", sessionId: string) => Promise<ChatEvent[] | null>,
  deps: Partial<ChatEngineDeps> = {},
) {
  const logged: string[] = [];
  const child = new FakeChild();
  const spawned: Array<{ command: string; args: readonly string[]; cwd?: string; env?: Record<string, string> }> = [];
  const events: ChatEvent[] = [];
  const turnsEnded: Array<string | null> = [];
  const turns: ChatTurn[] = [];
  const engine = new ChatEngine({
    spawn: (command, args, options) => {
      spawned.push({ command, args, cwd: options.cwd as string, env: options.env as Record<string, string> });
      return child as unknown as ChildProcessWithoutNullStreams;
    },
    prepare: async (req) => ({ command: req.agent, bridgeArgs: ["--mcp-config", "/tmp/feynest-mcp-t1.json"], env: { FEYNEST_TERMINAL_ID: req.terminalId } }),
    onEvent: (_id, event) => events.push(event),
    onTurn: (id, turn) => {
      turns.push(turn);
      if (turn.state === "ended") turnsEnded.push(engine.sessionIdOf(id));
    },
    now: () => new Date("2026-10-17T12:00:00Z"),
    log: (line) => logged.push(line),
    ...(loadHistory ? { loadHistory } : {}),
    ...deps,
  });
  const started = engine.start({ terminalId: "t1", agent, cwd: "/repo", sessionId });
  return { child, spawned, events, turns, turnsEnded, engine, started, logged };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("discovery respects live chat session owners even without a PTY", async () => {
  const { engine, started } = setup("claude", "manager-session");
  await started;
  assert.deepEqual([...engine.sessionsHeldByOthers("claude", "new-terminal")], ["manager-session"]);
  assert.deepEqual([...engine.sessionsHeldByOthers("claude", "t1")], []);
  assert.deepEqual([...engine.sessionsHeldByOthers("codex", null)], []);
  engine.stop("t1");
  assert.deepEqual([...engine.sessionsHeldByOthers("claude", null)], [], "a stopped chat no longer holds its session");
});

test("Claude starts in stream-json with approvals routed to Feynest, the bridge, and the session to resume", async () => {
  const { spawned, started } = setup("claude", "sess-1");
  await started;
  assert.equal(spawned[0].command, "claude");
  assert.deepEqual(spawned[0].args, [
    "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--include-partial-messages", "--verbose",
    "--permission-prompt-tool", "stdio", "--resume", "sess-1", "--mcp-config", "/tmp/feynest-mcp-t1.json",
  ]);
  assert.equal(spawned[0].cwd, "/repo");
  assert.equal(spawned[0].env?.FEYNEST_TERMINAL_ID, "t1");
});

test("what Claude prints becomes the chat, and its turn end reaches telemetry with the session", async () => {
  const { child, events, turnsEnded, engine, started } = setup("claude");
  await started;
  for (const line of fs.readFileSync(path.join(import.meta.dirname, "fixtures/claude-stream/reply.jsonl"), "utf-8").split("\n").filter(Boolean)) {
    child.print(line);
  }
  await tick();
  assert.ok(events.some((e) => e.kind === "text_delta"));
  assert.deepEqual(turnsEnded, ["423fcc3d-6923-4bbf-82da-b679c92aff85"]);
  assert.equal(engine.sessionIdOf("t1"), "423fcc3d-6923-4bbf-82da-b679c92aff85");
  // A window catching up gets the same conversation, deltas merged.
  const snapshot = engine.snapshot("t1");
  assert.ok(snapshot.length <= events.length);
});

test("a message is written to Claude's stdin and shown at once as the person's", async () => {
  const { child, events, engine, started } = setup("claude");
  await started;
  assert.equal(engine.send("t1", "hello"), true);
  assert.deepEqual(sentToClaude(child)[0], { type: "user", message: { role: "user", content: [{ type: "text", text: "hello" }] } });
  const shown = events.find((e) => e.kind === "user_message");
  assert.ok(shown && shown.kind === "user_message" && shown.text === "hello" && shown.at === "2026-10-17T12:00:00.000Z");
  assert.equal(engine.send("nobody", "hi"), false);
});

test("Stop interrupts Claude, and the turn it ends reads as interrupted", async () => {
  const { child, events, engine, started } = setup("claude");
  await started;
  engine.interrupt("t1");
  const req = sentToClaude(child)[0];
  assert.equal(req.type, "control_request");
  assert.deepEqual(req.request, { subtype: "interrupt" });
  child.print({ type: "result", subtype: "success", is_error: false });
  await tick();
  const ended = events.find((e) => e.kind === "turn_ended");
  assert.ok(ended && ended.kind === "turn_ended" && ended.outcome === "interrupted");
});

test("an approval is answered with the tool's own input, and 'always' passes on Claude's suggested rule", async () => {
  const { child, events, engine, started } = setup("claude");
  await started;
  const suggestions = [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "git push:*" }], behavior: "allow", destination: "localSettings" }];
  child.print({ type: "control_request", request_id: "r1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "git push" }, permission_suggestions: suggestions } });
  child.print({ type: "control_request", request_id: "r2", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "rm -rf build" } } });
  await tick();
  assert.equal(events.filter((e) => e.kind === "approval_request").length, 2);
  engine.answer("t1", "r1", "allow_always");
  engine.answer("t1", "r2", "deny");
  const [always, deny] = sentToClaude(child);
  assert.deepEqual(always.response.response, { behavior: "allow", updatedInput: { command: "git push" }, updatedPermissions: suggestions });
  assert.equal(always.response.request_id, "r1");
  assert.equal(deny.response.response.behavior, "deny");
  assert.equal(events.filter((e) => e.kind === "approval_settled").length, 2);
});

test("a Claude that fails to start says why, from what it printed", async () => {
  const { child, events, engine, started } = setup("claude");
  await started;
  child.stderr.write("Error: invalid API key\n");
  await tick();
  child.emit("exit", 1);
  const exited = events.find((e) => e.kind === "exited");
  assert.ok(exited && exited.kind === "exited" && exited.code === 1 && exited.error === "Error: invalid API key");
  assert.equal(engine.isRunning("t1"), false);
  assert.equal(engine.send("t1", "hi"), false);
});

test("Claude and Codex stopped by Feynest leave without a failure; a crash still says why", async () => {
  // Switching a tile back to its terminal stops the chat's agent with SIGTERM
  // (exit 143). The chat used to show "Claude exited with code 143".
  for (const agent of ["claude", "codex"] as const) {
    const stopped = setup(agent);
    if (agent === "codex") codexServer(stopped.child);
    stopped.child.kill = () => true;
    await stopped.started;
    await tick();
    stopped.engine.stop("t1");
    stopped.child.emit("exit", 143);
    assert.deepEqual(stopped.events.at(-1), { kind: "exited", code: null }, agent);

    const crashed = setup(agent);
    if (agent === "codex") codexServer(crashed.child);
    await crashed.started;
    await tick();
    crashed.child.stderr.write("boom\n");
    await tick();
    crashed.child.emit("exit", 1);
    // Ended unasked (T-107): marked so, with its words classified.
    assert.deepEqual(crashed.events.at(-1), { kind: "exited", code: 1, error: "boom", unexpected: true, failure: { kind: "crashed", raw: "boom", code: 1, exited: true, actions: ["restart", "open_terminal", "copy_diagnostics"] } }, agent);

    // Exiting cleanly but unasked is no less a failure: the chat can't go on.
    const quiet = setup(agent);
    if (agent === "codex") codexServer(quiet.child);
    await quiet.started;
    await tick();
    quiet.child.emit("exit", 0, null);
    const last = quiet.events.at(-1);
    assert.ok(last?.kind === "exited" && last.unexpected === true && last.code === 0, agent);
    assert.match(last.error ?? "", /exited with code 0 without being asked to/, agent);
    assert.equal(replayChat(quiet.events).problem?.kind, "crashed", agent);
  }
});

/** A fake Codex app-server: answers the handshake and records requests. */
function codexServer(child: FakeChild, opts: { threadId?: string } = {}) {
  const requests: Array<{ id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown }> = [];
  child.onWrite = (line) => {
    const msg = JSON.parse(line);
    requests.push(msg);
    if (msg.method === "initialize") child.print({ id: msg.id, result: { platformOs: "macos" } });
    if (msg.method === "thread/start" || msg.method === "thread/resume") {
      child.print({ id: msg.id, result: { thread: { id: opts.threadId ?? "thread-1" }, model: "gpt-5.3", reasoningEffort: "medium", approvalPolicy: "on-request", sandbox: { type: "workspaceWrite" } } });
    }
    if (msg.method === "model/list") {
      child.print({ id: msg.id, result: { data: [{ model: "gpt-5.3", displayName: "GPT-5.3", hidden: false, isDefault: true, defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "medium" }, { reasoningEffort: "high" }] }] } });
    }
    if (msg.method === "turn/start" || msg.method === "turn/steer" || msg.method === "turn/interrupt") child.print({ id: msg.id, result: {} });
  };
  return requests;
}

test("Codex starts app-server with the bridge, opens a thread in the terminal's folder, then sends what was typed meanwhile", async () => {
  const { child, spawned, events, engine, started } = setup("codex");
  const requests = codexServer(child);
  await started;
  assert.deepEqual(spawned[0].args, ["app-server", "--mcp-config", "/tmp/feynest-mcp-t1.json"]);
  engine.send("t1", "early message");
  for (let i = 0; i < 10; i++) await tick();
  assert.deepEqual(requests.map((r) => r.method).filter(Boolean), ["initialize", "initialized", "thread/start", "model/list", "account/rateLimits/read", "turn/start"]);
  assert.deepEqual(requests.find((r) => r.method === "thread/start")?.params, { cwd: "/repo" });
  assert.deepEqual(requests.find((r) => r.method === "turn/start")?.params, {
    threadId: "thread-1",
    input: [{ type: "text", text: "early message", text_elements: [] }],
  });
  assert.ok(events.some((e) => e.kind === "session" && e.sessionId === "thread-1"));
});

test("Codex resumes the terminal's thread, steers a running turn, and is interrupted by turn id", async () => {
  const { child, engine, started } = setup("codex", "thread-9");
  const requests = codexServer(child, { threadId: "thread-9" });
  await started;
  for (let i = 0; i < 6; i++) await tick();
  assert.deepEqual(requests.find((r) => r.method === "thread/resume")?.params, { threadId: "thread-9", cwd: "/repo" });
  child.print({ method: "turn/started", params: { threadId: "thread-9", turn: { id: "turn-1", status: "inProgress" } } });
  await tick();
  engine.send("t1", "also check e2e");
  for (let i = 0; i < 4; i++) await tick();
  const steer = requests.find((r) => r.method === "turn/steer");
  assert.equal(steer?.params?.expectedTurnId, "turn-1");
  engine.interrupt("t1");
  await tick();
  assert.deepEqual(requests.find((r) => r.method === "turn/interrupt")?.params, { threadId: "thread-9", turnId: "turn-1" });
});

test("Codex approvals are answered by id in its words; requests Feynest can't show are refused, not left hanging", async () => {
  const { child, events, engine, started } = setup("codex");
  const requests = codexServer(child);
  await started;
  for (let i = 0; i < 6; i++) await tick();
  child.print({ id: 41, method: "item/commandExecution/requestApproval", params: { itemId: "e1", command: "git push", threadId: "thread-1", turnId: "u", startedAtMs: 0 } });
  child.print({ id: 42, method: "account/chatgptAuthTokens/refresh", params: {} });
  await tick();
  assert.ok(events.some((e) => e.kind === "approval_request" && e.requestId === "codex-41"));
  const refused = requests.find((r) => r.id === 42);
  assert.ok(refused && refused.error, "the unknown request got an error back");
  engine.answer("t1", "codex-41", "allow_once");
  assert.deepEqual(requests.find((r) => r.id === 41)?.result, { decision: "accept" });
});

test("streaming deltas of one block are merged in the kept events", () => {
  const events: ChatEvent[] = [];
  appendEvent(events, { kind: "block_start", key: "k", block: "text" });
  appendEvent(events, { kind: "text_delta", key: "k", text: "Hel" });
  appendEvent(events, { kind: "text_delta", key: "k", text: "lo" });
  appendEvent(events, { kind: "text_delta", key: "other", text: "x" });
  assert.deepEqual(events.map((e) => (e.kind === "text_delta" ? e.text : e.kind)), ["block_start", "Hello", "x"]);
});

test("a second start while the agent runs starts nothing new", async () => {
  const { spawned, engine, started } = setup("claude");
  await started;
  await engine.start({ terminalId: "t1", agent: "claude", cwd: "/repo", sessionId: null });
  assert.equal(spawned.length, 1);
  engine.stop("t1");
  assert.equal(engine.isRunning("t1"), false);
});

test("a resumed chat opens on the session's history from the agent's record", async () => {
  const history: ChatEvent[] = [
    { kind: "user_message", id: "h1", text: "said in the terminal", at: "2026-10-17T11:00:00Z" },
    { kind: "block_start", key: "h0", block: "text" },
    { kind: "block_done", key: "h0", text: "noted" },
    { kind: "turn_ended", outcome: "success" },
  ];
  const asked: Array<[string, string]> = [];
  const { engine, started } = setup("claude", "sess-9", async (agent, id) => {
    asked.push([agent, id]);
    return history;
  });
  await started;
  assert.deepEqual(asked, [["claude", "sess-9"]]);
  // Restored conversation is unchanged; the new driver contributes fresh
  // context policy/capabilities after it, rather than trusting recorded ones.
  const snapshot = engine.snapshot("t1");
  assert.deepEqual(snapshot.slice(0, history.length), history);
  assert.deepEqual(snapshot.slice(history.length), [
    { kind: "context_policy", policy: { mode: "auto", threshold: 300_000 } },
    { kind: "context_controls", controls: { compact: false } },
  ]);
  engine.send("t1", "and now in the chat");
  assert.equal(engine.snapshot("t1").length, snapshot.length + 1);
});

test("history replaces what the chat held, and an unreadable record keeps it and says why", async () => {
  let fail = false;
  const { engine, started, logged } = setup("claude", "sess-9", async () => {
    if (fail) throw new Error("EACCES");
    return [{ kind: "user_message", id: "h1", text: "from the record", at: "2026-10-17T11:00:00Z" }];
  });
  await started;
  engine.send("t1", "typed in the chat");
  engine.stop("t1");
  await engine.start({ terminalId: "t1", agent: "claude", cwd: "/repo", sessionId: "sess-9" });
  assert.deepEqual(engine.snapshot("t1").map((e) => (e.kind === "user_message" ? e.text : e.kind)), ["from the record", "context_policy", "context_controls", "queue"]);

  engine.send("t1", "kept");
  engine.stop("t1");
  fail = true;
  await engine.start({ terminalId: "t1", agent: "claude", cwd: "/repo", sessionId: "sess-9" });
  const said = engine.snapshot("t1").flatMap((e) => (e.kind === "user_message" ? [e.text] : []));
  assert.deepEqual(said, ["from the record"]);
  // Neither message shows in the record: both are kept, for the person to send again or drop.
  assert.deepEqual(engine.transcriptOf("t1")?.queue.items.map((i) => [i.text, i.held]), [["typed in the chat", "unconfirmed"], ["kept", "unconfirmed"]]);
  assert.ok(logged.some((line) => line.includes("unreadable") && line.includes("EACCES")));
});

test("a new chat with no session reads no history", async () => {
  let asked = false;
  const { started } = setup("claude", null, async () => {
    asked = true;
    return [];
  });
  await started;
  assert.equal(asked, false);
});

test("Claude: Always allow covers the next ask for that tool (or that exact command) without asking again", async () => {
  const { child, events, engine, started } = setup("claude");
  await started;
  const ask = (id: string, tool: string, input: object) =>
    child.print({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name: tool, input } });
  ask("r1", "mcp__feynest__update_task", { id: "a" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(events.filter((e) => e.kind === "approval_request").length, 1);
  engine.answer("t1", "r1", "allow_always");
  ask("r2", "mcp__feynest__update_task", { id: "b" });
  ask("r3", "Bash", { command: "npm test" });
  await new Promise((r) => setTimeout(r, 10));
  // The second update_task was answered for you; the shell command still asks.
  assert.deepEqual(events.filter((e) => e.kind === "approval_request").map((e) => (e as { requestId: string }).requestId), ["r1", "r3"]);
  assert.ok(child.written.some((l) => l.includes('"request_id":"r2"') && l.includes('"behavior":"allow"')));
  engine.answer("t1", "r3", "allow_always");
  ask("r4", "Bash", { command: "npm test" });
  ask("r5", "Bash", { command: "rm -rf build" });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(events.filter((e) => e.kind === "approval_request").map((e) => (e as { requestId: string }).requestId), ["r1", "r3", "r5"]);
});

test("Claude: Always allow on an MCP tool with no suggested rule keeps that tool in the folder's settings, so the next chat doesn't ask", async () => {
  const { child, engine, started } = setup("claude");
  await started;
  child.print({ type: "control_request", request_id: "r1", request: { subtype: "can_use_tool", tool_name: "mcp__feynest__list_tasks", input: {} } });
  child.print({ type: "control_request", request_id: "r2", request: { subtype: "can_use_tool", tool_name: "Write", input: { file_path: "/repo/a" } } });
  await tick();
  engine.answer("t1", "r1", "allow_always");
  engine.answer("t1", "r2", "allow_always");
  const [mcp, write] = sentToClaude(child);
  assert.deepEqual(mcp.response.response.updatedPermissions, [
    { type: "addRules", rules: [{ toolName: "mcp__feynest__list_tasks" }], behavior: "allow", destination: "localSettings" },
  ]);
  // Claude's own tools keep only what Claude suggests: none here, so nothing is written down.
  assert.equal(write.response.response.updatedPermissions, undefined);
  assert.equal(write.response.response.behavior, "allow");
});

test("the mode picked is kept for the agent's next chat, which starts in it; Plan isn't kept", async () => {
  const kept: Record<string, string> = {};
  const modes = { get: (agent: string) => kept[agent] ?? null, set: (agent: string, mode: string) => void (kept[agent] = mode) };
  const first = setup("claude", null, undefined, { modes });
  await first.started;
  assert.deepEqual(sentToClaude(first.child), []);
  first.engine.configure("t1", { mode: "auto" });
  first.engine.configure("t1", { mode: "plan" });
  first.engine.configure("t1", { effort: "high" });
  assert.deepEqual(kept, { claude: "auto" });

  const next = setup("claude", null, undefined, { modes });
  await next.started;
  assert.deepEqual(sentToClaude(next.child).map((m) => m.request), [{ subtype: "set_permission_mode", mode: "auto" }]);
});

test("Codex remembers a chosen Full access mode for the next chat (T-94)", async () => {
  assert.equal(keptMode("full-access"), "full-access");
  assert.equal(keptMode("plan"), null);
  assert.equal(keptMode("auto"), "auto");
  assert.equal(keptMode(null), null);
  const kept: Record<string, string> = { codex: "auto" };
  const modes = { get: (agent: string) => kept[agent] ?? null, set: (agent: string, mode: string) => void (kept[agent] = mode) };
  const { engine } = setup("codex", null, undefined, { modes });
  engine.configure("t1", { mode: "full-access" });
  assert.deepEqual(kept, { codex: "full-access" });
  engine.stop("t1");
  const next = setup("codex", null, undefined, { modes });
  const requests = codexServer(next.child);
  await next.started;
  for (let i = 0; i < 8; i++) await tick();
  next.engine.send("t1", "go");
  for (let i = 0; i < 4; i++) await tick();
  assert.equal(requests.find((r) => r.method === "turn/start")?.params?.approvalPolicy, "never");
  next.engine.stop("t1");
});

test("Codex: what it offers comes from model/list and the thread; a change applies to the next turn", async () => {
  const { child, events, engine, started } = setup("codex");
  const requests = codexServer(child);
  await started;
  for (let i = 0; i < 8; i++) await tick();
  const caps = events.find((e) => e.kind === "capabilities");
  assert.ok(caps && caps.kind === "capabilities" && caps.models[0].id === "gpt-5.3");
  assert.deepEqual(
    [...events].reverse().find((e) => e.kind === "settings"),
    { kind: "settings", settings: { model: "gpt-5.3", effort: "medium", mode: "auto", appliedMode: "auto" } },
  );
  engine.configure("t1", { effort: "high", mode: "full-access" });
  engine.send("t1", "go");
  for (let i = 0; i < 4; i++) await tick();
  const turn = requests.find((r) => r.method === "turn/start");
  assert.equal(turn?.params?.effort, "high");
  // Only what was picked: the model stays the thread's own.
  assert.equal(turn?.params?.model, undefined);
  assert.equal(turn?.params?.approvalPolicy, "never");
  assert.deepEqual(turn?.params?.sandboxPolicy, { type: "dangerFullAccess" });
});

test("Codex: a question is answered by id", async () => {
  const { child, events, engine, started } = setup("codex");
  const requests = codexServer(child);
  await started;
  for (let i = 0; i < 6; i++) await tick();
  child.print({ id: 55, method: "item/tool/requestUserInput", params: { threadId: "thread-1", turnId: "u", itemId: "i", isBlocking: true, questions: [{ id: "env", header: "Env", question: "Which?", options: [{ label: "Prod", description: "" }] }] } });
  await tick();
  assert.ok(events.some((e) => e.kind === "question_request" && e.requestId === "codex-55"));
  engine.answerQuestion("t1", "codex-55", { env: ["Prod"] });
  await tick();
  assert.deepEqual(requests.find((r) => r.id === 55)?.result, { answers: { env: { answers: ["Prod"] } } });
  assert.ok(events.some((e) => e.kind === "question_settled" && e.requestId === "codex-55"));
  // The card in the thread gets the answer.
  assert.ok(events.some((e) => e.kind === "tool_result" && e.toolCallId === "i" && e.output === JSON.stringify({ answers: { env: { answers: ["Prod"] } } })));
});

test("Codex: an async question is answered with the next message; skipped, nothing is sent", async () => {
  const { child, events, engine, started } = setup("codex");
  const requests = codexServer(child);
  await started;
  for (let i = 0; i < 6; i++) await tick();
  const ask = (id: string) =>
    child.print({ method: "item/completed", params: { threadId: "thread-1", turnId: "u", item: { type: "agentMessage", id, text: "Lunch?", delivery: "async", questions: [{ title: "Lunch?", options: ["Salad"] }] } } });
  ask("c1");
  await tick();
  assert.ok(events.some((e) => e.kind === "question_request" && e.requestId === "codex-ask-c1"));
  engine.answerQuestion("t1", "codex-ask-c1", { q0: ["Salad"] });
  for (let i = 0; i < 4; i++) await tick();
  assert.ok(events.some((e) => e.kind === "question_settled" && e.requestId === "codex-ask-c1"));
  assert.ok(events.some((e) => e.kind === "tool_result" && e.toolCallId === "c1" && e.output === JSON.stringify({ answers: { q0: { answers: ["Salad"] } } })));
  assert.ok(events.some((e) => e.kind === "user_message" && e.text === "Salad"));
  // Codex gets the answer in its own envelope.
  const sent = JSON.stringify(requests.filter((r) => r.method === "turn/start" || r.method === "turn/steer").at(-1)?.params?.input);
  assert.ok(sent.includes("<send_user_message_question_reply>") && sent.includes("request_user_input_async"), sent);
  const turns = () => requests.filter((r) => r.method === "turn/start" || r.method === "turn/steer").length;
  const before = turns();
  assert.ok(before >= 1);
  ask("c2");
  await tick();
  engine.answerQuestion("t1", "codex-ask-c2", null);
  for (let i = 0; i < 4; i++) await tick();
  assert.equal(turns(), before);
});

test("Claude: asks what it offers at start, switches model, effort and mode at once, and answers questions in its form", async () => {
  const { child, events, engine, started } = setup("claude");
  await started;
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(child.written[0].includes('"subtype":"initialize"'));
  child.print({
    type: "control_response",
    response: { subtype: "success", request_id: "feynest-initialize", response: { current_permission_mode: "default", models: [{ value: "default", displayName: "Default", supportsEffort: true, supportedEffortLevels: ["low", "high"] }] } },
  });
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(events.some((e) => e.kind === "capabilities"));
  engine.configure("t1", { model: "sonnet", effort: "high", mode: "plan" });
  await new Promise((r) => setTimeout(r, 5));
  const controls = child.written.map((l) => JSON.parse(l)).filter((m) => m.type === "control_request").map((m) => m.request);
  assert.deepEqual(controls.slice(1), [
    { subtype: "set_model", model: "sonnet" },
    { subtype: "apply_flag_settings", settings: { effortLevel: "high" } },
    { subtype: "set_permission_mode", mode: "plan" },
  ]);
  child.print({
    type: "control_request",
    request_id: "q1",
    request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", input: { questions: [{ question: "Colour?", header: "C", options: [{ label: "Blue" }], multiSelect: false }] } },
  });
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(events.some((e) => e.kind === "question_request" && e.requestId === "q1"));
  engine.answerQuestion("t1", "q1", { "Colour?": ["Blue"] });
  await new Promise((r) => setTimeout(r, 5));
  const reply = child.written.map((l) => JSON.parse(l)).find((m) => m.type === "control_response" && m.response.request_id === "q1");
  assert.equal(reply.response.response.behavior, "allow");
  assert.deepEqual(reply.response.response.updatedInput.answers, { "Colour?": "Blue" });
});

test("Keep planning: Claude is told to stay in plan mode and revise with what the person would change, not just refused", async () => {
  const { child, engine, started } = setup("claude");
  await started;
  const plan = (id: string) => child.print({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name: "ExitPlanMode", input: { plan: "1. Add x.txt" } } });
  plan("p1");
  plan("p2");
  child.print({ type: "control_request", request_id: "b1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } } });
  await tick();
  engine.answer("t1", "p1", "deny", "Put it in docs/ instead");
  engine.answer("t1", "p2", "deny");
  engine.answer("t1", "b1", "deny");
  const [withNote, empty, bash] = sentToClaude(child).map((m) => m.response.response);
  assert.equal(withNote.behavior, "deny");
  assert.match(withNote.message, /keep planning/);
  assert.match(withNote.message, /don't make any changes/);
  assert.match(withNote.message, /Put it in docs\/ instead/);
  assert.match(withNote.message, /Revise the plan/);
  // Nothing typed: Claude asks what to change.
  assert.match(empty.message, /keep planning/);
  assert.match(empty.message, /Ask them what they'd like changed/);
  // Any other refusal is as before.
  assert.equal(bash.message, "The person declined this in Feynest.");
});

test("Keep planning with Codex: what the person would change is their next message, still in Plan; nothing typed, nothing sent", async () => {
  const { child, events, engine, started } = setup("codex");
  const requests = codexServer(child);
  await started;
  for (let i = 0; i < 6; i++) await tick();
  const turns = () => requests.filter((r) => r.method === "turn/start" || r.method === "turn/steer");
  const before = turns().length;
  engine.answer("t1", "codex-plan-p1", "deny");
  for (let i = 0; i < 4; i++) await tick();
  assert.equal(turns().length, before);
  engine.answer("t1", "codex-plan-p2", "deny", "Use a shorter name");
  for (let i = 0; i < 4; i++) await tick();
  assert.ok(events.some((e) => e.kind === "user_message" && e.text === "Use a shorter name"));
  assert.equal(turns().length, before + 1);
  assert.ok(JSON.stringify(turns().at(-1)?.params?.input).includes("Use a shorter name"));
  assert.ok(!events.some((e) => e.kind === "user_message" && e.text === "Implement the plan."));
});

/** A stand-in `opencode acp`: answers as opencode 2.0.29 does, and can replay a session on load. */
function openCodeServer(child: FakeChild, opts: { replay?: object[]; stopReason?: string; holdPrompt?: boolean } = {}) {
  const requests: Array<{ id?: number | string; method?: string; params?: Record<string, any>; result?: any }> = [];
  const config = [
    { id: "model", name: "Model", category: "model", type: "select", currentValue: "anthropic/claude-opus", options: [{ value: "opencode/big-pickle", name: "opencode/Big Pickle" }, { value: "anthropic/claude-opus", name: "anthropic/Claude Opus" }] },
    { id: "effort", name: "Effort", category: "thought_level", type: "select", currentValue: "default", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }, { value: "default", name: "Default" }] },
    { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "build", options: [{ value: "build", name: "Build" }, { value: "plan", name: "Plan" }] },
  ];
  const prompts: Array<number> = [];
  const respondPrompt = (id: number) => child.print({ jsonrpc: "2.0", id, result: { stopReason: opts.stopReason ?? "end_turn" } });
  child.onWrite = (line) => {
    const msg = JSON.parse(line);
    requests.push(msg);
    if (msg.method === "initialize") child.print({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
    if (msg.method === "session/new") child.print({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "ses_new1", configOptions: config } });
    if (msg.method === "session/load") {
      for (const update of opts.replay ?? []) child.print({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update } });
      child.print({ jsonrpc: "2.0", id: msg.id, result: { configOptions: config } });
    }
    if (msg.method === "session/set_config_option") {
      // The session's options as they now stand, as OpenCode answers; Big
      // Pickle has no efforts, so its options don't list any.
      for (const o of config) if (o.id === msg.params.configId) o.currentValue = msg.params.value;
      const model = config.find((o) => o.id === "model")!.currentValue;
      child.print({ jsonrpc: "2.0", id: msg.id, result: { configOptions: model === "opencode/big-pickle" ? config.filter((o) => o.id !== "effort") : config } });
    }
    if (msg.method === "session/prompt") {
      if (opts.holdPrompt) prompts.push(msg.id);
      else respondPrompt(msg.id);
    }
  };
  return { requests, release: () => prompts.splice(0).forEach(respondPrompt) };
}
const settle = async (n = 10) => {
  for (let i = 0; i < n; i++) await tick();
};

test("OpenCode starts `opencode acp`, opens a session in the folder, offers its models and modes, and sends what was typed meanwhile", async () => {
  const { child, spawned, events, engine, started } = setup("opencode");
  const { requests } = openCodeServer(child);
  await started;
  assert.deepEqual(spawned[0].args, ["acp", "--mcp-config", "/tmp/feynest-mcp-t1.json"]);
  engine.send("t1", "early message", [{ id: "a1", name: "shot.png", path: "/tmp/shot one.png", kind: "image" }]);
  await settle();
  assert.deepEqual(requests.map((r) => r.method).filter(Boolean), ["initialize", "session/new", "session/prompt"]);
  assert.deepEqual(requests.find((r) => r.method === "session/new")?.params, { cwd: "/repo", mcpServers: [] });
  assert.deepEqual(requests.find((r) => r.method === "session/prompt")?.params, {
    sessionId: "ses_new1",
    prompt: [{ type: "text", text: "early message" }, { type: "resource_link", uri: "file:///tmp/shot%20one.png", name: "shot.png" }],
  });
  assert.ok(events.some((e) => e.kind === "session" && e.sessionId === "ses_new1"));
  const caps = events.find((e) => e.kind === "capabilities");
  assert.ok(caps && caps.kind === "capabilities");
  // Efforts are known for the model in use only, until another has been in use.
  assert.deepEqual(caps.models.map((m) => [m.id, m.short, m.efforts]), [["opencode/big-pickle", "Big Pickle", []], ["anthropic/claude-opus", "Claude Opus", ["low", "high"]]]);
  assert.deepEqual(caps.modes.map((m) => m.id), ["build", "full-access", "plan"]);
  assert.deepEqual(events.find((e) => e.kind === "settings"), { kind: "settings", settings: { model: "anthropic/claude-opus", effort: null, mode: "build" } });
  // This stand-in ends the turn having said and done nothing: the chat says so (T-107) rather than showing a success.
  const ended = events.find((e) => e.kind === "turn_ended");
  assert.ok(ended && ended.kind === "turn_ended" && ended.outcome === "error" && ended.failure?.kind === "silent_stop");
});

test("OpenCode streams its thinking, reply and tool calls into the chat; a change of model, effort or mode is set on the session", async () => {
  const { child, events, engine, started } = setup("opencode");
  const server = openCodeServer(child, { holdPrompt: true });
  await started;
  await settle();
  engine.send("t1", "run it");
  await settle();
  const update = (u: object) => child.print({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "ses_new1", update: u } });
  update({ sessionUpdate: "agent_thought_chunk", messageId: "m1:reasoning:0", content: { type: "text", text: "Let me run it." } });
  update({ sessionUpdate: "tool_call", toolCallId: "c1", name: "shell", title: "shell", kind: "execute", status: "pending", rawInput: { cwd: "/repo" } });
  update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "in_progress", kind: "execute", title: "echo hi", rawInput: { command: "echo hi", cwd: "/repo" } });
  update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", content: [{ type: "content", content: { type: "text", text: "hi" } }] });
  update({ sessionUpdate: "agent_message_chunk", messageId: "m2", content: { type: "text", text: "Ran " } });
  update({ sessionUpdate: "agent_message_chunk", messageId: "m2", content: { type: "text", text: "it." } });
  update({ sessionUpdate: "usage_update", used: 9000, size: 1000000 });
  server.release();
  await settle();
  const reply = engine.snapshot("t1");
  const t = (await import("../shared/chat-transcript")).replayChat(reply);
  const last = t.messages.at(-1)!;
  assert.equal(last.role, "assistant");
  assert.ok(last.role === "assistant");
  assert.deepEqual(
    last.parts.map((p) => (p.type === "tool" ? ["tool", p.name, (p.input as { command?: string }).command, p.output, p.status] : [p.type, p.text])),
    [["thinking", "Let me run it."], ["tool", "Shell", "echo hi", "hi", "done"], ["text", "Ran it."]],
  );
  assert.deepEqual(t.context, { used: 9000, window: 1000000 });
  assert.equal(t.running, false);

  engine.configure("t1", { effort: "high", mode: "plan" });
  await settle();
  // The model first; an effort it doesn't take isn't asked for.
  engine.configure("t1", { model: "opencode/big-pickle", effort: "low" });
  await settle();
  const sets = server.requests.filter((r) => r.method === "session/set_config_option").map((r) => [r.params!.configId, r.params!.value]);
  assert.deepEqual(sets, [["effort", "high"], ["mode", "plan"], ["model", "opencode/big-pickle"]]);
  assert.deepEqual(events.filter((e) => e.kind === "settings").at(-1), { kind: "settings", settings: { model: "opencode/big-pickle", effort: null, mode: "plan" } });
  // What each model takes, said again: Big Pickle none, Claude Opus as seen in use.
  const caps = events.filter((e) => e.kind === "capabilities").at(-1);
  assert.ok(caps && caps.kind === "capabilities");
  assert.deepEqual(caps.models.map((m) => [m.id, m.efforts]), [["opencode/big-pickle", []], ["anthropic/claude-opus", ["low", "high"]]]);
});

test("OpenCode: a message sent mid-turn waits for the turn; Stop cancels the session's turn and the asks it had open", async () => {
  const { child, events, engine, started } = setup("opencode");
  const server = openCodeServer(child, { holdPrompt: true });
  await started;
  await settle();
  engine.send("t1", "first");
  await settle();
  engine.send("t1", "second");
  await settle();
  const prompts = () => server.requests.filter((r) => r.method === "session/prompt").map((r) => r.params!.prompt[0].text);
  assert.deepEqual(prompts(), ["first"]);
  assert.deepEqual(engine.transcriptOf("t1")?.queue.items.map((i) => i.text), ["second"], "kept by the engine, not lost in the driver");
  child.print({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "ses_new1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } } } });
  await settle();
  server.release();
  await settle();
  assert.deepEqual(prompts(), ["first", "second"]);

  // An ask while the second runs, then Stop.
  child.print({ jsonrpc: "2.0", id: 77, method: "session/request_permission", params: { sessionId: "ses_new1", toolCall: { toolCallId: "c9", title: "rm -rf build", kind: "execute", rawInput: { command: "rm -rf build" } }, options: [{ optionId: "once", name: "Allow", kind: "allow_once" }, { optionId: "no", name: "Reject", kind: "reject_once" }] } });
  await settle();
  const ask = events.find((e) => e.kind === "approval_request");
  assert.deepEqual(ask, {
    kind: "approval_request",
    requestId: "acp-77",
    toolName: "Shell",
    input: { command: "rm -rf build", alwaysScope: "session" },
    toolCallId: "c9",
    ask: { key: "t1:1:acp-77", at: "2026-10-17T12:00:00.000Z" },
  });
  engine.interrupt("t1");
  await settle();
  assert.ok(server.requests.some((r) => r.method === "session/cancel" && r.params!.sessionId === "ses_new1"));
  assert.deepEqual(server.requests.find((r) => r.id === 77)?.result, { outcome: { outcome: "cancelled" } });
  assert.ok(events.some((e) => e.kind === "approval_settled" && e.requestId === "acp-77"));
});

test("OpenCode: an ask is answered with the option the person picked", async () => {
  const { child, engine, started } = setup("opencode");
  const server = openCodeServer(child);
  await started;
  await settle();
  const options = [{ optionId: "o1", kind: "allow_once" }, { optionId: "o2", kind: "allow_always" }, { optionId: "o3", kind: "reject_once" }];
  for (const [id, decision] of [[1, "allow_once"], [2, "allow_always"], [3, "deny"]] as const) {
    child.print({ jsonrpc: "2.0", id: `p${id}`, method: "session/request_permission", params: { sessionId: "ses_new1", toolCall: { toolCallId: `c${id}`, kind: "edit", rawInput: { filePath: "/repo/a.ts" } }, options } });
    await settle(3);
    engine.answer("t1", `acp-p${id}`, decision);
  }
  await settle();
  assert.deepEqual(
    server.requests.filter((r) => typeof r.id === "string").map((r) => [r.id, r.result.outcome.optionId]),
    [["p1", "o1"], ["p2", "o2"], ["p3", "o3"]],
  );
});

test("OpenCode: a session it has is loaded, and its replay becomes the chat's history, not new messages", async () => {
  const replay = [
    { sessionUpdate: "user_message_chunk", messageId: "u1", content: { type: "text", text: "Run echo hi" } },
    { sessionUpdate: "agent_thought_chunk", messageId: "m1:reasoning:0", content: { type: "text", text: "Running." } },
    { sessionUpdate: "tool_call", toolCallId: "c1", name: "shell", title: "echo hi", kind: "execute", status: "pending" },
    { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", content: [{ type: "content", content: { type: "text", text: "hi" } }] },
    { sessionUpdate: "agent_message_chunk", messageId: "m2", content: { type: "text", text: "done" } },
    { sessionUpdate: "user_message_chunk", messageId: "u2", content: { type: "text", text: "Thanks" } },
    { sessionUpdate: "agent_message_chunk", messageId: "m3", content: { type: "text", text: "Any time." } },
  ];
  let read = false;
  const { child, engine, started } = setup("opencode", "ses_old", async () => {
    read = true;
    return null;
  });
  const { requests } = openCodeServer(child, { replay });
  await started;
  await settle();
  assert.equal(read, false);
  assert.deepEqual(requests.find((r) => r.method === "session/load")?.params, { sessionId: "ses_old", cwd: "/repo", mcpServers: [] });
  const { replayChat } = await import("../shared/chat-transcript");
  const t = replayChat(engine.snapshot("t1"));
  assert.deepEqual(
    t.messages.map((m) => (m.role === "user" ? ["user", m.text] : [m.role, m.role === "assistant" ? m.parts.map((p) => p.type).join("+") : ""])),
    [["user", "Run echo hi"], ["assistant", "thinking+tool+text"], ["user", "Thanks"], ["assistant", "text"]],
  );
  assert.equal(t.running, false);
  assert.equal(t.sessionId, "ses_old");
});

test("OpenCode stopped by Feynest leaves without a failure; exiting on its own still says why", async () => {
  const stopped = setup("opencode");
  openCodeServer(stopped.child);
  await stopped.started;
  await settle();
  stopped.engine.stop("t1");
  stopped.child.emit("exit", 130);
  assert.deepEqual(stopped.events.at(-1), { kind: "exited", code: null });

  const crashed = setup("opencode");
  openCodeServer(crashed.child);
  await crashed.started;
  await settle();
  crashed.child.stderr.write("boom\n");
  await settle(3);
  crashed.child.emit("exit", 1);
  assert.deepEqual(crashed.events.at(-1), { kind: "exited", code: 1, error: "boom", unexpected: true, failure: { kind: "crashed", raw: "boom", code: 1, exited: true, actions: ["restart", "open_terminal", "copy_diagnostics"] } });
});

test("a model, effort or mode the renderer picks gets through, OpenCode's provider/model ids too; anything else applies nothing", () => {
  assert.deepEqual(chatSettingsChange({ model: "opencode/big-pickle" }), { model: "opencode/big-pickle" });
  assert.deepEqual(chatSettingsChange({ model: "claude-opus-5-5[1m]", effort: "high", mode: null }), { model: "claude-opus-5-5[1m]", effort: "high", mode: null });
  assert.equal(chatSettingsChange({ model: "x; rm -rf /" }), null);
  assert.equal(chatSettingsChange({ model: 3 }), null);
  assert.equal(chatSettingsChange(null), null);
});

test("OpenCode: a turn in Plan that ends with a reply offers the plan; Yes leaves Plan and carries it out, Keep planning sends what to change", async () => {
  const { child, events, engine, started } = setup("opencode");
  const server = openCodeServer(child, { holdPrompt: true });
  await started;
  await settle();
  engine.configure("t1", { mode: "plan" });
  await settle();
  const planTurn = async (prompt: string, reply: string) => {
    engine.send("t1", prompt);
    await settle();
    child.print({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "ses_new1", update: { sessionUpdate: "agent_message_chunk", messageId: `m-${prompt}`, content: { type: "text", text: reply } } } });
    server.release();
    await settle();
  };
  await planTurn("plan it", "1. Add x.txt\n2. Check it");
  const offered = events.filter((e) => e.kind === "approval_request");
  assert.deepEqual(offered.at(-1), {
    kind: "approval_request",
    requestId: "acp-plan-1",
    toolName: "ExitPlanMode",
    input: { plan: "1. Add x.txt\n2. Check it" },
    ask: { key: "t1:1:acp-plan-1", at: "2026-10-17T12:00:00.000Z" },
  });
  // It outlives the turn's end, so the card shows.
  const { replayChat } = await import("../shared/chat-transcript");
  assert.equal(replayChat(engine.snapshot("t1")).approvals.length, 1);

  // Keep planning, with what to change: still in Plan, the note is the next message.
  engine.answer("t1", "acp-plan-1", "deny", "Use y.txt");
  await settle();
  const prompts = () => server.requests.filter((r) => r.method === "session/prompt").map((r) => r.params!.prompt[0].text);
  assert.deepEqual(prompts(), ["plan it", "Use y.txt"]);
  child.print({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "ses_new1", update: { sessionUpdate: "agent_message_chunk", messageId: "m-y", content: { type: "text", text: "1. Add y.txt" } } } });
  server.release();
  await settle();

  // Yes: the card's mode (Build) is set, then the plan is carried out.
  engine.answer("t1", "acp-plan-2", "allow_once");
  engine.configure("t1", { mode: "build" });
  await settle(20);
  const modeSets = server.requests.filter((r) => r.method === "session/set_config_option").map((r) => r.params!.value);
  assert.deepEqual(modeSets, ["plan", "build"]);
  assert.deepEqual(prompts(), ["plan it", "Use y.txt", "Implement the plan."]);
  assert.ok(events.some((e) => e.kind === "user_message" && e.text === "Implement the plan."));
  server.release();
  await settle();
  // A turn in Build offers nothing.
  assert.equal(events.filter((e) => e.kind === "approval_request").length, 2);
});


const runningShell = (id = "b1") => ({ type: "system", subtype: "task_started", task_id: id, task_type: "local_bash", description: "Sleep in background", is_backgrounded: true });

test("old driver exits and job events cannot overwrite a replacement generation", async () => {
  const children: FakeChild[] = [];
  const { engine, started, events } = setup("claude", null, undefined, {
    spawn: () => {
      const child = new FakeChild();
      child.kill = () => { child.killed = true; return true; };
      children.push(child);
      return child as unknown as ChildProcessWithoutNullStreams;
    },
  });
  await started;
  children[0].print(runningShell("old"));
  engine.stop("t1");
  await engine.start({ terminalId: "t1", agent: "claude", cwd: "/repo", sessionId: null });
  children[1].print(runningShell("new"));
  const before = events.length;
  children[0].print(runningShell("late"));
  children[0].print({ type: "system", subtype: "init", session_id: "wrong-session" });
  children[0].emit("exit", 0);
  assert.equal(events.length, before, "the old generation emits nothing into this session");
  assert.equal(engine.isRunning("t1"), true);
  assert.equal(engine.jobs("t1").find((job) => job.id === "new")?.state, "running");
  assert.ok(!engine.jobs("t1").some((job) => job.id === "late"));
  assert.notEqual(engine.sessionIdOf("t1"), "wrong-session");
  assert.equal(engine.send("t1", "continue"), true);
  engine.stop("t1");
});

test("forget during preparation cancels that launch and cannot resurrect the chat", async () => {
  let finishPrepare!: (launch: { command: string; bridgeArgs: string[]; env: Record<string, string> }) => void;
  const { engine, started, spawned } = setup("claude", null, undefined, {
    prepare: () => new Promise((resolve) => { finishPrepare = resolve; }),
  });
  engine.forget("t1");
  finishPrepare({ command: "claude", bridgeArgs: [], env: {} });
  await started;
  assert.equal(spawned.length, 0);
  assert.equal(engine.isRunning("t1"), false);
  assert.deepEqual(engine.snapshot("t1"), []);
});

test("authoritative jobs survive conversation history replacement on relaunch", async () => {
  const { child, engine, started } = setup("claude", "s1", async () => []);
  await started;
  child.print(runningShell());
  child.print({ type: "system", subtype: "task_notification", task_id: "b1", status: "completed", output_file: "/tmp/tasks/b1.output" });
  const before = engine.jobs("t1");
  engine.stop("t1");
  await engine.start({ terminalId: "t1", agent: "claude", cwd: "/repo", sessionId: "s1" });
  assert.deepEqual(replayChat(engine.snapshot("t1")).jobs, before);
  assert.deepEqual(engine.jobs("t1"), before);
  engine.stop("t1");
});

test("OpenCode replay history keeps the store job snapshot in hydration", async () => {
  const saved: ChatJob = { id: "restored", kind: "shell", name: "Old command", state: "stopped", canStop: false, cutOff: true, endedAt: "2026-11-30T10:00:00Z" };
  const { child, engine, started } = setup("opencode", "ses_old", undefined, {
    jobState: { get: () => [saved], set: () => {}, delete: () => {} },
  });
  openCodeServer(child, { replay: [{ sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: "History" } }] });
  await started;
  await settle();
  assert.deepEqual(replayChat(engine.snapshot("t1")).jobs, [saved]);
  engine.stop("t1");
});

test("restored jobs hydrate and expose file output before any driver launches", async () => {
  const saved: ChatJob = { id: "b1", kind: "shell", name: "Disconnected", state: "stopped", canStop: true, cutOff: true, outputFile: "/tmp/tasks/b1.output", summary: "Final state unknown" };
  let reads = 0;
  const engine = new ChatEngine({
    spawn: () => { throw new Error("must not launch"); },
    prepare: async () => { throw new Error("must not prepare"); },
    onEvent: () => {},
    jobState: { get: () => [saved], set: () => {}, delete: () => {} },
    readTail: async (file) => { assert.equal(file, saved.outputFile); reads++; return "latest output"; },
  });
  const jobs = replayChat(engine.snapshot("t1")).jobs;
  assert.equal(jobs[0].state, saved.state);
  assert.equal(jobs[0].summary, saved.summary);
  assert.equal(jobs[0].canStop, false);
  assert.equal(engine.stopJob("t1", "b1"), false);
  assert.equal(await engine.jobOutput("t1", "b1"), "latest output");
  assert.equal(reads, 1);
  assert.equal(engine.isRunning("t1"), false);
  assert.equal(saved.canStop, true, "restoration does not mutate the store's objects");
});

test("folded job changes persist, restart disconnects running jobs, and forget deletes saved state", async () => {
  const writes: ChatJob[][] = [];
  const deleted: string[] = [];
  const { child, engine, started } = setup("claude", null, undefined, {
    jobState: {
      get: () => [],
      set: (id, jobs) => { assert.equal(id, "t1"); writes.push(jobs.map((job) => ({ ...job }))); },
      delete: (id) => deleted.push(id),
    },
  });
  await started;
  child.print(runningShell());
  assert.equal(writes.at(-1)?.[0].state, "running");
  assert.equal(engine.stopJob("t1", "b1"), true);
  assert.equal(writes.at(-1)?.[0].stopping, true);
  child.print({ type: "system", subtype: "background_tasks_changed", tasks: [] });
  assert.equal(writes.at(-1)?.[0].state, "stopped");
  child.print(runningShell("b2"));
  engine.stopAll("restart");
  const final = writes.at(-1)!;
  assert.equal(final.find((job) => job.id === "b2")?.connectionLost, "restart");
  assert.equal(final.find((job) => job.id === "b2")?.canStop, false);
  assert.equal(final.find((job) => job.id === "b2")?.stopping, undefined);
  assert.equal(final.find((job) => job.id === "b1")?.connectionLost, undefined, "confirmed ends retain their reason");
  assert.deepEqual(replayChat(engine.snapshot("t1")).jobs, final);
  engine.forget("t1");
  assert.deepEqual(deleted, ["t1"]);
});

test("a chat set to Full access starts in it again after a restart; picking a mode is kept for that chat and logged", async () => {
  const chats: Record<string, string | null> = { t1: "full-access" };
  const modes = {
    get: () => "auto",
    set: () => {},
    getChat: (id: string) => chats[id] ?? null,
    setChat: (id: string, mode: string | null) => void (chats[id] = mode),
  };
  const { child, engine, started, logged } = setup("codex", null, undefined, { modes });
  const requests = codexServer(child);
  await started;
  for (let i = 0; i < 8; i++) await tick();
  engine.send("t1", "go");
  for (let i = 0; i < 4; i++) await tick();
  const turn = requests.find((r) => r.method === "turn/start");
  assert.equal(turn?.params?.approvalPolicy, "never");
  engine.configure("t1", { mode: "auto" });
  assert.equal(chats.t1, "auto");
  assert.ok(logged.some((l) => l.includes("t1 (codex) mode -> auto")));
  engine.forget("t1");
  assert.equal(chats.t1, null);
});

test("native compaction is capability-gated, serial, and never sends an ordinary prompt to Codex", async () => {
  const { child, engine, started, events } = setup("codex", "native-1");
  const requests = codexServer(child);
  await started;
  for (let i = 0; i < 8; i++) await tick();
  assert.equal(engine.compact("missing").ok, false);
  assert.equal(engine.compact("t1").ok, true);
  assert.equal(engine.compact("t1").ok, false);
  // Sent while it compacts: held, not refused, and not sent as a turn yet.
  assert.equal(engine.send("t1", "wait"), true);
  assert.equal(engine.compacting("t1"), true);
  assert.equal(requests.filter((r) => r.method === "thread/compact/start").length, 1);
  assert.equal(requests.filter((r) => r.method === "turn/start").length, 0);
  assert.equal(events.filter((e) => e.kind === "user_message").length, 0);
  child.print({ method: "item/completed", params: { item: { id: "c1", type: "contextCompaction" } } });
  child.print({ method: "turn/completed", params: { turn: { status: "completed" } } });
  await tick();
  assert.equal(events.filter((e) => e.kind === "compacted").length, 1);
  assert.equal(engine.compacting("t1"), false);
  // Compaction over: the held message goes, once.
  assert.deepEqual(events.filter((e) => e.kind === "user_message").map((e) => (e as { text: string }).text), ["wait"]);
  assert.equal(requests.filter((r) => r.method === "turn/start").length, 1);
  engine.stop("t1");
});

test("a message sent while the manager compacts is held, and goes when the agent starts again", async () => {
  // Each launch is a new process, as it is for real.
  const children = [new FakeChild(), new FakeChild()];
  let launches = 0;
  const { engine, started, events } = setup("claude", null, undefined, { spawn: () => children[launches++] as unknown as ChildProcessWithoutNullStreams });
  await started;
  const [child, next] = children;
  child.print({ type: "system", subtype: "init", session_id: "s", slash_commands: ["compact"] });
  await tick();
  assert.equal(engine.compact("t1").ok, true);
  const sent = (text: string, to = child) => sentToClaude(to).filter((m) => m.type === "user" && JSON.stringify(m.message.content).includes(text)).length;
  // An answer arriving mid-compaction is accepted, not reported as "isn't running".
  assert.equal(engine.send("t1", "Node hybrid"), true);
  assert.equal(sent("Node hybrid"), 0);
  // The agent ends without compacting: the answer waits for the next driver.
  engine.stop("t1");
  assert.equal(engine.send("t1", "nobody"), false);
  await engine.start({ terminalId: "t1", agent: "claude", cwd: "/repo", sessionId: "s" });
  await tick();
  assert.equal(launches, 2);
  assert.equal(sent("Node hybrid", next), 1);
  assert.equal(events.filter((e) => e.kind === "user_message" && e.text === "Node hybrid").length, 1);
  engine.stop("t1");
});

test("Claude compaction waits for advertised support, active turns and background jobs", async () => {
  const { child, engine, started, events } = setup("claude");
  await started;
  assert.equal(engine.compact("t1").ok, false);
  child.print({ type: "system", subtype: "init", session_id: "s", slash_commands: ["compact"] });
  engine.send("t1", "work");
  assert.equal(engine.compact("t1").ok, false);
  child.print({ type: "result", subtype: "success" });
  child.print({ type: "system", subtype: "task_started", task_id: "shell-1", task_type: "local_bash", description: "running" });
  assert.equal(engine.compact("t1").ok, false);
  child.print({ type: "system", subtype: "task_notification", task_id: "shell-1", status: "completed" });
  assert.equal(engine.compact("t1").ok, true);
  const native = sentToClaude(child).filter((m) => m.type === "user").at(-1);
  assert.equal(JSON.stringify(native.message.content), JSON.stringify([{ type: "text", text: "/compact" }]));
  // A success result without a boundary is a no-op, not evidence of compaction.
  child.print({ type: "result", subtype: "success", result: "Not enough messages to compact." });
  assert.ok(events.some((e) => e.kind === "compaction" && e.compaction.status === "failed"));
  engine.stop("t1");
});

test("OpenCode advertises native compact and its metadata confirms the boundary", async () => {
  const { child, engine, started, events } = setup("opencode");
  const { requests } = openCodeServer(child, { holdPrompt: true });
  await started;
  for (let i = 0; i < 8; i++) await tick();
  assert.equal(engine.compact("t1").ok, false);
  child.print({ method: "session/update", params: { update: { sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact" }] } } });
  assert.equal(engine.compact("t1").ok, true);
  const prompt = requests.filter((r) => r.method === "session/prompt").at(-1)!;
  assert.ok(JSON.stringify(prompt.params?.prompt).includes("/compact"));
  child.print({ method: "session/update", params: { update: { sessionUpdate: "session_info_update", _meta: { "opencode/compaction": { status: "completed" } } } } });
  child.print({ id: prompt.id, result: { stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 20 } } });
  await tick();
  assert.ok(events.some((e) => e.kind === "compacted"));
  assert.ok(events.some((e) => e.kind === "usage" && e.usage.scope === "main" && e.usage.completeness === "partial"));
  engine.stop("t1");
});

test("a native compaction refusal settles and is visible without retrying", async () => {
  const { child, engine, started, events } = setup("codex");
  codexServer(child);
  await started;
  for (let i = 0; i < 8; i++) await tick();
  const before = child.onWrite;
  child.onWrite = (line) => {
    const msg = JSON.parse(line);
    if (msg.method === "thread/compact/start") child.print({ id: msg.id, error: { code: -32601, message: "Unknown method" } });
    else before(line);
  };
  assert.equal(engine.compact("t1").ok, true);
  await tick();
  assert.ok(events.some((e) => e.kind === "compaction" && e.compaction.status === "failed" && e.compaction.error === "Unknown method"));
  assert.equal(child.written.filter((l) => JSON.parse(l).method === "thread/compact/start").length, 1);
  assert.equal(engine.send("t1", "normal chat still works"), true);
  engine.stop("t1");
});

test("automatic context reduction waits between successful turns and stops after failure", async () => {
  const { child, engine, started, events } = setup("claude");
  await started;
  child.print({ type: "system", subtype: "init", session_id: "s", slash_commands: ["compact"] });
  const high = () => child.print({ type: "assistant", message: { id: String(Date.now()), model: "claude", content: [], usage: { input_tokens: 2, cache_read_input_tokens: 320_000, cache_creation_input_tokens: 0, output_tokens: 1 } } });
  high();
  assert.equal(sentToClaude(child).filter((m) => m.type === "user").length, 0);
  child.print({ type: "result", subtype: "success" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sentToClaude(child).filter((m) => m.type === "user").length, 1);
  child.print({ type: "system", subtype: "status", status: null, compact_result: "failed", compact_error: "quota" });
  child.print({ type: "result", subtype: "error_during_execution", is_error: true });
  high();
  child.print({ type: "result", subtype: "success" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sentToClaude(child).filter((m) => m.type === "user").length, 1, "no automatic retry");
  assert.ok(events.some((e) => e.kind === "compaction" && e.compaction.error === "quota"));
  engine.stop("t1");
});

test("suggest-only context policy never starts model work; invalid and unsaved changes are refused", async () => {
  const { child, engine, started } = setup("claude", null, undefined, { modes: { get: () => null, set: () => {}, setContext: () => { throw new Error("disk full"); } } });
  await started;
  assert.deepEqual(engine.configureContext("t1", { mode: "auto", threshold: 1 }), { ok: false, reason: "Invalid chat context settings." });
  assert.deepEqual(engine.configureContext("t1", { mode: "suggest", threshold: 300_000 }), { ok: false, reason: "disk full" });
  engine.stop("t1");
  const other = setup("claude"); await other.started;
  assert.equal(other.engine.configureContext("t1", { mode: "suggest", threshold: 300_000 }).ok, true);
  other.child.print({ type: "system", subtype: "init", session_id: "s", slash_commands: ["compact"] });
  other.child.print({ type: "assistant", message: { id: "m", content: [], usage: { input_tokens: 400_000, output_tokens: 1 } } });
  other.child.print({ type: "result", subtype: "success" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sentToClaude(other.child).filter((m) => m.type === "user").length, 0);
  other.engine.stop("t1");
});

test("automatic compaction has a cooldown and requires new context growth", async () => {
  let now = new Date("2026-11-30T12:00:00Z");
  const { child, engine, started } = setup("claude", null, undefined, { now: () => now });
  await started;
  child.print({ type: "system", subtype: "init", session_id: "s", slash_commands: ["compact"] });
  assert.equal(engine.compact("t1").ok, true);
  child.print({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual" } });
  let id = 0;
  const reply = (input: number) => {
    child.print({ type: "assistant", message: { id: `r${++id}`, content: [], usage: { input_tokens: input, output_tokens: 1 } } });
    child.print({ type: "result", subtype: "success" });
  };
  const count = () => sentToClaude(child).filter((m) => m.type === "user").length;
  reply(400_000);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(count(), 1, "an irreducible large summary does not compact again immediately");
  now = new Date(now.getTime() + 6 * 60_000);
  reply(430_000);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(count(), 1, "small growth does not justify another compaction");
  reply(460_000);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(count(), 2);
  engine.stop("t1");
});

test("compaction housekeeping never reports a task Stop or completion to telemetry", async () => {
  const { child, engine, started, turnsEnded, events } = setup("claude");
  await started;
  child.print({ type: "system", subtype: "init", session_id: "s", slash_commands: ["compact"] });
  assert.equal(engine.compact("t1").ok, true);
  child.print({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual" } });
  child.print({ type: "result", subtype: "success" });
  assert.deepEqual(turnsEnded, []);
  assert.ok(events.some((e) => e.kind === "turn_ended" && e.housekeeping));
  engine.send("t1", "actual task");
  child.print({ type: "result", subtype: "success" });
  assert.deepEqual(turnsEnded, ["s"]);
  engine.stop("t1");
});

test("resuming native history cannot overwrite a saved context policy or reuse old driver capabilities", async () => {
  const h: ChatEvent[] = [{ kind: "context", used: 674_000, window: 1_000_000 }, { kind: "context_controls", controls: { compact: true } }];
  const { engine, started } = setup("claude", "existing", async () => h, { modes: { get: () => null, set: () => {}, getContext: () => ({ mode: "suggest", threshold: 200_000 }) } });
  await started;
  const policy = engine.snapshot("t1").filter((e) => e.kind === "context_policy").at(-1);
  assert.deepEqual(policy, { kind: "context_policy", policy: { mode: "suggest", threshold: 200_000 } });
  assert.equal(engine.compact("t1").ok, false, "the replacement driver must advertise support itself");
  engine.stop("t1");
});

test("T-16: the workdesk manager's chat compacts automatically from 150k; other chats wait for 300k", async () => {
  const MANAGER = { mode: "auto" as const, threshold: 150_000 }, OTHER = { mode: "auto" as const, threshold: 300_000 };
  let manager = "t1";
  const run = async (expectCompact: boolean) => {
    const { child, engine, started } = setup("claude", null, undefined, { defaultContext: (id) => (id === manager ? MANAGER : OTHER) });
    await started;
    child.print({ type: "system", subtype: "init", session_id: "s", slash_commands: ["compact"] });
    child.print({ type: "assistant", message: { id: "m", model: "claude", content: [], usage: { input_tokens: 2, cache_read_input_tokens: 160_000, cache_creation_input_tokens: 0, output_tokens: 1 } } });
    child.print({ type: "result", subtype: "success" });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(sentToClaude(child).filter((m) => m.type === "user").length, expectCompact ? 1 : 0);
    return engine;
  };
  const asManager = await run(true);
  assert.deepEqual(asManager.snapshot("t1").filter((e) => e.kind === "context_policy").at(-1), { kind: "context_policy", policy: MANAGER });
  asManager.stop("t1");
  manager = "someone-else";
  (await run(false)).stop("t1");
});

test("T-16: a per-chat setting overrides the manager default, and a role move re-applies the default only without one", async () => {
  let manager: string | null = "t1";
  let saved: { mode: "auto" | "suggest"; threshold: number } | null = null;
  const { engine, started } = setup("claude", null, undefined, {
    defaultContext: (id) => (id === manager ? { mode: "auto", threshold: 150_000 } : { mode: "auto", threshold: 300_000 }),
    modes: { get: () => null, set: () => {}, getContext: () => saved, setContext: (_id, p) => { saved = p; } },
  });
  await started;
  const policy = () => engine.snapshot("t1").filter((e) => e.kind === "context_policy").at(-1);
  assert.deepEqual(policy(), { kind: "context_policy", policy: { mode: "auto", threshold: 150_000 } });
  manager = null;
  engine.refreshContextPolicy("t1");
  assert.deepEqual(policy(), { kind: "context_policy", policy: { mode: "auto", threshold: 300_000 } });
  assert.equal(engine.configureContext("t1", { mode: "auto", threshold: 500_000 }).ok, true);
  manager = "t1";
  engine.refreshContextPolicy("t1");
  assert.deepEqual(policy(), { kind: "context_policy", policy: { mode: "auto", threshold: 500_000 } }, "the chat's own setting wins");
  engine.stop("t1");
});

// Run by its id, Antigravity's chat failed: "Executable not found: antigravity" (T-92).
test("a chat runs each agent's own program, which for Antigravity is agy", () => {
  assert.equal(chatAgentCommand("antigravity"), "agy");
  assert.equal(chatAgentCommand("claude"), "claude");
  assert.equal(chatAgentCommand("codex"), "codex");
  assert.equal(chatAgentCommand("opencode"), "opencode");
});

test("T-95: Antigravity chat inherits Full access from tile, downgrades remembered Full access when false, and keeps non-full modes", async () => {
  const modeSent = async (remembered: string | null, fullAccess: boolean | undefined) => {
    const child = new FakeChild();
    const events: ChatEvent[] = [];
    const engine = new ChatEngine({
      spawn: () => child as unknown as ChildProcessWithoutNullStreams,
      prepare: async () => ({ command: "agy", bridgeArgs: [], env: {} }),
      onEvent: (_id, e) => events.push(e),
      modes: { get: () => remembered, set: () => {} },
    });
    const configOptions = [
      { id: "model", category: "model", type: "select", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }] },
      { id: "mode", category: "mode", type: "select", currentValue: "default", options: ["default", "accept-edits", "auto", "plan"].map((v) => ({ value: v, name: v })) },
    ];
    child.stdin.on("finish", () => {});
    const originalWrite = child.stdin._write.bind(child.stdin);
    child.stdin._write = (chunk: Buffer, enc: BufferEncoding, done: (err?: Error | null) => void) => {
      for (const line of chunk.toString().split("\n").filter(Boolean)) {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") child.print({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
        if (msg.method === "session/new") child.print({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "agy-s1", configOptions } });
        if (msg.method === "session/set_config_option") {
          const next = configOptions.map((o) => (o.id === msg.params.configId ? { ...o, currentValue: msg.params.value } : o));
          child.print({ jsonrpc: "2.0", id: msg.id, result: { configOptions: next } });
        }
      }
      originalWrite(chunk, enc, done);
    };
    await engine.start({ terminalId: "t-agy", agent: "antigravity", cwd: "/tmp", sessionId: null, ...(fullAccess !== undefined ? { fullAccess } : {}) });
    await new Promise((r) => setTimeout(r, 20));
    const mode = events.filter((e): e is Extract<ChatEvent, { kind: "settings" }> => e.kind === "settings").at(-1)?.settings.mode ?? null;
    engine.stop("t-agy");
    return mode;
  };
  assert.equal(await modeSent(null, true), "full-access");
  assert.equal(await modeSent("full-access", false), "auto");
  assert.equal(await modeSent("accept-edits", false), "accept-edits");
  assert.equal(await modeSent(null, undefined), "default");
});

test("stopAndWait waits for the chat driver child process to exit before returning (bounded by timeout)", async () => {
  const child = new FakeChild();
  // Defer exit until 35ms after SIGTERM to simulate real CLI session flush.
  child.kill = () => {
    setTimeout(() => child.emit("exit", 0), 35);
    return true;
  };
  const engine = new ChatEngine({
    spawn: () => child as unknown as ChildProcessWithoutNullStreams,
    prepare: async () => ({ command: "claude", bridgeArgs: [], env: {} }),
    onEvent: () => {},
  });
  await engine.start({ terminalId: "t-stop", agent: "claude", cwd: "/tmp", sessionId: null });
  let exited = false;
  child.on("exit", () => { exited = true; });
  await engine.stopAndWait("t-stop", 1000);
  assert.equal(exited, true, "stopAndWait should resolve only after the child exits");

  // Also ensure a hung process does not block past timeoutMs and escalates to SIGKILL.
  const hung = new FakeChild();
  const signals: Array<string | number | undefined> = [];
  hung.kill = (sig?: NodeJS.Signals | number) => {
    signals.push(sig);
    return true; // never emits exit
  };
  const logs: string[] = [];
  const engine2 = new ChatEngine({
    spawn: () => hung as unknown as ChildProcessWithoutNullStreams,
    prepare: async () => ({ command: "claude", bridgeArgs: [], env: {} }),
    onEvent: () => {},
    log: (line) => logs.push(line),
  });
  await engine2.start({ terminalId: "t-hung", agent: "claude", cwd: "/tmp", sessionId: null });
  const t0 = Date.now();
  await engine2.stopAndWait("t-hung", 50);
  assert.ok(Date.now() - t0 < 500, "stopAndWait should respect timeoutMs when a child does not exit");
  assert.ok(signals.includes("SIGTERM"), "should send SIGTERM first");
  assert.ok(signals.includes("SIGKILL"), "should escalate to SIGKILL after timeout");
  assert.ok(logs.some((l) => l.includes("SIGKILL")), "should log timeout SIGKILL escalation");
});

// T-107: failures every agent shares.

test("a turn that answers is a success; a slash command that says nothing is left alone", async () => {
  const { child, events, engine, started } = setup("opencode");
  const server = openCodeServer(child, { holdPrompt: true });
  await started;
  await settle();
  engine.send("t1", "hello");
  await settle();
  child.print({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "ses_new1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hi!" } } } });
  await settle();
  server.release();
  await settle();
  engine.send("t1", "/status");
  await settle();
  server.release();
  await settle();
  const ended = events.filter((e): e is Extract<ChatEvent, { kind: "turn_ended" }> => e.kind === "turn_ended");
  assert.deepEqual(ended.map((e) => e.outcome), ["success", "success"]);
  assert.equal(engine.listSessions()[0].problem, null);
  engine.stop("t1");
});

test("a person's turn that ends with nothing said or done comes back as a silent stop, on the notch's list too", async () => {
  const { child, events, engine, started, logged } = setup("opencode");
  openCodeServer(child);
  await started;
  await settle();
  engine.send("t1", "hello?");
  await settle();
  const ended = events.find((e): e is Extract<ChatEvent, { kind: "turn_ended" }> => e.kind === "turn_ended");
  assert.equal(ended?.outcome, "error");
  assert.equal(ended?.failure?.kind, "silent_stop");
  assert.ok(logged.some((l) => l.includes("turn ended with nothing said or done")));
  const listed = engine.listSessions()[0];
  assert.equal(listed.problem?.kind, "silent_stop");
  assert.equal(listed.failure, "OpenCode stopped without answering");
  assert.equal(replayChat(events).problem?.kind, "silent_stop");
  engine.stop("t1");
});

test("an agent that exits on its own with code 0 is a failure; starting again clears it", async () => {
  const { child, events, engine, started, logged } = setup("opencode");
  openCodeServer(child);
  await started;
  await settle();
  child.emit("exit", 0, null);
  await settle();
  const exited = events.find((e): e is Extract<ChatEvent, { kind: "exited" }> => e.kind === "exited");
  assert.equal(exited?.unexpected, true);
  assert.equal(exited?.failure?.kind, "crashed");
  assert.ok(logged.some((l) => l.includes("chat exited code=0") && l.includes("(unexpected)")));
  assert.ok(replayChat(events).failure);
  assert.equal(engine.isRunning("t1"), false);
  await engine.start({ terminalId: "t1", agent: "opencode", cwd: "/repo", sessionId: null });
  assert.ok(events.some((e) => e.kind === "started"));
  const after = replayChat(engine.snapshot("t1"));
  assert.equal(after.failure, null);
  assert.equal(after.problem, null);
  engine.stop("t1");
});

test("a remembered model the agent no longer offers is dropped with a notice, not set", async () => {
  const { child, events, engine, started, logged } = setup("opencode");
  const { requests } = openCodeServer(child);
  // Picked in an earlier run and remembered, so set as the agent starts; this OpenCode lists other models.
  engine.configure("t1", { model: "retired/model-x", effort: "high" });
  await started;
  await settle();
  const notice = events.find((e): e is Extract<ChatEvent, { kind: "notice" }> => e.kind === "notice");
  assert.equal(notice?.code, "stale_model");
  assert.equal(notice?.model, "retired/model-x");
  assert.ok(!requests.some((r) => r.method === "session/set_config_option" && r.params?.value === "retired/model-x"));
  // What else was picked is still set.
  assert.ok(requests.some((r) => r.method === "session/set_config_option" && r.params?.configId === "effort" && r.params?.value === "high"));
  assert.ok(logged.some((l) => l.includes("retired/model-x") && l.includes("isn't offered")));
  assert.ok(logged.some((l) => l.includes("model -> retired/model-x") && l.includes("effort -> high")));
  // Shown once, though the engine and the driver both saw it.
  assert.equal(replayChat(events).messages.filter((m) => m.role === "note" && m.kind === "notice").length, 1);
  engine.stop("t1");
});

test("a model the agent says is missing is dropped from what's set again on restart", async () => {
  const { child, engine, started, logged } = setup("opencode");
  const server = openCodeServer(child, { holdPrompt: true });
  await started;
  await settle();
  engine.configure("t1", { model: "opencode/big-pickle" });
  await settle();
  engine.send("t1", "hi");
  await settle();
  // OpenCode answers the prompt with an error naming the model.
  const prompt = server.requests.filter((r) => r.method === "session/prompt").at(-1);
  child.print({ jsonrpc: "2.0", id: prompt?.id, error: { code: -32603, message: "Model not found: opencode/big-pickle" } });
  await settle();
  assert.ok(logged.some((l) => l.includes("model opencode/big-pickle unavailable")));
  engine.stop("t1");
  const before = server.requests.length;
  await engine.start({ terminalId: "t1", agent: "opencode", cwd: "/repo", sessionId: null });
  await settle();
  assert.ok(!server.requests.slice(before).some((r) => r.method === "session/set_config_option" && r.params?.value === "opencode/big-pickle"));
  engine.stop("t1");
});

// T-107 step 3: Feynest's own retries and the opt-in fallback model.

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function failingOpenCode(deps: Partial<ChatEngineDeps> = {}) {
  const harness = setup("opencode", null, undefined, { retryDelay: () => 5, ...deps });
  const server = openCodeServer(harness.child, { holdPrompt: true });
  const prompts = () => server.requests.filter((r) => r.method === "session/prompt");
  const fail = (message: string) => harness.child.print({ jsonrpc: "2.0", id: prompts().at(-1)?.id, error: { code: -32603, message } });
  const retries = () => harness.events.filter((e): e is Extract<ChatEvent, { kind: "retry" }> => e.kind === "retry");
  return { ...harness, server, prompts, fail, retries };
}

test("a server failure on a turn that did nothing is sent again after a wait, shown as it goes", async () => {
  const { engine, started, prompts, fail, retries, server, events, logged, child } = failingOpenCode();
  await started;
  await settle();
  engine.send("t1", "count to 3");
  await settle();
  fail("503 Service Unavailable");
  await settle();
  assert.deepEqual(retries().map((r) => [r.status, r.attempt, r.max]), [["waiting", 1, 3]]);
  assert.ok(retries()[0].dueAt);
  await wait(20);
  await settle();
  assert.deepEqual(retries().map((r) => r.status), ["waiting", "sending"]);
  assert.equal(prompts().length, 2);
  assert.deepEqual(prompts()[1].params?.prompt, prompts()[0].params?.prompt);
  // Only one message in the chat: the same one went again.
  assert.equal(events.filter((e) => e.kind === "user_message").length, 1);
  harnessSay(child, "1 2 3");
  server.release();
  await settle();
  const t = replayChat(events);
  assert.equal(t.retry, null);
  assert.equal(t.problem, null);
  assert.ok(logged.some((l) => l.includes("retry 1/3")));
  engine.stop("t1");
});

test("retries stop after three; the card is left to the person", async () => {
  const { engine, started, prompts, fail, retries, events, logged } = failingOpenCode();
  await started;
  await settle();
  engine.send("t1", "hi");
  await settle();
  for (let i = 0; i < 4; i++) {
    fail("overloaded_error: 529");
    await settle();
    await wait(20);
    await settle();
  }
  assert.equal(prompts().length, 4, "the first try and three more");
  assert.deepEqual(retries().filter((r) => r.status === "sending").map((r) => r.attempt), [1, 2, 3]);
  assert.equal(replayChat(events).problem?.kind, "server_or_network");
  assert.ok(logged.some((l) => l.includes("still failing after 3 retries")));
  engine.stop("t1");
});

test("no retry for a turn that already did something, or for a sign-in, model or quota failure when fallback is off", async () => {
  for (const [message, acted] of [["503 Service Unavailable", true], ["401 Unauthorized", false], ["Model not found: x", false], ["429 Too Many Requests", false]] as const) {
    const { engine, started, prompts, fail, retries, child } = failingOpenCode({ modes: fallbackModes(FALLBACK_DISABLED).modes });
    await started;
    await settle();
    engine.send("t1", "hi");
    await settle();
    if (acted) child.print({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "ses_new1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Half an answer" } } } });
    await settle();
    fail(message);
    await settle();
    await wait(20);
    await settle();
    assert.equal(retries().length, 0, message);
    assert.equal(prompts().length, 1, message);
    engine.stop("t1");
  }
});

test("stopping or sending a new message calls a waiting retry off", async () => {
  const stopped = failingOpenCode({ retryDelay: () => 60 });
  await stopped.started;
  await settle();
  stopped.engine.send("t1", "hi");
  await settle();
  stopped.fail("ECONNRESET");
  await settle();
  stopped.engine.interrupt("t1");
  await wait(90);
  await settle();
  assert.deepEqual(stopped.retries().map((r) => r.status), ["waiting", "cancelled"]);
  assert.equal(stopped.prompts().length, 1);
  // Nothing was running: the agent isn't asked to cancel anything.
  assert.ok(!stopped.server.requests.some((r) => r.method === "session/cancel"));
  assert.equal(replayChat(stopped.events).retry, null);
  stopped.engine.stop("t1");

  const replaced = failingOpenCode({ retryDelay: () => 60 });
  await replaced.started;
  await settle();
  replaced.engine.send("t1", "first");
  await settle();
  replaced.fail("ECONNRESET");
  await settle();
  replaced.engine.send("t1", "second");
  await wait(90);
  await settle();
  assert.deepEqual(replaced.retries().map((r) => r.status), ["waiting", "cancelled"]);
  assert.deepEqual(replaced.prompts().map((p) => p.params?.prompt?.[0]?.text), ["first", "second"]);
  replaced.engine.stop("t1");
});

function harnessSay(child: FakeChild, text: string) {
  child.print({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "ses_new1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
}

function fallbackModes(initial: string | null) {
  let fallback = initial;
  const saved: Array<[string, string | null]> = [];
  return {
    saved,
    modes: {
      get: () => null,
      set: () => {},
      getFallback: () => fallback,
      setFallback: (scope: string, model: string | null) => {
        fallback = model;
        saved.push([scope, model]);
      },
    },
  };
}

test("with a fallback chosen, a missing model switches to it, says so, and sends the message again once", async () => {
  const { modes } = fallbackModes("opencode/big-pickle");
  const { engine, started, prompts, fail, events, server, logged } = failingOpenCode({ modes });
  await started;
  await settle();
  engine.send("t1", "hi");
  await settle();
  fail("ProviderModelNotFoundError: anthropic/claude-opus");
  await settle();
  await wait(10);
  await settle();
  const notice = events.find((e): e is Extract<ChatEvent, { kind: "notice" }> => e.kind === "notice" && e.code === "fallback_model");
  assert.equal(notice?.model, "opencode/big-pickle");
  assert.equal(notice?.from, "anthropic/claude-opus");
  assert.ok(server.requests.some((r) => r.method === "session/set_config_option" && r.params?.value === "opencode/big-pickle"));
  assert.equal(prompts().length, 2);
  assert.ok(logged.some((l) => l.includes("switching to fallback opencode/big-pickle")));
  // Failing again on the fallback isn't chased.
  fail("quota exceeded");
  await settle();
  await wait(10);
  await settle();
  assert.equal(prompts().length, 2);
  assert.equal(replayChat(events).problem?.kind, "out_of_quota");
  engine.stop("t1");
});

test("by default (Auto), a missing model switches automatically to the next offered model, says so, and sends once", async () => {
  const { engine, started, prompts, fail, events, server } = failingOpenCode();
  await started;
  await settle();
  engine.send("t1", "hi");
  await settle();
  fail("Model not found: anthropic/claude-opus");
  await settle();
  await wait(10);
  await settle();
  const notice = events.find((e): e is Extract<ChatEvent, { kind: "notice" }> => e.kind === "notice" && e.code === "fallback_model");
  assert.equal(notice?.model, "opencode/big-pickle");
  assert.equal(notice?.from, "anthropic/claude-opus");
  assert.equal(notice?.auto, true);
  assert.ok(server.requests.some((r) => r.method === "session/set_config_option" && r.params?.value === "opencode/big-pickle"));
  assert.equal(prompts().length, 2);
  // Failing again on the auto-picked fallback is never chased in a loop.
  fail("Model not found: opencode/big-pickle");
  await settle();
  await wait(10);
  await settle();
  assert.equal(prompts().length, 2);
  engine.stop("t1");
});

test("when fallback is explicitly disabled (__never__), a chat never switches models by itself", async () => {
  const { modes } = fallbackModes(FALLBACK_DISABLED);
  const { engine, started, prompts, fail, events, server } = failingOpenCode({ modes });
  await started;
  await settle();
  engine.send("t1", "hi");
  await settle();
  fail("Model not found: anthropic/claude-opus");
  await settle();
  await wait(10);
  await settle();
  assert.ok(!events.some((e) => e.kind === "notice" && e.code === "fallback_model"));
  assert.ok(!server.requests.some((r) => r.method === "session/set_config_option" && r.params?.configId === "model"));
  assert.equal(prompts().length, 1);
  engine.stop("t1");
});

test("a fallback can be Auto (null), disabled (__never__), or an offered model; it's kept per agent and every chat hears it", async () => {
  const { modes, saved } = fallbackModes(null);
  const { engine, started, events } = failingOpenCode({ modes });
  await started;
  await settle();
  assert.equal(engine.setFallbackModel("t1", "made-up/model").ok, false);
  assert.equal(engine.setFallbackModel("nope", "opencode/big-pickle").ok, false);
  assert.deepEqual(engine.setFallbackModel("t1", "opencode/big-pickle"), { ok: true });
  assert.deepEqual(saved, [["opencode", "opencode/big-pickle"]]);
  assert.equal(replayChat(events).fallbackModel, "opencode/big-pickle");
  assert.deepEqual(engine.setFallbackModel("t1", FALLBACK_DISABLED), { ok: true });
  assert.equal(replayChat(events).fallbackModel, FALLBACK_DISABLED);
  assert.deepEqual(engine.setFallbackModel("t1", null), { ok: true });
  assert.equal(replayChat(events).fallbackModel, null);
  engine.stop("t1");
});

test("OpenCode opencode/retry updates surface in listSessions, coalesce in snapshots, and clear on reply", async () => {
  const { engine, started, child, events } = failingOpenCode();
  await started;
  await settle();
  engine.send("t1", "hello offline");
  await settle();
  child.print({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "ses_new1",
      update: {
        sessionUpdate: "session_info_update",
        _meta: { "opencode/retry": { attempt: 1, nextRetryAt: "2026-12-14T16:00:02Z", error: { message: "ECONNREFUSED" } } },
      },
    },
  });
  child.print({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "ses_new1",
      update: {
        sessionUpdate: "session_info_update",
        _meta: { "opencode/retry": { attempt: 2, nextRetryAt: "2026-12-14T16:00:06Z", error: { message: "ECONNREFUSED" } } },
      },
    },
  });
  await settle();
  const snapRetries = engine.snapshot("t1").filter((e) => e.kind === "retry");
  assert.equal(snapRetries.length, 1, "consecutive retry events coalesce in snapshot");
  assert.equal(engine.listSessions()[0]?.retry?.attempt, 2);
  assert.equal(replayChat(events).retry?.attempt, 2);
  harnessSay(child, "reconnected!");
  await settle();
  assert.equal(engine.listSessions()[0]?.retry, null);
  assert.equal(replayChat(events).retry, null);
  engine.stop("t1");
});

test("a remembered model no longer offered gives way to the chosen fallback, not the default", async () => {
  const { modes } = fallbackModes("opencode/big-pickle");
  const { child, events, engine, started } = setup("opencode", null, undefined, { modes });
  const { requests } = openCodeServer(child);
  engine.configure("t1", { model: "retired/model-x" });
  await started;
  await settle();
  assert.ok(!requests.some((r) => r.method === "session/set_config_option" && r.params?.value === "retired/model-x"));
  assert.ok(requests.some((r) => r.method === "session/set_config_option" && r.params?.value === "opencode/big-pickle"));
  const notice = events.find((e): e is Extract<ChatEvent, { kind: "notice" }> => e.kind === "notice" && e.code === "fallback_model");
  assert.equal(notice?.from, "retired/model-x");
  assert.equal(replayChat(events).fallbackModel, "opencode/big-pickle");
  engine.stop("t1");
});

test("ACP session/load history replay preserves a message sent while waking and captures its reply", async () => {
  const { WorkdeskReplyTracker } = await import("../electron/workdesk-bridge/reply-tracker");
  const { child, events, engine, started } = setup("antigravity", "ses_asleep_w2");
  let loadId: number | null = null;
  let promptId: number | null = null;
  child.onWrite = (line) => {
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      child.print({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
    } else if (msg.method === "session/load") {
      loadId = msg.id;
    } else if (msg.method === "session/prompt") {
      promptId = msg.id;
    }
  };

  await started;
  await settle(2);
  assert.notEqual(loadId, null, "session/load should be in flight");

  const cardId = "c33fedf7-8791-4534-b8f0-f9c2e1af46a3";
  const replies: Array<{ cardId: string; text: string }> = [];
  const tracker = new WorkdeskReplyTracker({
    onReply: (entry, text) => { replies.push({ cardId: entry.cardId, text }); },
    onFailure: () => { assert.fail("unexpected failure"); },
  });
  tracker.track({
    cardId,
    fromWorkdeskId: "canvas-default",
    fromLabel: "Default",
    toWorkdeskId: "canvas-w2",
    toLabel: "Workdesk 2",
    targetManagerId: "t1",
    sentAt: Date.now(),
  });

  // Deliver cross-workdesk prompt immediately after wake, before session/load completes.
  const promptText = `[Linked workdesk message from "Default" (canvas-default), id ${cardId}.]\n\nCheck git branches`;
  assert.equal(engine.send("t1", promptText, [], { fromHost: true }), true);
  assert.equal(promptId, null, "driver queues prompt until session/load finishes");

  // Now session/load replays old conversation history and finishes.
  child.print({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "ses_asleep_w2", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "tell the best country" } } },
  });
  child.print({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "ses_asleep_w2", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "United States!" } } },
  });
  child.print({ jsonrpc: "2.0", id: loadId, result: {} });
  await settle(6);

  assert.notEqual(promptId, null, "queued prompt should dispatch right after session/load");
  assert.equal(engine.isBusy("t1"), true, "session stays busy while queued prompt runs");

  // Agent answers the linked-workdesk prompt and ends its turn.
  child.print({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "ses_asleep_w2", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Checked out: app/dancemirror" } } },
  });
  child.print({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
  await settle(6);

  const captured = engine.assistantReplyAfter("t1", `id ${cardId}`);
  assert.deepEqual(captured, { seenPrompt: true, text: "Checked out: app/dancemirror" });

  const resolved = await tracker.onChatTurnEnded("t1", (id) => engine.assistantReplyAfter("t1", `id ${id}`));
  assert.equal(resolved, true);
  assert.deepEqual(replies, [{ cardId, text: "Checked out: app/dancemirror" }]);
  assert.equal(tracker.hasPending("t1"), false);

  // Renderer stream and snapshot both preserve history + linked prompt + reply in order.
  const reduced = replayChat(events);
  assert.equal(reduced.messages.length, 4);
  assert.equal(reduced.messages[0].role, "user");
  assert.equal(reduced.messages[2].role, "user");
  assert.ok(reduced.messages[2].role === "user" && reduced.messages[2].text.includes(`id ${cardId}`));
  assert.equal(reduced.messages[3].role, "assistant");
  engine.stop("t1");
});

test("interrupting while ACP session/load is in flight drops pre-history queued messages", async () => {
  const { child, events, engine, started } = setup("antigravity", "ses_asleep_cancel");
  let loadId: number | null = null;
  let promptDispatched = false;
  child.onWrite = (line) => {
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      child.print({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
    } else if (msg.method === "session/load") {
      loadId = msg.id;
    } else if (msg.method === "session/prompt") {
      promptDispatched = true;
    }
  };

  await started;
  await settle(2);
  assert.equal(engine.send("t1", "cancel me before load"), true);
  engine.interrupt("t1");
  child.print({ jsonrpc: "2.0", id: loadId, result: {} });
  await settle(6);

  assert.equal(promptDispatched, false, "interrupted pre-load prompt should never be sent");
  assert.equal(replayChat(events).messages.length, 0, "cancelled pre-history message should not reappear after history");
  engine.stop("t1");
});

test("a message sent while Claude asks for approval waits, saved, and joins the turn once it's answered", async () => {
  const { child, engine, started } = setup("claude");
  await started;
  engine.send("t1", "go");
  child.print({ type: "control_request", request_id: "r1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" }, tool_use_id: "tu1" } });
  await tick();
  const said = () => sentToClaude(child).filter((m) => m.type === "user").length;
  assert.equal(engine.send("t1", "and the docs", [], { id: "msg-docs" }), true);
  await tick();
  assert.equal(said(), 1, "not handed over while it can't read it");
  const queue = () => replayChat(engine.snapshot("t1")).queue.items.map((i) => i.id);
  assert.deepEqual(queue(), ["msg-docs"]);
  engine.answer("t1", "r1", "allow_once");
  await tick();
  await tick();
  assert.equal(said(), 2, "in the same turn, without a Stop");
  assert.deepEqual(queue(), []);
  assert.ok(!sentToClaude(child).some((m) => m.request?.subtype === "interrupt"));
});

test("mobile history restores the disk prefix after live eviction and keeps an unflushed prompt", async () => {
  const disk: ChatEvent[] = [];
  for (let i = 0; i < 301; i++) {
    disk.push({ kind: "user_message", id: `disk-u${i}`, text: `old prompt ${i}`, at: "2027-01-01T00:00:00Z" });
    disk.push({ kind: "block_start", key: `text${i}`, block: "text" }, { kind: "text_delta", key: `text${i}`, text: `old answer ${i}` }, { kind: "turn_ended", outcome: "success" });
  }
  const { engine, started } = setup("claude", "s-history", async () => disk, { maxTotalMemoryBytes: 1_024 });
  await started;
  const live = engine.transcriptOf("t1")!;
  assert.ok(live.messages.length < 602, "live event memory remains bounded");
  const full = await engine.historyTranscriptOf("t1");
  assert.equal(full?.messages.filter(m => m.role === "user").length, 301);
  assert.equal(full?.messages[0].role, "user");
  // A fresh prompt and reply may exist in memory before the provider flushes its file.
  engine.send("t1", "unflushed prompt");
  const latest = await engine.historyTranscriptOf("t1");
  assert.ok(latest?.messages.some(m => m.role === "user" && m.text === "unflushed prompt"));
  assert.ok(latest?.messages.some(m => m.role === "user" && m.text === "old prompt 0"));
  engine.stop("t1");
});

test("mergeDiskAndLiveTranscript does not duplicate live turns flushed with provider IDs and shifted timestamps", () => {
  const disk = replayChat([
    { kind: "user_message", id: "hu0", text: "first prompt", at: "2027-01-02T01:00:02.000Z" },
    { kind: "block_start", key: "t0", block: "text" },
    { kind: "text_delta", key: "t0", text: "first reply" },
    { kind: "turn_ended", outcome: "success" },
    { kind: "user_message", id: "hu1", text: "continue", at: "2027-01-02T01:05:03.000Z" },
    { kind: "block_start", key: "t1", block: "text" },
    { kind: "text_delta", key: "t1", text: "second reply" },
    { kind: "turn_ended", outcome: "success" },
    { kind: "user_message", id: "hu2", text: "continue", at: "2027-01-02T01:20:04.000Z" },
    { kind: "block_start", key: "t2", block: "text" },
    { kind: "text_delta", key: "t2", text: "third reply" },
    { kind: "turn_ended", outcome: "success" },
  ]);

  // Live session started via engine.send() has local IDs and send-time timestamps (~2s earlier than JSONL flush).
  const live = replayChat([
    { kind: "user_message", id: "local-1", text: "first prompt", at: "2027-01-02T01:00:00.000Z" },
    { kind: "block_start", key: "lt0", block: "text" },
    { kind: "text_delta", key: "lt0", text: "first reply" },
    { kind: "turn_ended", outcome: "success" },
    { kind: "user_message", id: "local-2", text: "continue", at: "2027-01-02T01:05:01.000Z" },
    { kind: "block_start", key: "lt1", block: "text" },
    { kind: "text_delta", key: "lt1", text: "second reply" },
    { kind: "turn_ended", outcome: "success" },
    { kind: "user_message", id: "local-3", text: "continue", at: "2027-01-02T01:20:01.000Z" },
    { kind: "block_start", key: "lt2", block: "text" },
    { kind: "text_delta", key: "lt2", text: "third reply" },
    { kind: "turn_ended", outcome: "success" },
  ]);

  const merged = mergeDiskAndLiveTranscript(disk, live);
  const users = merged.messages.filter((m) => m.role === "user");
  assert.equal(users.length, 3, "must not duplicate flushed live turns");
  assert.deepEqual(users.map((u) => u.text), ["first prompt", "continue", "continue"]);
  assert.equal(users[2].id, "local-3", "anchors at newest shared repeated prompt, not earlier one");
});
