import test from "node:test";
import assert from "node:assert/strict";
import { makeTask, parseNewTask } from "../shared/task-ops.ts";
import type { Task, Try, TaskRequest } from "../shared/task.ts";
import { ROWS_SHOWN, belongsTo, buildTray, since, trayRow, type TrayInput } from "../src/toolbar/chat/taskTrayModel.ts";

const AT = "2026-12-01T06:00:00.000Z";
const NOW = Date.parse("2026-12-01T06:10:00.000Z");
let n = 0;
const ctx = () => ({ at: AT, by: "user", newId: () => `i${n++}` });

const make = (n: number, over: Partial<Task> = {}): Task => ({
  ...makeTask(parseNewTask({ title: `Task ${n}` }), { id: `t${n}`, n, workdesk: "w" }, ctx()),
  ...over,
});
const run = (id: string, terminal: string, part: string | null, state: Try["state"], extra: Partial<Try> = {}): Try => ({ id, n: 1, part, terminal, name: `old ${terminal}`, state, at: AT, ...extra });
const ask = (id: string, kind: TaskRequest["kind"], tryId: string | undefined, extra: Partial<TaskRequest> = {}): TaskRequest => ({ id, kind, try: tryId, by: "agent", byName: "Reviewer", at: AT, text: `${kind} text`, ...extra });

const input = (tasks: Task[], extra: Partial<TrayInput> = {}): TrayInput => ({
  tasks,
  chat: "mgr",
  workers: new Set(["w1", "w2"]),
  names: new Map([
    ["mgr", "Manager"],
    ["w1", "Reviewer"],
    ["w2", "Release fixer"],
  ]),
  types: new Map([
    ["mgr", "codex"],
    ["w1", "claude"],
    ["w2", "codex"],
  ]),
  busy: () => true,
  ...extra,
});

/** T-20 as it was: the manager holds the whole task and also a part, two workers on parts. */
const t20 = () =>
  make(20, {
    parts: [
      { id: "p1", text: "Independent review", state: "done" },
      { id: "p2", text: "Resolve findings and release", state: "doing" },
    ],
    tries: [run("whole", "mgr", null, "working"), run("r1", "w1", "p1", "closed"), run("r2", "w2", "p2", "working")],
  });

test("a chat's tray holds the tasks it or its workers are on, or that it made", () => {
  const i = input([]);
  assert.ok(belongsTo(t20(), i));
  assert.ok(belongsTo(make(1, { tries: [run("x", "w1", null, "working")] }), i));
  assert.ok(belongsTo(make(2, { madeFrom: { kind: "manager", label: "Manager", target: "mgr" } }), i));
  assert.ok(!belongsTo(make(3, { tries: [run("x", "someone", null, "working")] }), i));
  assert.ok(!belongsTo(make(4, { tries: [run("x", "mgr", null, "working")], closed: { as: "done", at: AT, how: "ok" } as Task["closed"] }), i));
});

test("a task one chat made and another took is only in the other's tray", () => {
  const made = { kind: "manager", label: "Manager", target: "mgr" } as Task["madeFrom"];
  const taken = make(5, { madeFrom: made, tries: [run("x", "other", null, "working", { by: "terminal:other" })] });
  assert.ok(!belongsTo(taken, input([])), "its maker has nothing on it");
  assert.ok(belongsTo(taken, input([], { chat: "other", workers: new Set() })));
  const handedOut = make(6, { madeFrom: made, tries: [run("x", "their-worker", null, "working", { by: "terminal:other" })] });
  assert.ok(!belongsTo(handedOut, input([])));
  assert.ok(belongsTo(handedOut, input([], { chat: "other", workers: new Set() })));
  const shared = make(7, { madeFrom: made, tries: [run("x", "other", null, "working"), run("y", "w1", null, "working")] });
  assert.ok(belongsTo(shared, input([])), "its own worker is on it too");
  assert.ok(belongsTo(shared, input([], { chat: "other", workers: new Set() })));
});

test("each part shows the agent on it once, and the manager's own hold isn't a worker", () => {
  const row = trayRow(t20(), input([]));
  assert.deepEqual(
    row.parts.map((p) => [p.text, p.agent?.name, p.agent?.tone]),
    [
      ["Independent review", "Reviewer", "done"],
      ["Resolve findings and release", "Release fixer", "working"],
    ],
  );
  assert.equal(row.agents.length, 0, "the manager's whole-task try is not listed");
  assert.equal(row.coordinating, true);
  assert.equal(row.working, 1);
  assert.deepEqual([row.partsDone, row.partsTotal, row.tone], [1, 2, "working"]);
});

