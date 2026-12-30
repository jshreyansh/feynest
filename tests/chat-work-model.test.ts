import { test } from "node:test";
import assert from "node:assert/strict";
import type { PublishedActivity } from "../shared/agent-activity";
import type { DelegationRecord } from "../shared/delegation";
import type { HeldWakeEntry, RecentWakeOutcome, SubscriberWakeVisibility } from "../shared/wake-visibility";
import { AGENTS_SHOWN, buildChatWork, FAILED_MS, firstRows, hasWork, RECENT_MS, type AgentWork, type ChatWork, type ChatWorkInput, type WorkTerminal } from "../src/toolbar/chat/chatWorkModel";

// The work around one chat, as its Activity line and rows say it.

const NOW = 1_800_000_000_000;
const MIN = 60_000;

type Turn = Partial<PublishedActivity["turn"]>;
const act = (terminalId: string, turn: Turn, over: Partial<PublishedActivity> = {}): PublishedActivity =>
  ({ terminalId, workdeskId: "desk", life: "live", work: { state: "none" }, confidence: "full", turn: { state: "ended", outcome: "ok", seq: 1, startedAt: NOW - 5 * MIN, endedAt: turn.state === "active" ? null : NOW - MIN, ...turn }, ...over }) as PublishedActivity;
const agent = (id: string, parent = "mgr", over: Partial<WorkTerminal> = {}): WorkTerminal => ({ id, type: "claude", name: `Agent ${id}`, parentTerminalId: parent, origin: "agent", ...over }) as WorkTerminal;
/** Handed over five minutes ago with a prompt, its first turn being the first. */
const rec = (id: string, over: Partial<DelegationRecord> = {}): DelegationRecord => ({
  delegationId: `d-${id}`, attemptId: `a-${id}`, attemptNumber: 1, deliveryId: `v-${id}`, kind: "worker", workdeskId: "desk", subscriberId: "mgr", targetId: id, targetTitle: `Agent ${id}`,
  state: "running", createdAt: NOW - 5 * MIN, promptedAt: NOW - 5 * MIN, turnSeq: 1, updatedAt: NOW - 5 * MIN, ...over,
});
const held = (key: string, targetId: string | undefined, over: Partial<HeldWakeEntry> = {}): HeldWakeEntry => ({
  key, subscriberId: "mgr", workdesk: "desk", source: "watch", summary: `${key} is done`, enqueuedAt: NOW - MIN, heldReason: "draft", heldSince: NOW - MIN, tries: 0, ...(targetId ? { targetId } : {}), ...over,
}) as HeldWakeEntry;
const told = (key: string, targetId: string, over: Partial<RecentWakeOutcome> = {}): RecentWakeOutcome => ({
  key, subscriberId: "mgr", workdesk: "desk", source: "watch", summary: `${key} is done`, finishedAt: NOW - MIN, deliveryState: "received", deliveredAt: NOW - MIN, targetId, ...over,
}) as RecentWakeOutcome;
const wakesOf = (h: HeldWakeEntry[] = [], r: RecentWakeOutcome[] = []): SubscriberWakeVisibility => ({ subscriberId: "mgr", pausedAfterStop: false, held: h, recent: r });

interface Given extends Partial<Omit<ChatWorkInput, "activity" | "openAsk">> {
  acts?: PublishedActivity[];
  asking?: string[];
}
function build({ acts = [], asking = [], ...over }: Given): ChatWork {
  const by = new Map(acts.map((a) => [a.terminalId, a]));
  return buildChatWork({
    chat: "mgr", terminals: [agent("a")], activity: (id) => by.get(id), openAsk: (id) => asking.includes(id),
    records: [], wakes: wakesOf(), hidden: {}, onTasks: new Set(), dismissed: new Set(), now: NOW, ...over,
  });
}
const row = (work: ChatWork, id = "a"): AgentWork => {
  const found = work.all.filter((x) => x.terminalId === id);
  assert.equal(found.length, 1, `${id} is listed once`);
  return found[0];
};

