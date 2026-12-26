import test from "node:test";
import assert from "node:assert/strict";
import {
  brokenProcess,
  classifyFailure,
  failureDiagnostics,
  failureHeadline,
  isChatFailure,
  isStaleModel,
  staleModelNotice,
  unexpectedExit,
} from "../shared/chat-failure";
import { EMPTY_TRANSCRIPT, reduceChat, replayChat } from "../shared/chat-transcript";
import type { ChatEvent, ChatModelOption } from "../shared/chat-events";
import { isTurnActivity, silentStop } from "../electron/manager-chat/chat-engine";
import { antigravityLogFile, antigravityTurnFailure } from "../electron/manager-chat/antigravity-driver";
import { failureSurface, repeatedFailureNote, shownFailure } from "../src/toolbar/chat/failureSurface";

test("an agent's own words sort into the kinds every agent shares", () => {
  const cases: Array<[string, string]> = [
    ["401 Unauthorized", "signed_out"],
    ["You are not logged in. Run `codex login`.", "signed_out"],
    ["Invalid API key provided", "signed_out"],
    ["auth_required", "signed_out"],
    ["failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532", "model_unavailable"],
    ["generating: 404 NOT_FOUND", "model_unavailable"],
    ["The model `gpt-9` does not exist", "model_unavailable"],
    ["transport error (ResourceExhausted, HTTP 429): Third-party quota reached. RESOURCE_EXHAUSTED", "out_of_quota"],
    ["Usage limit reached", "out_of_quota"],
    ["529 overloaded_error", "server_or_network"],
    ["read ECONNRESET", "server_or_network"],
    ["503 Service Unavailable", "server_or_network"],
    ["Segmentation fault", "crashed"],
  ];
  for (const [text, kind] of cases) assert.equal(classifyFailure(text).kind, kind, text);
});

test("a plain \"not found\" is a file, not a missing model", () => {
  assert.equal(classifyFailure("ENOENT: file not found, open '/x'").kind, "crashed");
});

test("every failure offers Restart, and the ways out fit the kind", () => {
  for (const text of ["401", "unknown model", "429", "503", "boom"]) {
    assert.ok(classifyFailure(text).actions.includes("restart"), text);
    assert.ok(classifyFailure(text).actions.includes("copy_diagnostics"), text);
  }
  assert.ok(classifyFailure("401").actions.includes("sign_in"));
  assert.ok(classifyFailure("unknown model x").actions.includes("pick_model"));
  assert.equal(classifyFailure(null, "silent_stop").kind, "silent_stop");
  assert.ok(isChatFailure(classifyFailure("boom")));
  assert.ok(!isChatFailure({ kind: "nope", actions: [] }));
});

test("an exit nobody asked for is a failure whatever its code; its stderr says why", () => {
  const zero = unexpectedExit("Antigravity", 0, null, "");
  assert.equal(zero.unexpected, true);
  assert.equal(zero.code, 0);
  assert.equal(zero.failure?.kind, "crashed");
  assert.equal(zero.failure?.exited, true);
  assert.match(zero.error ?? "", /Antigravity exited with code 0 without being asked to/);
  assert.match(unexpectedExit("Codex", null, "SIGTERM", "").error ?? "", /stopped by SIGTERM/);
  assert.equal(unexpectedExit("Claude", 1, null, "Error: 401 Unauthorized").failure?.kind, "signed_out");
  assert.equal(brokenProcess("spawn agy ENOENT").failure?.exited, true);
});

test("a stopped process is clean, an unexpected one leaves a failure and a problem", () => {
  const running = replayChat([{ kind: "user_message", id: "u", text: "hi", at: "" }]);
  const stopped = reduceChat(running, { kind: "exited", code: null });
  assert.equal(stopped.failure, null);
  assert.equal(stopped.problem, null);
  const crashed = reduceChat(running, unexpectedExit("Antigravity", 0, null, ""));
  assert.match(crashed.failure ?? "", /without being asked to/);
  assert.equal(crashed.problem?.kind, "crashed");
  assert.equal(crashed.problem?.exited, true);
  // The turn it cut short ends as a failure too.
  const last = crashed.messages.at(-1);
  assert.ok(last?.role === "assistant" && last.outcome === "error" && last.failure?.kind === "crashed");
  // A code alone still fails, as before.
  assert.equal(reduceChat(EMPTY_TRANSCRIPT, { kind: "exited", code: 2 }).problem?.kind, "crashed");
});

