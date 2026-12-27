import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ApiServer } from "../electron/api-server.ts";
import { REACTION_NAMES } from "../shared/chat-reactions.ts";
import { claude, rig, settle } from "./agent-activity-rig.ts";

// A manager usually runs as a chat, with no PTY. What's sent to it over a
// wire, or for a task, goes into the chat instead of failing "isn't running".

function server(t: { after: (fn: () => void) => void }, opts: { steers?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "api-chat-"));
  const chats = new Set(["mgr"]);
  const sent: Array<{ id: string; text: string }> = [];
  const prompts: Array<{ targetTerminalId: string; by: string }> = [];
  const spoken: string[] = [];
  const snaps = new Map<string, { turn_state?: string; last_session_event_at?: string }>();
  const w = { refuse: false };
  const s = new ApiServer({
    getWindow: () => null,
    wireStatePath: path.join(dir, "wire-state.json"),
    telemetryService: { getTerminalSnapshot: (id: string) => snaps.get(id) ?? null, axiomWorkers: () => [] },
    tasks: { spokenTo: (id: string) => spoken.push(id) },
    recordAgentPrompt: (p: { targetTerminalId: string; by: string }) => prompts.push(p),
    chat: {
      running: (id: string) => chats.has(id),
      send: (id: string, text: string) => (w.refuse ? false : (sent.push({ id, text }), true)),
      steers: () => opts.steers === true,
    },
  } as unknown as ConstructorParameters<typeof ApiServer>[0]);
  t.after(() => {
    s.stop?.();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const asks = (s as unknown as { wireAsks: { register: (a: object) => void; active: Map<string, { id: string }> } }).wireAsks;
  const ask = (id: string) => asks.register({ id, askerId: "w1", askerTitle: "Worker", targetId: "mgr", targetTitle: "Manager", question: "Which?", cwd: dir, at: 0 });
  return { s, sent, prompts, spoken, snaps, chats, w, asks, ask };
}

const toMgr = { terminalId: "mgr", ptyId: null, terminalType: "claude", worktreePath: "/p", text: "hi", from: "terminal:w1" };

test("over a wire, a message to a chat goes into the chat", async (t) => {
  const x = server(t);
  assert.deepEqual(await x.s.deliverAlongWire(toMgr), { ok: true });
  assert.deepEqual(x.sent, [{ id: "mgr", text: "hi" }]);
  assert.equal(x.prompts[0].targetTerminalId, "mgr", "recorded as an agent's prompt, as typed ones are");
  assert.deepEqual(x.spoken, ["mgr"], "about no task of the manager's own");
  // Busy: the chat queues it behind its turn, and says so.
  x.snaps.set("mgr", { turn_state: "in_turn", last_session_event_at: new Date().toISOString() });
  assert.deepEqual(await x.s.deliverAlongWire(toMgr), { ok: true, queued: true, waiting: 1 });
  // Not taking messages (compacting): said, not lost silently.
  x.w.refuse = true;
  const refused = await x.s.deliverAlongWire(toMgr);
  assert.equal(refused.ok, false);
  assert.match(refused.detail ?? "", /compacting/);
});

test("a terminal that's neither a chat nor has a PTY still isn't running", async (t) => {
  const x = server(t);
  const r = await x.s.deliverAlongWire({ ...toMgr, terminalId: "gone" });
  assert.deepEqual(r, { ok: false, detail: "that terminal isn't running" });
  assert.deepEqual(x.sent, []);
});

test("for a task: a chat gets it; untagged, it's about no task of its own", async (t) => {
  const x = server(t);
  const mgr = { id: "mgr", name: "Manager", type: "claude", workdesk: "w", worktree: "/p", running: true, agent: true, manager: true, here: true, ptyId: null };
  assert.deepEqual(await x.s.deliverForTask(mgr, "[Feynest] T-1 is Done", ""), { status: "delivered" });
  assert.deepEqual(x.spoken, ["mgr"]);
  await x.s.deliverForTask(mgr, "brief", "brief|w|t|r");
  assert.deepEqual(x.spoken, ["mgr"], "a tagged one is about its task");
  assert.equal(x.sent.length, 2);
});

test("a question to an idle chat is answered by the turn it starts", async (t) => {
  const x = server(t);
  x.ask("q1");
  await x.s.deliverAlongWire({ ...toMgr, askId: "q1" });
  assert.equal(x.asks.active.get("mgr")?.id, "q1");
});

test("a question to a busy chat is answered by the turn after the one it's in", async (t) => {
  const x = server(t);
  x.snaps.set("mgr", { turn_state: "in_turn", last_session_event_at: new Date().toISOString() });
  x.ask("q1");
  await x.s.deliverAlongWire({ ...toMgr, askId: "q1" });
  assert.equal(x.asks.active.get("mgr"), undefined, "the turn now running isn't its answer");
  (x.s as unknown as { windowReady: boolean }).windowReady = true;
  x.s.onTerminalSnapshot("mgr", { turn_state: "in_turn" });
  x.s.onTerminalSnapshot("mgr", { turn_state: "turn_complete" });
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.equal(x.asks.active.get("mgr")?.id, "q1");
});

test("a chat that steers (Codex) takes a question into the turn it's in", async (t) => {
  const x = server(t, { steers: true });
  x.snaps.set("mgr", { turn_state: "in_turn", last_session_event_at: new Date().toISOString() });
  x.ask("q1");
  await x.s.deliverAlongWire({ ...toMgr, askId: "q1" });
  assert.equal(x.asks.active.get("mgr")?.id, "q1");
});

// The same with Feynest's real telemetry, activity and chat engine behind
// the wires. The fakes above give a chat's snapshot no status, which hid
// that real telemetry called every chat "exited": a question to one was
// answered "closed before answering" the moment its turn began.

test("a question to a chat survives its turn starting, and is answered when the turn ends", async (t) => {
  const x = rig(t);
  await x.startChat();
  assert.deepEqual(await x.ask("q1"), { ok: true });
  // The turn it started, as real telemetry tells it.
  const snapshot = x.telemetry.getTerminalSnapshot(x.id)!;
  assert.equal(snapshot.pty_alive, false);
  assert.equal(snapshot.turn_state, "in_turn");
  assert.notEqual(snapshot.derived_status, "exited");
  await settle();
  assert.deepEqual(x.answers, [], "nobody was told it closed");
  assert.equal(x.asks.active.get(x.id)?.id, "q1");

  // Halfway it asks the person something: still not an answer.
  x.agent().print(claude.asks);
  await settle();
  assert.equal(x.asks.active.get(x.id)?.id, "q1");
  x.engine.answer(x.id, "r1", "allow_once");
  x.says("The second one.");
  await settle();
  assert.deepEqual(x.answers.map((a) => a.id), ["q1"]);
  assert.match(x.answers[0].text, /The second one\./);
  assert.equal(x.asks.active.get(x.id), undefined);
});

test("a question whose turn failed is answered with why, not with what was said before it", async (t) => {
  const x = rig(t);
  await x.startChat();
  await x.ask("q1");
  x.agent().print(claude.failed("401 Invalid authentication credentials"));
  await settle();
  assert.equal(x.answers.length, 1);
  assert.match(x.answers[0].text, /couldn't answer .*its turn failed \(.*401/);
});

test("a question to a chat really closed is still answered as that", async (t) => {
  const x = rig(t);
  await x.startChat();
  await x.ask("q1");
  x.tracker.closing(x.id);
  x.engine.forget(x.id);
  await settle();
  assert.equal(x.answers.length, 1);
  assert.match(x.answers[0].text, /closed before answering/);
});

test("a question and mail cross from a terminal to its chat", async (t) => {
  const x = rig(t);
  const pty = x.startTerminal();
  x.asks.register({ id: "q1", askerId: "asker", askerTitle: "Asker", targetId: x.id, targetTitle: "Agent", question: "Which?", cwd: x.dir, at: 0 });
  (x.asks as unknown as { started: (id: string) => void }).started("q1");
  x.hook("UserPromptSubmit", { prompt: "Which?" });
  x.telemetry.recordPtyOutput(x.id, "working");
  assert.equal((await x.tell("first", pty)).queued, true, "mid-turn, it waits");

  x.tracker.expectMove(x.id);
  x.telemetry.recordPtyExitByPtyId(pty, 129);
  assert.deepEqual(await x.tell("second"), { ok: true, queued: true, waiting: 2 }, "with no process at all, it still takes mail");
  await settle();
  assert.deepEqual(x.waiting(), ["first", "second"]);
  assert.deepEqual(x.answers, []);
  assert.equal(x.asks.active.get(x.id)?.id, "q1");

  await x.startChat();
  await settle();
  assert.equal(x.agent().heard().length, 1, "the first goes into the chat, not to the old terminal");
  assert.match(x.agent().heard()[0], /first/);
  x.says("The second one.");
  await settle();
  assert.deepEqual(x.answers.map((a) => a.id), ["q1"], "answered by the turn it went on with");
  assert.match(x.answers[0].text, /The second one\./);
  assert.match(x.agent().heard()[1], /second/);
  assert.deepEqual(x.waiting(), []);
});

test("a chat's questions and mail cross to its terminal, held until it has had a turn", async (t) => {
  const x = rig(t);
  await x.startChat();
  x.engine.send(x.id, "something else");
  // Behind that turn, in the chat's own queue, which goes with its process.
  assert.equal((await x.ask("q1")).queued, true);
  assert.equal(x.asks.active.get(x.id), undefined);

  x.tracker.expectMove(x.id);
  await x.engine.stopAndWait(x.id);
  await settle();
  assert.deepEqual(x.waiting(), ["Which?"]);
  x.startTerminal();
  await settle();
  assert.deepEqual(x.waiting(), ["Which?"], "a terminal just started may be at a question of its own");
  assert.deepEqual(x.api.wireMailbox.heldTerminals(), [x.id]);
  assert.deepEqual(x.answers, []);
  assert.ok(!x.kinds().some((k) => k.startsWith("closed")));
});

test("mail for an agent that never came back is dropped, and its question answered", async (t) => {
  const x = rig(t, { windowMs: 20 });
  await x.startChat();
  x.engine.send(x.id, "something else");
  await x.ask("q1");
  x.tracker.expectMove(x.id);
  await x.engine.stopAndWait(x.id);
  await settle(20);
  assert.deepEqual(x.waiting(), []);
  assert.equal(x.answers.length, 1);
});

test("a chat waiting to try a failed turn again takes a question into the turn it starts", async (t) => {
  const x = rig(t, { engine: { retryDelay: () => 60_000 } });
  await x.startChat();
  x.engine.send(x.id, "hi");
  x.agent().print(claude.failed("API Error: 529 overloaded_error"));
  await settle();
  assert.equal(x.engine.waitingToRetry(x.id), true);
  await x.ask("q1");
  assert.equal(x.asks.active.get(x.id)?.id, "q1", "it took the failed message's place, and isn't behind it");
});

test("react_to_message puts one of the four reactions on the person's message, only in a chat", async (t) => {
  const got: string[] = [];
  let has = true;
  const s = new ApiServer({
    getWindow: () => null,
    chat: { running: (id: string) => id === "mgr", send: () => assert.fail("a reaction is never a message"), react: (id: string, emoji: string) => (got.push(`${id} ${emoji}`), has) },
  } as unknown as ConstructorParameters<typeof ApiServer>[0]);
  t.after(() => s.stop?.());
  const react = (id: string, reaction: unknown) => (s as unknown as { reactFor(id: string, body: unknown): Promise<unknown> }).reactFor(id, { reaction });
  assert.deepEqual(await react("mgr", Object.keys(REACTION_NAMES)[0]), { ok: true });
  assert.deepEqual(got, [`mgr ${Object.values(REACTION_NAMES)[0]}`]);
  await assert.rejects(react("mgr", "toString"), { status: 400, code: "invalid_reaction" });
  await assert.rejects(react("pty", Object.keys(REACTION_NAMES)[0]), { status: 409, code: "not_a_chat" });
  has = false;
  await assert.rejects(react("mgr", Object.keys(REACTION_NAMES)[0]), { status: 409, code: "no_message" });
});
