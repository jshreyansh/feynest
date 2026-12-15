import test from "node:test";
import assert from "node:assert/strict";
import { FALLBACK_DISABLED, RETRY_LIMIT, fallbackNotice, pickAutoFallbackModel, retryDelay, retryable, wantsFallback } from "../shared/chat-failure";
import { EMPTY_TRANSCRIPT, reduceChat, replayChat } from "../shared/chat-transcript";
import { createAcpStreamState, parseAcpUpdate } from "../shared/chat-stream-acp";
import { createCodexStreamState, parseCodexMessage } from "../shared/chat-stream-codex";
import { createClaudeStreamState, parseClaudeLine } from "../shared/chat-stream-claude";
import { toThreadMessages } from "../src/toolbar/chat/threadMessages";
import { TerminalFailureScanner, stripAnsi, terminalFailureLabel, terminalLineFailure } from "../shared/terminal-failure";
import { TelemetryService } from "../electron/telemetry-service";
import { getTelemetryBadgeLabel } from "../src/terminal/telemetryPresentation";
import { claude, rig, settle } from "./agent-activity-rig";

// T-107 step 3: Feynest's own retries, the opt-in fallback model, and failures printed in a terminal.

test("only a server or network failure is retried; only a model or quota failure falls back", () => {
  assert.equal(retryable("server_or_network"), true);
  for (const kind of ["signed_out", "model_unavailable", "out_of_quota", "crashed", "silent_stop"] as const) assert.equal(retryable(kind), false, kind);
  assert.equal(wantsFallback("model_unavailable"), true);
  assert.equal(wantsFallback("out_of_quota"), true);
  for (const kind of ["signed_out", "server_or_network", "crashed", "silent_stop"] as const) assert.equal(wantsFallback(kind), false, kind);
});

test("the wait doubles from 2s, a quarter either way, and never passes 30s", () => {
  assert.equal(retryDelay(1, 0.5), 2_000);
  assert.equal(retryDelay(2, 0.5), 4_000);
  assert.equal(retryDelay(3, 0.5), 8_000);
  assert.equal(retryDelay(1, 0), 1_500);
  assert.equal(retryDelay(1, 0.9999), 2_500);
  assert.equal(retryDelay(10, 0.5), 30_000);
  assert.ok(retryDelay(10, 0.9999) <= 37_500);
  assert.equal(RETRY_LIMIT, 3);
});

test("a retry shows while it waits and while it runs, and goes when called off or done", () => {
  const failed = replayChat([
    { kind: "user_message", id: "u", text: "hi", at: "" },
    { kind: "turn_ended", outcome: "error", error: "503 Service Unavailable" },
  ]);
  const waiting = reduceChat(failed, { kind: "retry", status: "waiting", attempt: 1, max: 3, dueAt: "2026-12-14T00:00:02Z" });
  assert.deepEqual(waiting.retry, { status: "waiting", attempt: 1, max: 3, dueAt: "2026-12-14T00:00:02Z" });
  assert.equal(waiting.problem?.kind, "server_or_network", "the card stays while it waits");
  assert.equal(waiting.running, false);
  const sending = reduceChat(waiting, { kind: "retry", status: "sending", attempt: 1, max: 3 });
  assert.equal(sending.running, true);
  assert.equal(sending.problem, null);
  assert.equal(sending.retry?.status, "sending");
  // The same message isn't shown twice.
  assert.equal(sending.messages.filter((m) => m.role === "user").length, 1);
  assert.equal(reduceChat(sending, { kind: "turn_ended", outcome: "success" }).retry, null);
  assert.equal(reduceChat(waiting, { kind: "retry", status: "cancelled", attempt: 1, max: 3 }).retry, null);
  assert.equal(reduceChat(waiting, { kind: "user_message", id: "u2", text: "other", at: "" }).retry, null);
  assert.equal(reduceChat(waiting, { kind: "exited", code: null }).retry, null);
  assert.equal(reduceChat(waiting, { kind: "started" }).retry, null);
});

