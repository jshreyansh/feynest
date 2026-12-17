import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TaskStore } from "../electron/task-store.ts";
import { taskTerminalFromSnapshot } from "../electron/task-terminal-snapshot.ts";
import { QUIET_MS, TaskRunner, briefChanges, type SnapshotView, type TaskTerminal } from "../electron/task-runner.ts";
import { applyTaskOp, parseNewTask, parseTaskOp } from "../shared/task-ops.ts";
import { columnOf, type Observed, type Task } from "../shared/task.ts";
import { buildTray } from "../src/toolbar/chat/taskTrayModel.ts";

function world(t: { after: (fn: () => void) => void; mock: { timers: { enable: (o: object) => void; tick: (ms: number) => void } } }) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tasks-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new TaskStore(root);
  const terminals = new Map<string, TaskTerminal>();
  for (const id of ["a", "b", "m", "sh"]) terminals.set(id, { id, name: id.toUpperCase(), type: id === "sh" ? "shell" : "claude", workdesk: "w", worktree: "/p", running: true, agent: id !== "sh", manager: id === "m", here: true });
  terminals.set("far", { ...terminals.get("a")!, id: "far", workdesk: "other" });
  const sent: Array<{ to: string; text: string; tag: string }> = [];
  const interrupted: string[] = [];
  const unsent: string[] = [];
  const busy = new Set<string>();
  const mail = new Set<string>();
  const snaps = new Map<string, SnapshotView>();
  const chats = new Set<string>();
  const reach: Array<{ from: string; what: object }> = [];
  const w = {
    curated: [] as Array<{ task: string; tryId: string; terminal: string; lessons: unknown }>, curateError: false,
    chats, reach, awaits: false, missing: null as string | null, wired: false, refuse: null as string | null, hold: null as Promise<void> | null,
    store, terminals, sent, interrupted, unsent, busy, mail, snaps, now: Date.now(), result: "delivered" as "delivered" | "queued" | "failed",
    seen: { files: [], known: true, shared: false } as Observed, tokens: 100 as number | null, landed: null as "committed" | null, observedIn: [] as Array<string | null>,
    tick: (ms: number) => t.mock.timers.tick(ms),
    get: (id: string): Task => store.get("w", id)!,
    make: (over: object = {}) => store.create("w", parseNewTask({ title: "Fix it", ...over }), "user"),
    op: (id: string, op: object) => store.change("w", id, "user", (x, c) => applyTaskOp(x, c, parseTaskOp(op))),
    give: (id: string, terminal = "a", over: object = {}) => runner.handOver({ workdesk: "w", id, terminal, by: "user", ...over }),
    snap: (terminal: string, s: SnapshotView) => {
      snaps.set(terminal, s);
      runner.onSnapshot(terminal, s);
    },
    /** A whole turn, and time for its end to be believed. */
    turn: async (terminal: string, end: SnapshotView = { turn_state: "turn_complete" }) => {
      w.snap(terminal, { turn_state: "in_turn" });
      w.snap(terminal, end);
      w.tick(4_000);
      await settle();
    },
  };
  const runner = new TaskRunner({
    store,
    curateFinish: async (task, tryId, terminal, lessons) => {
      w.curated.push({ task: task.id, tryId, terminal, lessons });
      if (w.curateError) throw new Error("Fixture curation failure");
      return { state: "review", batch: "fixture-batch", count: 1 };
    },
    terminal: async (id) => terminals.get(id) ?? null,
    send: async (to, text, tag) => {
      sent.push({ to: to.id, text, tag });
      return { status: w.result, ...(w.result === "failed" ? { detail: "no" } : {}) };
    },
    unsend: (_t, tag) => unsent.push(tag),
    flush: async (id) => {
      for (const s of sent.filter((x) => x.to === id)) runner.mailDelivered(s.tag);
    },
    hasMail: (id) => mail.has(id),
    busy: (id) => busy.has(id),
    interrupt: (to) => (interrupted.push(to.id), true),
    snapshot: (id) => snaps.get(id) ?? null,
    tokens: () => w.tokens,
    observe: async (_t, dir) => (w.observedIn.push(dir), w.seen),
    landed: async () => w.landed,
    inChat: (id) => chats.has(id),
    awaits: () => w.awaits,
    cantOpen: async () => w.missing,
    reaches: async () => w.wired,
    reach: async (from, what) => {
      await w.hold;
      if (w.refuse) throw new Error(w.refuse);
      reach.push({ from, what });
      return "Codex is open as terminal c1, wired from you.";
    },
    now: () => w.now,
  });
  t.after(() => runner.stop());
  return { ...w, w, runner };
}
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const state = (t: Task) => t.tries.at(-1)?.state;
type Ctx = Parameters<typeof world>[0];

test("handed over, started, asked once, then stuck", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make({ body: "The PDF one", doneWhen: ["It opens"] });
  await x.give(task.id);
  assert.match(x.sent[0].text, /T-1 .*try 1[\s\S]*The PDF one[\s\S]*It opens/);
  assert.equal(state(x.get(task.id)), "has");
  x.snap("a", { turn_state: "in_turn" });
  assert.equal(state(x.get(task.id)), "working");
  x.snap("a", { turn_state: "turn_complete" });
  assert.equal(state(x.get(task.id)), "working", "an end isn't believed at once");
  x.tick(4_000);
  await settle();
  assert.equal(state(x.get(task.id)), "nudged");
  assert.match(x.sent[1].text, /your turn ended/);
  x.snap("a", { turn_state: "in_turn" });
  x.snap("a", { turn_state: "turn_complete", last_reply: `**Finished**,\n\nbut \`x\` ${"again ".repeat(90)}` });
  x.tick(4_000);
  await settle();
  assert.deepEqual([columnOf(x.get(task.id)), x.sent.length], ["needs", 2], "never asked twice");
  const said = x.get(task.id).requests[0].said!;
  assert.match(said, /^Finished, but x again/);
  assert.match(said, /again…$/, "cut at a word, and marked");
});

test("an end followed at once by more isn't an end", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  await x.give(task.id);
  x.snap("a", { turn_state: "in_turn" });
  x.snap("a", { turn_state: "turn_complete" });
  x.tick(1_000);
  x.snap("a", { turn_state: "in_turn" });
  x.tick(10_000);
  await settle();
  assert.equal(state(x.get(task.id)), "working");
  x.mail.add("a");
  x.snap("a", { turn_state: "turn_complete" });
  x.tick(4_000);
  assert.equal(state(x.get(task.id)), "working", "something is about to be typed in");
});

test("a busy terminal asks first; queued waits its turn and goes by itself", async (t) => {
  const x = world(t as unknown as Ctx);
  const one = x.make();
  const two = x.make({ title: "Next thing" });
  await x.give(one.id);
  x.snap("a", { turn_state: "in_turn" });
  await assert.rejects(x.give(two.id), /A is busy/);
  await x.give(two.id, "a", { how: "queue" });
  assert.equal(state(x.get(two.id)), "queued");
  await x.turn("a");
  assert.equal(state(x.get(two.id)), "queued", "its own task isn't over");
  x.w.seen = { files: [], known: true, shared: false, tests: { passed: true, after: true, command: "npm test" } };
  await x.runner.agentFinish("a", "T-1", { summary: "Did it", lines: [] });
  x.tick(10);
  await settle();
  assert.equal(columnOf(x.get(one.id)), "done");
  assert.equal(state(x.get(two.id)), "has");
  assert.match(x.sent.at(-1)!.text, /Next thing/);
});

