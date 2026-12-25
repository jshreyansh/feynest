import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { ChatEvent } from "../shared/chat-events";
import { startCodexCloudDriver } from "../electron/cloud-sessions/codex-cloud-driver";
import { ChatEngine } from "../electron/manager-chat/chat-engine";
import { createInitialCloudExecution } from "../shared/execution-target";

class Child extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough(); stdin = new PassThrough();
  signals: string[] = [];
  kill(signal = "SIGTERM") { this.signals.push(signal); return true; }
  print(value: unknown) { this.stdout.write(JSON.stringify(value) + "\n"); }
  close(code: number | null = 0) { this.emit("close", code); }
}
function setup(sessionId: string | null = null) {
  const children: Child[] = [], calls: Array<{ command: string; args: readonly string[]; env: NodeJS.ProcessEnv | undefined }> = [];
  const events: ChatEvent[] = [], states: string[] = [];
  const driver = startCodexCloudDriver({ command: "codex", bridgeArgs: ["--mcp", "http://127.0.0.1:1234"], cwd: "/repo", sessionId,
    env: { PATH: "/bin", FEYNEST_TERMINAL_TOKEN: "private", CODEX_HOME: "/isolated" }, environmentId: "env-123",
    spawn: (command, args, options) => { const child = new Child(); children.push(child); calls.push({ command, args, env: options.env }); return child as unknown as ChildProcessWithoutNullStreams; },
    emit: (event) => events.push(event), onObservation: (state) => states.push(state),
  });
  return { driver, children, calls, events, states };
}
function complete(child: Child) { child.print({ type: "turn.completed", usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 } }); child.close(); }

test("cloud create excludes localhost bridge and closes stdin immediately", () => {
  const s = setup(); s.driver.send("hello");
  assert.deepEqual(s.calls[0].args, ["exec", "--cloud", "--json", "--env", "env-123", "hello"]);
  assert.equal(s.children[0].stdin.writableEnded, true);
  assert.equal(s.calls[0].env?.FEYNEST_TERMINAL_TOKEN, undefined);
  assert.equal(s.calls[0].env?.CODEX_HOME, "/isolated");
  assert.equal(s.events[0].kind, "capabilities");
  assert.equal(s.events[1].kind, "settings");
  assert.equal(s.events[2].kind, "started");
  assert.deepEqual(s.states, ["starting"]);
  s.children[0].print({ type: "thread.started", thread_id: "thread-1" }); complete(s.children[0]);
});

test("configure passes model and effort flags to Codex Cloud exec and emits updated settings", () => {
  const s = setup();
  s.driver.configure({ model: "gpt-5.4", effort: "high" });
  const lastSettings = [...s.events].reverse().find((e) => e.kind === "settings") as any;
  assert.equal(lastSettings?.settings.model, "gpt-5.4");
  assert.equal(lastSettings?.settings.effort, "high");
  s.driver.send("hello");
  assert.deepEqual(s.calls[0].args, ["exec", "--cloud", "--json", "-m", "gpt-5.4", "--effort", "high", "--env", "env-123", "hello"]);
  complete(s.children[0]);
});

test("a delayed thread.started remains starting at 23 seconds without retry, then reports ID immediately", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = setup(); s.driver.send("wait");
  setTimeout(() => s.children[0].print({ type: "thread.started", thread_id: "thread-1" }), 29_000);
  t.mock.timers.tick(23_000);
  assert.equal(s.calls.length, 1); assert.deepEqual(s.states, ["starting"]); assert.equal(s.events.some((e) => e.kind === "session"), false);
  t.mock.timers.tick(6_000);
  assert.equal(s.events.at(-1)?.kind, "session"); assert.equal((s.events.at(-1) as any).sessionId, "thread-1");
  assert.deepEqual(s.states, ["starting", "working"]); complete(s.children[0]);
});

test("commentary and final_answer stream as separate blocks and zero usage stays hidden", () => {
  const s = setup(); s.driver.send("hello"); const child = s.children[0];
  child.print({ type: "thread.started", thread_id: "thread-1" });
  child.print({ type: "item.completed", item: { id: "1", type: "agent_message", phase: "commentary", text: "Checking." } });
  child.print({ type: "item.completed", item: { id: "2", type: "agent_message", phase: "final_answer", text: "Done." } });
  complete(child);
  assert.deepEqual(s.events.filter((e) => e.kind === "text_delta").map((e) => e.text), ["Checking.", "Done."]);
  assert.equal(s.events.filter((e) => e.kind === "block_done").length, 2);
  assert.equal(s.events.some((e) => e.kind === "usage"), false);
  assert.equal((s.events.at(-1) as any).outcome, "success");
});