// ── Every state (plan 6.1) ──────────────────────────────────────────

// A chat's agent asks through its chat; a terminal's says so in its turn.
for (const kind of ["terminal", "chat"] as const) {
  const asks = kind === "chat" ? { acts: [act("a", { state: "active" })], asking: ["a"] } : { acts: [act("a", { state: "waiting_human" })] };
  const ran = { state: "completed", completedAt: NOW - MIN, updatedAt: NOW - MIN } as const;
  const matrix: Array<[string, Given, string, Partial<ChatWork["counts"]>]> = [
    ["opened with a prompt, no turn yet", { records: [rec("a", { promptedAt: NOW - 5000, createdAt: NOW - 5000 })], acts: [act("a", { state: "unknown", seq: 0, startedAt: null, endedAt: null } as Turn)] }, "starting", { starting: 1, working: 0 }],
    ["its turn starts", { records: [rec("a")], acts: [act("a", { state: "active" })] }, "working", { working: 1 }],
    ["it asks something", { records: [rec("a", { state: "waiting_human" })], ...asks }, "needs_you", { needsYou: 1, working: 0 }],
    ["it was answered", { records: [rec("a")], acts: [act("a", { state: "active" })] }, "working", { working: 1, needsYou: 0 }],
    ["its turn ended well", { records: [rec("a", ran)], acts: [act("a", {})] }, "finished", { finished: 1, working: 0 }],
    ["its turn ended, a job holds it", { records: [rec("a")], acts: [act("a", {}, { work: { state: "holding", jobs: [] } } as never)] }, "background", { background: 1, working: 0, finished: 0 }],
    ["its turn ended, a service it left runs", { records: [rec("a", ran)], acts: [act("a", {}, { work: { state: "left_running", jobs: [] } } as never)] }, "finished", { finished: 1, background: 0 }],
    ["its turn ended with an error", { records: [rec("a", { ...ran, state: "failed", error: "529" })], acts: [act("a", { outcome: "error" } as Turn)] }, "failed", { failed: 1, finished: 0 }],
    ["its turn was stopped", { records: [rec("a", ran)], acts: [act("a", { outcome: "aborted" } as Turn)] }, "stopped", { ended: 1, failed: 0 }],
    ["sent, and no turn in 30 seconds", { records: [rec("a", { promptedAt: NOW - 31_000 })], acts: [act("a", { state: "unknown", seq: 0, startedAt: null, endedAt: null } as Turn)] }, "didnt_start", { failed: 1, starting: 0 }],
    ["a follow-up waits for the turn that's on", { records: [rec("a", { turnSeq: 2, promptedAt: NOW - 5 * MIN })], acts: [act("a", { state: "active", seq: 1 })] }, "working", { working: 1, failed: 0 }],
    ["that turn just ended, its own is next", { records: [rec("a", { turnSeq: 2 })], acts: [act("a", { seq: 1, endedAt: NOW - 1000 })] }, "starting", { starting: 1, failed: 0, finished: 0 }],
    ["the follow-up's own turn", { records: [rec("a", { turnSeq: 2, attemptNumber: 2 })], acts: [act("a", { state: "active", seq: 2 })] }, "working", { working: 1 }],
    ["prompted by someone else after it finished", { records: [rec("a", { ...ran, completedAt: NOW - 3 * MIN, updatedAt: NOW - 3 * MIN })], acts: [act("a", { state: "active", seq: 2, startedAt: NOW - MIN })] }, "working", { working: 1, finished: 0 }],
    ["coming back after a restart", { records: [rec("a")], acts: [act("a", { state: "active" }, { life: "moving" })] }, "restarting", { starting: 1, working: 0 }],
    ["closed while its work was open", { records: [rec("a")], acts: [act("a", { state: "active" }, { life: "closed" })] }, "closed", { working: 0, ended: 1 }],
    ["ended while Feynest was closed", { records: [rec("a", ran)], acts: [act("a", { state: "unknown", seq: 0, startedAt: null, endedAt: null } as Turn)] }, "finished", { finished: 1, working: 0 }],
    ["nothing known, its record done", { records: [rec("a", ran)] }, "finished", { finished: 1, working: 0 }],
    ["cancelled", { records: [rec("a", { ...ran, state: "cancelled" })], acts: [act("a", { outcome: "aborted" } as Turn)] }, "cancelled", { ended: 1, failed: 0 }],
    ["never given anything", { acts: [act("a", {})] }, "idle", { working: 0, finished: 0 }],
  ];
  for (const [when, given, state, counts] of matrix)
    test(`${kind} agent: ${when} is ${state}`, () => {
      const work = build(given);
      assert.equal(row(work).state, state);
      for (const [k, n] of Object.entries(counts)) assert.equal(work.counts[k as keyof ChatWork["counts"]], n, k);
    });
}

