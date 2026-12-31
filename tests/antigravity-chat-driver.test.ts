import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import {
  antigravityAllowKey,
  antigravityFullAccessAllows,
  antigravityRateLimit,
  startAntigravityDriver,
  withCardInput,
  type AntigravityDriverDeps,
} from "../electron/manager-chat/antigravity-driver";
import { acpUsage } from "../shared/chat-usage";
import { acpToolInput, acpToolName } from "../shared/chat-stream-acp";
import { findAgentAdapter, MEMORY_BRIEF_ENV, MEMORY_DELIVERED_ENV, withMemoryBrief } from "../shared/agent-adapters";
import { antigravityTranscriptLines } from "../electron/antigravity-transcript";
import type { ChatEvent } from "../shared/chat-events";

/** What agy 1.5.25 printed during one chat turn: a file written and `ls` run, each asked for first. */
const RECORDED = path.join(import.meta.dirname, "fixtures", "chat-jobs", "acp-agy-tools.jsonl");
const SESSION = "ea3838b7-a2e5-4ce5-8997-5e3410c00be9";

// agy 1.5.25's config options from session/new, cut to what the chat reads.
const CONFIG_OPTIONS = [
  { id: "model", category: "model", type: "select", currentValue: "gemini-4-hydrogen", options: [{ value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }] },
  { id: "thought_level", category: "thought_level", type: "select", currentValue: "high", options: ["low", "medium", "high", "xhigh"].map((value) => ({ value, name: value })) },
  { id: "mode", category: "mode", type: "select", currentValue: "default", options: ["default", "accept-edits", "auto", "plan"].map((value) => ({ value, name: value })) },
];

/** A stand-in `agy acp`: what Feynest writes is kept, what it prints is ours to feed. */
class FakeAgy extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  written: Array<Record<string, any>> = [];
  args: readonly string[] = [];
  stdin = new Writable({
    write: (chunk, _enc, done) => {
      for (const line of chunk.toString().split("\n").filter(Boolean)) this.onWrite(JSON.parse(line));
      done();
    },
  });
  onWrite(msg: Record<string, any>) {
    this.written.push(msg);
    if (msg.method === "initialize") this.print({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
    if (msg.method === "session/new") this.print({ jsonrpc: "2.0", id: msg.id, result: { sessionId: SESSION, configOptions: CONFIG_OPTIONS } });
    if (msg.method === "session/load") {
      // agy replays the conversation as it loads it.
      this.print({ jsonrpc: "2.0", method: "session/update", params: { sessionId: SESSION, update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "count to 3" } } } });
      this.print({ jsonrpc: "2.0", method: "session/update", params: { sessionId: SESSION, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "1 2 3" } } } });
      setImmediate(() => this.print({ jsonrpc: "2.0", id: msg.id, result: { configOptions: CONFIG_OPTIONS } }));
    }
    if (msg.method === "session/set_config_option") {
      const next = CONFIG_OPTIONS.map((o) => (o.id === msg.params.configId ? { ...o, currentValue: msg.params.value } : o));
      this.print({ jsonrpc: "2.0", id: msg.id, result: { configOptions: next } });
    }
  }
  kill() {
    this.emit("exit", null);
    return true;
  }
  print(msg: object) {
    this.stdout.write(`${JSON.stringify(msg)}\n`);
  }
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const settle = async (n = 10) => {
  for (let i = 0; i < n; i++) await tick();
};

function driver(sessionId: string | null = null, deps: AntigravityDriverDeps = {}) {
  const child = new FakeAgy();
  const events: ChatEvent[] = [];
  const d = startAntigravityDriver(
    {
      command: "agy",
      bridgeArgs: ["--log-file", "/tmp/feynest-t1.log"],
      cwd: "/tmp/agy-chat",
      env: { PATH: "/usr/bin:/bin" },
      sessionId,
      spawn: (_command, args) => {
        child.args = args;
        return child as unknown as ChildProcessWithoutNullStreams;
      },
      emit: (e) => events.push(e),
    },
    deps,
  );
  return { child, events, d };
}