test("the fallback model is the chat's to show, and a switch is said in the chat", () => {
  const set = reduceChat(EMPTY_TRANSCRIPT, { kind: "fallback_model", model: "flash" });
  assert.equal(set.fallbackModel, "flash");
  assert.equal(reduceChat(set, { kind: "fallback_model", model: null }).fallbackModel, null);
  const notice = fallbackNotice("pro", "flash", "Antigravity", "2026-12-14T00:00:00Z");
  const t = replayChat([notice]);
  assert.deepEqual(t.messages[0], { role: "note", id: notice.id, kind: "notice", text: notice.text, tone: "warn", code: "fallback_model", model: "flash", from: "pro" });
  const parts = toThreadMessages(t.messages)[0].content;
  assert.deepEqual(parts[0], { type: "data-notice", data: { text: notice.text, tone: "warn", code: "fallback_model", model: "flash", from: "pro" } });
  // Each switch is its own line.
  assert.notEqual(fallbackNotice("pro", "flash", "A", "t1").id, fallbackNotice("pro", "flash", "A", "t2").id);
});

test("an agent's own failure line in its terminal is found, with its kind", () => {
  const cases: Array<[string, string]> = [
    [`API Error: 401 {"type":"error","error":{"type":"authentication_error"}} · Please run /login`, "signed_out"],
    [`  ⎿  API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}`, "server_or_network"],
    ["■ unexpected status 401 Unauthorized: Missing bearer", "signed_out"],
    ["Error: 429 Too Many Requests", "out_of_quota"],
    ["✕ [API Error: Model not found: gemini-9-pro]", "model_unavailable"],
    ["There's an issue with the selected model (claude-old). It may not exist or you may not have access to it.", "model_unavailable"],
    ["ProviderModelNotFoundError: anthropic/claude-x", "model_unavailable"],
    ["You've hit your usage limit. Upgrade to Pro or try again in 3 hours.", "out_of_quota"],
    ["error: stream disconnected before completion: connection reset", "server_or_network"],
  ];
  for (const [line, kind] of cases) assert.equal(terminalLineFailure(line)?.kind, kind, line);
});

test("tool output, prose, retries and a shell's own errors are not an agent failing", () => {
  const quiet = [
    "API Error (529 overloaded) · Retrying in 5 seconds… (attempt 1/10)",
    "  ⎿  Error: 401 Unauthorized",
    "│ curl: (22) The requested URL returned error: 401",
    "> why do I get Error: 429 here?",
    "The test checks that a 429 response triggers a backoff.",
    "Error: ENOENT: no such file or directory, open 'x.json'",
    "fatal: not a git repository",
    "npm ERR! 404 Not Found - GET https://registry.npmjs.org/x",
    "",
    "x".repeat(500) + " API Error: 401",
  ];
  for (const line of quiet) assert.equal(terminalLineFailure(line), null, line);
});

test("the scanner reads colours away, a line split across chunks whole, and rows a TUI draws", () => {
  assert.equal(stripAnsi("\x1b[31mError:\x1b[0m 429"), "Error: 429");
  const scanner = new TerminalFailureScanner();
  assert.equal(scanner.feed("working…\r\n\x1b[1;31mAPI Err"), null);
  assert.equal(scanner.feed("or: 401 unauthorized\x1b[0m\r\n")?.kind, "signed_out");
  // Rows drawn by moving the cursor, no newline between them.
  assert.equal(new TerminalFailureScanner().feed("\x1b[3;1HThinking\x1b[4;1H■ unexpected status 503 Service Unavailable\x1b[5;1H")?.kind, "server_or_network");
  assert.equal(terminalFailureLabel("out_of_quota"), "Out of quota");
});