test("resume uses persisted thread ID and explicit follow-up, with a fresh EOF", () => {
  const s = setup("thread-1"); s.driver.send("continue");
  assert.deepEqual(s.calls[0].args, ["exec", "resume", "--cloud", "--json", "--env", "env-123", "thread-1", "continue"]);
  assert.equal(s.children[0].stdin.writableEnded, true); complete(s.children[0]);
});

test("queued follow-up waits for successful process completion and resumes the newly discovered ID", () => {
  const s = setup(); s.driver.send("first"); s.driver.send("second");
  assert.equal(s.calls.length, 1); s.children[0].print({ type: "thread.started", thread_id: "thread-new" }); complete(s.children[0]);
  assert.equal(s.calls.length, 2); assert.ok(s.calls[1].args.includes("resume")); assert.ok(s.calls[1].args.includes("thread-new")); complete(s.children[1]);
});

test("mutation outcome unknown stderr is preserved, drops queued messages and never retries create", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = setup(); s.driver.send("first"); s.driver.send("queued");
  s.children[0].stderr.write("mutation outcome unknown; do not automatically retry\n"); s.children[0].close(1);
  t.mock.timers.tick(120_000); assert.equal(s.calls.length, 1);
  assert.match((s.events.at(-1) as any).error, /mutation outcome unknown/); assert.equal(s.states.at(-1), "unknown");
});

test("failed turn with exit zero does not release queued work", () => {
  const s = setup(); s.driver.send("first"); s.driver.send("second");
  s.children[0].print({ type: "turn.failed", error: { message: "server unavailable" } }); s.children[0].close(); assert.equal(s.calls.length, 1);
  assert.equal((s.events.at(-1) as any).outcome, "error");
});

test("interrupt sends SIGINT and reports uncertain remote cancellation", async () => {
  const s = setup(); s.driver.send("work"); s.driver.interrupt();
  assert.deepEqual(s.children[0].signals, ["SIGINT"]); s.children[0].close(1); await s.driver.waitForExit;
  const end = s.events.find((e) => e.kind === "turn_ended"); assert.equal(end?.outcome, "interrupted"); assert.match(end?.error ?? "", /not confirmed/);
});

test("fragmented UTF-8 and NDJSON are decoded without corrupting text", () => {
  const s = setup("thread-1"); s.driver.send("work");
  const payload = Buffer.from(JSON.stringify({ type: "item.completed", item: { id: "1", type: "agent_message", text: "hello 世界" } }) + "\n");
  for (const byte of payload) s.children[0].stdout.write(Buffer.from([byte])); complete(s.children[0]);
  assert.equal((s.events.find((e) => e.kind === "text_delta") as any).text, "hello 世界");
});

test("malformed NDJSON fails without retrying", () => {
  const s = setup(); s.driver.send("work"); s.children[0].stdout.write("not json\n"); s.children[0].close(1);
  assert.match((s.events.at(-1) as any).error, /malformed JSON/); assert.equal(s.calls.length, 1);
});

test("synchronous spawn failure is a single clean failure", () => {
  const events: ChatEvent[] = []; let calls = 0;
  const driver = startCodexCloudDriver({ command: "missing", cwd: "/repo", bridgeArgs: [], env: {}, sessionId: null,
    emit: (event) => events.push(event), spawn: () => { calls++; throw new Error("ENOENT"); } });
  driver.send("hello"); assert.equal(calls, 1); assert.match((events.at(-1) as any).error, /ENOENT/);
});

test("image attachments pass -i while non-image attachments are refused without spawning", () => {
  const s = setup();
  s.driver.send("hello", [{ kind: "file", name: "a.txt", path: "/tmp/a.txt" }]);
  assert.equal(s.calls.length, 0);
  assert.equal((s.events.at(-1) as any).outcome, "error");
  s.driver.send("look", [{ kind: "image", name: "shot.png", path: "/tmp/shot.png" }]);
  assert.equal(s.calls.length, 1);
  assert.deepEqual(s.calls[0].args, ["exec", "--cloud", "--json", "-i", "/tmp/shot.png", "--env", "env-123", "look"]);
  complete(s.children[0]);
});