test("agy's chat runs `agy acp` with the adapter's arguments and opens a new conversation with no MCP servers of its own", async () => {
  const { child, events, d } = driver();
  await settle();
  assert.deepEqual(child.args, ["acp", "--log-file", "/tmp/feynest-t1.log"]);
  assert.equal(child.written.find((m) => m.method === "initialize")?.params.clientCapabilities.terminal, false);
  assert.deepEqual(child.written.find((m) => m.method === "session/new")?.params, { cwd: "/tmp/agy-chat", mcpServers: [] });
  assert.deepEqual(events.find((e) => e.kind === "session"), { kind: "session", sessionId: SESSION });
  const caps = events.find((e): e is Extract<ChatEvent, { kind: "capabilities" }> => e.kind === "capabilities")!;
  assert.deepEqual(caps.modes.map((m) => m.id), ["default", "accept-edits", "auto", "full-access", "plan"]);
  assert.deepEqual(caps.models.map((m) => [m.id, m.efforts]), [["gemini-4-hydrogen", ["low", "medium", "high", "xhigh"]]]);
  assert.deepEqual(events.find((e) => e.kind === "settings"), { kind: "settings", settings: { model: "gemini-4-hydrogen", effort: "high", mode: "default" } });
  d.stop();
});

test("a recorded agy turn shows its tools as Edit and Shell cards, asks before each, and ends with its reply (agy 1.5.25)", async () => {
  const { child, events, d } = driver();
  await settle();
  d.send("Create hello.txt with hi, then run ls");
  await settle();
  const promptMsg = child.written.find((m) => m.method === "session/prompt")!;
  assert.equal(promptMsg.params.sessionId, SESSION);
  let askId = 100;
  for (const line of fs.readFileSync(RECORDED, "utf8").split("\n").filter(Boolean)) {
    const msg = JSON.parse(line.replaceAll('"SESSION"', JSON.stringify(SESSION)));
    if (msg.method === "session/request_permission") msg.id = ++askId;
    child.print(msg);
    await settle(3);
    if (msg.method === "session/request_permission") {
      const ask = events.filter((e): e is Extract<ChatEvent, { kind: "approval_request" }> => e.kind === "approval_request").at(-1)!;
      d.answer(ask.requestId, "allow_once");
      await settle(3);
      assert.deepEqual(child.written.find((m) => m.id === askId && !m.method)?.result, { outcome: { outcome: "selected", optionId: "allow" } });
    }
  }
  child.print({ jsonrpc: "2.0", id: promptMsg.id, result: { stopReason: "end_turn", usage: { inputTokens: 19952, outputTokens: 327, totalTokens: 47503 } } });
  await settle();

  const asks = events.filter((e): e is Extract<ChatEvent, { kind: "approval_request" }> => e.kind === "approval_request");
  assert.deepEqual(asks.map((a) => [a.toolName, a.input.file_path ?? a.input.command]), [
    ["Edit", "/tmp/agy-chat/hello.txt"],
    ["Shell", "ls"],
  ]);
  const tools = events.filter((e): e is Extract<ChatEvent, { kind: "block_start" }> => e.kind === "block_start" && e.block === "tool");
  assert.deepEqual(tools.map((t) => t.toolName), ["Edit", "Shell"]);
  const results = events.filter((e): e is Extract<ChatEvent, { kind: "tool_result" }> => e.kind === "tool_result");
  assert.equal(results.length, 2);
  assert.ok(results.every((r) => !r.isError));
  assert.match(results[1].output, /hello\.txt/);
  const reply = events.filter((e): e is Extract<ChatEvent, { kind: "text_delta" }> => e.kind === "text_delta").map((e) => e.text).join("");
  assert.match(reply, /which printed:/);
  assert.ok(events.some((e) => e.kind === "context" && e.used === 15940));
  assert.ok(events.some((e) => e.kind === "usage"));
  assert.deepEqual(events.filter((e) => e.kind === "turn_ended").map((e) => (e as { outcome: string }).outcome), ["success"]);
  // agy said its mode changed (to Plan, in the recording): the chat shows it.
  assert.equal((events.filter((e): e is Extract<ChatEvent, { kind: "settings" }> => e.kind === "settings").at(-1)!).settings.mode, "plan");
  d.stop();
});