test("an agent terminal that prints a failure shows it until the person sends something; a shell never does", () => {
  const service = new TelemetryService({ processPollIntervalMs: 0 });
  try {
    service.registerTerminal({ terminalId: "agy-t", worktreePath: "/tmp/p", agentTerminal: true, ptyId: 901 });
    service.recordPtyOutput("agy-t", "\x1b[31m✕ [API Error: 429 RESOURCE_EXHAUSTED]\x1b[0m\r\n");
    let snap = service.getTerminalSnapshot("agy-t");
    assert.equal(snap?.derived_status, "error");
    assert.equal(snap?.output_failure?.kind, "out_of_quota");
    assert.equal(getTelemetryBadgeLabel(snap), "Out of quota");
    // Typing alone isn't sending.
    service.recordPtyInput("agy-t", "h");
    assert.equal(service.getTerminalSnapshot("agy-t")?.output_failure?.kind, "out_of_quota");
    service.recordPtyInput("agy-t", "\r");
    snap = service.getTerminalSnapshot("agy-t");
    assert.equal(snap?.output_failure, undefined);
    assert.notEqual(snap?.derived_status, "error");

    service.registerTerminal({ terminalId: "sh", worktreePath: "/tmp/p", agentTerminal: false, ptyId: 902 });
    service.recordPtyOutput("sh", "Error: 401 Unauthorized\r\nAPI Error: 529 overloaded\r\n");
    snap = service.getTerminalSnapshot("sh");
    assert.equal(snap?.output_failure, undefined);
    assert.notEqual(snap?.derived_status, "error");
  } finally {
    service.dispose();
  }
});

test("the fallback model is kept per agent on disk, beside the chats' modes, and can be cleared", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { chatModeStore } = await import("../electron/manager-chat/chat-modes");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-fallback-"));
  try {
    const file = path.join(dir, "chat-modes.json");
    const store = chatModeStore(file);
    store.set("chat-1", "plan");
    store.setFallback("antigravity", "gemini-flash");
    const again = chatModeStore(file);
    assert.equal(again.getFallback("antigravity"), "gemini-flash");
    assert.equal(again.getFallback("claude"), null);
    assert.equal(again.get("chat-1"), "plan");
    again.setFallback("antigravity", null);
    assert.equal(chatModeStore(file).getFallback("antigravity"), null);
    assert.deepEqual(fs.readdirSync(dir), ["chat-modes.json"], "no staging file left behind");
    fs.writeFileSync(file, JSON.stringify({ fallbacks: { a: 5, b: "m" } }));
    assert.equal(chatModeStore(file).getFallback("a"), null);
    assert.equal(chatModeStore(file).getFallback("b"), "m");
    store.setFallback("codex", FALLBACK_DISABLED);
    assert.equal(chatModeStore(file).getFallback("codex"), FALLBACK_DISABLED);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("pickAutoFallbackModel picks a safe alternative without ever looping back to the failing model", () => {
  const models = [
    { id: "opus", label: "Opus", efforts: [], isDefault: true },
    { id: "sonnet", label: "Sonnet", efforts: [] },
    { id: "haiku", label: "Haiku", efforts: [] },
  ];
  // Retired non-default model -> prefers agent's default.
  assert.equal(pickAutoFallbackModel(models, "retired-v1", "model_unavailable"), "opus");
  // Default model failed (explicitly or via null) -> picks another offered model, never opus.
  assert.equal(pickAutoFallbackModel(models, "opus", "model_unavailable"), "sonnet");
  assert.equal(pickAutoFallbackModel(models, null, "model_unavailable"), "sonnet");
  // Quota failure -> prefers lighter tier (sonnet/haiku/flash/mini) over another heavy model.
  assert.equal(pickAutoFallbackModel(models, "opus", "out_of_quota"), "sonnet");
  assert.equal(pickAutoFallbackModel(models, "sonnet", "out_of_quota"), "haiku");
  // Only 1 model offered -> returns null so we never switch to the same failing default.
  assert.equal(pickAutoFallbackModel([{ id: "only", label: "Only", efforts: [], isDefault: true }], null, "model_unavailable"), null);
  assert.equal(pickAutoFallbackModel([{ id: "only", label: "Only", efforts: [] }], "only", "out_of_quota"), null);

  const autoNotice = fallbackNotice("opus", "sonnet", "Claude", "2026-12-14T00:00:00Z", true);
  assert.equal(autoNotice.auto, true);
  assert.match(autoNotice.text, /switched automatically to sonnet/i);
  const t = replayChat([autoNotice]);
  const parts = toThreadMessages(t.messages)[0].content;
  assert.deepEqual(parts[0], { type: "data-notice", data: { text: autoNotice.text, tone: "warn", code: "fallback_model", model: "sonnet", from: "opus", auto: true } });
});

test("OpenCode opencode/retry updates surface waiting/sending retries and clear on reply", () => {
  const state = createAcpStreamState();
  const dueAt = "2026-12-14T15:32:21.508Z";
  const ev1 = parseAcpUpdate(state, {
    sessionUpdate: "session_info_update",
    _meta: {
      "opencode/retry": {
        attempt: 2,
        nextRetryAt: dueAt,
        error: { type: "provider.transport", message: "ECONNREFUSED: Unable to connect." },
      },
    },
  });
  assert.deepEqual(ev1, [
    {
      kind: "retry",
      status: "waiting",
      source: "agent",
      attempt: 2,
      dueAt,
      error: "ECONNREFUSED: Unable to connect.",
      failureKind: "server_or_network",
    },
  ]);

  // OpenCode clears opencode/retry to null right before firing attempt 2: transitions to sending without flicker.
  const ev2 = parseAcpUpdate(state, {
    sessionUpdate: "session_info_update",
    _meta: { "opencode/retry": null },
  });
  assert.deepEqual(ev2, [
    {
      kind: "retry",
      status: "sending",
      source: "agent",
      attempt: 2,
      error: "ECONNREFUSED: Unable to connect.",
      failureKind: "server_or_network",
    },
  ]);

  // Child session retries are ignored.
  assert.deepEqual(
    parseAcpUpdate(state, {
      sessionUpdate: "session_info_update",
      _meta: { "opencode/child-session": { id: "c1" }, "opencode/retry": { attempt: 1 } },
    }),
    [],
  );

  // Transcript reduces waiting -> sending -> cleared as soon as agent replies.
  let tr = replayChat([
    { kind: "user_message", id: "u1", text: "hi", at: "" },
    ...ev1,
  ]);
  assert.equal(tr.running, true);
  assert.equal(tr.retry?.status, "waiting");
  assert.equal(tr.retry?.source, "agent");
  assert.equal(tr.retry?.attempt, 2);

  tr = replayChat(ev2, tr);
  assert.equal(tr.retry?.status, "sending");

  const replyEvents = parseAcpUpdate(state, {
    sessionUpdate: "agent_message_chunk",
    messageId: "m1",
    content: { type: "text", text: "Back online!" },
  });
  tr = replayChat(replyEvents, tr);
  assert.equal(tr.retry, null);
  assert.equal(tr.running, true);
});

test("ACP replay without messageId merges chunks of one user message and assigns unique IDs across turns", () => {
  const state = createAcpStreamState();
  const events = [
    ...parseAcpUpdate(state, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "hel" } }),
    ...parseAcpUpdate(state, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "lo" } }),
    ...parseAcpUpdate(state, { sessionUpdate: "agent_message_chunk", messageId: "a1", content: { type: "text", text: "hi" } }),
    ...parseAcpUpdate(state, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "second" } }),
    ...parseAcpUpdate(state, { sessionUpdate: "agent_message_chunk", messageId: "a2", content: { type: "text", text: "ok" } }),
  ];
  const users = events.filter((e): e is Extract<typeof e, { kind: "user_message" }> => e.kind === "user_message");
  assert.equal(users.length, 2);
  assert.equal(users[0].text, "hello");
  assert.equal(users[1].text, "second");
  assert.notEqual(users[0].id, users[1].id);
});