test("sent back, it can't finish before it has read why", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make({ doneWhen: ["It opens"] });
  await x.give(task.id);
  x.snap("a", { turn_state: "in_turn" });
  await x.runner.agentFinish("a", task.id, { summary: "x" });
  x.busy.add("a");
  await x.give(task.id, "a", { how: "queue", note: "Two folders" });
  const line = x.get(task.id).doneWhen[0].id;
  await assert.rejects(x.runner.agentFinish("a", task.id, { summary: "x", lines: [{ line, checked: true, how: "ran" }] }), /hasn't reached you/);
  assert.match(((await x.runner.agentTake("a", task.id, undefined)) as { brief: string }).brief, /Two folders/);
  await x.runner.agentFinish("a", task.id, { summary: "x", lines: [{ line, checked: true, how: "ran" }] });
  assert.deepEqual([columnOf(x.get(task.id)), x.get(task.id).closed?.how], ["done", "A says every line was checked"]);
});

test("hand over now doesn't wait for its turn to end", async (t) => {
  const x = world(t as unknown as Ctx);
  const one = x.make();
  x.busy.add("a");
  await x.give(one.id, "a", { how: "queue" });
  x.w.result = "queued";
  await x.runner.sendNow("w", one.id, x.get(one.id).tries[0].id);
  assert.equal(state(x.get(one.id)), "has");
  await assert.rejects(x.runner.sendNow("w", one.id, x.get(one.id).tries[0].id), /isn't waiting/);
});

test("interrupt stops what it was on, and says why", async (t) => {
  const x = world(t as unknown as Ctx);
  const one = x.make();
  const two = x.make();
  await x.give(one.id);
  x.snap("a", { turn_state: "in_turn" });
  x.busy.add("a");
  await x.give(two.id, "a", { how: "interrupt" });
  assert.deepEqual(x.interrupted, ["a"]);
  assert.deepEqual([state(x.get(one.id)), x.get(one.id).tries[0].why, columnOf(x.get(one.id))], ["stopped", "stopped for T-2", "next"]);
  assert.equal(state(x.get(two.id)), "has");
});

test("what can't be given is refused", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  await assert.rejects(x.give(task.id, "sh"), /plain shell/);
  await assert.rejects(x.give(task.id, "far"), /another workdesk/);
  await assert.rejects(x.give(task.id, "gone"), /closed/);
  x.terminals.get("a")!.running = false;
  await assert.rejects(x.give(task.id), /isn't running/);
  x.w.result = "failed";
  await x.give(task.id, "b");
  assert.deepEqual([columnOf(x.get(task.id)), state(x.get(task.id))], ["needs", "undelivered"]);
});

test("a terminal started with the brief: its first turn is the delivery", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  x.terminals.get("a")!.running = false;
  const { brief } = await x.give(task.id, "a", { how: "launch" });
  assert.match(brief, /T-1/);
  assert.deepEqual([x.sent.length, state(x.get(task.id))], [0, "sending"]);
  x.snap("a", { turn_state: "in_turn" });
  assert.equal(state(x.get(task.id)), "working");
  const never = x.make();
  await x.give(never.id, "b", { how: "launch" });
  x.w.now += 3 * 60_000;
  await x.runner.sweep();
  assert.equal(state(x.get(never.id)), "undelivered");
});

test("a message that had to wait is delivered, or isn't, when it goes", async (t) => {
  const x = world(t as unknown as Ctx);
  x.w.result = "queued";
  const task = x.make();
  await x.give(task.id);
  assert.equal(state(x.get(task.id)), "sending");
  x.runner.mailDelivered(x.sent[0].tag);
  assert.equal(state(x.get(task.id)), "has");
  const two = x.make();
  await x.give(two.id, "b");
  x.runner.mailFailed(x.sent[1].tag, "thrown away");
  assert.equal(x.get(two.id).requests[0].why, "thrown away");
  x.runner.mailDelivered("brief|w|nothing|x");
  x.runner.mailDelivered("nonsense");
});

test("a question is answered into its terminal, and stays until it arrives", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  await x.give(task.id);
  x.snap("a", { turn_state: "in_turn" });
  await x.runner.agentAsk("a", task.id, { question: "Which?", options: [{ label: "X", recommended: true }, "Y"], meanwhile: "the tests" }, "decide");
  assert.equal(columnOf(x.get(task.id)), "needs");
  x.w.result = "queued";
  const r = x.get(task.id).requests[0];
  await x.runner.answer("w", task.id, r.id, "X", "user");
  assert.equal(columnOf(x.get(task.id)), "needs");
  x.runner.mailFailed(x.sent.at(-1)!.tag, "closed");
  assert.equal(x.get(task.id).requests[0].answer?.failed, "closed");
  x.w.result = "delivered";
  await x.runner.answer("w", task.id, r.id, "X", "user");
  assert.match(x.sent.at(-1)!.text, /Which\?.*answer: X/);
  assert.deepEqual([columnOf(x.get(task.id)), x.get(task.id).decisions.length], ["working", 1]);
  await x.turn("a");
  assert.equal(state(x.get(task.id)), "nudged", "asked once more after hearing from you");
});

test("an interrupted agent that's back hears your answer; one that isn't gets it in its next brief", async (t) => {
  const x = world(t as unknown as Ctx);
  for (const back of [true, false]) {
    const task = x.make();
    await x.give(task.id, "b");
    x.snap("b", { turn_state: "in_turn" });
    await x.runner.agentAsk("b", task.id, { question: "Which?" }, "decide");
    x.runner.agentsStopping();
    x.runner.agentsRestarted();
    x.terminals.get("b")!.running = back;
    const n = x.sent.length;
    await x.runner.answer("w", task.id, x.get(task.id).requests.find((r) => r.kind === "decide")!.id, "X", "user");
    assert.deepEqual([x.sent.length - n, x.get(task.id).decisions[0].pending ?? false, x.get(task.id).requests.map((r) => r.kind)], back ? [1, false, ["stuck"]] : [0, true, ["stuck"]]);
    x.store.change("w", task.id, "user", (y, c) => applyTaskOp(y, c, { op: "drop" }));
  }
});