test("an agent prompted by someone else keeps its finished delegation: nothing to cancel", () => {
  const work = build({ records: [rec("a", { state: "completed", completedAt: NOW - 3 * MIN, updatedAt: NOW - 3 * MIN })], acts: [act("a", { state: "active", seq: 2, startedAt: NOW - MIN })] });
  assert.equal(row(work).open, null);
  assert.equal(row(work).state, "working");
});

test("idle agents and redrawn screens say nothing: there's no line for them", () => {
  const work = build({ acts: [act("a", {})] });
  assert.equal(hasWork(work), false);
  assert.equal(hasWork(build({ terminals: [] })), false);
  assert.equal(hasWork(build({ terminals: [agent("sh", "mgr", { type: "shell" })] })), false);
});

// ── Finished, failed, put away ──────────────────────────────────────

test("finished work leaves the agents after ten minutes, for the Finished group", () => {
  const ended = (ago: number) => build({ records: [rec("a", { state: "acknowledged", completedAt: NOW - ago, updatedAt: NOW - ago })], acts: [act("a", { endedAt: NOW - ago, startedAt: NOW - ago - MIN })] });
  assert.equal(row(ended(RECENT_MS - 1000)).section, "agents");
  const old = ended(RECENT_MS + 1000);
  assert.equal(row(old).section, "finished");
  assert.deepEqual([old.agents.length, old.finished.length], [0, 1]);
  assert.equal(hasWork(old), false);
});

test("a result the chat has is no longer counted, and its agent still says Finished", () => {
  const done = { records: [rec("a", { state: "completed", completedAt: NOW - MIN, updatedAt: NOW - MIN })], acts: [act("a", {})] };
  const waiting = build({ ...done, wakes: wakesOf([held("k", "a")]) });
  assert.equal(waiting.counts.finished, 1);
  assert.equal(row(waiting).section, "attention");
  assert.deepEqual(waiting.held, { reason: "draft", waitedMs: MIN, results: 1, allBusy: false, allQueued: false });
  const received = build({ ...done, wakes: wakesOf([], [told("k", "a")]) });
  assert.equal(received.counts.finished, 0);
  assert.equal(received.held, null);
  assert.equal(row(received).state, "finished");
  assert.equal(row(received).section, "agents");
});

test("a failure asks for attention until it's put away or a day old", () => {
  const failed = { records: [rec("a", { state: "failed", error: "529", completedAt: NOW - MIN, updatedAt: NOW - MIN })], acts: [act("a", { outcome: "error" } as Turn)] };
  const work = build(failed);
  const { failure } = row(work);
  assert.ok(failure);
  assert.equal(row(work).detail, "529");
  assert.deepEqual(work.attention.map((x) => x.terminalId), ["a"]);
  const away = build({ ...failed, dismissed: new Set([failure]) });
  assert.equal(away.counts.failed, 0);
  assert.equal(away.attention.length, 0);
  assert.equal(build({ ...failed, now: NOW + FAILED_MS }).counts.failed, 0);
});