test("agy's chat loads the terminal's conversation and shows what it replays as the history", async () => {
  const { child, events, d } = driver(SESSION);
  await settle(20);
  assert.deepEqual(child.written.find((m) => m.method === "session/load")?.params, { sessionId: SESSION, cwd: "/tmp/agy-chat", mcpServers: [] });
  const history = events.find((e): e is Extract<ChatEvent, { kind: "history" }> => e.kind === "history")!;
  assert.deepEqual(
    history.events.filter((e) => e.kind === "user_message").map((e) => (e as { text: string }).text),
    ["count to 3"],
  );
  assert.ok(history.events.some((e) => e.kind === "block_done" && (e as { text?: string }).text === "1 2 3"));
  assert.ok(!events.some((e) => e.kind === "text_delta"), "the replay isn't shown live");
  d.stop();
});

test("a model, effort or mode picked in the chat is set on agy's conversation", async () => {
  const { child, events, d } = driver();
  await settle();
  d.configure({ mode: "accept-edits", effort: "low" });
  await settle();
  assert.deepEqual(
    child.written.filter((m) => m.method === "session/set_config_option").map((m) => [m.params.configId, m.params.value]),
    [["thought_level", "low"], ["mode", "accept-edits"]],
  );
  assert.equal((events.filter((e): e is Extract<ChatEvent, { kind: "settings" }> => e.kind === "settings").at(-1)!).settings.mode, "accept-edits");
  d.stop();
});

test("stopping the turn cancels agy's prompt and answers an open ask as cancelled", async () => {
  const { child, events, d } = driver();
  await settle();
  d.send("go");
  await settle();
  child.print({ jsonrpc: "2.0", id: 77, method: "session/request_permission", params: { sessionId: SESSION, toolCall: { toolCallId: "c1", name: "run_command", kind: "execute", rawInput: { CommandLine: "rm -rf build" } }, options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }] } });
  await settle();
  d.interrupt();
  await settle();
  assert.ok(child.written.some((m) => m.method === "session/cancel" && m.params.sessionId === SESSION));
  assert.deepEqual(child.written.find((m) => m.id === 77 && !m.method)?.result, { outcome: { outcome: "cancelled" } });
  assert.ok(events.some((e) => e.kind === "approval_settled"));
  d.stop();
});

test("agy's input keys get the names the cards read beside them, and nothing else changes", () => {
  assert.deepEqual(withCardInput({ rawInput: { CommandLine: "ls" } }).rawInput, { CommandLine: "ls", command: "ls" });
  assert.deepEqual(withCardInput({ rawInput: { Path: "/a", Content: "x" } }).rawInput, { Path: "/a", Content: "x", file_path: "/a", content: "x" });
  const plain = { rawInput: { command: "ls" } };
  assert.equal(withCardInput(plain), plain);
  const none = { title: "t" };
  assert.equal(withCardInput(none), none);
});

test("T-95: Full access puts agy in auto, auto-approves Shell/Edit asks, settles pending cards, and doesn't gate browser_eval a second time", async () => {
  const { child, events, d } = driver();
  await settle();

  // First ask arrives in Default mode -> shows approval card with session scope.
  child.print({
    jsonrpc: "2.0",
    id: 101,
    method: "session/request_permission",
    params: {
      sessionId: SESSION,
      toolCall: { toolCallId: "c-pending", name: "run_command", kind: "execute", rawInput: { CommandLine: "python3 - << 'EOF'\nprint(1)\nEOF" } },
      options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }],
    },
  });
  await settle();
  const pendingAsk = events.filter((e): e is Extract<ChatEvent, { kind: "approval_request" }> => e.kind === "approval_request");
  assert.equal(pendingAsk.length, 1);
  assert.equal((pendingAsk[0].input as { alwaysScope?: string }).alwaysScope, "session");

  // Switching to Full access settles the pending card immediately and configures agy to `auto` (not invalid `full-access`).
  d.configure({ mode: "full-access" });
  await settle();
  assert.deepEqual(child.written.find((m) => m.id === 101 && !m.method)?.result, { outcome: { outcome: "selected", optionId: "allow" } });
  assert.ok(events.some((e) => e.kind === "approval_settled" && e.requestId === pendingAsk[0].requestId));
  assert.ok(events.some((e) => e.kind === "auto_allowed" && e.what.includes("python3")));
  assert.deepEqual(
    child.written.filter((m) => m.method === "session/set_config_option").map((m) => [m.params.configId, m.params.value]),
    [["mode", "auto"]],
  );
  assert.equal(events.filter((e): e is Extract<ChatEvent, { kind: "settings" }> => e.kind === "settings").at(-1)?.settings.mode, "full-access");

  // Subsequent Shell ask under Full access is auto-approved with no approval_request card.
  child.print({
    jsonrpc: "2.0",
    id: 102,
    method: "session/request_permission",
    params: {
      sessionId: SESSION,
      toolCall: { toolCallId: "c-next", name: "run_command", kind: "execute", rawInput: { CommandLine: "git status" } },
      options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }],
    },
  });
  await settle();
  assert.deepEqual(child.written.find((m) => m.id === 102 && !m.method)?.result, { outcome: { outcome: "selected", optionId: "allow" } });
  assert.equal(events.filter((e) => e.kind === "approval_request").length, 1, "no new approval card for Shell in Full access");
  assert.ok(events.some((e) => e.kind === "auto_allowed" && e.what === "git status"));

  // A page script goes through too: Feynest asks about it itself, at the tile's level.
  child.print({
    jsonrpc: "2.0",
    id: 103,
    method: "session/request_permission",
    params: {
      sessionId: SESSION,
      toolCall: { toolCallId: "c-eval", name: "mcp__feynest__browser_eval", kind: "execute", rawInput: { code: "1+1" } },
      options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }],
    },
  });
  await settle();
  assert.deepEqual(child.written.find((m) => m.id === 103 && !m.method)?.result, { outcome: { outcome: "selected", optionId: "allow" } });
  assert.equal(events.filter((e) => e.kind === "approval_request").length, 1);
  assert.equal(antigravityFullAccessAllows({ name: "mcp__feynest__browser_eval" }), true);
  assert.equal(antigravityFullAccessAllows({ name: "ask_question" }), false);
  assert.equal(antigravityFullAccessAllows({ name: "run_command" }), true);
  d.stop();
});