test("permission, limits, failures, closing and stopping by hand", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  await x.give(task.id);
  x.snap("a", { turn_state: "in_turn" });
  x.snap("a", { turn_state: "awaiting_input", foreground_tool: "Bash" });
  assert.deepEqual([x.get(task.id).requests[0].kind, x.get(task.id).requests[0].text], ["allow", "Wants your permission to use Bash"]);
  x.snap("a", { turn_state: "in_turn" });
  assert.equal(columnOf(x.get(task.id)), "working");
  await x.turn("a", { turn_state: "turn_aborted" });
  assert.deepEqual([state(x.get(task.id)), x.sent.length], ["quiet", 1], "stopped by hand, it isn't asked anything");
  x.snap("a", { turn_state: "in_turn" });
  await x.turn("a", { turn_state: "turn_complete", last_hook_error: "You've hit your usage limit" });
  assert.deepEqual([state(x.get(task.id)), columnOf(x.get(task.id))], ["limit", "needs"]);
  x.snap("a", { turn_state: "in_turn" });
  assert.equal(columnOf(x.get(task.id)), "working", "back, and going on with it");
  x.snap("a", { derived_status: "exited" });
  await settle();
  assert.deepEqual([state(x.get(task.id)), columnOf(x.get(task.id))], ["failed", "needs"], "its tile is still there: its agent quit");
  x.terminals.get("a")!.here = false;
  x.snap("a", { turn_state: "in_turn" });
  x.snap("a", { derived_status: "exited" });
  await settle();
  assert.deepEqual([state(x.get(task.id)), x.get(task.id).requests[0].text], ["interrupted", "Interrupted when you opened another workdesk"]);
  x.snap("a", { turn_state: "in_turn" });
  x.terminals.delete("a");
  x.snap("a", { derived_status: "exited" });
  await settle();
  assert.equal(state(x.get(task.id)), "closed");
});

test("quiet for ten minutes is stuck; waiting for you isn't quiet", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  await x.give(task.id);
  x.snap("a", { turn_state: "in_turn" });
  x.w.now += QUIET_MS + 60_000;
  x.snaps.set("a", { turn_state: "in_turn", last_output_at: new Date(x.w.now - 60_000).toISOString() });
  await x.runner.sweep();
  assert.equal(columnOf(x.get(task.id)), "working");
  x.w.now += QUIET_MS + 60_000;
  await x.runner.sweep();
  assert.deepEqual([columnOf(x.get(task.id)), x.get(task.id).requests[0].kind], ["needs", "stuck"]);
  x.op(task.id, { op: "dismiss", request: x.get(task.id).requests[0].id });
  assert.equal(columnOf(x.get(task.id)), "working");
  await x.runner.agentAsk("a", task.id, { question: "Which?" }, "decide");
  await x.runner.sweep();
  assert.deepEqual(x.get(task.id).requests.map((r) => r.kind), ["decide"]);
});

test("a long tool call isn't stuck, however still its screen; a really idle agent is, in words that say what was seen (T-81)", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  await x.give(task.id);
  x.snap("a", { turn_state: "in_turn" });
  // A 25-minute Blender render: nothing printed since it started.
  const started = new Date(x.w.now).toISOString();
  x.w.now += 25 * 60_000;
  x.snaps.set("a", { turn_state: "tool_running", active_tool_calls: 1, foreground_tool: "Bash", last_meaningful_progress_at: started });
  await x.runner.sweep();
  assert.deepEqual([state(x.get(task.id)), x.get(task.id).requests.length], ["working", 0], "mid-tool is working");
  // Its turn ended and nothing happened since: that's stuck, and said so.
  x.snaps.set("a", { turn_state: "turn_complete", last_meaningful_progress_at: started });
  await x.runner.sweep();
  const [stuck] = x.get(task.id).requests;
  assert.equal(stuck.kind, "stuck");
  assert.match(stuck.text, /^Its turn ended, and it hasn't done anything for 2\d minutes$/);
});

test("quiet mid-turn with no tool running is stuck, and says it was mid-turn (T-81)", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  await x.give(task.id);
  x.snap("a", { turn_state: "in_turn" });
  x.w.now += QUIET_MS + 60_000;
  await x.runner.sweep();
  assert.match(x.get(task.id).requests[0]?.text ?? "", /^Mid-turn, but no output, tool or message for 1\d minutes$/);
});

test("a chat is seen working through its stream: a manager in its chat isn't stuck mid-render (T-81)", async (t) => {
  const x = world(t as unknown as Ctx);
  x.chats.add("m");
  const task = x.make({ parts: ["Build and visually check the street scene"] });
  await x.runner.agentTake("m", task.id, task.parts[0].id);
  // No snapshot times at all: a chat has no screen. Its stream says it's at work.
  x.runner.chatActivity("m", { kind: "user_message" });
  x.w.now += 8 * 60_000;
  x.runner.chatActivity("m", { kind: "text_delta" });
  x.runner.chatActivity("m", { kind: "block_start", block: "tool", toolCallId: "render" });
  x.w.now += 4 * 60_000;
  await x.runner.sweep();
  assert.deepEqual(x.get(task.id).requests, [], "active 4 minutes ago");
  // The render goes on for half an hour: still a tool running.
  x.w.now += 30 * 60_000;
  x.runner.chatActivity("m", { kind: "settings" });
  await x.runner.sweep();
  assert.deepEqual(x.get(task.id).requests, [], "a tool call open is work; settings aren't activity, and change nothing");
  // It ends its turn and goes quiet: now its silence is real.
  x.runner.chatActivity("m", { kind: "tool_result", toolCallId: "render" });
  x.runner.chatActivity("m", { kind: "turn_ended" });
  x.w.now += QUIET_MS + 60_000;
  await x.runner.sweep();
  assert.match(x.get(task.id).requests[0]?.text ?? "", /^Its turn ended, and it hasn't done anything for 1\d minutes$/);
});

test("the manager waiting on its workers isn't stuck; once they've ended, its quiet counts (T-35)", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make({ parts: ["Engine candidates", "Report"] });
  const [work, report] = task.parts.map((p) => p.id);
  await x.give(task.id, "a", { part: work });
  await x.runner.agentTake("m", task.id, report);
  x.snap("a", { turn_state: "in_turn" });
  x.snap("m", { turn_state: "in_turn" });
  x.w.now += QUIET_MS + 60_000;
  x.snaps.set("a", { turn_state: "in_turn", last_output_at: new Date(x.w.now - 1_000).toISOString() });
  await x.runner.sweep();
  assert.deepEqual(x.get(task.id).requests.filter((r) => r.kind === "stuck").map((r) => r.byName), [], "not the manager, not the busy worker");
  // The worker is done: now nobody else is on it, and the manager's silence is real.
  x.op(task.id, { op: "part-state", id: work, state: "done" });
  x.snap("a", { turn_state: "turn_complete" });
  x.tick(4_000);
  await settle();
  await x.runner.sweep();
  assert.deepEqual(x.get(task.id).requests.filter((r) => r.kind === "stuck").map((r) => r.byName), ["M"]);
});

test("a restart: nothing shows as working until its agent is back, and nothing is typed into it before", async (t) => {
  const x = world(t as unknown as Ctx);
  const one = x.make();
  const two = x.make();
  await x.give(one.id);
  x.snap("a", { turn_state: "in_turn" });
  await x.give(two.id, "a", { how: "queue" });
  x.runner.agentsStopping();
  x.snap("a", { derived_status: "exited" });
  assert.equal(state(x.get(one.id)), "working", "its exit isn't a closing");
  x.runner.agentsRestarted();
  assert.deepEqual([state(x.get(one.id)), columnOf(x.get(one.id)), state(x.get(two.id))], ["interrupted", "needs", "queued"]);
  x.store.change("w", one.id, "user", (y, c) => applyTaskOp(y, c, { op: "drop" }));
  await x.runner.pump("a");
  assert.equal(state(x.get(two.id)), "queued");
  await x.turn("a");
  x.snap("a", { turn_state: "turn_complete", last_output_at: "x" });
  await settle();
  assert.equal(state(x.get(two.id)), "has");
});