test("a worker that recovered and finished later clears its older failed card, even after it is closed", () => {
  const oldFail = rec("a", { state: "acknowledged", error: "server_error", completedAt: NOW - 55 * MIN, updatedAt: NOW - 55 * MIN });
  const recoveredWake = told("watch:1:settled:6", "a", { kind: "settled", finishedAt: NOW - 2 * MIN, deliveredAt: NOW - 2 * MIN, summary: "Browser Permission Fixer finished." });
  // Closed worker with a newer finished result: must show finished (2m ago), never the 55m-old failure.
  const closed = build({ terminals: [], records: [oldFail], wakes: wakesOf([], [recoveredWake]) });
  assert.equal(closed.counts.failed, 0);
  assert.equal(closed.attention.length, 0);
  assert.equal(row(closed).state, "finished");
  assert.equal(row(closed).since, NOW - 2 * MIN);
  assert.equal(row(closed).detail, null);
  assert.equal(row(closed).failure, null);

  // Even after the finished wake ages past RECENT_MS, the older failure never comes back.
  const aged = build({
    terminals: [],
    records: [rec("a", { state: "acknowledged", error: "server_error", completedAt: NOW - 8 * MIN, updatedAt: NOW - 8 * MIN })],
    wakes: wakesOf([], [told("watch:1:settled:6", "a", { kind: "settled", finishedAt: NOW - 4 * MIN, deliveredAt: NOW - 12 * MIN })]),
  });
  assert.equal(aged.counts.failed, 0);
  assert.equal(aged.attention.length, 0);
  assert.equal(row(aged).state, "closed");

  // Same-turn error wake (slightly later timestamp) still keeps the failure and its error detail.
  const sameFailure = build({
    terminals: [],
    records: [rec("a", { state: "failed", error: "529", completedAt: NOW - MIN, updatedAt: NOW - MIN })],
    wakes: wakesOf([], [told("watch:1:errored:1", "a", { kind: "errored", finishedAt: NOW - MIN + 50, deliveredAt: NOW - MIN + 50 })]),
  });
  assert.equal(sameFailure.counts.failed, 1);
  assert.equal(row(sameFailure).state, "failed");
  assert.equal(row(sameFailure).detail, "529");

  // Open worker on a newer live turn drops the stale failure & error detail too (idle without a wake, finished with one).
  const unwatched = build({
    records: [oldFail],
    acts: [act("a", { state: "ended", outcome: "ok", seq: 6, startedAt: NOW - 4 * MIN, endedAt: NOW - 2 * MIN })],
  });
  assert.equal(unwatched.counts.failed, 0);
  assert.equal(row(unwatched).state, "idle");
  assert.equal(row(unwatched).detail, null);

  const watched = build({
    records: [oldFail],
    acts: [act("a", { state: "ended", outcome: "ok", seq: 6, startedAt: NOW - 4 * MIN, endedAt: NOW - 2 * MIN })],
    wakes: wakesOf([], [recoveredWake]),
  });
  assert.equal(watched.counts.failed, 0);
  assert.equal(row(watched).state, "finished");
  assert.equal(row(watched).detail, null);
});

test("what waits is said by the reason the person can act on, and how long the longest has waited", () => {
  const wakes = wakesOf([held("x", "a", { heldReason: "busy", heldSince: NOW - 4 * MIN }), held("y", "b", { heldReason: "stopped", heldSince: NOW - 2 * MIN })]);
  const work = build({ terminals: [agent("a"), agent("b")], wakes });
  assert.deepEqual(work.held, { reason: "stopped", waitedMs: 4 * MIN, results: 2, allBusy: false, allQueued: false });
});

