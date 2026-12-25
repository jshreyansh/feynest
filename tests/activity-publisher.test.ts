import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { ActivityPublisher } from "../electron/activity-publisher.ts";
import {
  applyActivityDelta, deriveAgentRowState, mirrorOfSnapshot, TURN_START_GRACE_MS,
  type ActivityDelta, type ActivitySnapshot, type AgentRowInput, type PublishedActivity, type StampedActivity,
} from "../shared/agent-activity.ts";
import { resyncAgentActivity, startAgentActivity, stopAgentActivity, useAgentActivityStore } from "../src/stores/agentActivityStore.ts";

const active = (seq: number): StampedActivity => ({ life: "running", turn: { state: "active", seq, startedAt: seq * 100, endedAt: null }, work: { state: "none" } });
const ended = (seq: number): StampedActivity => ({ life: "running", turn: { state: "ended", outcome: "ok", seq, startedAt: seq * 100, endedAt: seq * 100 + 50 }, work: { state: "none" } });
const item = (terminalId: string, activity = active(1)): PublishedActivity => ({ terminalId, workdeskId: "w1", confidence: "full", ...activity });
const delta = (rev: number, changed: PublishedActivity[] = [], removed: string[] = [], epoch = "e1"): ActivityDelta => ({ epoch, rev, changed, removed });
const snapshot = (rev: number, items: PublishedActivity[] = [], epoch = "e1"): ActivitySnapshot => ({ epoch, rev, items });

function publisher(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const agents = new Map<string, StampedActivity>();
  const desks = new Map<string, string>();
  const sent: ActivityDelta[] = [];
  const p = new ActivityPublisher({
    agents: () => [...agents.keys()],
    activityOf: (id) => agents.get(id) ?? null,
    factsOf: (id) => ({ workdeskId: desks.get(id) ?? null, confidence: "full", tool: "Bash" }),
    send: (d) => sent.push(d),
    coalesceMs: 50,
  });
  t.after(() => p.dispose());
  return { p, agents, desks, sent };
}

test("changes close together go out as one delta, and nothing changed sends nothing", (t) => {
  const { p, agents, desks, sent } = publisher(t);
  agents.set("a", active(1)); desks.set("a", "w1");
  agents.set("b", active(1)); desks.set("b", "w2");
  p.touch("a"); p.touch("b"); p.touch("a");
  assert.equal(sent.length, 0);
  t.mock.timers.tick(50);
  assert.deepEqual(sent.map((d) => [d.rev, d.changed.map((c) => `${c.terminalId}@${c.workdeskId}`)]), [[1, ["a@w1", "b@w2"]]]);
  p.touchAll();
  t.mock.timers.tick(50);
  assert.equal(sent.length, 1);
  agents.delete("b");
  p.touch("b");
  t.mock.timers.tick(50);
  assert.deepEqual([sent[1].rev, sent[1].removed], [2, ["b"]]);
});

test("a snapshot covers every workdesk and its revision includes what was waiting", (t) => {
  const { p, agents, desks, sent } = publisher(t);
  agents.set("a", active(1)); desks.set("a", "w1");
  agents.set("b", ended(4)); desks.set("b", "not-open");
  const snap = p.snapshot();
  assert.deepEqual(snap.items.map((i) => i.workdeskId), ["w1", "not-open"]);
  assert.equal(snap.rev, sent.at(-1)!.rev);
  t.mock.timers.tick(100);
  assert.equal(p.snapshot().rev, snap.rev);
});

test("each app start has its own epoch", (t) => {
  assert.notEqual(publisher(t).p.epoch, new ActivityPublisher({ agents: () => [], activityOf: () => null, factsOf: () => ({ workdeskId: null, confidence: "full" }), send: () => {} }).epoch);
});