test("you change the brief: whoever's on it hears, once, what changed", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make({ allowed: "commit" });
  await x.give(task.id);
  x.op(task.id, { op: "text", field: "leaveAlone", value: "the rele" });
  x.op(task.id, { op: "text", field: "leaveAlone", value: "the release script" });
  x.op(task.id, { op: "text", field: "allowed", value: "" });
  x.op(task.id, { op: "set", settings: { priority: "high" } });
  x.tick(6_000);
  await settle();
  assert.equal(x.sent.length, 2);
  assert.match(x.sent[1].text, /Leave alone, now: the release script/);
  assert.match(x.sent[1].text, /no longer do anything/);
  x.op(task.id, { op: "text", field: "body", value: "x" });
  x.op(task.id, { op: "text", field: "body", value: "" });
  x.tick(6_000);
  await settle();
  assert.equal(x.sent.length, 2, "put back as it was");
  assert.deepEqual(briefChanges(task, task), []);
});

test("agents: only their own workdesk, only their own try, and never your rules", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  await assert.rejects(x.runner.agentGet("far", task.id), /no such task/);
  await assert.rejects(x.runner.agentFinish("a", task.id, { summary: "x" }), /Call take_part/);
  await x.runner.agentTake("a", "T-1", undefined);
  assert.equal(state(x.get(task.id)), "working");
  await assert.rejects(x.runner.agentTake("b", task.id, undefined), /A has it/);
  const other = x.make();
  await assert.rejects(x.runner.agentTake("a", other.id, undefined), /You're on T-1/);
  await assert.rejects(x.runner.agentHandOver("a", task.id, { terminal: "b" }), /Only the workdesk manager/);
  x.busy.add("a");
  await x.give(task.id, "b");
  await settle();
  assert.deepEqual(x.interrupted, ["a"]);
  await assert.rejects(x.runner.agentFinish("a", task.id, { summary: "x" }), /Someone else has it/);
  const made = (await x.runner.agentCreate("b", { title: "Found this", follow_up_of: task.id, allowed: "everything", check: "never" })) as { task: { id: string } };
  const found = x.get(made.task.id);
  assert.deepEqual([found.allowed, found.check, columnOf(found), x.get(task.id).ledTo], ["", "reason", "later", [found.id]]);
  await x.runner.agentSuggest("b", task.id, { body: "Better words" });
  assert.deepEqual([x.get(task.id).body, x.get(task.id).suggestion?.body], ["", "Better words"]);
});

test("a manager taking over completed work retires the stopped worker card in the task and tray", async (t) => {
  const x = world(t as unknown as Ctx);
  const other = x.make();
  await x.runner.agentTake("m", other.id, null);
  const task = x.make({ folder: "/p", doneWhen: ["It works"] });
  await x.give(task.id);
  await x.turn("a", { turn_state: "turn_complete", last_hook_error: "You've hit your usage limit" });
  const stopped = x.get(task.id).tries[0];
  const tray = () => buildTray({
    tasks: [x.get(task.id)], chat: "m", workers: new Set(["a"]), names: new Map(), types: new Map(), busy: () => false,
  });
  assert.equal(tray().rows[0].first?.kind, "stuck");
  await assert.rejects(x.runner.agentTake("m", task.id, null), /You're on T-1/);
  await x.runner.agentFinish("m", task.id, {
    take_over: true, summary: "I completed the fixes and verified the merge.",
    lines: [{ line: "It works", checked: true, how: "Checked after the merge" }],
  });
  const finished = x.get(task.id);
  assert.equal(columnOf(finished), "done");
  assert.deepEqual(finished.tries[0], stopped);
  assert.deepEqual(finished.requests, []);
  assert.equal(finished.report?.by, "terminal:m");
  assert.equal(finished.tries.at(-1)?.worktree, "/p");
  assert.deepEqual(x.observedIn, [], "does not claim a snapshot observed someone else's work");
  assert.deepEqual(tray().rows, []);
  assert.equal(columnOf(x.get(other.id)), "working");
});

test("takeover reports preserve genuine decisions and replace an old review with a new review", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  const finish = { take_over: true, summary: "Verified", checked: "Tests passed" };
  await x.give(task.id);
  await assert.rejects(x.runner.agentFinish("b", task.id, finish), /Only the workdesk manager/);
  await assert.rejects(x.runner.agentFinish("m", task.id, finish), /still on this task/);
  await x.runner.agentAsk("a", task.id, { what: "Publish this?" }, "approve");
  await x.turn("a", { turn_state: "turn_complete", last_hook_error: "You've hit your usage limit" });
  await assert.rejects(x.runner.agentFinish("m", task.id, finish), /waiting for a decision or approval/);
  assert.ok(x.get(task.id).requests.some((request) => request.kind === "approve"));

  const review = x.make();
  await x.give(review.id, "b");
  await x.runner.agentFinish("b", review.id, { summary: "Earlier report", wants_check: true });
  const oldRequest = x.get(review.id).requests[0];
  await x.runner.agentFinish("m", review.id, finish);
  assert.deepEqual(x.get(review.id).requests.map(({ kind, text }) => ({ kind, text })), [{ kind: "check", text: "Verified" }]);
  assert.ok(x.get(review.id).requests.every((request) => request.id !== oldRequest.id));
});

test("the manager splits a goal: parts, each with its own worker, done when the last is", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make({ allowed: "commit" });
  await x.runner.agentReport("m", task.id, { add_parts: ["Front", "Back"] });
  const [front, back] = x.get(task.id).parts;
  await x.runner.agentHandOver("m", task.id, { terminal: "a", part: "Front", note: "Only the header" });
  await x.runner.agentHandOver("m", task.id, { terminal: "b", part: back.id });
  assert.equal(x.get(task.id).allowed, "commit");
  assert.match(x.sent[0].text, /Your part: Front[\s\S]*Only the header/);
  assert.equal(x.get(task.id).tries[1].shared, true);
  await assert.rejects(x.runner.agentReport("b", task.id, { part: front.id, state: "done" }), /A has that part/);
  x.snap("a", { turn_state: "in_turn" });
  const half = (await x.runner.agentFinish("a", task.id, { summary: "Front done" })) as { outcome: string };
  assert.equal(half.outcome, "Your part is done.");
  assert.equal(columnOf(x.get(task.id)), "working");
  await x.runner.agentFinish("b", task.id, { summary: "Back done" });
  assert.equal(columnOf(x.get(task.id)), "needs");
});

