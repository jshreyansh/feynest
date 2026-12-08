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

test("T-95: Full access puts agy in auto, auto-approves Shell/Edit asks, settles pending cards, and keeps browser_eval gated", async () => {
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

  // Safety-gated tool (browser_eval) STILL asks even in Full access.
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
  assert.equal(child.written.find((m) => m.id === 103 && !m.method), undefined, "browser_eval must not be auto-approved");
  assert.equal(events.filter((e) => e.kind === "approval_request").length, 2);
  assert.equal(antigravityFullAccessAllows({ name: "mcp__feynest__browser_eval" }), false);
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
