import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TaskStore } from "../electron/task-store.ts";
import { TaskRunner, type TaskTerminal } from "../electron/task-runner.ts";
import { COALESCE_MS, GIVE_UP_MS, ManagerNotices, RETRY_MS } from "../electron/manager-notices.ts";
import { parseNewTask } from "../shared/task-ops.ts";
import * as T from "../shared/task.ts";

// T-41: whoever handed a task out hears when it comes back, once.

type Ctx = { after: (fn: () => void) => void; mock: { timers: { enable: (o: object) => void } } };

function world(t: Ctx, opts: { root?: string } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const root = opts.root ?? fs.mkdtempSync(path.join(os.tmpdir(), "notices-"));
  if (!opts.root) t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new TaskStore(path.join(root, "tasks"));
  const terminals = new Map<string, TaskTerminal>();
  for (const id of ["a", "b", "m", "m2"]) terminals.set(id, { id, name: id === "m" ? "Manager" : id === "m2" ? "Manager 2" : `Worker ${id.toUpperCase()}`, type: "claude", workdesk: "w", worktree: "/p", running: true, agent: true, manager: id === "m", here: true });
  const told: Array<{ to: string; text: string }> = [];
  const w = { now: 1_000_000, manager: "m" as string | null, result: "delivered" as "delivered" | "queued" | "failed" };
  const runner = new TaskRunner({
    store,
    terminal: async (id) => terminals.get(id) ?? null,
    send: async () => ({ status: "delivered" }),
    unsend: () => {},
    flush: async () => {},
    hasMail: () => false,
    busy: () => false,
    interrupt: () => true,
    snapshot: () => null,
    tokens: () => null,
    observe: async () => ({ files: [], known: true, shared: false }),
    landed: async () => null,
    inChat: () => false,
    awaits: () => false,
    cantOpen: async () => null,
    reaches: async () => false,
    reach: async () => "",
    now: () => w.now,
  });
  t.after(() => runner.stop());
  const file = path.join(root, "manager-notices.json");
  const make = () =>
    new ManagerNotices({
      get: (wd, id) => store.get(wd, id),
      terminal: async (id) => terminals.get(id) ?? null,
      manager: async () => w.manager,
      send: async (to, text) => {
        if (w.result !== "failed") told.push({ to: to.id, text });
        return { status: w.result, ...(w.result === "failed" ? { detail: "nope" } : {}) };
      },
      file,
      now: () => w.now,
    });
  let notices = make();
  store.on("changed", (c) => notices.observe(c));
  t.after(() => notices.stop());
  const x = {
    w, store, runner, terminals, told, file,
    get notices() { return notices; },
    /** The app closed and opened again. */
    restart: () => {
      notices.stop();
      notices = make();
    },
    make: (title = "Fix it", over: object = {}) => store.create("w", parseNewTask({ title, ...over }), "user"),
    get: (id: string) => store.get("w", id)!,
    /** The manager hands it to a worker (hand_over_task). */
    handOut: (id: string, to = "a", by = "m") => runner.agentHandOver(by, id, { terminal: to }),
    /** Time passes and whatever is due goes. */
    later: async (ms = COALESCE_MS) => {
      w.now += ms;
      await notices.flush();
    },
  };
  return x;
}

const clean = { summary: "Did it", lines: [] };

test("a task the manager handed out finishes: the manager gets one short message", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make("Make the PDF open", { check: "never" });
  await x.handOut(task.id);
  assert.equal(x.get(task.id).tries[0].by, "terminal:m", "the try keeps who handed it out");
  await x.runner.agentFinish("a", task.id, clean);
  assert.equal(T.columnOf(x.get(task.id)), "done");
  assert.equal(x.told.length, 0, "not at once: a burst comes as one");
  await x.later();
  assert.equal(x.told.length, 1);
  assert.equal(x.told[0].to, "m");
  assert.match(x.told[0].text, /^\[Feynest\] A task you handed out: T-1 “Make the PDF open” is Done: Worker A finished it\. get_task T-1 for the report\.$/);
  assert.equal(x.told[0].text.split("\n").length, 1, "one line");
  await x.later(RETRY_MS);
  await x.later(RETRY_MS);
  assert.equal(x.told.length, 1, "told once");
});

test("finished for the user to check: Needs you, with why", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make("Check me", { doneWhen: ["It opens"] });
  await x.handOut(task.id);
  await x.runner.agentFinish("a", task.id, { summary: "Did it" });
  assert.equal(T.columnOf(x.get(task.id)), "needs");
  await x.later();
  assert.equal(x.told.length, 1);
  assert.match(x.told[0].text, /T-1 “Check me” finished and is in Needs you: the user checks it .*get_task T-1 for the report/);
});

test("asked the user to decide or approve: told, with the question", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  await x.handOut(task.id);
  await x.runner.agentAsk("a", task.id, { question: "Which folder?", options: ["X", "Y"] }, "decide");
  await x.later();
  assert.equal(x.told.length, 1);
  assert.match(x.told[0].text, /Worker A asked the user to decide: “Which folder\?”/);
});