test("a message about one task doesn't pick up another it once had", async (t) => {
  const x = world(t as unknown as Ctx);
  const one = x.make();
  await x.give(one.id);
  x.snap("a", { turn_state: "in_turn" });
  x.runner.agentsStopping();
  x.runner.agentsRestarted();
  const two = x.make();
  await x.give(two.id);
  x.snap("a", { turn_state: "in_turn" });
  await x.runner.stopFor("w", two.id, x.get(two.id).tries[0].id, "user");
  x.snap("a", { turn_state: "turn_complete" });
  x.tick(4_000);
  await settle();
  assert.equal(state(x.get(one.id)), "interrupted");
  const three = x.make();
  await x.give(three.id);
  x.op(three.id, { op: "drop" });
  x.snap("a", { turn_state: "in_turn" });
  assert.equal(state(x.get(one.id)), "interrupted", "that turn was about the third");
  x.snap("a", { turn_state: "turn_complete" });
  x.snap("a", { turn_state: "in_turn" });
  assert.equal(state(x.get(one.id)), "working", "you typed go on");
});

test("dropping or accepting stops the agent", async (t) => {
  const x = world(t as unknown as Ctx);
  const one = x.make();
  await x.give(one.id);
  x.busy.add("a");
  await x.runner.close("w", one.id, "dropped", "user");
  assert.deepEqual(x.interrupted, ["a"]);
  const two = x.make();
  await x.give(two.id, "b");
  await x.runner.close("w", two.id, "done", "user");
  x.busy.add("b");
  const three = x.make();
  await x.runner.close("w", three.id, "done", "user");
  assert.deepEqual(x.interrupted, ["a"], "nobody on it");
});

test("tokens and where it landed are counted from what Feynest sees", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  await x.give(task.id);
  x.snap("a", { turn_state: "in_turn" });
  x.w.tokens = 5_100;
  x.w.landed = "committed";
  x.w.seen = { files: [{ path: "a.ts", kind: "changed" }], known: true, shared: false };
  await x.runner.agentFinish("a", task.id, { summary: "x" });
  await settle();
  assert.deepEqual([x.get(task.id).tries[0].tokens, x.get(task.id).landed?.state], [5_000, "committed"]);
});

test("saved, read back, and counted: T-numbers are never given twice, and a bad file is skipped", async (t) => {
  const x = world(t as unknown as Ctx);
  const one = x.make();
  x.op(one.id, { op: "line", change: { op: "add", text: "It opens" } });
  const two = x.make();
  x.store.remove("w", two.id);
  assert.equal(x.make().n, 3);
  const dir = path.join((x.store as unknown as { root: string }).root, "workdesk-w");
  fs.writeFileSync(path.join(dir, "broken.json"), "{");
  fs.writeFileSync(path.join(dir, "liar.json"), fs.readFileSync(path.join(dir, `${one.id}.json`)));
  const error = console.error;
  console.error = () => {};
  t.after(() => (console.error = error));
  const again = new TaskStore((x.store as unknown as { root: string }).root);
  assert.deepEqual(again.list("w").map((y) => y.n).sort(), [1, 3]);
  assert.deepEqual(again.get("w", one.id)?.doneWhen.map((l) => l.text), ["It opens"]);
  assert.equal(again.create("w", { title: "x" }, "user").n, 4);
  for (const bad of ["..", "../w", "a/b", ""]) assert.throws(() => again.list(bad), /workdesk/);
  assert.throws(() => again.change("w", "../x", "user", (y) => y), /isn't there/);
  const key = "k1";
  again.change("w", one.id, "user", (y, c) => applyTaskOp(y, c, { op: "line", change: { op: "add", text: "Twice" } }), key);
  const fresh = new TaskStore((x.store as unknown as { root: string }).root);
  fresh.change("w", one.id, "user", (y, c) => applyTaskOp(y, c, { op: "line", change: { op: "add", text: "Twice" } }), key);
  assert.equal(fresh.get("w", one.id)!.doneWhen.length, 2);
});

test("only a change the board makes gets in", () => {
  for (const bad of [null, {}, { op: "text", field: "history", value: "x" }, { op: "set", settings: { priority: "max" } }, { op: "set", settings: { folder: "../x" } }, { op: "wait", wait: "done" }, { op: "part-state", id: "a b", state: "done" }, { op: "ref", add: { kind: "exec", label: "x", target: "y" } }, { op: "line", change: { op: "wipe" } }, { op: "text", field: "body", value: "x".repeat(60_000) }]) assert.throws(() => parseTaskOp(bad), undefined, JSON.stringify(bad)?.slice(0, 60));
  for (const bad of [null, {}, { title: " " }, { title: "x", parts: "a" }, { title: "x", startFrom: [{ kind: "chat" }] }]) assert.throws(() => parseNewTask(bad));
});

test("an agent that isn't the manager asks for another; only Go ahead does it, once", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  await x.give(task.id);
  await x.turn("a", { turn_state: "in_turn" });
  const ask = (over: object = {}) => x.runner.agentRequest("a", task.id, { open: "codex", message: "hi", ...over });
  await ask({ why: "to say hi" });
  const r = x.get(task.id).requests[0];
  assert.deepEqual([columnOf(x.get(task.id)), r.kind, r.text, r.does], ["needs", "approve", "Open Codex and ask it: “hi”", { open: "codex", name: "Codex", message: "hi", answer: true }]);
  assert.equal(x.reach.length, 0, "nothing until you say so");
  const parallel = await ask({ message: "Independent review" }) as { asked: string };
  assert.equal(x.get(task.id).requests.length, 2);
  await x.runner.agentWithdraw("a", task.id, parallel.asked);
  // Two presses at once open one.
  let release = () => {};
  x.w.hold = new Promise<void>((go) => (release = go));
  const first = x.runner.answer("w", task.id, r.id, "Go ahead", "user");
  await settle();
  await assert.rejects(x.runner.answer("w", task.id, r.id, "Go ahead", "user"), /doing it/);
  release();
  await first;
  assert.deepEqual(x.reach, [{ from: "a", what: r.does }]);
  assert.match(x.sent.at(-1)!.text, /The user says: Go ahead\. Codex is open as terminal c1/);
  assert.equal(x.get(task.id).requests.length, 0);
});

test("Don't, words that aren't the choice, and a refusal open nothing", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  await x.give(task.id);
  await x.turn("a", { turn_state: "in_turn" });
  const ask = async () => ((await x.runner.agentRequest("a", task.id, { open: "codex", message: "hi" })) as { asked: string }).asked;
  await x.runner.answer("w", task.id, await ask(), "Don't", "user");
  await x.runner.answer("w", task.id, await ask(), "Going ahead would be wrong", "user");
  assert.equal(x.reach.length, 0);
  // Refused (the limit, say): it's still asked, and you can answer again.
  const id = await ask();
  x.w.refuse = "Not opened: 8 are open";
  await assert.rejects(x.runner.answer("w", task.id, id, "Go ahead", "user"), /8 are open/);
  assert.equal(x.get(task.id).requests[0].id, id);
  assert.equal(x.get(task.id).requests[0].answer, undefined);
  x.w.refuse = null;
  // Its answer couldn't be typed in: sending that again doesn't open another.
  x.w.result = "failed";
  await x.runner.answer("w", task.id, id, "Go ahead", "user");
  assert.ok(x.get(task.id).requests[0].answer?.failed);
  x.w.result = "delivered";
  await x.runner.answer("w", task.id, id, "Go ahead", "user");
  assert.equal(x.reach.length, 1);
});