test("a failed turn is a problem until a message, a turn that goes through or a restart", () => {
  const failed = replayChat([
    { kind: "user_message", id: "u", text: "hi", at: "" },
    { kind: "turn_ended", outcome: "error", error: "404 NOT_FOUND" },
  ]);
  assert.equal(failed.problem?.kind, "model_unavailable");
  assert.equal(failed.failure, null, "the process is still there");
  const msg = failed.messages.at(-1);
  assert.ok(msg?.role === "assistant" && msg.failure?.kind === "model_unavailable");
  // Housekeeping going through says nothing about it.
  assert.equal(reduceChat(failed, { kind: "turn_ended", outcome: "success", housekeeping: true }).problem?.kind, "model_unavailable");
  assert.equal(reduceChat(failed, { kind: "turn_ended", outcome: "interrupted" }).problem?.kind, "model_unavailable");
  assert.equal(reduceChat(failed, { kind: "turn_ended", outcome: "success" }).problem, null);
  assert.equal(reduceChat(failed, { kind: "user_message", id: "u2", text: "again", at: "" }).problem, null);
  assert.equal(reduceChat(failed, { kind: "started" }).problem, null);
  // A failure the driver classified itself is kept as it is.
  const given = reduceChat(EMPTY_TRANSCRIPT, { kind: "turn_ended", outcome: "error", error: "x", failure: classifyFailure(null, "silent_stop") });
  assert.equal(given.problem?.kind, "silent_stop");
});

test("a restart clears a dead process's failure; a notice shows once", () => {
  const dead = reduceChat(EMPTY_TRANSCRIPT, unexpectedExit("Codex", 1, null, "boom"));
  const restarted = reduceChat(dead, { kind: "started" });
  assert.equal(restarted.failure, null);
  assert.equal(restarted.problem, null);
  const notice = staleModelNotice("gemini-old", "Antigravity");
  const twice = replayChat([notice, notice]);
  assert.equal(twice.messages.length, 1);
  assert.deepEqual(twice.messages[0], { role: "note", id: "stale-model:gemini-old", kind: "notice", text: notice.text, tone: "warn", code: "stale_model", model: "gemini-old" });
});

test("a model is stale only when the agent lists models and it isn't one of them", () => {
  const models: ChatModelOption[] = [{ id: "a", label: "A", efforts: [] }];
  assert.equal(isStaleModel("b", models), true);
  assert.equal(isStaleModel("a", models), false);
  assert.equal(isStaleModel("b", []), false);
  assert.equal(isStaleModel(null, models), false);
});

test("doing anything counts as activity; bookkeeping and an empty block don't", () => {
  const active: ChatEvent[] = [
    { kind: "text_delta", key: "a", text: "hi" },
    { kind: "thinking_delta", key: "a", text: "hmm" },
    { kind: "block_start", key: "t", block: "tool", toolCallId: "c", toolName: "Bash" },
    { kind: "tool_result", toolCallId: "c", isError: false, output: "" },
    { kind: "approval_request", requestId: "r", toolName: "Bash", input: {} },
    { kind: "question_request", requestId: "q", questions: [] },
  ];
  for (const e of active) assert.equal(isTurnActivity(e), true, e.kind);
  const quiet: ChatEvent[] = [
    { kind: "text_delta", key: "a", text: "  \n" },
    { kind: "block_start", key: "a", block: "text" },
    { kind: "block_done", key: "a" },
    { kind: "usage", usage: { id: "u" } as never },
    { kind: "context", used: 10 },
    { kind: "settings", settings: { model: null, effort: null, mode: null } },
    { kind: "rate_limit", status: "ok" },
  ];
  for (const e of quiet) assert.equal(isTurnActivity(e), false, e.kind);
});

test("only a person's turn that did nothing and asked nothing is a silent stop", () => {
  const ok: Extract<ChatEvent, { kind: "turn_ended" }> = { kind: "turn_ended", outcome: "success" };
  const none = { approvals: 0, questions: 0 };
  const silent = silentStop({ userTurn: true, acted: false, limited: false }, ok, none);
  assert.equal(silent?.outcome, "error");
  assert.equal(silent?.failure?.kind, "silent_stop");
  assert.equal(silentStop({ userTurn: true, acted: true, limited: false }, ok, none), null, "it did something");
  assert.equal(silentStop({ userTurn: false, acted: false, limited: false }, ok, none), null, "a slash command or a background report");
  assert.equal(silentStop(undefined, ok, none), null, "no turn watched");
  assert.equal(silentStop({ userTurn: true, acted: false, limited: false }, { ...ok, housekeeping: true }, none), null, "housekeeping");
  assert.equal(silentStop({ userTurn: true, acted: false, limited: false }, { kind: "turn_ended", outcome: "interrupted" }, none), null, "interrupted");
  assert.equal(silentStop({ userTurn: true, acted: false, limited: false }, ok, { approvals: 0, questions: 1 }), null, "it asked");
  assert.equal(silentStop({ userTurn: true, acted: false, limited: true }, ok, none)?.failure?.kind, "out_of_quota", "its limit stopped it");
});