test("a background job's command line isn't published", (t) => {
  const { p, agents } = publisher(t);
  agents.set("a", { ...ended(1), work: { state: "holding", jobs: [{ name: "curl -H token:abc /Users/me", class: "finite" }] } });
  assert.deepEqual(p.snapshot().items[0].work, { state: "holding", jobs: [{ name: "", class: "finite" }] });
  assert.doesNotMatch(JSON.stringify(p.snapshot()), /token|Users/);
});

test("a tool is published by name, never as the command line a process scan saw", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let tool = "";
  const p = new ActivityPublisher({ agents: () => ["a"], activityOf: () => active(1), factsOf: () => ({ workdeskId: "w1", confidence: "full", tool }), send: () => {} });
  t.after(() => p.dispose());
  const shown = (name: string) => { tool = name; p.touch("a"); return p.snapshot().items[0].tool; };
  assert.deepEqual(["Bash", "mcp__feynest__watch_node", "/usr/bin/curl", "curl -H token:abc", "node /Users/me/x.js", ""].map(shown),
    ["Bash", "mcp__feynest__watch_node", undefined, undefined, undefined, undefined]);
});

test("deltas: next applies, late and repeated are ignored, a gap or a new epoch asks for a snapshot", () => {
  const start = mirrorOfSnapshot(snapshot(3, [item("a", active(3))]));
  const next = applyActivityDelta(start, delta(4, [item("a", ended(3)), item("b")]));
  assert.equal(next.status, "applied");
  assert.equal(next.state!.byId.a.turn.state, "ended");
  for (const rev of [4, 3, 1]) {
    const again = applyActivityDelta(next.state, delta(rev, [item("a", active(3))]));
    assert.equal(again.status, "ignored");
    assert.equal(again.state, next.state);
  }
  assert.deepEqual(applyActivityDelta(next.state, delta(6)), { status: "resync", state: next.state });
  assert.deepEqual(applyActivityDelta(next.state, delta(5, [], [], "e2")), { status: "resync", state: next.state });
  assert.equal(applyActivityDelta(null, delta(1)).status, "resync");
  assert.deepEqual(Object.keys(applyActivityDelta(next.state, delta(5, [], ["a"])).state!.byId), ["b"]);
});

function storeRig(t: TestContext, first: ActivitySnapshot) {
  const x = { snap: first, fail: false, reads: 0, push: (_d: ActivityDelta) => {}, wake: () => {}, hold: null as Promise<void> | null };
  (globalThis as { window?: unknown }).window = { feynest: { activity: {
    snapshot: async () => { x.reads += 1; const s = x.snap; const fail = x.fail; await x.hold; if (fail) throw new Error("no answer"); return s; },
    onDelta: (cb: (d: ActivityDelta) => void) => { x.push = cb; return () => {}; },
    onResumed: (cb: () => void) => { x.wake = cb; return () => {}; },
  } } };
  t.mock.method(console, "warn", () => {});
  useAgentActivityStore.setState({ mirror: null, unconfirmed: true });
  t.after(() => { stopAgentActivity(); delete (globalThis as { window?: unknown }).window; });
  startAgentActivity();
  return x;
}
const state = () => useAgentActivityStore.getState();
const settle = () => new Promise<void>((r) => setImmediate(r));

test("the store reads again on a gap, and after the app started again", async (t) => {
  const x = storeRig(t, snapshot(1, [item("a")]));
  await settle();
  assert.equal(state().unconfirmed, false);
  x.snap = snapshot(5, [item("a", ended(1))]);
  x.push(delta(5, []));
  await settle();
  assert.deepEqual([x.reads, state().mirror!.rev, state().mirror!.byId.a.turn.state], [2, 5, "ended"]);
  x.snap = snapshot(1, [item("z")], "e2");
  x.push(delta(1, [], [], "e2"));
  await settle();
  assert.deepEqual([state().mirror!.epoch, Object.keys(state().mirror!.byId)], ["e2", ["z"]]);
});