test("several results of one agent are one row; one that names no agent has its own", () => {
  const work = build({ wakes: wakesOf([held("k1", "a", { heldSince: NOW - 3 * MIN }), held("k2", "a"), held("k3", undefined)]) });
  assert.equal(row(work).result?.key, "k1");
  assert.deepEqual(row(work).more.map((r) => r.key), ["k2"]);
  assert.deepEqual(work.all.filter((x) => !x.terminalId).map((x) => x.key), ["result:k3"]);
});

// ── Agents of agents, and agents on tasks ───────────────────────────

test("an agent's own agents are a count on its row, not rows", () => {
  const terminals = [agent("a"), agent("b", "a"), agent("c", "a"), agent("d", "c"), agent("e", "a")];
  const work = build({ terminals, records: [rec("a", { state: "completed", completedAt: NOW - MIN, updatedAt: NOW - MIN })], acts: [act("a", {}), act("b", { state: "active" }), act("d", { state: "active" }), act("e", {})] });
  assert.deepEqual(work.all.map((x) => x.terminalId), ["a"]);
  assert.equal(row(work).under, 2);
  assert.equal(work.counts.under, 2);
  assert.equal(work.counts.working, 0);
});

test("an agent on a task is under the task only, and still counted", () => {
  const work = build({ terminals: [agent("a"), agent("b")], onTasks: new Set(["a"]), acts: [act("a", { state: "active" }), act("b", { state: "active" })] });
  assert.deepEqual(work.agents.map((x) => x.terminalId), ["b"]);
  assert.deepEqual([...work.onTasks.keys()], ["a"]);
  assert.equal(work.counts.working, 2);
});

test("five agents show first, and one that needs you or failed is never folded", () => {
  const ids = ["a", "b", "c", "d", "e", "f", "g"];
  const work = build({ terminals: ids.map((id) => agent(id)), acts: ids.map((id) => act(id, { state: "active" })) });
  assert.equal(firstRows(work.agents, false).length, AGENTS_SHOWN);
  assert.equal(firstRows(work.agents, true).length, 7);
  const last = [...work.agents.slice(0, 6), { ...work.agents[6], state: "needs_you" as const }];
  assert.deepEqual(firstRows(last, false).map((x) => x.terminalId).at(-1), last[6].terminalId);
});

// ── Whatever is thrown at it ────────────────────────────────────────

