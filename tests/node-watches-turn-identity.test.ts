import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { NodeWatches, type PersistedWatch } from "../electron/node-watches.ts";
import { TurnClock } from "../electron/turn-clock.ts";
import type { WakeOutbox } from "../electron/wake-outbox.ts";
import { parseWireState } from "../electron/wire-state.ts";
import { stampOfSnapshot, type AgentActivity, type TurnActivity, type WorkActivity } from "../shared/agent-activity.ts";
import { rig } from "./agent-activity-rig.ts";

const OLD = "yesterday's output";

function harness(t: TestContext, opts: { afterRestart?: () => "survived" } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const woke: string[] = [];
  let activity: AgentActivity | null = null;
  const watches = new NodeWatches({
    launchId: "l1",
    outbox: { enqueue: (w: { text: string }) => { woke.push(w.text); }, reopened() {} } as unknown as WakeOutbox,
    activityOf: () => activity,
    titleOf: () => "",
    readReplySummary: () => OLD,
    settleDelayMs: 100,
    ...opts,
  });
  t.after(() => watches.dispose());
  const see = (turn: TurnActivity, seq: number, events: string[] = [], work: WorkActivity = { state: "none" }) => {
    activity = { life: "live", turn: { ...turn, seq, startedAt: seq, endedAt: turn.state === "ended" ? seq + 1 : null }, work } as AgentActivity;
    watches.observeActivity("a", activity, events.map((kind) => ({ kind })) as never);
  };
  const ok = { state: "ended", outcome: "ok" } as const;
  const failed = { state: "ended", outcome: "error", error: "old failure" } as const;
  const watch = (over = {}) => watches.register({ subscriberId: "m", targetId: "a", targetTitle: "Checkout tests", workdesk: "d", confidence: "full", ...over });
  /** As send_prompt_to_node does it. */
  const prompt = (busy: boolean, seqAtPrompt: number) => watch({ sinceEpisode: watches.notePromptSent("a", busy, { seqAtPrompt }) });
  return { watches, woke, see, ok, failed, watch, prompt, tick: (ms: number) => t.mock.timers.tick(ms) };
}

for (const end of ["ok", "failed"] as const) {
  test(`compacting, or an old end read again, doesn't wake with old output (${end})`, (t) => {
    const h = harness(t);
    h.see({ state: "active" }, 1, ["turn_started"]);
    h.see(h[end], 1, [end === "ok" ? "turn_completed" : "errored"]);
    h.prompt(false, 1);
    h.see(h[end], 1);
    h.see(h[end], 1, [end === "ok" ? "turn_completed" : "errored"]);
    assert.deepEqual(h.woke, []);
    h.see({ state: "active" }, 2, ["turn_started"]);
    h.see(h[end], 2, [end === "ok" ? "turn_completed" : "errored"]);
    assert.equal(h.woke.length, 1);
    assert.match(h.woke[0], end === "ok" ? /finished/ : /failed/);
  });

  test(`a watch on an idle agent with no prompt isn't settled by a compaction (${end})`, (t) => {
    const h = harness(t);
    h.see(h[end], 4);
    h.watch();
    h.see(h[end], 4, [end === "ok" ? "turn_completed" : "errored"]);
    assert.deepEqual(h.woke, []);
  });
}