test("what can be asked for: an agent, on this workdesk, not wired yet, by one on the task", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  const ask = (by: string, over: object) => x.runner.agentRequest(by, task.id, { message: "hi", ...over });
  await assert.rejects(ask("a", { open: "codex" }), /take_part first/);
  await x.give(task.id);
  await assert.rejects(ask("a", { open: "shell" }), /answer: false/);
  await assert.rejects(ask("a", { open: "gemini" }), /Choose claude/);
  await assert.rejects(ask("a", {}), /one of them/);
  await assert.rejects(ask("a", { open: "codex", to: "b" }), /one of them/);
  await assert.rejects(ask("a", { open: "codex", message: " " }), /Say what/);
  await assert.rejects(ask("a", { open: "codex", message: "x".repeat(2001) }), /too long/);
  await assert.rejects(ask("a", { to: "sh" }), /isn't an agent/);
  await assert.rejects(ask("a", { to: "far" }), /no such terminal/);
  await assert.rejects(ask("a", { to: "a" }), /That's you/);
  x.w.missing = "Codex isn't on this Mac";
  await assert.rejects(ask("a", { open: "codex" }), /isn't on this Mac/);
  x.w.missing = null;
  x.w.wired = true;
  await assert.rejects(ask("a", { to: "b" }), /wired to B already/);
  x.w.wired = false;
  await ask("a", { to: "b", answer: false });
  assert.match(x.get(task.id).requests[0].text, /^Reach B and tell it: “hi”$/);
  // The asker has gone by the time you answer.
  x.terminals.set("a", { ...x.terminals.get("a")!, running: false });
  await assert.rejects(x.runner.answer("w", task.id, x.get(task.id).requests[0].id, "Go ahead", "user"), /isn't on it any more/);
  assert.equal(x.reach.length, 0);
  const mgr = x.make();
  await x.give(mgr.id, "m");
  await assert.rejects(x.runner.agentRequest("m", mgr.id, { open: "codex", message: "hi" }), /You're the workdesk manager/);
});

test("a turn that ends to wait for another agent's answer isn't asked whether it finished", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  await x.give(task.id);
  x.w.awaits = true;
  await x.turn("a");
  assert.deepEqual([state(x.get(task.id)), x.sent.length], ["quiet", 1]);
  // The answer woke it, and now it just stopped.
  x.w.awaits = false;
  await x.turn("a");
  assert.equal(state(x.get(task.id)), "nudged");
});

test("another agent's question doesn't wake a task that's over, nor does typing once you've left it", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  await x.give(task.id);
  await x.turn("a");
  await x.turn("a");
  assert.equal(x.get(task.id).requests[0]?.kind, "stuck");
  x.runner.spokenTo("a");
  await x.turn("a");
  assert.deepEqual([state(x.get(task.id)), x.sent.length], ["ended", 2], "a question over a wire");
  x.op(task.id, { op: "dismiss", request: x.get(task.id).requests[0].id });
  await x.turn("a");
  assert.deepEqual([columnOf(x.get(task.id)), x.sent.length], ["next", 2], "left for later, and you typed something else");
  // What you say on the task itself does.
  await x.runner.say("w", task.id, "go on", "user", "You", x.get(task.id).tries[0].id);
  x.snap("a", { turn_state: "in_turn" });
  assert.equal(state(x.get(task.id)), "working");
});

test("a chat's permission holds its task up until the last one is answered", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  await x.give(task.id);
  x.snap("a", { turn_state: "in_turn" });
  x.runner.chatAsks("a", "r1", "Wants to use Bash");
  x.runner.chatAsks("a", "r2", "Which one first?");
  assert.deepEqual([columnOf(x.get(task.id)), x.get(task.id).requests.map((r) => r.kind)], ["needs", ["allow"]]);
  x.runner.chatSettled("a", "r1");
  assert.equal(columnOf(x.get(task.id)), "needs");
  x.runner.chatSettled("a", "r2");
  assert.deepEqual([columnOf(x.get(task.id)), state(x.get(task.id))], ["working", "working"]);
  x.runner.chatSettled("b", "r9");
});

test("an agent in chat mode has no terminal process, and that isn't its ending", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  x.chats.add("a");
  await x.give(task.id);
  x.snap("a", { derived_status: "exited", turn_state: "in_turn" });
  await settle();
  assert.deepEqual([state(x.get(task.id)), x.get(task.id).requests.length], ["working", 0]);
  x.snap("a", { derived_status: "exited", turn_state: "turn_complete" });
  x.tick(4_000);
  await settle();
  assert.equal(state(x.get(task.id)), "nudged", "its turns are seen");
  // It moves to its terminal: not an ending. It quits: one.
  x.chats.delete("a");
  x.runner.chatExited("a");
  x.tick(6_000);
  await settle();
  assert.equal(state(x.get(task.id)), "nudged");
  x.terminals.set("a", { ...x.terminals.get("a")!, running: false });
  x.runner.chatExited("a");
  x.tick(6_000);
  await settle();
  assert.equal(state(x.get(task.id)), "failed");
});

test("the task a terminal is working on is what a drawing request it makes stays with", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make({});
  assert.equal(x.runner.workingOn("a"), null, "nothing handed to it yet");
  await x.give(task.id);
  x.snap("a", { turn_state: "in_turn" });
  const on = x.runner.workingOn("a");
  assert.equal(on?.id, task.id);
  assert.equal(on?.try, x.get(task.id).tries.at(-1)?.id);
  assert.equal(x.runner.workingOn("b"), null, "another terminal isn't on it");
  await x.runner.close("w", task.id, "done", "user");
  assert.equal(x.runner.workingOn("a"), null, "once it's closed, nothing");
});

