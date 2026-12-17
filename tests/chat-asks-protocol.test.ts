import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { ChatEvent } from "../shared/chat-events";
import { replayChat } from "../shared/chat-transcript";
import { timelineToChatEvents } from "../shared/chat-history";
import { antigravityAnswerStore, startAntigravityDriver } from "../electron/manager-chat/antigravity-driver";
import { ChatEngine, type ChatEngineDeps } from "../electron/manager-chat/chat-engine";
import { CODEX_ASK_ASYNC_TOOL, CODEX_ASYNC_QUESTION_PREFIX } from "../shared/chat-stream-codex";

class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  written: string[] = [];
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
    this.emit("exit", null, null);
    return true;
  }
  print(msg: object | string) {
    this.stdout.write(`${typeof msg === "string" ? msg : JSON.stringify(msg)}\n`);
  }
  jsonWritten(): Array<Record<string, any>> {
    return this.written.map((l) => JSON.parse(l) as Record<string, any>);
  }
}

const settle = () => new Promise<void>((r) => setTimeout(r, 15));

function setupAgy(opts: { sessionId?: string | null; replay?: object[]; answers?: ReturnType<typeof antigravityAnswerStore> } = {}) {
  const child = new FakeChild();
  const events: ChatEvent[] = [];
  const prompts: Array<{ id: number; prompt: unknown }> = [];
  child.onWrite = (line) => {
    const msg = JSON.parse(line) as Record<string, any>;
    if (msg.method === "initialize") {
      child.print({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
    } else if (msg.method === "session/new") {
      child.print({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "agy-s1" } });
    } else if (msg.method === "session/load") {
      for (const u of opts.replay ?? []) {
        child.print({ jsonrpc: "2.0", method: "session/update", params: { sessionId: opts.sessionId, update: u } });
      }
      child.print({ jsonrpc: "2.0", id: msg.id, result: {} });
    } else if (msg.method === "session/prompt") {
      prompts.push({ id: msg.id, prompt: msg.params?.prompt });
    }
  };
  const driver = startAntigravityDriver(
    {
      command: "agy",
      bridgeArgs: [],
      cwd: "/repo",
      env: {},
      sessionId: opts.sessionId ?? null,
      spawn: () => child as unknown as ChildProcessWithoutNullStreams,
      emit: (e) => events.push(e),
    },
    { answers: opts.answers },
  );
  return { child, events, prompts, driver };
}

test("Antigravity fallback: recorded resurrection sequence never reopens card or duplicates tool card", async () => {
  const { child, events, prompts, driver } = setupAgy();
  await settle();

  // Turn 1: agent asks via ask_question (fallback path, no elicitation/create).
  driver.send("Pick color");
  await settle();
  const turn1Id = prompts[0].id;
  child.print({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "agy-s1",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "call_1",
        name: "ask_question",
        status: "in_progress",
        rawInput: {
          questions: [{ question: "Color?", options: ["(Recommended) Red", "Blue"], is_multi_select: false }],
        },
      },
    },
  });
  child.print({ jsonrpc: "2.0", id: turn1Id, result: { stopReason: "end_turn" } });
  await settle();

  const afterTurn1 = replayChat(events);
  assert.equal(afterTurn1.questions.length, 1);
  assert.equal(afterTurn1.questions[0].afterTurn, true);
  assert.equal(afterTurn1.questions[0].toolCallId, "call_1");

  // User answers once.
  const reqId = afterTurn1.questions[0].requestId;
  assert.equal(driver.answerQuestion(reqId, { q1: ["Red"] }), "sent");
  await settle();
  assert.equal(prompts.length, 2);

  // Turn 2 starts: agy sends late tool_call_update in_progress and completed for the SAME call_1.
  child.print({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "agy-s1", update: { sessionUpdate: "tool_call_update", toolCallId: "call_1", name: "ask_question", status: "in_progress" } },
  });
  child.print({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "agy-s1", update: { sessionUpdate: "tool_call_update", toolCallId: "call_1", name: "ask_question", status: "completed" } },
  });
  await settle();

  // Verify zero open cards, single tool card with preserved answers, user_message tagged with answersAsk.
  const midTurn2 = replayChat(events);
  assert.equal(midTurn2.questions.length, 0);
  const toolParts = midTurn2.messages.flatMap((m) => (m.role === "assistant" ? m.parts : [])).filter((p) => p.type === "tool" && p.callId === "call_1");
  assert.equal(toolParts.length, 1);
  assert.equal(toolParts[0].type === "tool" ? toolParts[0].output : "", JSON.stringify({ answers: { q1: { answers: ["Red"] } } }));
  const userReply = midTurn2.messages.find((m) => m.role === "user" && m.text === "Red");
  assert.equal(userReply?.role === "user" ? userReply.answersAsk : undefined, reqId);

  // A second answer attempt is refused and queues nothing.
  assert.equal(driver.answerQuestion(reqId, { q1: ["Blue"] }), "gone");
  child.print({ jsonrpc: "2.0", id: prompts[1].id, result: { stopReason: "end_turn" } });
  await settle();
  assert.equal(prompts.length, 2, "second answer must never queue a duplicate prompt");
  driver.stop();
});