test("Codex error notifications with willRetry emit agent retry events", () => {
  const state = createCodexStreamState();
  const ev = parseCodexMessage(state, {
    method: "error",
    params: {
      error: { message: "Reconnecting... 2/5", additionalDetails: "stream disconnected: connection reset" },
      willRetry: true,
    },
  });
  assert.deepEqual(ev, [
    {
      kind: "retry",
      status: "waiting",
      source: "agent",
      attempt: 2,
      max: 5,
      error: "Reconnecting... 2/5 — stream disconnected: connection reset",
      failureKind: "server_or_network",
    },
  ]);
  // Fatal non-retrying error is ignored here (turn/completed handles it).
  assert.deepEqual(parseCodexMessage(state, { method: "error", params: { error: { message: "fatal" }, willRetry: false } }), []);
});

test("Claude system:api_retry emits agent retry events and ignores subagents", () => {
  const state = createClaudeStreamState();
  const now = Date.parse("2026-12-14T16:00:00.000Z");
  const ev = parseClaudeLine(
    state,
    JSON.stringify({
      type: "system",
      subtype: "api_retry",
      attempt: 3,
      max_retries: 10,
      retry_delay_ms: 4000,
      error_status: 529,
      error: "Overloaded",
    }),
    now,
  );
  assert.deepEqual(ev, [
    {
      kind: "retry",
      status: "waiting",
      source: "agent",
      attempt: 3,
      max: 10,
      dueAt: "2026-12-14T16:00:04.000Z",
      error: "HTTP 529: Overloaded",
      failureKind: "server_or_network",
    },
  ]);
  assert.deepEqual(
    parseClaudeLine(state, JSON.stringify({ type: "system", subtype: "api_retry", parent_tool_use_id: "sub1", attempt: 1, max_retries: 3 }), now),
    [],
  );
});