test("T-95: Always allow caches matching asks for this session even when agy only offers allow_once", async () => {
  const { child, events, d } = driver();
  await settle();

  const sendAsk = (id: number, command: string) =>
    child.print({
      jsonrpc: "2.0",
      id,
      method: "session/request_permission",
      params: {
        sessionId: SESSION,
        toolCall: { toolCallId: `c-${id}`, name: "run_command", kind: "execute", rawInput: { CommandLine: command } },
        options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }],
      },
    });

  sendAsk(201, "git status");
  await settle();
  const firstAsk = events.filter((e): e is Extract<ChatEvent, { kind: "approval_request" }> => e.kind === "approval_request").at(-1)!;
  d.answer(firstAsk.requestId, "allow_always");
  await settle();
  assert.deepEqual(child.written.find((m) => m.id === 201 && !m.method)?.result, { outcome: { outcome: "selected", optionId: "allow" } });

  // Same command repeats -> auto-allowed without showing a second card.
  sendAsk(202, "git status");
  await settle();
  assert.deepEqual(child.written.find((m) => m.id === 202 && !m.method)?.result, { outcome: { outcome: "selected", optionId: "allow" } });
  assert.equal(events.filter((e) => e.kind === "approval_request").length, 1);

  // Different command still asks.
  sendAsk(203, "rm -rf /tmp/foo");
  await settle();
  assert.equal(events.filter((e) => e.kind === "approval_request").length, 2);
  assert.equal(antigravityAllowKey("Shell", { command: "git status" }), "Shell:git status");
  assert.equal(antigravityAllowKey("Edit", { file_path: "/a" }), "Edit");
  d.stop();
});