test("Antigravity fallback: Skip sends 'Skipped.' so next message isn't hijacked, and second ask opens cleanly", async () => {
  const { child, events, prompts, driver } = setupAgy();
  await settle();

  driver.send("Go");
  await settle();
  child.print({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "agy-s1",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "call_a",
        name: "ask_question",
        status: "in_progress",
        rawInput: { questions: [{ question: "First?", options: ["A", "B"] }] },
      },
    },
  });
  child.print({ jsonrpc: "2.0", id: prompts[0].id, result: { stopReason: "end_turn" } });
  await settle();

  assert.equal(driver.answerQuestion("acp-q-call_a", null), "sent");
  await settle();
  assert.equal(prompts.length, 2);
  assert.deepEqual(prompts[1].prompt, [{ type: "text", text: "Skipped." }]);
  assert.ok(!child.jsonWritten().some((m) => m.method === "session/cancel"), "Skip must never send session/cancel");

  // Turn 2 asks a second question immediately.
  child.print({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "agy-s1",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "call_b",
        name: "ask_question",
        status: "in_progress",
        rawInput: { questions: [{ question: "Second?", options: ["X", "Y"] }] },
      },
    },
  });
  child.print({ jsonrpc: "2.0", id: prompts[1].id, result: { stopReason: "end_turn" } });
  await settle();

  const view = replayChat(events);
  assert.equal(view.questions.length, 1);
  assert.equal(view.questions[0].requestId, "acp-q-call_b");
  driver.stop();
});