test("ChatEngine selects cloud driver, persists ID before reply, skips local history and disables generic retries", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const execution = createInitialCloudExecution("cloud-t", { provider: "codex", cwd: "/repo" });
  if (execution.location.kind === "vendor_cloud") execution.location.cloudSessionId = "persisted-thread";
  const children: Child[] = [], calls: readonly string[][] = [], events: ChatEvent[] = []; let historyCalls = 0;
  const registry = { get: () => execution, update: (_id: string, patch: any) => {
    if (patch.cloudSessionId && execution.location.kind === "vendor_cloud") execution.location.cloudSessionId = patch.cloudSessionId;
    if (patch.observation) Object.assign(execution.observation, patch.observation); return execution;
  } };
  const engine = new ChatEngine({ cloudRegistry: registry, prepare: async () => ({ command: "codex", env: {}, bridgeArgs: ["127.0.0.1"] }),
    spawn: (_cmd, args) => { const child = new Child(); children.push(child); (calls as string[][]).push([...args]); return child as unknown as ChildProcessWithoutNullStreams; },
    onEvent: (_id, event) => events.push(event), loadHistory: async () => { historyCalls++; return null; }, retryDelay: () => 1,
  });
  await engine.start({ terminalId: "cloud-t", agent: "codex", cwd: "/repo", sessionId: "local-transcript" });
  engine.send("cloud-t", "hello"); assert.equal(historyCalls, 0); assert.ok(calls[0].includes("persisted-thread")); assert.ok(!calls[0].includes("127.0.0.1"));
  children[0].print({ type: "thread.started", thread_id: "persisted-thread" });
  assert.equal(execution.observation.remoteState, "working"); assert.equal(execution.location.kind === "vendor_cloud" && execution.location.cloudSessionId, "persisted-thread");
  children[0].stderr.write("503 service unavailable; mutation outcome unknown"); children[0].close(1);
  t.mock.timers.tick(60_000); assert.equal(calls.length, 1); assert.equal(events.some((e) => e.kind === "retry"), false);
  engine.stop("cloud-t"); assert.equal(execution.observation.attachment, "detached");
});

test("a completed turn without thread ID cannot trigger a second cloud create", () => {
  const s = setup(); s.driver.send("first"); s.driver.send("second"); complete(s.children[0]);
  assert.equal(s.calls.length, 1); assert.equal((s.events.at(-1) as any).outcome, "error"); assert.match((s.events.at(-1) as any).error, /without a thread ID/);
});

test("duplicate reply item is not rendered twice and mismatched resume ID is refused", () => {
  const s = setup("thread-1"); s.driver.send("work"); const child = s.children[0];
  const item = { type: "item.completed", item: { id: "reply", type: "agent_message", text: "once" } };
  child.print(item); child.print(item); assert.equal(s.events.filter((e) => e.kind === "text_delta").length, 1);
  child.print({ type: "thread.started", thread_id: "other-thread" }); child.close(1);
  assert.match((s.events.at(-1) as any).error, /different thread ID/);
});

test("cloud create cannot cross a durable prior-attempt guard", () => {
  let spawns = 0; const events: ChatEvent[] = [];
  const driver = startCodexCloudDriver({ command: "codex", cwd: "/repo", bridgeArgs: [], env: {}, sessionId: null,
    onCreateAttempt: () => { throw new Error("Cloud create was already attempted"); },
    emit: (event) => events.push(event), spawn: () => { spawns++; return new Child() as unknown as ChildProcessWithoutNullStreams; },
  });
  driver.send("hello"); assert.equal(spawns, 0); assert.match((events.at(-1) as any).error, /already attempted/);
});

test("stop closes the local child with SIGTERM and does not mislabel it as confirmed remote cancellation", async () => {
  const s = setup(); s.driver.send("work"); s.driver.stop();
  assert.deepEqual(s.children[0].signals, ["SIGTERM"]); s.children[0].close(1); await s.driver.waitForExit;
  const end = s.events.find((e) => e.kind === "turn_ended"); assert.match(end?.error ?? "", /SIGTERM sent.*not confirmed/);
  assert.equal(s.events.at(-1)?.kind, "exited");
});