test("T-95: startup quota emits 5h + 7d rate_limit for the active model group, updates on model switch, and /compact confirms compaction", async () => {
  const groups = [
    {
      name: "Gemini Models",
      quota: {
        fiveHour: { utilization: 0.25, resetsAt: "2026-12-07T22:00:00.000Z" },
        sevenDay: { utilization: 0.4, resetsAt: "2026-12-10T10:00:00.000Z" },
        fetchedAt: 1,
      },
    },
    {
      name: "Claude and GPT models",
      quota: {
        fiveHour: { utilization: 0.85, resetsAt: "2026-12-07T21:00:00.000Z" },
        sevenDay: { utilization: 0.9, resetsAt: "2026-12-11T10:00:00.000Z" },
        fetchedAt: 1,
      },
    },
  ];
  assert.deepEqual(antigravityRateLimit(groups, "claude-opus-5-5-medium"), {
    kind: "rate_limit",
    status: "warning",
    usedPercent: 85,
    resetsAt: "2026-12-07T21:00:00.000Z",
    window: "five_hour",
    group: "Claude and GPT models",
    secondary: { usedPercent: 90, resetsAt: "2026-12-11T10:00:00.000Z", window: "seven_day" },
    windows: [
      { kind: "session", window: "five_hour", usedPercent: 85, resetsAt: "2026-12-07T21:00:00.000Z", modelGroup: "Claude and GPT models" },
      { kind: "weekly", window: "seven_day", usedPercent: 90, resetsAt: "2026-12-11T10:00:00.000Z", modelGroup: "Claude and GPT models" },
    ],
  });

  const { child, events, d } = driver(null, { fetchQuota: async () => ({ ok: true, groups }) });
  await settle(20);
  const initialLimit = events.filter((e): e is Extract<ChatEvent, { kind: "rate_limit" }> => e.kind === "rate_limit").at(-1);
  assert.equal(initialLimit?.group, "Gemini Models");
  assert.equal(initialLimit?.usedPercent, 25);
  assert.equal(initialLimit?.secondary?.usedPercent, 40);
  assert.equal(initialLimit?.secondary?.window, "seven_day");

  // Context reading followed by /compact finishing without explicit compaction_update emits compacted.
  child.print({ jsonrpc: "2.0", method: "session/update", params: { sessionId: SESSION, update: { sessionUpdate: "usage_update", used: 180_000, size: 1_048_576 } } });
  await settle();
  d.compact?.();
  await settle();
  const compactPrompt = child.written.filter((m) => m.method === "session/prompt").at(-1)!;
  child.print({ jsonrpc: "2.0", id: compactPrompt.id, result: { stopReason: "end_turn" } });
  await settle();
  assert.deepEqual(events.find((e) => e.kind === "compacted"), { kind: "compacted", preTokens: 180_000 });

  // acpUsage reads cachedReadTokens when provided.
  assert.deepEqual(acpUsage("s1", { inputTokens: 1000, outputTokens: 200, cachedReadTokens: 800 }), {
    id: "acp:s1",
    source: "acp",
    scope: "main",
    input: 1000,
    output: 200,
    cacheRead: 800,
    completeness: "complete",
  });
  d.stop();
});