test("Antigravity session/load replay never opens completed/failed ask_question and hydrates saved answers", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fey-agy-ans-"));
  const store = antigravityAnswerStore(path.join(dir, "answers.json"));
  const savedOutput = JSON.stringify({ answers: { q1: { answers: ["Brass"] } } });
  store.set("agy-resumed", "call_done", savedOutput);

  const { events, driver } = setupAgy({
    sessionId: "agy-resumed",
    answers: store,
    replay: [
      {
        sessionUpdate: "tool_call",
        toolCallId: "call_done",
        name: "ask_question",
        status: "completed",
        rawInput: { questions: [{ question: "Metal?", options: ["Brass", "Copper"] }] },
      },
      {
        sessionUpdate: "tool_call",
        toolCallId: "call_cut",
        name: "ask_question",
        status: "failed",
        rawInput: { questions: [{ question: "Interrupted?", options: ["Yes"] }] },
      },
    ],
  });
  await settle();

  const hist = events.find((e): e is Extract<ChatEvent, { kind: "history" }> => e.kind === "history");
  assert.ok(hist);
  const view = replayChat(hist.events);
  assert.equal(view.questions.length, 0, "replayed completed/failed questions must never reopen");
  const doneTool = view.messages.flatMap((m) => (m.role === "assistant" ? m.parts : [])).find((p) => p.type === "tool" && p.callId === "call_done");
  assert.equal(doneTool?.type === "tool" ? doneTool.output : "", savedOutput);
  driver.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("Antigravity native elicitation/create: form capability, qN_other folding, multi-select, partial, skip, and Stop", async () => {
  const { child, events, prompts, driver } = setupAgy();
  await settle();

  // Initialize advertised elicitation.form.
  const initMsg = child.jsonWritten().find((m) => m.method === "initialize")!;
  assert.deepEqual(initMsg.params.clientCapabilities.elicitation, { form: {} });

  // Turn 1: ask_question tool_call + native elicitation/create.
  driver.send("Ask me two things");
  await settle();
  child.print({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "agy-s1",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "call_form1",
        name: "ask_question",
        status: "in_progress",
        rawInput: {
          questions: [
            { question: "Color?", options: ["(Recommended) Red", "Blue"], is_multi_select: false },
            { question: "Toppings?", options: ["Cheese", "Basil"], is_multi_select: true },
          ],
        },
      },
    },
  });
  child.print({
    jsonrpc: "2.0",
    id: 501,
    method: "elicitation/create",
    params: {
      message: "The agent has 2 questions.",
      requestedSchema: {
        type: "object",
        properties: {
          q1: {
            type: "string",
            title: "Color?",
            oneOf: [
              { const: "1", title: "(Recommended) Red" },
              { const: "2", title: "Blue" },
            ],
          },
          q1_other: { type: "string", title: "Other" },
          q2: {
            type: "array",
            title: "Toppings?",
            items: {
              type: "string",
              anyOf: [
                { const: "1", title: "Cheese" },
                { const: "2", title: "Basil" },
              ],
            },
          },
          q2_other: { type: "string", title: "Other" },
        },
      },
    },
  });
  await settle();

  const view = replayChat(events);
  assert.equal(view.questions.length, 1);
  assert.equal(view.questions[0].requestId, "acp-q-call_form1");
  assert.equal(view.questions[0].afterTurn, undefined);
  assert.equal(view.questions[0].questions.length, 2, "qN_other must fold into qN, not become extra questions");
  assert.equal(view.questions[0].questions[0].question, "Color?");
  assert.equal(view.questions[0].questions[0].allowOther, true);
  assert.deepEqual(view.questions[0].questions[0].options, [{ label: "Red", recommended: true }, { label: "Blue" }]);
  assert.equal(view.questions[0].questions[1].multiSelect, true);

  // Answer with custom own words for q1 and option + custom own words for q2.
  assert.equal(driver.answerQuestion("acp-q-call_form1", { q1: ["Teal please"], q2: ["Cheese", "and chili"] }), "sent");
  await settle();

  const rpcReply = child.jsonWritten().find((m) => m.id === 501 && !m.method)!;
  assert.deepEqual(rpcReply.result, {
    action: "accept",
    content: { q1_other: "Teal please", q2: ["1"], q2_other: "and chili" },
  });

  // Late completed update from agy must not wipe structured output or reopen.
  child.print({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "agy-s1", update: { sessionUpdate: "tool_call_update", toolCallId: "call_form1", name: "ask_question", status: "completed" } },
  });
  await settle();
  const afterAnswer = replayChat(events);
  assert.equal(afterAnswer.questions.length, 0);
  const card = afterAnswer.messages.flatMap((m) => (m.role === "assistant" ? m.parts : [])).find((p) => p.type === "tool" && p.callId === "call_form1");
  assert.equal(
    card?.type === "tool" ? card.output : "",
    JSON.stringify({ answers: { q1: { answers: ["Teal please"] }, q2: { answers: ["Cheese", "and chili"] } } }),
  );

  // Second elicitation: Skip -> decline.
  child.print({
    jsonrpc: "2.0",
    id: 502,
    method: "elicitation/create",
    params: {
      requestedSchema: { type: "object", properties: { q1: { type: "string", title: "Skip me?", oneOf: [{ const: "1", title: "Yes" }] } } },
    },
  });
  await settle();
  assert.equal(driver.answerQuestion("acp-q-rpc-502", null), "sent");
  await settle();
  assert.deepEqual(child.jsonWritten().find((m) => m.id === 502 && !m.method)?.result, { action: "decline" });

  // Third elicitation: Stop -> cancel.
  child.print({
    jsonrpc: "2.0",
    id: 503,
    method: "elicitation/create",
    params: {
      requestedSchema: { type: "object", properties: { q1: { type: "string", title: "Cancel me?", oneOf: [{ const: "1", title: "Yes" }] } } },
    },
  });
  await settle();
  driver.interrupt();
  await settle();
  assert.deepEqual(child.jsonWritten().find((m) => m.id === 503 && !m.method)?.result, { action: "cancel" });
  assert.ok(events.some((e) => e.kind === "question_settled" && e.requestId === "acp-q-rpc-503" && e.outcome === "cancelled"));
  assert.equal(prompts.length, 1);
  driver.stop();
});