test("stuck or failed (its terminal closed): told", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  await x.handOut(task.id);
  x.terminals.delete("a");
  x.runner.onSnapshot("a", { derived_status: "exited" });
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.equal(T.columnOf(x.get(task.id)), "needs");
  await x.later();
  assert.equal(x.told.length, 1);
  assert.match(x.told[0].text, /Worker A is stuck: Its terminal closed/);
});

test("a task the user handed out, or one an agent took itself: no message", async (t) => {
  const x = world(t as unknown as Ctx);
  const byUser = x.make("Yours", { check: "never" });
  await x.runner.handOver({ workdesk: "w", id: byUser.id, terminal: "a", by: "user" });
  await x.runner.agentFinish("a", byUser.id, clean);
  const taken = x.make("Took it", { check: "never" });
  await x.runner.agentTake("b", taken.id, undefined);
  await x.runner.agentFinish("b", taken.id, clean);
  await x.later();
  assert.equal(T.columnOf(x.get(byUser.id)), "done");
  assert.equal(T.columnOf(x.get(taken.id)), "done");
  assert.deepEqual(x.told, []);
});

test("what's no longer true when it would go isn't said; the same thing twice is said once", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  await x.handOut(task.id);
  // A permission asked and given within the burst.
  x.runner.onSnapshot("a", { turn_state: "in_turn" });
  x.runner.onSnapshot("a", { turn_state: "awaiting_input", foreground_tool: "Bash" });
  assert.equal(x.get(task.id).requests[0]?.kind, "allow");
  x.runner.onSnapshot("a", { turn_state: "in_turn" });
  assert.equal(x.get(task.id).requests.length, 0);
  await x.later();
  assert.deepEqual(x.told, []);
  // A question, seen again (the same change emitted twice): one message.
  await x.runner.agentAsk("a", task.id, { question: "Which?" }, "decide");
  const after = x.get(task.id);
  x.notices.observe({ before: { ...after, requests: [] }, task: after });
  await x.later();
  assert.equal(x.told.length, 1);
});

test("a burst for one manager comes as one message", async (t) => {
  const x = world(t as unknown as Ctx);
  const one = x.make("One", { check: "never" });
  const two = x.make("Two", { check: "never" });
  await x.handOut(one.id, "a");
  await x.handOut(two.id, "b");
  await x.runner.agentFinish("a", one.id, clean);
  await x.runner.agentFinish("b", two.id, clean);
  await x.later();
  assert.equal(x.told.length, 1);
  assert.match(x.told[0].text, /^\[Feynest\] Tasks you handed out:\n- T-1 “One” is Done.*\n- T-2 “Two” is Done/);
});

test("the manager that handed it out is gone: the manager now is told; with none, it waits", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make("Moved", { check: "never" });
  await x.handOut(task.id);
  x.terminals.delete("m");
  x.w.manager = null;
  await x.runner.agentFinish("a", task.id, clean);
  await x.later();
  assert.deepEqual(x.told, [], "nobody to tell yet");
  x.w.manager = "m2";
  await x.later(RETRY_MS);
  assert.equal(x.told.length, 1);
  assert.equal(x.told[0].to, "m2");
});

test("not delivered (the chat is compacting): tried again, then told once", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make("Retry", { check: "never" });
  await x.handOut(task.id);
  await x.runner.agentFinish("a", task.id, clean);
  x.w.result = "failed";
  await x.later();
  assert.equal(x.notices.waiting().length, 1);
  x.w.result = "queued";
  await x.later(RETRY_MS / 2);
  assert.equal(x.told.length, 0, "not before its retry");
  await x.later(RETRY_MS);
  assert.equal(x.told.length, 1);
  assert.equal(x.notices.waiting().length, 0);
});

test("what's waiting survives a restart, and nothing told is told again", async (t) => {
  const x = world(t as unknown as Ctx);
  const one = x.make("Before", { check: "never" });
  const two = x.make("Waiting", { check: "never" });
  await x.handOut(one.id, "a");
  await x.handOut(two.id, "b");
  await x.runner.agentFinish("a", one.id, clean);
  await x.later();
  assert.equal(x.told.length, 1);
  await x.runner.agentFinish("b", two.id, clean);
  x.restart();
  assert.equal(x.notices.waiting().length, 1);
  // The same change seen again after the restart is known.
  const after = x.get(one.id);
  x.notices.observe({ before: { ...after, closed: null }, task: after });
  assert.equal(x.notices.waiting().length, 1);
  await x.later();
  assert.equal(x.told.length, 2);
  assert.match(x.told[1].text, /T-2 “Waiting” is Done/);
});