test("a worker that reported and then closed shows done, not stopped", () => {
  const task = make(5, { parts: [{ id: "p", text: "Review", state: "done" }], tries: [run("r", "w1", "p", "closed")] });
  assert.equal(trayRow(task, input([])).parts[0].agent?.tone, "done");
  const reported = make(6, { parts: [{ id: "p", text: "Review", state: "doing" }], tries: [run("r", "w1", "p", "reported")] });
  assert.equal(trayRow(reported, input([])).parts[0].agent?.tone, "done");
  const quit = make(7, { parts: [{ id: "p", text: "Review", state: "doing" }], tries: [run("r", "w1", "p", "ended")] });
  assert.equal(trayRow(quit, input([])).parts[0].agent?.tone, "stopped");
});

test("the ring revolves only while the agent is working and busy", () => {
  const task = t20();
  assert.equal(trayRow(task, input([])).parts[1].agent?.spinning, true);
  assert.equal(trayRow(task, input([], { busy: () => false })).parts[1].agent?.spinning, false);
  // Unknown: trust the task.
  assert.equal(trayRow(task, input([], { busy: () => undefined })).parts[1].agent?.spinning, true);
  const paused = make(8, { parts: [{ id: "p", text: "x", state: "doing" }], tries: [run("r", "w1", "p", "paused")] });
  const a = trayRow(paused, input([])).parts[0].agent!;
  assert.deepEqual([a.tone, a.spinning], ["waiting", false]);
});

test("names come from the shared names, logos from the terminal's type", () => {
  const a = trayRow(t20(), input([])).parts[1].agent!;
  assert.deepEqual([a.name, a.type, a.here], ["Release fixer", "codex", true]);
  const gone = trayRow(make(9, { parts: [{ id: "p", text: "x", state: "doing" }], tries: [run("r", "zz", "p", "working")] }), input([])).parts[0].agent!;
  assert.deepEqual([gone.name, gone.type, gone.here], ["old zz", "", false]);
});

test("what needs you sits under its part, and turns the row amber", () => {
  const task = { ...t20(), requests: [ask("q1", "stuck", "r2"), ask("q2", "approve", undefined)] };
  const row = trayRow(task, input([]));
  assert.equal(row.tone, "needs");
  assert.equal(row.first?.id, "q2", "an approval holds someone up before a stuck agent");
  assert.deepEqual(row.parts[1].asks.map((r) => r.id), ["q1"]);
  assert.deepEqual(row.asks.map((r) => r.id), ["q2"]);
  // An answered one is on its way; one that didn't arrive still needs you.
  const answered = { ...t20(), requests: [ask("a", "decide", "r2", { answer: { text: "yes", at: AT } }), ask("b", "decide", "r2", { answer: { text: "no", at: AT, failed: "gone" } })] };
  assert.deepEqual(trayRow(answered, input([])).parts[1].asks.map((r) => r.id), ["b"]);
});

test("a finish to check reads as done, check it", () => {
  const task = make(10, { parts: [{ id: "p", text: "x", state: "done" }], tries: [run("r", "w1", "p", "reported")], requests: [ask("c", "check", "r")] });
  assert.equal(trayRow(task, input([])).tone, "check");
});

test("a task only waiting its turn says who for", () => {
  const task = make(11, { tries: [run("q", "w2", null, "queued")] });
  const row = trayRow(task, input([]));
  assert.deepEqual([row.tone, row.queuedFor, row.agents.length], ["queued", "Release fixer", 1]);
});

test("a part queued behind the same agent says which part it runs after (T-35)", () => {
  const task = make(34, {
    parts: [
      { id: "a", text: "MemPalace candidate", state: "doing" },
      { id: "b", text: "In-process control", state: "todo" },
    ],
    tries: [run("r1", "w1", "a", "working"), run("r2", "w1", "b", "queued")],
  });
  const row = trayRow(task, input([task]));
  assert.deepEqual(row.parts.map((p) => [p.agent?.tone, p.agent?.after]), [["working", null], ["queued", "MemPalace candidate"]]);
  // Busy on another task: it names that task.
  const elsewhere = make(40, { tries: [run("x", "w2", null, "working")] });
  const waits = make(41, { tries: [run("q", "w2", null, "queued")] });
  assert.equal(trayRow(waits, input([elsewhere, waits])).agents[0].after, "T-40");
  // Nothing ahead that Feynest knows of: no claim.
  assert.equal(trayRow(waits, input([waits])).agents[0].after, null);
});