/** mulberry32: the same run every time. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("no agent is listed twice, none works without a turn on, none is finished during one", () => {
  for (let seed = 1; seed <= 2000; seed++) {
    const next = random(seed);
    const pick = <T,>(of: readonly T[]): T => of[Math.floor(next() * of.length)];
    const ago = () => NOW - Math.floor(next() * 30 * MIN);
    const ids = ["a", "b", "c", "d", "gone"];
    const terminals = ids.slice(0, 4).map((id, i) => agent(id, i === 0 ? "mgr" : pick(["mgr", ...ids.slice(0, i)]), { type: pick(["claude", "codex", "shell"]) }));
    const acts = ids.filter(() => next() < 0.8).map((id) => {
      const state = pick(["active", "ended", "waiting_human", "unknown"] as const);
      const startedAt = ago();
      return act(id, { state, outcome: pick(["ok", "error", "aborted"]), seq: Math.floor(next() * 3), startedAt, endedAt: state === "ended" ? startedAt + 1000 : null } as Turn, { life: pick(["live", "live", "moving", "closed"] as const), work: pick([{ state: "none" }, { state: "holding", jobs: [] }]) as never });
    });
    const records = Array.from({ length: Math.floor(next() * 6) }, (_, i) => {
      const at = ago();
      const state = pick(["queued", "running", "waiting_human", "completed", "failed", "cancelled", "acknowledged"] as const);
      const over = state === "queued" || state === "running" || state === "waiting_human";
      return rec(pick(ids), { delegationId: `d${i}`, attemptId: `a${i}`, state, createdAt: at, promptedAt: at, updatedAt: at + 1000, turnSeq: Math.floor(next() * 3) + 1, ...(over ? {} : { completedAt: at + 1000 }) });
    });
    const wakes = wakesOf(ids.filter(() => next() < 0.3).map((id) => held(`h-${id}`, id, { heldSince: ago() })), ids.filter(() => next() < 0.4).map((id) => told(`t-${id}`, id, { deliveryState: pick(["received", "handed_over", "expired", "ready"]) })));
    const onTasks = new Set(ids.filter(() => next() < 0.3));
    const work = build({ terminals, acts, asking: ids.filter(() => next() < 0.15), records, wakes, onTasks });

    const rows = [...work.attention, ...work.agents, ...work.finished, ...work.onTasks.values()];
    const seen = rows.flatMap((x) => x.terminalId ?? []);
    assert.equal(new Set(seen).size, seen.length, `seed ${seed}: listed twice`);
    assert.equal(rows.length, work.all.length, `seed ${seed}: every row has one place`);
    for (const x of work.all) {
      const turn = acts.find((a) => a.terminalId === x.terminalId);
      const on = x.here && turn?.life !== "closed" && turn?.turn.state === "active";
      if (x.state === "working") assert.ok(on, `seed ${seed}: ${x.terminalId} works without a turn`);
      if (on) assert.ok(["working", "needs_you", "restarting"].includes(x.state), `seed ${seed}: ${x.terminalId} is ${x.state} during a turn`);
    }
    assert.equal(work.counts.working, work.all.filter((x) => x.state === "working").length);
  }
});

// ── Closed on purpose, and what can become a task ───────────────────

test("a worker its agent closed on purpose is quiet: not failed, not counted, still named", () => {
  const work = build({ terminals: [], records: [rec("a", { state: "cancelled", closedBy: "mgr", error: "Closed by the agent that handed it the work.", completedAt: NOW - MIN, updatedAt: NOW - MIN })] });
  assert.equal(hasWork(work), false);
  const listed = work.all.find((x) => x.terminalId === "a");
  if (listed) assert.deepEqual([listed.state, listed.name, listed.failure, listed.detail, listed.closedOnPurpose], ["closed", "Agent a", null, null, true]);
});

test("one that failed without being closed still says failed", () => {
  const work = build({ terminals: [], records: [rec("a", { state: "failed", error: "Exited 1", completedAt: NOW - MIN, updatedAt: NOW - MIN })] });
  assert.deepEqual([work.counts.failed, row(work).state, row(work).closedOnPurpose], [1, "failed", false]);
});

test("a closed agent keeps its name, and its closing is an update, not finished work", () => {
  const work = build({ terminals: [], wakes: wakesOf([held("k", "a", { kind: "closed", targetTitle: "Fixer", summary: "Fixer (terminal a) closed." })]) });
  const { name, state, result } = row(work);
  assert.deepEqual([name, state, result?.summary, result?.canPromote], ["Fixer", "closed", "Fixer closed.", false]);
  assert.deepEqual([work.counts.updates, work.counts.finished, work.counts.failed], [1, 0, 0]);
});

test("only finished work that isn't on the board can be saved as a task", () => {
  const one = (over: Partial<HeldWakeEntry>, given: Given = {}) => row(build({ acts: [act("a", {})], wakes: wakesOf([held("k", "a", over)]), ...given })).result!;
  assert.equal(one({ kind: "settled" }).canPromote, true);
  assert.equal(one({}).canPromote, true, "saved before wakes said their kind");
  for (const kind of ["closed", "silence", "still_running", "waiting_for_human", "didnt_start"] as const) assert.equal(one({ kind }).canPromote, false, kind);
  const onBoard = one({ kind: "settled" }, { taskOf: (id) => (id === "a" ? "task-1" : null) });
  assert.deepEqual([onBoard.taskId, onBoard.canPromote], ["task-1", false]);
  const notice = one({ source: "task", taskId: "task-2" });
  assert.deepEqual([notice.taskId, notice.canPromote], ["task-2", false]);
});