test("a try from before tries kept who handed them out: the history says", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make("Old", { check: "never" });
  await x.handOut(task.id);
  // As saved by an older version.
  x.store.change("w", task.id, "feynest", (t) => ({ ...t, tries: t.tries.map(({ by: _by, ...rest }) => rest) }));
  assert.equal(x.get(task.id).tries[0].by, undefined);
  assert.equal(T.handedBy(x.get(task.id), x.get(task.id).tries[0]), "terminal:m");
  await x.runner.agentFinish("a", task.id, clean);
  await x.later();
  assert.equal(x.told.length, 1);
  assert.equal(x.told[0].to, "m");
});

test("one waiting too long is given up on", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make("Old news", { check: "never" });
  await x.handOut(task.id);
  x.w.manager = null;
  x.terminals.delete("m");
  await x.runner.agentFinish("a", task.id, clean);
  await x.later();
  x.w.now += GIVE_UP_MS;
  x.w.manager = "m2";
  await x.later(RETRY_MS);
  assert.deepEqual(x.told, []);
  assert.equal(x.notices.waiting().length, 0);
});

test("a worker the manager opened that took the task itself: the manager is told", async (t) => {
  const x = world(t as unknown as Ctx);
  x.terminals.set("a", { ...x.terminals.get("a")!, openedBy: "m" });
  const task = x.make("Took it for the manager", { check: "never" });
  await x.runner.agentTake("a", task.id, undefined);
  assert.equal(x.get(task.id).tries[0].by, "terminal:m");
  assert.match(x.get(task.id).history.at(-1)!.text, /took it/, "the history still says it took it");
  await x.runner.agentFinish("a", task.id, clean);
  await x.later();
  assert.equal(x.told.length, 1);
  assert.equal(x.told[0].to, "m");
});

test("checked, then accepted by the user: the manager hears the check, and nothing more (T-142)", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make("Look at it", { doneWhen: ["It opens"] });
  await x.handOut(task.id);
  await x.runner.agentFinish("a", task.id, { summary: "Did it" });
  await x.later();
  assert.equal(x.told.length, 1);
  assert.match(x.told[0].text, /T-1 “Look at it” finished and is in Needs you/);
  x.store.change("w", task.id, "user", (t, ctx) => T.accept(t, ctx));
  assert.equal(T.columnOf(x.get(task.id)), "done");
  assert.equal(x.notices.waiting().length, 0, "nothing queued");
  await x.later();
  x.restart();
  await x.later(RETRY_MS);
  assert.equal(x.told.length, 1);
});

test("an old pending notice that the user accepted a task is dropped after upgrade (T-142)", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make("Look at it", { doneWhen: ["It opens"] });
  await x.handOut(task.id);
  await x.runner.agentFinish("a", task.id, { summary: "Did it" });
  await x.later();
  x.store.change("w", task.id, "user", (t, ctx) => T.accept(t, ctx));
  const ref = x.get(task.id).closed!.at;
  fs.writeFileSync(x.file, JSON.stringify({ sent: [], pending: [{ key: "old-done", workdesk: "w", task: task.id, kind: "done", ref, to: "m", at: x.w.now }] }));
  x.restart();
  assert.equal(x.notices.waiting().length, 1, "loaded from the old file");
  await x.later();
  assert.equal(x.told.length, 1, "only the check");
  assert.equal(x.notices.waiting().length, 0);
});

test("successive command approvals stay in Needs you without manager chat prompts (T-94)", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  await x.handOut(task.id);
  for (const command of ["rg foo src", "node test.mjs", "pnpm test"]) {
    x.runner.onSnapshot("a", { turn_state: "in_turn" });
    x.runner.onSnapshot("a", { turn_state: "awaiting_input", foreground_tool: "Bash", foreground_tool_detail: command });
    assert.equal(x.get(task.id).requests[0]?.kind, "allow");
    assert.equal(T.columnOf(x.get(task.id)), "needs");
    await x.later();
    assert.deepEqual(x.told, []);
  }
  x.restart();
  await x.later();
  assert.deepEqual(x.told, []);
  x.runner.onSnapshot("a", { turn_state: "in_turn" });
  await x.runner.agentFinish("a", task.id, clean);
  await x.later();
  assert.equal(x.told.length, 1, "completion still reaches the manager");
});

test("old pending command approval notices are dropped after upgrade (T-94)", async (t) => {
  const x = world(t as unknown as Ctx);
  const task = x.make();
  await x.handOut(task.id);
  x.runner.onSnapshot("a", { turn_state: "in_turn" });
  x.runner.onSnapshot("a", { turn_state: "awaiting_input", foreground_tool: "Bash" });
  const request = x.get(task.id).requests[0]!;
  fs.writeFileSync(x.file, JSON.stringify({ sent: [], pending: [{ key: "old-allow", workdesk: "w", task: task.id, kind: "allow", ref: request.id, to: "m", at: x.w.now }] }));
  x.restart();
  await x.later();
  assert.deepEqual(x.told, []);
  assert.equal(x.notices.waiting().length, 0);
  assert.equal(x.get(task.id).requests[0]?.id, request.id, "approval itself is still actionable");
});