test("agy's log says what broke a turn it ended as a success", () => {
  const log = [
    "I1214 13:22:57.000000 1 server.go:10] starting",
    "E1214 13:22:58.100000 1 errorreport.go:282] failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532",
  ].join("\n");
  const found = antigravityTurnFailure(log);
  assert.equal(found, "Antigravity failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532");
  assert.equal(classifyFailure(found).kind, "model_unavailable");
  const quota = antigravityTurnFailure("E1207 21:15:06.354496 42191 errorreport.go:282] agent executor error: generating and executing: transport error (ResourceExhausted, HTTP 429): Third-party quota reached.");
  assert.equal(classifyFailure(quota).kind, "out_of_quota");
  assert.equal(antigravityTurnFailure("I1214 all fine\nI1214 still fine"), null);
  assert.equal(antigravityLogFile(["acp", "--log-file", "/x/feynest-t1.log"]), "/x/feynest-t1.log");
  assert.equal(antigravityLogFile(["acp"]), null);
});

test("the card shows the chat's problem, or reads one from a bare process failure", () => {
  assert.equal(shownFailure({ problem: null, failure: null }), null);
  assert.equal(shownFailure({ problem: null, failure: "spawn claude ENOENT" })?.exited, true);
  const p = classifyFailure("429");
  assert.equal(shownFailure({ problem: p, failure: "x" }), p);
});

const limitedEvent: ChatEvent = { kind: "rate_limit", status: "limited", resetsAt: "2026-12-26T12:00:00.000Z" };
const asked = (id: string): ChatEvent => ({ kind: "user_message", id, text: "go", at: "2026-12-26T10:00:00.000Z" }) as ChatEvent;
const failed = (error: string): ChatEvent => ({ kind: "turn_ended", outcome: "error", error });

test("one card speaks for a failure: the limit card for the limit, the failure card for anything else", () => {
  const of = (...events: ChatEvent[]) => failureSurface(replayChat(events));
  assert.equal(of(), null);
  assert.equal(of(limitedEvent), "limit");
  assert.equal(of(asked("u"), limitedEvent, failed("Usage limit reached")), "limit");
  // Claude's words name no quota, and class as a crash.
  assert.equal(of(asked("u"), limitedEvent, failed("You've hit your limit · resets 3pm")), "limit");
  assert.equal(of(asked("u"), limitedEvent, unexpectedExit("Codex", 1, null, "429 Too Many Requests")), "limit");
  // Out of quota with no reading of the account's limit, or something else wrong while out of usage.
  assert.equal(of(asked("u"), failed("Usage limit reached")), "failure");
  assert.equal(of(asked("u"), limitedEvent, unexpectedExit("Codex", 2, null, "")), "failure");
  assert.equal(of({ ...limitedEvent, status: "warning" } as ChatEvent, asked("u"), failed("Usage limit reached")), "failure");
  assert.equal(failureSurface({ ...replayChat([limitedEvent, failed("Usage limit reached")]), running: true }), null);
});

test("only the last failed turn's note gives way to the card, and only when it says the same", () => {
  const twice = replayChat([asked("u1"), failed("boom one"), asked("u2"), unexpectedExit("Antigravity", 2, null, "")]);
  const turns = twice.messages.filter((m) => m.role === "assistant");
  assert.equal(turns.length, 2);
  assert.equal(repeatedFailureNote(twice), turns[1].id);
  const limit = replayChat([asked("u"), limitedEvent, failed("Usage limit reached")]);
  assert.equal(repeatedFailureNote(limit), limit.messages.at(-1)!.id);
  // No card, no message to repeat it, an answer since, or a different failure: the note stays.
  assert.equal(repeatedFailureNote({ ...twice, problem: null, failure: null }), null);
  assert.equal(repeatedFailureNote(replayChat([asked("u1"), failed("boom"), asked("u2")])), null);
  assert.equal(repeatedFailureNote(replayChat([asked("u"), failed("401 Unauthorized"), unexpectedExit("Codex", 2, null, "")])), null);
  assert.equal(repeatedFailureNote(replayChat([asked("u"), failed("boom"), limitedEvent, asked("u2"), { kind: "turn_ended", outcome: "interrupted" }])), null);
});