test("ChatEngine ask ledger: first answer wins, second gets already_settled, settled never reopens, restarts get fresh run, wakes held during afterTurn", async () => {
  const children: FakeChild[] = [];
  const events: ChatEvent[] = [];
  const engine = new ChatEngine({
    spawn: () => {
      const c = new FakeChild();
      c.onWrite = (line) => {
        const msg = JSON.parse(line) as Record<string, any>;
        if (msg.method === "initialize") c.print({ id: msg.id, result: {} });
        else if (msg.method === "thread/start") c.print({ id: msg.id, result: { thread: { id: "th-1" } } });
        else if (msg.method === "model/list") c.print({ id: msg.id, result: { data: [] } });
      };
      children.push(c);
      return c as unknown as ChildProcessWithoutNullStreams;
    },
    prepare: async () => ({ command: "codex", bridgeArgs: [], env: {} }),
    onEvent: (_id, e) => events.push(e),
    now: () => new Date("2026-12-17T12:00:00Z"),
  });

  await engine.start({ terminalId: "t1", agent: "codex", cwd: "/repo", sessionId: null });
  await settle();

  // Open mid-turn question codex-0.
  children[0].print({
    id: 0,
    method: "item/tool/requestUserInput",
    params: { itemId: "item-1", questions: [{ id: "q0", header: "Env", question: "Which env?", options: [{ label: "Prod" }] }] },
  });
  await settle();

  assert.equal(engine.openAsks().length, 1);
  assert.equal(engine.openAsks()[0].key, "t1:1:codex-0");
  assert.equal(engine.openAsks()[0].blocking, true);
  assert.equal(engine.isBusy("t1"), true);

  // Two surfaces answer simultaneously: first wins, second gets already_settled, only 1 stdin write!
  const first = engine.answerQuestion("t1", "codex-0", { q0: ["Prod"] });
  const second = engine.answerQuestion("t1", "codex-0", { q0: ["Prod"] });
  assert.deepEqual(first, { ok: true, outcome: "answered" });
  assert.deepEqual(second, { ok: false, reason: "already_settled", outcome: "answered" });
  assert.equal(children[0].jsonWritten().filter((m) => m.id === 0 && "result" in m).length, 1);
  assert.equal(engine.openAsks().length, 0);

  // Driver trying to re-emit codex-0 in the same run is dropped by the ledger.
  children[0].print({
    id: 0,
    method: "item/tool/requestUserInput",
    params: { itemId: "item-1", questions: [{ id: "q0", header: "Env", question: "Which env?", options: [{ label: "Prod" }] }] },
  });
  await settle();
  assert.equal(engine.openAsks().length, 0);

  // Open an afterTurn async question -> isBusy & hasOpenAsk stay true until settled!
  children[0].print({
    method: "item/completed",
    params: { threadId: "th-1", turnId: "u1", item: { type: "agentMessage", id: "async1", text: "Lunch?", delivery: "async", questions: [{ title: "Lunch?", options: ["Salad"] }] } },
  });
  children[0].print({ method: "turn/completed", params: { threadId: "th-1", turn: { id: "u1", status: "completed" } } });
  await settle();
  assert.equal(engine.hasOpenAsk("t1"), true);
  assert.equal(engine.isBusy("t1"), true, "afterTurn question must hold WakeOutbox wakes");
  assert.equal(engine.openAsks().length, 1);
  assert.equal(engine.openAsks()[0].blocking, false);

  // Skip settles it and clears busy.
  assert.deepEqual(engine.answerQuestion("t1", `${CODEX_ASYNC_QUESTION_PREFIX}async1`, null), { ok: true, outcome: "skipped" });
  assert.equal(engine.hasOpenAsk("t1"), false);
  assert.equal(engine.isBusy("t1"), false);

  // Restart process: new run allows codex-0 again!
  engine.stop("t1");
  await settle();
  await engine.start({ terminalId: "t1", agent: "codex", cwd: "/repo", sessionId: null });
  await settle();
  children[1].print({
    id: 0,
    method: "item/tool/requestUserInput",
    params: { itemId: "item-2", questions: [{ id: "q0", header: "Run2", question: "Run 2?", options: [{ label: "Yes" }] }] },
  });
  await settle();
  assert.equal(engine.openAsks().length, 1);
  assert.equal(engine.openAsks()[0].key, "t1:2:codex-0");
  engine.stop("t1");
});