test("a task with a folder goes to a worker in that folder; the try records where it really is, and the report reads there", async (t) => {
  const x = world(t as unknown as Ctx);
  x.terminals.set("q", { ...x.terminals.get("a")!, id: "q", name: "Q", worktree: "/q" });
  x.terminals.set("deep", { ...x.terminals.get("a")!, id: "deep", name: "Deep", worktree: "/q/" });
  const task = x.make({ folder: "/q" });
  // The manager's worker in another folder is refused, saying why and what to do.
  await assert.rejects(x.runner.agentHandOver("m", task.id, { terminal: "a" }), (err: Error & { code?: string; status?: number }) => {
    assert.equal(err.code, "wrong_folder");
    assert.match(err.message, /T-1's folder is \/q, but A is in \/p[\s\S]*spawn_terminal \(folder: "\/q"\)[\s\S]*elsewhere: true/);
    return true;
  });
  assert.equal(x.get(task.id).tries.length, 0, "nothing recorded");
  // One that sits there gets it, and its try says so.
  await x.runner.agentHandOver("m", task.id, { terminal: "q" });
  assert.equal(x.get(task.id).tries[0].worktree, "/q");
  x.snap("q", { turn_state: "in_turn" });
  await x.runner.agentFinish("q", task.id, { summary: "Did it" });
  assert.deepEqual(x.observedIn, ["/q"], "changed files are read where it worked");
  // A trailing slash is the same folder.
  const again = x.make({ folder: "/q" });
  await x.runner.agentHandOver("m", again.id, { terminal: "deep" });
  assert.equal(x.get(again.id).tries[0].worktree, "/q/");
});

test("handed elsewhere on purpose: allowed, recorded as where the worker is, and said on the task", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make({ folder: "/q" });
  await x.runner.agentHandOver("m", task.id, { terminal: "a", elsewhere: true });
  const got = x.get(task.id);
  assert.equal(got.tries[0].worktree, "/p", "the folder it really runs in, not the task's");
  assert.ok(got.history.some((h) => /A works in \/p, not the task's folder \/q/.test(h.text)));
  // The person picking the agent themselves isn't refused either.
  const mine = x.make({ folder: "/q" });
  await x.give(mine.id, "b");
  assert.equal(x.get(mine.id).tries[0].worktree, "/p");
  assert.ok(x.get(mine.id).history.some((h) => /B works in \/p/.test(h.text)));
  // A task in a folder inside the worker's is in the right place; one with no folder fits anywhere.
  const inside = x.make({ folder: "/p/packages/app" });
  await x.runner.agentHandOver("m", inside.id, { terminal: "a" });
  const loose = x.make();
  await x.runner.agentHandOver("m", loose.id, { terminal: "b" });
  assert.equal(x.get(loose.id).history.some((h) => /not the task's folder/.test(h.text)), false);
});

test("taking a task from another folder says where changes will be read from", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make({ folder: "/q" });
  const took = (await x.runner.agentTake("a", task.id, undefined)) as { folder?: string };
  assert.match(took.folder ?? "", /This task's folder is \/q, but you're in \/p/);
  assert.equal(x.get(task.id).tries[0].worktree, "/p");
  const fits = x.make({ folder: "/p" });
  x.terminals.set("c", { ...x.terminals.get("a")!, id: "c", name: "C" });
  assert.equal(((await x.runner.agentTake("c", fits.id, undefined)) as { folder?: string }).folder, undefined);
});

test("the manager applies a suggested brief the user approved in chat, keeping their words; agents on it hear", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make({ body: "Old words" });
  await x.give(task.id, "a");
  x.snap("a", { turn_state: "in_turn" });
  await assert.rejects(x.runner.agentApplySuggestion("m", task.id, { user_said: "go ahead" }), /no suggested brief waiting/);
  await x.runner.agentSuggest("a", task.id, { title: "Fix the PDF export", body: "Better words", done_when: ["It opens in Preview"], leave_alone: "The print path" });
  await assert.rejects(x.runner.agentApplySuggestion("a", task.id, { user_said: "go ahead" }), (err: Error & { status?: number }) => err.status === 403 && /suggest_task_text/.test(err.message));
  await assert.rejects(x.runner.agentApplySuggestion("m", task.id, { user_said: "   " }), /Quote the user's words/);
  await assert.rejects(x.runner.agentApplySuggestion("m", task.id, {}), /Quote the user's words/);
  assert.equal(x.get(task.id).body, "Old words", "nothing applied without the words");
  const sentBefore = x.sent.length;
  await x.runner.agentApplySuggestion("m", task.id, { user_said: "yes,  do it" });
  const got = x.get(task.id);
  assert.deepEqual([got.title, got.body, got.leaveAlone, got.doneWhen.map((l) => l.text), got.suggestion], ["Fix the PDF export", "Better words", "The print path", ["It opens in Preview"], null]);
  const d = got.decisions.at(-1)!;
  assert.equal(d.answer, "“yes, do it”");
  assert.match(d.text, /Apply the brief A suggested\? \(approved in chat; M applied it\)/);
  assert.ok(d.at);
  const line = got.history.at(-1)!;
  assert.equal(line.by, "terminal:m");
  assert.match(line.text, /applied the suggested brief: the user said in chat “yes, do it”/);
  // The worker hears what changed, as with the user's own edits; the manager isn't told its own change.
  x.tick(6_000);
  await settle();
  const told = x.sent.slice(sentBefore);
  assert.equal(told.length, 1);
  assert.equal(told[0].to, "a");
  assert.match(told[0].text, /On the user's word, the manager changed task T-1[\s\S]*Description now: Better words[\s\S]*It opens in Preview/);
  await assert.rejects(x.runner.agentApplySuggestion("m", task.id, { user_said: "go ahead" }), /no suggested brief waiting/, "only once");
});

test("T-20 replayed: interrupted by a restart, a worker's own report brings it back; its part done ends its try; closing after is done, not stuck", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  await x.runner.agentReport("m", task.id, { add_parts: ["Review", "Release"] });
  const [review, release] = x.get(task.id).parts;
  await x.runner.agentHandOver("m", task.id, { terminal: "a", part: review.id });
  await x.runner.agentHandOver("m", task.id, { terminal: "b", part: release.id });
  x.snap("a", { turn_state: "in_turn" });
  x.runner.agentsRestarted();
  const tryOf = () => x.get(task.id).tries.find((y) => y.terminal === "a")!;
  assert.equal(tryOf().state, "interrupted");
  // No turn is seen starting (a second process held its terminal), but the agent reports on its part.
  await x.runner.agentReport("a", task.id, { part: review.id, state: "doing" });
  assert.deepEqual([tryOf().state, x.get(task.id).requests.filter((r) => r.try === tryOf().id).length], ["working", 0]);
  await x.runner.agentReport("a", task.id, { part: "review", state: "done" });
  assert.deepEqual([tryOf().state, x.get(task.id).parts[0].state, x.get(task.id).requests.filter((r) => r.try === tryOf().id).length], ["reported", "done", 0]);
  // Its terminal closes later.
  x.terminals.delete("a");
  x.snap("a", { derived_status: "exited" });
  await settle();
  assert.deepEqual([tryOf().state, x.get(task.id).requests.map((r) => r.byName)], ["reported", ["B"]], "only B, interrupted by the restart, waits on you");
  assert.ok(!x.get(task.id).history.some((h) => /Its terminal closed/.test(h.text)));
  // It isn't refused for having finished: what it says still goes on the task.
  await x.runner.agentReport("b", task.id, { say: "on it" });
});

test("after a restart a busy agent shows working again: a turn already under way is seen by the sweep, unless it's about something else", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  await x.give(task.id);
  x.snap("a", { turn_state: "tool_running" });
  x.runner.agentsStopping();
  x.runner.agentsRestarted();
  assert.equal(state(x.get(task.id)), "interrupted");
  // The turn it's in doesn't change, so no snapshot comes.
  x.snaps.set("a", { turn_state: "tool_running" });
  await x.runner.sweep();
  assert.deepEqual([state(x.get(task.id)), x.get(task.id).requests.length], ["working", 0]);

  const other = x.make();
  await x.give(other.id, "b");
  x.snap("b", { turn_state: "in_turn" });
  x.runner.agentsRestarted();
  x.runner.spokenTo("b");
  x.snap("b", { turn_state: "in_turn" });
  await x.runner.sweep();
  assert.equal(state(x.get(other.id)), "interrupted", "another agent's question isn't its task");
  x.snap("b", { turn_state: "turn_complete" });
  x.snap("b", { turn_state: "in_turn" });
  assert.equal(state(x.get(other.id)), "working", "you typed go on");
});

test("an agent's own task call picks up an interrupted try: asking, or taking the same part again", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make({ parts: ["Front"] });
  const front = x.get(task.id).parts[0];
  await x.give(task.id, "a", { part: front.id });
  x.runner.agentsRestarted();
  await x.runner.agentAsk("a", task.id, { question: "Which?" }, "decide");
  assert.deepEqual([state(x.get(task.id)), x.get(task.id).requests.map((r) => r.kind)], ["working", ["decide"]]);
  const two = x.make({ parts: ["Back"] });
  await x.give(two.id, "b", { part: x.get(two.id).parts[0].id });
  x.runner.agentsRestarted();
  await x.runner.agentTake("b", two.id, "Back");
  assert.deepEqual([x.get(two.id).tries.length, state(x.get(two.id))], [1, "working"], "the same try, not a second one");
});
test("closed-window task lookup uses saved names and folders but main's live PTY ownership", () => {
  const snapshot = { workspace: { activeCanvasId: "desk", canvases: [{ id: "desk", workspaceManagerTerminalId: "mgr", scene: { projects: [{ worktrees: [{ path: "/repo", terminals: [
    { id: "mgr", type: "codex", title: "codex", agentName: "Manager", ptyId: 999 },
    { id: "worker", type: "claude", title: "claude", agentName: "Reviewer", customTitle: "My reviewer", ptyId: 888 },
    { id: "opened", type: "claude", title: "claude", origin: "agent", parentTerminalId: "mgr" },
  ] }] }] } }] } };
  assert.deepEqual(taskTerminalFromSnapshot(snapshot, "worker", 7), { id: "worker", type: "claude", name: "My reviewer", workdesk: "desk", worktree: "/repo", ptyId: 7, manager: false, here: true, openedBy: null, origin: "user", autoApprove: false, delegationRootId: undefined, delegationDepth: undefined });
  assert.equal(taskTerminalFromSnapshot(snapshot, "opened", null)?.openedBy, "mgr", "who opened it, for who's told when its task comes back");
  const manager = taskTerminalFromSnapshot(snapshot, "mgr", null)!;
  assert.equal(manager.manager, true);
  assert.equal(manager.ptyId, null, "persisted PTY ids never become live ownership");
  assert.equal(taskTerminalFromSnapshot(snapshot, "gone", 7), null);
  assert.equal(taskTerminalFromSnapshot(null, "worker", 7), null);
});


test("finish lessons use authenticated saved task context; curation failure preserves the report", async t => {
  const x = world(t as unknown as Ctx); const task = x.make(); await x.give(task.id);
  await assert.rejects(() => x.runner.agentFinish("b", task.id, { summary: "impostor", lessons: [] }));
  assert.equal(x.w.curated.length, 0);
  const result = await x.runner.agentFinish("a", task.id, { summary: "Finished", checked: "Fixture checks", lessons: [{ name: "fixture" }] }) as { curation: { state: string } };
  assert.equal(result.curation.state, "review");
  assert.deepEqual(x.w.curated[0], { task: task.id, tryId: x.get(task.id).report!.try, terminal: "a", lessons: [{ name: "fixture" }] });
  const next = x.make(); await x.give(next.id); x.w.curateError = true;
  const failed = await x.runner.agentFinish("a", next.id, { summary: "Still finished", checked: "Fixture checks", lessons: [] }) as { curation: { state: string } };
  assert.equal(failed.curation.state, "failed"); assert.equal(x.get(next.id).report?.summary, "Still finished");
});

test("lessons on an intermediate task part wait for a task report", async t => {
  const x = world(t as unknown as Ctx);
  const task = x.make({ parts: ["first", "second"] });
  await x.give(task.id, "a", { part: task.parts[0].id });
  const result = await x.runner.agentFinish("a", task.id, { summary: "Finished the first part", lessons: [{ name: "fixture" }] }) as { curation: { state: string } };
  assert.equal(result.curation.state, "deferred");
  assert.equal(x.get(task.id).parts[0].state, "done");
  assert.equal(x.w.curated.length, 0);
});

test("a whole-task owner delegates only named unheld parts to its own workers", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make({ parts: ["API", "UI"] });
  await x.give(task.id);
  x.terminals.set("b", { ...x.terminals.get("b")!, openedBy: "a" });
  await x.runner.agentHandOver("a", task.id, { terminal: "b", part: "API" });
  const current = x.get(task.id);
  const api = current.parts.find((p) => p.text === "API")!;
  assert.equal(api.terminal, "b");
  assert.ok(current.tries.some((attempt) => attempt.terminal === "a" && attempt.part === null && attempt.state !== "stopped"));
  await assert.rejects(x.runner.agentHandOver("a", task.id, { terminal: "b" }), (e: any) => e.status === 403);
  await assert.rejects(x.runner.agentHandOver("a", task.id, { terminal: "m", part: "UI" }), (e: any) => e.status === 403);
  await assert.rejects(x.runner.agentHandOver("a", task.id, { terminal: "b", part: "UI", elsewhere: true }), (e: any) => e.status === 403);
  await assert.rejects(x.runner.agentHandOver("b", task.id, { terminal: "a", part: "UI" }), (e: any) => e.status === 403);
  x.terminals.set("c", { ...x.terminals.get("b")!, id: "c", openedBy: "a" });
  await assert.rejects(x.runner.agentHandOver("a", task.id, { terminal: "c", part: "API" }), (e: any) => e.status === 403);
});

test("parallel worker requests settle independently out of order and permit approved shells", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  await x.give(task.id);
  await x.turn("a", { turn_state: "in_turn" });
  const first = await x.runner.agentRequest("a", task.id, { open: "codex", message: "Review API" }) as { asked: string };
  const second = await x.runner.agentRequest("a", task.id, { open: "claude", message: "Review UI" }) as { asked: string };
  const shell = await x.runner.agentRequest("a", task.id, { open: "shell", message: "Inspect build output", answer: false }) as { asked: string };
  assert.equal(x.get(task.id).requests.length, 3);
  await x.runner.answer("w", task.id, second.asked, "Go ahead", "user");
  assert.equal(x.get(task.id).requests.length, 2);
  assert.equal(x.reach.length, 1);
  assert.deepEqual(x.reach[0].what, { open: "claude", name: "Claude Code", message: "Review UI", answer: true });
  await x.runner.answer("w", task.id, shell.asked, "Go ahead", "user");
  assert.equal(x.reach.length, 2);
  await x.runner.answer("w", task.id, first.asked, "Don't", "user");
  assert.equal(x.get(task.id).requests.length, 0);
});