test("diagnostics and headlines are plain text a person can paste", () => {
  const failure = { ...classifyFailure("unknown model key M", "crashed", 0), exited: true };
  const text = failureDiagnostics({ agent: "Antigravity", failure, sessionId: "s1", settings: { model: "m", effort: null, mode: "default" }, at: "2026-12-14T00:00:00Z", appVersion: "0.50.0" });
  assert.match(text, /agent: Antigravity/);
  assert.match(text, /kind: model_unavailable/);
  assert.match(text, /exit code: 0/);
  assert.match(text, /session: s1/);
  assert.match(text, /model: m/);
  assert.match(text, /unknown model key M$/);
  assert.equal(failureHeadline(failure, "Antigravity"), "Antigravity can't use the model it was given");
  assert.equal(failureHeadline({ ...classifyFailure("boom"), exited: true }, "Codex"), "Codex stopped unexpectedly");
  assert.equal(failureHeadline(classifyFailure("boom"), "Codex"), "Codex couldn't finish the turn");
});

// A custom ACP agent runs through the same driver as the built-in ACP ones.
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { startGenericAcpDriver } from "../electron/manager-chat/drivers";

class FakeAcp extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  written: Array<Record<string, any>> = [];
  stdin = new Writable({
    write: (chunk, _enc, done) => {
      for (const line of chunk.toString().split("\n").filter(Boolean)) {
        const msg = JSON.parse(line);
        this.written.push(msg);
        const config = [{ id: "model", category: "model", type: "select", currentValue: "live-1", options: [{ value: "live-1", name: "Live 1" }] }];
        if (msg.method === "initialize") this.print({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
        if (msg.method === "session/new") this.print({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s1", configOptions: config } });
        if (msg.method === "session/set_config_option") this.print({ jsonrpc: "2.0", id: msg.id, result: { configOptions: config } });
      }
      done();
    },
  });
  kill() {
    this.emit("exit", null, "SIGTERM");
    return true;
  }
  print(msg: object) {
    this.stdout.write(`${JSON.stringify(msg)}\n`);
  }
}

function customAcp() {
  const child = new FakeAcp();
  const events: ChatEvent[] = [];
  const d = startGenericAcpDriver(
    { command: "my-agent", bridgeArgs: ["acp"], cwd: "/tmp", env: {}, sessionId: null, spawn: () => child as unknown as ChildProcessWithoutNullStreams, emit: (e) => events.push(e) },
    { name: "My Agent" },
  );
  return { child, events, d };
}
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

test("a custom ACP agent exiting 0 on its own is a failure named after it; stopped, it leaves cleanly", async () => {
  const quiet = customAcp();
  await settle();
  quiet.child.emit("exit", 0, null);
  await settle();
  const exited = quiet.events.find((e): e is Extract<ChatEvent, { kind: "exited" }> => e.kind === "exited");
  assert.equal(exited?.unexpected, true);
  assert.match(exited?.error ?? "", /My Agent exited with code 0 without being asked to/);

  const stopped = customAcp();
  await settle();
  stopped.d.stop();
  await settle();
  const clean = stopped.events.filter((e) => e.kind === "exited");
  assert.ok(clean.every((e) => e.kind === "exited" && !e.unexpected && !e.failure && !e.error));
});

test("a custom ACP agent's error reply ends the turn with its kind", async () => {
  const { child, events, d } = customAcp();
  // Remembered from an earlier run, handed over as it starts.
  d.configure({ model: "gone-0" });
  await settle();
  assert.ok(!child.written.some((m) => m.method === "session/set_config_option" && m.params.value === "gone-0"));
  assert.equal(events.find((e): e is Extract<ChatEvent, { kind: "notice" }> => e.kind === "notice")?.model, "gone-0");
  d.send("hi");
  await settle();
  const prompt = child.written.find((m) => m.method === "session/prompt");
  child.print({ jsonrpc: "2.0", id: prompt?.id, error: { code: -32603, message: "upstream 429: RESOURCE_EXHAUSTED" } });
  await settle();
  const ended = events.find((e): e is Extract<ChatEvent, { kind: "turn_ended" }> => e.kind === "turn_ended");
  assert.equal(ended?.outcome, "error");
  assert.equal(ended?.failure?.kind, "out_of_quota");
  d.stop();
});