test("Antigravity audit fixes: MCP tool unwrapping, single-underscore names, always-ask names in every shape, ask_question, resume brief, and transcript decoding", async () => {
  // 1. call_mcp_tool unwraps Arguments (both object and JSON-stringified) and normalizes name.
  assert.equal(
    acpToolName("call_mcp_tool", "execute", { ServerName: "feynest", ToolName: "browser_eval", Arguments: { id: "b1", expression: "1+1" } }),
    "mcp__feynest__browser_eval",
  );
  assert.deepEqual(
    acpToolInput("call_mcp_tool", { ServerName: "feynest", ToolName: "browser_eval", Arguments: { id: "b1", expression: "1+1" } }),
    { id: "b1", expression: "1+1" },
  );
  assert.equal(
    acpToolName("call_mcp_tool", "execute", { ServerName: '"feynest"', ToolName: '"present_tour"', Arguments: '{"title":"Tour"}' }),
    "mcp__feynest__present_tour",
  );
  assert.deepEqual(
    acpToolInput("call_mcp_tool", { ServerName: '"feynest"', ToolName: '"present_tour"', Arguments: '{"title":"Tour"}' }),
    { title: "Tour" },
  );
  assert.equal(acpToolName("mcp_feynest_browser_eval", "execute", {}), "mcp__feynest__browser_eval");
  assert.equal(acpToolName("mcp_feynest_connect_nodes", "execute", {}), "mcp__feynest__connect_nodes");

  // 2. a question to the person (ask_user) stays gated in Full access across every shape agy can emit.
  assert.equal(antigravityFullAccessAllows({ name: "mcp_feynest_ask_user" }), false);
  assert.equal(
    antigravityFullAccessAllows({ name: "call_mcp_tool", rawInput: { ServerName: "feynest", ToolName: "ask_user" } }),
    false,
  );
  assert.equal(
    antigravityFullAccessAllows({ name: "call_mcp_tool", rawInput: { ServerName: '"feynest"', ToolName: '"ask_user"' } }),
    false,
  );
  assert.equal(
    antigravityFullAccessAllows({ title: "MCP Tool ask_user" }),
    false,
  );
  assert.equal(
    antigravityFullAccessAllows({
      kind: "execute",
      _meta: { antigravity: { autoReview: { trigger: { detail: "mcp(feynest/ask_user)" } } } },
    }),
    false,
  );
  assert.equal(antigravityFullAccessAllows({ name: "mcp_feynest_browser_eval" }), true, "a page script is asked about at the tile's level, not here");

  // 3. Live-captured call_mcp_tool + ask_question flow over ACP driver.
  const child = new FakeAgy();
  const origOnWrite = child.onWrite.bind(child);
  child.onWrite = (msg) => {
    if (msg.method === "initialize") {
      child.written.push(msg);
      child.print({
        jsonrpc: "2.0",
        id: msg.id,
        result: { protocolVersion: 1, agentCapabilities: { loadSession: true, _meta: { antigravity: { systemPrompt: { append: true } } } } },
      });
      return;
    }
    origOnWrite(msg);
  };
  const events: ChatEvent[] = [];
  const d = startAntigravityDriver({
    command: "agy",
    bridgeArgs: ["--log-file", "/tmp/feynest-t2.log"],
    cwd: "/tmp/agy-chat",
    env: { PATH: "/usr/bin:/bin" },
    sessionId: SESSION,
    memoryBrief: "Workdesk memory brief",
    spawn: () => child as unknown as ChildProcessWithoutNullStreams,
    emit: (e) => events.push(e),
  });
  await settle(20);

  // Resumed session receives memoryBrief on session/load too.
  const loadMsg = child.written.find((m) => m.method === "session/load")!;
  assert.deepEqual(loadMsg.params._meta, { antigravity: { systemPrompt: { append: "Workdesk memory brief" } } });

  // A live-shaped call_mcp_tool browser_eval permission request in Default mode asks, with unwrapped input;
  // switching to Full access then answers it.
  child.print({
    jsonrpc: "2.0",
    id: 301,
    method: "session/request_permission",
    params: {
      sessionId: SESSION,
      toolCall: {
        sessionUpdate: "tool_call",
        toolCallId: "call_eval_live",
        name: "call_mcp_tool",
        kind: "execute",
        title: "MCP Tool browser_eval",
        rawInput: { ServerName: "feynest", ToolName: "browser_eval", Arguments: { id: "test", expression: "1+1" } },
      },
      options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }],
      _meta: { antigravity: { autoReview: { decision: "escalated", mode: "auto", trigger: { type: "effective_grant", detail: "mcp(feynest/browser_eval)" } } } },
    },
  });
  await settle();
  assert.equal(child.written.find((m) => m.id === 301 && !m.method), undefined, "it asks in Default mode");
  const evalAsk = events.filter((e): e is Extract<ChatEvent, { kind: "approval_request" }> => e.kind === "approval_request").at(-1)!;
  assert.equal(evalAsk.toolName, "mcp__feynest__browser_eval");
  assert.equal((evalAsk.input as Record<string, unknown>).expression, "1+1");
  assert.equal((evalAsk.input as Record<string, unknown>).id, "test");
  d.configure({ mode: "full-access" });
  await settle();
  assert.deepEqual(child.written.find((m) => m.id === 301 && !m.method)?.result, { outcome: { outcome: "selected", optionId: "allow" } });

  // ask_question fallback emits afterTurn question_request when the turn ends cleanly,
  // and answerQuestion sends the follow-up prompt without reopening on Turn 2's late updates.
  const promptReq = () => child.written.filter((m) => m.method === "session/prompt").at(-1)!;
  d.send("Ask me a color");
  await settle();
  const turn1Prompt = promptReq();
  child.print({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: SESSION,
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "call_q1",
        name: "ask_question",
        kind: "other",
        status: "in_progress",
        title: "Run ask_question",
        rawInput: {
          questions: [{ question: "Pick a color?", options: ["(Recommended) Brass", "Sage"], is_multi_select: false }],
        },
      },
    },
  });
  await settle();
  assert.equal(events.filter((e) => e.kind === "question_request").length, 0, "tool_call alone must not open a card before end_turn or elicitation/create");
  // End Turn 1 cleanly while ask_question is still unfinished -> fallback afterTurn card opens.
  child.print({ jsonrpc: "2.0", id: turn1Prompt.id, result: { stopReason: "end_turn" } });
  await settle();
  const qReq = events.find((e): e is Extract<ChatEvent, { kind: "question_request" }> => e.kind === "question_request")!;
  assert.ok(qReq, "ask_question should emit a fallback question_request on end_turn");
  assert.equal(qReq.afterTurn, true);
  assert.equal(qReq.toolCallId, "call_q1");
  assert.equal(qReq.questions[0].question, "Pick a color?");
  assert.deepEqual(qReq.questions[0].options, [{ label: "Brass", recommended: true }, { label: "Sage" }]);

  assert.equal(d.answerQuestion(qReq.requestId, { [qReq.questions[0].id]: ["Brass"] }), "sent");
  await settle();
  assert.ok(events.some((e) => e.kind === "question_settled" && e.requestId === qReq.requestId));
  const followUp = promptReq();
  assert.deepEqual(followUp.params.prompt, [{ type: "text", text: "Brass" }]);

  // Turn 2 start: agy sends late tool_call_update (in_progress then completed) for the SAME call_q1.
  // Must NOT reopen question_request or emit a second tool card!
  child.print({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: SESSION, update: { sessionUpdate: "tool_call_update", toolCallId: "call_q1", name: "ask_question", status: "in_progress" } },
  });
  child.print({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: SESSION, update: { sessionUpdate: "tool_call_update", toolCallId: "call_q1", name: "ask_question", status: "completed" } },
  });
  await settle();
  assert.equal(events.filter((e) => e.kind === "question_request").length, 1, "late Turn 2 update must never reopen answered ask_question");
  assert.equal(events.filter((e) => e.kind === "block_start" && e.toolCallId === "call_q1").length, 1, "late Turn 2 update must never emit a duplicate tool card");

  // 4. withMemoryBrief skips MCP brief file when memoryDeliveredByProtocol is true.
  const agyAdapter = findAgentAdapter("antigravity")!;
  const basePlan = { args: [], placement: "prepend" as const, env: {}, files: [] };
  const chatPlan = withMemoryBrief(agyAdapter, basePlan, {
    terminalId: "t-chat",
    tempFile: (n) => `/tmp/${n}`,
    memoryBrief: "Brief",
    memoryDeliveredByProtocol: true,
  });
  assert.equal(chatPlan.env[MEMORY_DELIVERED_ENV], "1");
  assert.equal(chatPlan.env[MEMORY_BRIEF_ENV], undefined);
  assert.equal(chatPlan.files.length, 0);

  // 5. antigravityTranscriptLines decodes JSON-encoded argument strings.
  const exported = antigravityTranscriptLines(
    JSON.stringify({
      step_index: 1,
      type: "PLANNER_RESPONSE",
      content: "",
      tool_calls: [{ name: "call_mcp_tool", arguments: { ServerName: '"feynest"', Arguments: '{"all":true}' } }],
    }),
    "/tmp/repo",
  );
  assert.equal(exported.length, 1);
  const parsedLine = JSON.parse(exported[0]);
  assert.deepEqual(parsedLine.tool_calls[0].arguments, { ServerName: "feynest", Arguments: { all: true } });

  d.stop();
});