test("Claude: double answer writes once, and control_cancel_request settles open questions and approvals", async () => {
  const child = new FakeChild();
  const events: ChatEvent[] = [];
  const engine = new ChatEngine({
    spawn: () => child as unknown as ChildProcessWithoutNullStreams,
    prepare: async () => ({ command: "claude", bridgeArgs: [], env: {} }),
    onEvent: (_id, e) => events.push(e),
    now: () => new Date("2026-12-17T12:00:00Z"),
  });
  await engine.start({ terminalId: "c1", agent: "claude", cwd: "/repo", sessionId: null });
  await settle();

  child.print({
    type: "control_request",
    request_id: "q-claude-1",
    request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", tool_use_id: "tu-1", input: { questions: [{ question: "Ship?", header: "Ship", options: [{ label: "Yes" }], multiSelect: false }] } },
  });
  await settle();
  assert.deepEqual(engine.answerQuestion("c1", "q-claude-1", { "Ship?": ["Yes"] }), { ok: true, outcome: "answered" });
  assert.deepEqual(engine.answerQuestion("c1", "q-claude-1", { "Ship?": ["Yes"] }), { ok: false, reason: "already_settled", outcome: "answered" });
  const writes = child.jsonWritten().filter((m) => m.type === "control_response" && m.response?.request_id === "q-claude-1");
  assert.equal(writes.length, 1);

  // Cancelled question + cancelled approval.
  child.print({
    type: "control_request",
    request_id: "q-cancel",
    request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", input: { questions: [{ question: "Wait?", header: "W", options: [{ label: "Ok" }], multiSelect: false }] } },
  });
  child.print({
    type: "control_request",
    request_id: "a-cancel",
    request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } },
  });
  await settle();
  assert.equal(engine.openAsks().length, 2);

  child.print({ type: "control_cancel_request", request_id: "q-cancel" });
  child.print({ type: "control_cancel_request", request_id: "a-cancel" });
  await settle();
  assert.equal(engine.openAsks().length, 0);
  assert.ok(events.some((e) => e.kind === "question_settled" && e.requestId === "q-cancel" && e.outcome === "cancelled"));
  assert.ok(events.some((e) => e.kind === "approval_settled" && e.requestId === "a-cancel" && e.outcome === "cancelled"));
  engine.stop("c1");
});

test("Codex history restores unanswered request_user_input_async across restart and answers it cleanly", async () => {
  const historyEvents = timelineToChatEvents([
    {
      index: 1,
      type: "tool_use",
      timestamp: "2026-12-17T12:00:00Z",
      toolName: CODEX_ASK_ASYNC_TOOL,
      textPreview: JSON.stringify({ questions: [{ title: "Target?", options: ["Staging", "Prod"] }] }),
    },
    { index: 2, type: "turn_complete", timestamp: "2026-12-17T12:00:01Z", textPreview: "" },
  ]);
  const replayed = replayChat(historyEvents);
  assert.equal(replayed.questions.length, 1);
  assert.equal(replayed.questions[0].afterTurn, true);

  const child = new FakeChild();
  const requests: Array<Record<string, any>> = [];
  child.onWrite = (line) => {
    const msg = JSON.parse(line) as Record<string, any>;
    requests.push(msg);
    if (msg.method === "initialize") child.print({ id: msg.id, result: {} });
    else if (msg.method === "thread/resume") child.print({ id: msg.id, result: { thread: { id: "th-resumed" } } });
    else if (msg.method === "model/list") child.print({ id: msg.id, result: { data: [] } });
  };
  const deps: ChatEngineDeps = {
    spawn: () => child as unknown as ChildProcessWithoutNullStreams,
    prepare: async () => ({ command: "codex", bridgeArgs: [], env: {} }),
    onEvent: () => {},
    loadHistory: async () => historyEvents,
    now: () => new Date("2026-12-17T12:00:05Z"),
  };
  const engine = new ChatEngine(deps);
  await engine.start({ terminalId: "cx-1", agent: "codex", cwd: "/repo", sessionId: "th-resumed" });
  await settle();

  const open = engine.openAsks();
  assert.equal(open.length, 1);
  assert.equal(open[0].kind, "question");
  assert.equal(open[0].blocking, false);

  const res = engine.answerQuestion("cx-1", open[0].requestId, { q0: ["Prod"] });
  assert.deepEqual(res, { ok: true, outcome: "answered" });
  await settle();
  const turnStart = requests.find((r) => r.method === "turn/start");
  assert.ok(turnStart, "restored async question answer must start a new Codex turn");
  assert.ok(JSON.stringify(turnStart.params?.input).includes("Prod"));
  engine.stop("cx-1");
});