// How a failed turn reaches everything outside the chat: through the real
// engine, telemetry and node events (agent-activity-rig.ts).

test("a turn Feynest will try again is still going: no completion, no Stop, no error", async (t) => {
  const x = rig(t, { engine: { retryDelay: () => 60_000 } });
  await x.startChat();
  x.engine.send(x.id, "hi");
  x.agent().print(claude.failed("API Error: 529 overloaded_error"));
  await settle();
  assert.equal(x.engine.waitingToRetry(x.id), true);
  assert.deepEqual(x.kinds(), ["turn_started"]);
  assert.equal(x.tracker.busyState("claude", x.id), "busy");
  // Nobody counts on it any more: the turn ended with the person's stop.
  x.engine.interrupt(x.id);
  await settle();
  assert.deepEqual(x.kinds(), ["turn_started", "turn_completed:aborted"]);
});

test("a turn that fails through every retry is errored once, after the last", async (t) => {
  const x = rig(t);
  await x.startChat();
  x.engine.send(x.id, "hi");
  for (let tries = 1; tries <= 4; tries++) {
    assert.equal(x.agent().heard().length, tries);
    assert.deepEqual(x.kinds(), ["turn_started"], `before try ${tries} failed`);
    x.agent().print(claude.failed("API Error: 529 overloaded_error"));
    await settle(10);
  }
  assert.equal(x.agent().heard().length, 4, "the first and three more");
  assert.equal(x.kinds().length, 2, x.kinds().join(", "));
  assert.match(x.kinds()[1], /^errored:.*529/);
  assert.equal(x.telemetry.getTerminalSnapshot(x.id)?.derived_status, "error");
});

test("a retry that gets through is one turn, completed", async (t) => {
  const x = rig(t);
  await x.startChat();
  x.engine.send(x.id, "hi");
  x.agent().print(claude.failed("API Error: 529 overloaded_error"));
  await settle(10);
  x.agent().print(claude.says("Hello."));
  x.agent().print(claude.done);
  await settle();
  assert.deepEqual(x.kinds(), ["turn_started", "turn_completed"]);
  assert.equal(x.telemetry.getTerminalSnapshot(x.id)?.last_hook_error, undefined);
});

test("an agent that dies before its message goes again has failed", async (t) => {
  const x = rig(t, { engine: { retryDelay: () => 60_000 } });
  await x.startChat();
  x.engine.send(x.id, "hi");
  x.agent().print(claude.failed("API Error: 529 overloaded_error"));
  await settle();
  x.agent().emit("exit", 1);
  await settle();
  assert.equal(x.kinds().length, 2, x.kinds().join(", "));
  assert.match(x.kinds()[1], /^errored/);
  assert.equal(x.engine.waitingToRetry(x.id), false);
});

test("in a chat the engine's word stands over a hook's: a Stop before the retry completes nothing", async (t) => {
  const x = rig(t, { engine: { retryDelay: () => 60_000 } });
  await x.startChat();
  x.engine.send(x.id, "hi");
  x.agent().print(claude.failed("API Error: 529 overloaded_error"));
  await settle();
  x.hook("Stop");
  x.hook("StopFailure", { error: "server_error" });
  await settle();
  assert.deepEqual(x.kinds(), ["turn_started"]);
  assert.equal(x.telemetry.getTerminalSnapshot(x.id)?.turn_state, "in_turn");
});