// T-107: agy ends a turn its executor broke as end_turn; its log says what happened.
test("a turn agy ends as a success but its log says broke is shown as the failure the log names", async () => {
  let log = "I1214 starting\n";
  const readLog = { size: () => log.length, since: (_path: string, from: number) => log.slice(from) };
  const { child, events, d } = driver(null, { readLog });
  await settle();
  d.send("hi");
  await settle();
  // Written before this turn: not this turn's failure.
  const prompt = child.written.find((m) => m.method === "session/prompt");
  log += "E1214 13:22:58.100000 1 errorreport.go:282] failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532\n";
  child.print({ jsonrpc: "2.0", id: prompt?.id, result: { stopReason: "end_turn" } });
  await settle();
  const ended = events.find((e): e is Extract<ChatEvent, { kind: "turn_ended" }> => e.kind === "turn_ended");
  assert.equal(ended?.outcome, "error");
  assert.equal(ended?.failure?.kind, "model_unavailable");
  assert.match(ended?.error ?? "", /unknown model key MODEL_PLACEHOLDER_M532/);
  d.stop();
});

test("an earlier turn's error in agy's log isn't blamed on a turn that went through", async () => {
  const log = "E1214 13:00:00.000000 1 errorreport.go:282] agent executor error: generating and executing: 404 NOT_FOUND\n";
  const readLog = { size: () => log.length, since: (_path: string, from: number) => log.slice(from) };
  const { child, events, d } = driver(null, { readLog });
  await settle();
  d.send("hi");
  await settle();
  const prompt = child.written.find((m) => m.method === "session/prompt");
  child.print({ jsonrpc: "2.0", method: "session/update", params: { sessionId: SESSION, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello" } } } });
  child.print({ jsonrpc: "2.0", id: prompt?.id, result: { stopReason: "end_turn" } });
  await settle();
  const ended = events.find((e): e is Extract<ChatEvent, { kind: "turn_ended" }> => e.kind === "turn_ended");
  assert.equal(ended?.outcome, "success");
  d.stop();
});

test("agy exiting 0 on its own is a failure; its sign-in chatter isn't given as the reason", async () => {
  const { child, events } = driver();
  await settle();
  child.stderr.write("Not logged into Antigravity, using API key\n");
  await settle();
  child.emit("exit", 0, null);
  await settle();
  const exited = events.find((e): e is Extract<ChatEvent, { kind: "exited" }> => e.kind === "exited");
  assert.equal(exited?.unexpected, true);
  assert.equal(exited?.failure?.kind, "crashed");
  assert.doesNotMatch(exited?.error ?? "", /Not logged into/);
});

test("a remembered agy model it no longer offers is not set; a notice says so", async () => {
  const { child, events, d } = driver();
  // As the engine does at launch: what was picked before is handed over before the session opens.
  d.configure({ model: "MODEL_PLACEHOLDER_M532", effort: "low" });
  await settle();
  assert.ok(!child.written.some((m) => m.method === "session/set_config_option" && m.params.value === "MODEL_PLACEHOLDER_M532"));
  assert.ok(child.written.some((m) => m.method === "session/set_config_option" && m.params.configId === "thought_level" && m.params.value === "low"));
  const notice = events.find((e): e is Extract<ChatEvent, { kind: "notice" }> => e.kind === "notice");
  assert.equal(notice?.model, "MODEL_PLACEHOLDER_M532");
  d.stop();
});

test("subagent transcript reconciliation retries partial JSONL records and reads rotated logs", async () => {
  let transcript = "";
  const transcriptFile = "/tmp/agy-completion-transcript.jsonl";
  const { child, events, d } = driver(null, {
    transcriptFile: () => transcriptFile,
    readLog: {
      size: file => file === transcriptFile ? Buffer.byteLength(transcript) : 0,
      since: (file, from) => file === transcriptFile ? Buffer.from(transcript).subarray(from).toString() : "",
    },
  });
  const update = (toolCallId: string, childId: string) => child.print({ jsonrpc: "2.0", method: "session/update", params: { sessionId: SESSION, update: {
    sessionUpdate: "tool_call", toolCallId, title: "invoke_subagent", status: "completed",
    rawInput: { Role: "Reviewer", Prompt: "Review" }, rawOutput: { conversationId: childId },
  } } });
  const endTurn = async () => {
    const prompt = child.written.filter(m => m.method === "session/prompt").at(-1)!;
    child.print({ jsonrpc: "2.0", id: prompt.id, result: { stopReason: "end_turn" } });
    await settle();
  };
  const line = (id: string) => JSON.stringify({ type: "SYSTEM_MESSAGE", content: `<SYSTEM_MESSAGE>\n[Message] sender=${id} content=Résumé ready\n</SYSTEM_MESSAGE>` }) + "\n";
  try {
    await settle();
    d.send("review"); await settle();
    update("spawn-a", "child-a"); await settle();
    const full = line("child-a");
    transcript = full.slice(0, -5);
    await endTurn();
    assert.ok(!events.some(e => e.kind === "subagent_run" && e.patch.state === "completed"));
    transcript = full;
    d.send("check completion"); await settle(); await endTurn();
    assert.ok(events.some(e => e.kind === "subagent_run" && e.patch.state === "completed"));
    d.send("review again"); await settle();
    update("spawn-b", "b"); await settle();
    // Truncate/rotate the log, producing a shorter record than the prior cursor.
    transcript = line("b");
    const before = events.length;
    await endTurn();
    assert.ok(events.slice(before).some(e => e.kind === "subagent_run" && e.patch.state === "completed"));
  } finally { d.stop(); }
});