test("no turn in 30 seconds says it didn't start, with none of the old output", (t) => {
  const h = harness(t);
  h.see({ state: "active" }, 1, ["turn_started"]);
  h.see(h.ok, 1, ["turn_completed"]);
  h.prompt(false, 1);
  h.tick(29_999);
  assert.deepEqual(h.woke, []);
  h.tick(1);
  assert.equal(h.woke.length, 1);
  assert.match(h.woke[0], /^Checkout tests \(terminal a\) didn't start/);
  assert.ok(!h.woke[0].includes(OLD));
  assert.doesNotMatch(h.woke[0], /[\u2013\u2014]/);
  assert.deepEqual(h.watches.watchesFor("m"), []);
});

test("a turn that starts in time stops that clock", (t) => {
  const h = harness(t);
  h.see(h.ok, 1);
  h.prompt(false, 1);
  h.tick(20_000);
  h.see({ state: "active" }, 2, ["turn_started"]);
  h.tick(120_000);
  assert.deepEqual(h.woke, []);
});

test("a follow-up queued behind a turn waits for the next one, and its clock starts when that turn ends", (t) => {
  const h = harness(t);
  h.see({ state: "active" }, 3, ["turn_started"]);
  h.prompt(true, 3);
  h.tick(300_000);
  assert.deepEqual(h.woke, []);
  h.see(h.ok, 3, ["turn_completed"]);
  h.tick(29_000);
  assert.deepEqual(h.woke, []);
  h.see({ state: "active" }, 4, ["turn_started"]);
  h.tick(60_000);
  h.see(h.ok, 4, ["turn_completed"]);
  assert.equal(h.woke.length, 1);
  assert.match(h.woke[0], /finished/);

  h.see({ state: "active" }, 5, ["turn_started"]);
  h.prompt(true, 5);
  h.see(h.ok, 5, ["turn_completed"]);
  h.tick(30_000);
  assert.match(h.woke[1], /didn't start/);
});

test("a turn that came and went before the watch was made is reported at once", (t) => {
  const h = harness(t);
  h.see({ state: "active" }, 1, ["turn_started"]);
  h.see(h.ok, 1, ["turn_completed"]);
  h.see({ state: "active" }, 2, ["turn_started"]);
  h.see(h.ok, 2, ["turn_completed"]);
  assert.equal(h.prompt(false, 1).state, "already_settled");
  assert.match(h.woke[0], /finished/);
});

test("an agent that is only opening isn't said not to have started", (t) => {
  const h = harness(t);
  h.see({ state: "unknown" }, 0);
  const since = h.watches.notePromptSent("a", false, { seqAtPrompt: 0, launching: true });
  h.watch({ sinceEpisode: since });
  h.tick(120_000);
  assert.deepEqual(h.woke, []);
  h.see({ state: "active" }, 1, ["turn_started"]);
  h.see(h.ok, 1, ["turn_completed"]);
  assert.equal(h.woke.length, 1);
});

test("saved watches keep their turn, and older ones without it start from the turn it's on", (t) => {
  const h = harness(t, { afterRestart: () => "survived" });
  const saved = (over: Partial<PersistedWatch>): PersistedWatch => ({
    id: "w", subscriberId: "m", targetId: "a", targetTitle: "A", workdesk: "d", launchId: "old", until: "settled", includeWaiting: false,
    oneShot: true, confidence: "full", sinceEpisode: 9, createdAt: 1_000_000, ...over,
  });
  for (const [over, first] of [[{ seqAtPrompt: 6 }, 7], [{}, 8], [{ seqAtPrompt: 99 }, 8]] as const) {
    h.woke.length = 0;
    h.see(h.ok, 7);
    h.watches.restart([saved(over)]);
    h.see(h.ok, 7, ["turn_completed"]);
    assert.equal(h.woke.length, first === 7 ? 1 : 0, JSON.stringify(over));
    h.see({ state: "active" }, 8, ["turn_started"]);
    h.see(h.ok, 8, ["turn_completed"]);
    assert.equal(h.woke.length, 1, JSON.stringify(over));
  }
  const file = (watch: unknown) => {
    const parsed = parseWireState(JSON.stringify({ version: 1, mail: [], asks: { queued: [], active: [] }, handoffs: [], watches: [watch] }));
    return parsed.ok ? parsed.state.watches?.length : parsed.reason;
  };
  assert.equal(file(saved({})), file(saved({ seqAtPrompt: 3, awaitsStart: true })));
  assert.notDeepEqual(file(saved({ seqAtPrompt: "3" as never })), file(saved({})));
});

// ── Where the numbers come from ─────────────────────────────────────

test("a terminal's turns: each prompt counts once, /compact never", (t) => {
  const x = rig(t);
  x.startTerminal();
  const seq = () => x.tracker.activity(x.id)!.turn.seq;
  assert.equal(seq(), 0);
  x.hook("UserPromptSubmit", { prompt: "do it" });
  assert.equal(seq(), 1);
  assert.equal(x.tracker.activity(x.id)!.turn.endedAt, null);
  x.hook("PreToolUse", { tool_name: "Bash" });
  x.hook("Stop");
  const first = x.tracker.activity(x.id)!.turn;
  assert.deepEqual([first.seq, first.state], [1, "ended"]);
  assert.ok(first.startedAt !== null && first.endedAt !== null);
  for (const prompt of ["/compact", "/compact keep the plan"]) {
    x.hook("UserPromptSubmit", { prompt });
    x.hook("PreCompact", { trigger: "manual" });
    x.hook("SessionStart", { source: "compact" });
    x.hook("PostCompact", { trigger: "manual" });
    x.hook("Stop");
    assert.equal(seq(), 1, prompt);
  }
  // Interrupted with Escape, a turn has no Stop: the next prompt is still a new one.
  x.hook("UserPromptSubmit", { prompt: "again" });
  x.hook("UserPromptSubmit", { prompt: "/compactor is a word" });
  assert.equal(seq(), 3);
});

test("a chat's turns count, and end", async (t) => {
  const x = rig(t);
  await x.startChat();
  assert.equal(x.tracker.activity(x.id)!.turn.seq, 0);
  x.engine.send(x.id, "hello");
  assert.deepEqual([x.tracker.activity(x.id)!.turn.state, x.tracker.activity(x.id)!.turn.seq], ["active", 1]);
});

test("the turn clock: one start told twice, late lines, and a codex compaction", () => {
  const c = new TurnClock();
  assert.equal(c.seen(1_000), true);
  assert.equal(c.prompted(1_200), false);
  assert.equal(c.seen(1_300), false);
  assert.equal(c.end(900), false, "an earlier turn's end");
  assert.equal(c.end(2_000), true);
  assert.equal(c.seen(1_900), false, "a line of the turn that's over");
  assert.equal(c.stamp().seq, 1);

  const other = new TurnClock();
  other.seen(9_000);
  assert.equal(other.end(8_000), true, "a session's own end, dated by another clock");
  assert.deepEqual(other.stamp(), { seq: 1, startedAt: 9_000, endedAt: 9_000 });

  c.maybe(3_000);
  c.compaction();
  assert.equal(c.end(3_500), false);
  assert.deepEqual(c.stamp(), { seq: 1, startedAt: 1_000, endedAt: 2_000 });

  c.maybe(4_000);
  c.seen(4_100);
  assert.deepEqual(c.stamp(), { seq: 2, startedAt: 4_000, endedAt: null });
  c.end(5_000);
  const again = new TurnClock(c.saved());
  again.prompted(6_000);
  assert.equal(again.stamp().seq, 3, "never goes back over a restart");
  assert.deepEqual(stampOfSnapshot({}), { seq: 0, startedAt: null, endedAt: null });
});