test("a failed read keeps the last value and marks it unconfirmed", async (t) => {
  const x = storeRig(t, snapshot(1, [item("a")]));
  await settle();
  x.fail = true;
  await resyncAgentActivity();
  assert.equal(state().unconfirmed, true);
  assert.equal(state().mirror!.byId.a.turn.state, "active");
  x.fail = false;
  await resyncAgentActivity();
  assert.equal(state().unconfirmed, false);
});

test("waking the computer reads the state again", async (t) => {
  const x = storeRig(t, snapshot(1, [item("a")]));
  await settle();
  x.snap = snapshot(2, [item("a", ended(1))]);
  x.wake();
  await settle();
  assert.deepEqual([x.reads, state().mirror!.byId.a.turn.state], [2, "ended"]);
});

test("a change that arrives during a read is applied after it", async (t) => {
  const x = storeRig(t, snapshot(1, [item("a")]));
  await settle();
  let release = () => {};
  x.hold = new Promise((r) => { release = r; });
  const read = resyncAgentActivity();
  x.push(delta(2, [item("a", ended(1))]));
  release();
  await read;
  assert.deepEqual([state().mirror!.rev, state().mirror!.byId.a.turn.state], [2, "ended"]);
});

test("row state: the first matching rule wins", () => {
  const now = 1_000_000;
  const say = (input: Partial<AgentRowInput>) => deriveAgentRowState({ activity: ended(5), now, ...input });
  const failed = { ...ended(5), turn: { ...ended(5).turn, state: "ended" as const, outcome: "error" as const } };
  const aborted = { ...ended(5), turn: { ...ended(5).turn, state: "ended" as const, outcome: "aborted" as const } };
  const unknown: StampedActivity = { ...ended(5), turn: { state: "unknown", seq: 5, startedAt: null, endedAt: null } };
  const holding: StampedActivity = { ...ended(5), work: { state: "holding", jobs: [{ name: "", class: "finite" }] } };
  assert.equal(say({ activity: active(5), openAsk: true }), "needs_you");
  assert.equal(say({ activity: { ...active(5), turn: { state: "waiting_human", seq: 5, startedAt: 1, endedAt: null } } }), "needs_you");
  assert.equal(say({ activity: { ...active(5), life: "moving" } }), "restarting");
  assert.equal(say({ activity: active(5), outcome: "finished", prompt: { seqAtPrompt: 5, at: now } }), "working");
  assert.equal(say({ activity: { ...active(5), life: "closed" } }), "closed");
  for (const outcome of ["finished", "failed", "cancelled"] as const) assert.equal(say({ activity: { ...ended(5), life: "closed" }, outcome }), outcome);
  assert.equal(say({ prompt: { seqAtPrompt: 5, at: now - 1 } }), "starting");
  assert.equal(say({ prompt: { seqAtPrompt: 5, at: now - TURN_START_GRACE_MS } }), "didnt_start");
  assert.equal(say({ prompt: { seqAtPrompt: 4, at: now - TURN_START_GRACE_MS } }), "idle");
  // Queued behind a turn that ended a moment ago.
  const justEnded: StampedActivity = { ...ended(5), turn: { state: "ended", outcome: "ok", seq: 5, startedAt: 1, endedAt: now - 10 } };
  assert.equal(say({ activity: justEnded, prompt: { seqAtPrompt: 5, at: now - 90_000 } }), "starting");
  assert.equal(say({ activity: holding, handOff: { turnSeq: 5 } }), "background");
  assert.equal(say({ activity: failed }), "failed");
  assert.equal(say({ activity: aborted }), "stopped");
  assert.equal(say({ handOff: { turnSeq: 5 } }), "finished");
  assert.equal(say({ handOff: { at: 400 } }), "finished");
  assert.equal(say({ handOff: { turnSeq: 6 } }), "idle");
  assert.equal(say({ handOff: { at: 600 } }), "idle");
  assert.equal(say({ activity: unknown, handOff: { turnSeq: 1 } }), "unknown");
  assert.equal(say({ activity: null }), "unknown");
});