test("rows: needs you first, then checks, then working, then queued; quiet tasks stay on the board", () => {
  const needs = { ...make(30, { tries: [run("a", "w1", null, "working")] }), requests: [ask("x", "decide", "a")] };
  const check = { ...make(31, { tries: [run("b", "w1", null, "reported")] }), requests: [ask("y", "check", "b")] };
  const working = make(12, { tries: [run("c", "w2", null, "working")] });
  const queued = make(5, { tries: [run("d", "w2", null, "queued")] });
  const idle = make(2, { tries: [run("e", "mgr", null, "ended")] });
  const view = buildTray(input([working, idle, queued, check, needs]));
  assert.deepEqual(view.rows.map((r) => r.task.n), [30, 31, 12, 5]);
  assert.deepEqual([...view.shown].sort(), ["w1", "w2"]);
  assert.equal(ROWS_SHOWN, 3);
});

test("how long it's been on it", () => {
  assert.equal(since("2026-12-01T06:09:30.000Z", NOW), null);
  assert.equal(since("2026-12-01T06:06:00.000Z", NOW), "4m");
  assert.equal(since("2026-12-01T03:55:00.000Z", NOW), "2h 15m");
});

test("own CLI permission stays waiting but only the composer's approval is shown", () => {
  const task = make(27, {
    parts: [{ id: "p", text: "Part", state: "doing" }],
    tries: [run("own", "mgr", "p", "working"), run("other", "w1", null, "working")],
    requests: [ask("mine", "allow", "own"), ask("worker", "allow", "other"), ask("decision", "decide", "own")],
  });
  const row = trayRow(task, input([]));
  assert.equal(row.tone, "needs");
  assert.deepEqual(row.parts[0].asks.map(r => r.id), ["decision"], "task decisions remain answerable");
  assert.deepEqual(row.asks.map(r => r.id), ["worker"], "another worker's approval remains answerable");
  const whole = make(28, { tries: [run("own", "mgr", null, "working")], requests: [ask("mine", "allow", "own")] });
  assert.equal(trayRow(whole, input([])).tone, "needs");
  assert.deepEqual(trayRow(whole, input([])).asks, []);
});

test("a task the chat handed to an agent you opened yourself is in its tray, its agent spinning while busy (T-81)", () => {
  // T-78: the manager handed it to Claude 12, which the user opened; not one of the manager's workers.
  const handed = make(78, { tries: [run("c12", "claude12", null, "working", { by: "terminal:mgr" })] });
  const i = input([handed], { names: new Map([["claude12", "Claude 12"]]), types: new Map([["claude12", "claude"]]) });
  assert.ok(belongsTo(handed, i));
  const view = buildTray(i);
  assert.deepEqual(view.rows.map((r) => r.task.n), [78]);
  const agent = view.rows[0].agents[0];
  assert.deepEqual([agent.name, agent.tone, agent.spinning], ["Claude 12", "working", true]);
  assert.ok(view.shown.has("claude12"));
  // Someone else's hand-out isn't this chat's.
  assert.ok(!belongsTo(make(79, { tries: [run("x", "claude12", null, "working", { by: "user" })] }), i));
});

test("an agent that reported on the whole task and is at work again shows working; not when it's on another task now (T-81)", () => {
  const reported = make(78, {
    tries: [run("c12", "claude12", null, "reported", { by: "terminal:mgr" })],
    requests: [ask("chk", "check", "c12")],
  });
  const busy = trayRow(reported, input([reported])).agents[0];
  assert.deepEqual([busy.tone, busy.spinning], ["working", true]);
  assert.equal(trayRow(reported, input([reported], { busy: () => false })).agents[0].tone, "done");
  assert.equal(trayRow(reported, input([reported], { busy: () => undefined })).agents[0].tone, "done", "unknown isn't at work");
  const other = make(80, { tries: [run("o", "claude12", null, "working")] });
  assert.equal(trayRow(reported, input([reported, other])).agents[0].tone, "done");
});
