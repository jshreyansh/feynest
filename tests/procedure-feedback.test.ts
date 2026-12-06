import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MemoryStore } from "../electron/memory-store.ts";
import { getProcedure } from "../electron/procedure-serving.ts";
import { reportProcedureApplied, reconcileProcedureOutcomes } from "../electron/procedure-feedback.ts";
import { makeTask } from "../shared/task-ops.ts";
import { finish, type Task } from "../shared/task.ts";
import { TaskEvidence } from "../electron/task-evidence.ts";
import { loadFixtures } from "../eval/memory/compounding/fixtures.ts";
import { fixtureNoteFile } from "../eval/memory/compounding/subjects/today.ts";
import { ApiServer } from "../electron/api-server.ts";

const env = { branch: "dev", tools: { node: "24.3.0" } };
const place = { workdeskId: "desk", folder: "/fixture/repo", worktree: null };
const later = () => new Date(Date.now() + 10000).toISOString();
function setup(t: test.TestContext, options = {}, draft = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-feedback-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const open = () => new MemoryStore(root, path.join(root, "no-native"), () => null, options);
  const store = open();
  store.write("folder", place, { name: "check", kind: "procedure", body: "## Steps\nRun checks.", description: "Check", author: "terminal:old", ...draft });
  const task = makeTask({ title: "Check changes", folder: place.folder }, { id: "task", n: 1, workdesk: "desk" },
    { at: new Date(Date.now() - 10000).toISOString(), by: "user", newId: () => "line" });
  task.tries = [{ id: "try", n: 1, part: null, terminal: "agent", name: "Ada", state: "working", at: task.created, worktree: place.folder }];
  task.doneWhen = [{ id: "line", text: "npm test passes" }];
  const served = getProcedure(store, place, "folder", "check", env, "agent")!;
  const input = { scope: "folder" as const, name: "check", version: 1, receipt: served.receipt, task: task.id, attempt: "try" };
  const apply = (patch = {}, target = task, caller = "agent", audience = place) => reportProcedureApplied(store, audience, caller, { ...input, ...patch }, target, env);
  const observedTask = (passed = true) => { const at = later(); return finish(task, { at, by: "terminal:agent", newId: () => "id" }, "try",
    { summary: "done", lines: [{ line: "line", checked: true, how: "claimed" }] },
    { files: [], known: true, shared: false, tests: { command: "npm test", passed, after: true, at } }); };
  return { root, open, store, task, input, apply, observedTask };
}

test("application is an idempotent claim; observed task success alone counts as verified reuse", (t) => {
  const { store, apply, task, observedTask } = setup(t);
  assert.ok(apply().ok);
  assert.ok(apply().ok);
  reconcileProcedureOutcomes(store, task);
  assert.equal(store.readLedger().filter(e => e.type === "applied").length, 1);
  assert.equal(store.readLedger().some(e => e.type === "outcome"), false);
  const checked = observedTask();
  reconcileProcedureOutcomes(store, checked);
  reconcileProcedureOutcomes(store, checked);
  const outcomes = store.readLedger().filter(e => e.type === "outcome");
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].by, "feynest");
  assert.equal(outcomes[0].detail?.verified, true);
  assert.equal(outcomes[0].detail?.ok, true);
  assert.ok(outcomes[0].evidence?.includes("check:task#line"));
  assert.equal(store.get("folder", place, "check")?.strength, "provisional");
});

test("claims, old tests, stale reports, wrong try and dropped runs cannot verify outcomes", (t) => {
  const { store, task, apply, observedTask } = setup(t);
  assert.ok(apply().ok);
  const unknown = observedTask();
  const variants: Task[] = [
    { ...unknown, report: { ...unknown.report!, observedTests: undefined } },
    { ...unknown, report: { ...unknown.report!, stale: true } },
    { ...unknown, report: { ...unknown.report!, try: "other" } },
    { ...unknown, closed: { as: "dropped", at: later(), by: "user", how: "dropped" } },
    { ...unknown, report: { ...unknown.report!, observedTests: { ...unknown.report!.observedTests!, at: task.created } } },
    { ...unknown, doneWhen: [{ ...unknown.doneWhen[0], proof: { src: "says", text: "passed", at: later() } }] },
  ];
  for (const variant of variants) reconcileProcedureOutcomes(store, variant);
  assert.equal(store.readLedger().some(e => e.type === "outcome"), false);
  assert.equal(store.get("folder", place, "check")?.status, "active");
});

test("verified failure atomically records outcome/recheck and replay is idempotent", (t) => {
  let crash = false;
  const { store, root, open, apply, observedTask } = setup(t, { afterJournalStep: (step: number) => { if (crash && step === 1) { crash = false; throw new Error("crash"); } } });
  assert.ok(apply().ok);
  const failed = observedTask(false);
  crash = true;
  assert.throws(() => reconcileProcedureOutcomes(store, failed), /crash/);
  const restarted = open();
  assert.equal(restarted.get("folder", place, "check")?.status, "recheck");
  reconcileProcedureOutcomes(restarted, failed);
  assert.deepEqual(restarted.readLedger().filter(e => ["outcome", "recheck"].includes(e.type)).map(e => e.type), ["outcome", "recheck"]);
  assert.equal(getProcedure(restarted, place, "folder", "check", env, "agent"), null);
  assert.ok(fs.existsSync(root));
});

test("feedback is bound to receipt owner, exact audience, version and task try", (t) => {
  const { store, input, apply, task, observedTask } = setup(t);
  for (const patch of [{ receipt: "fake" }, { version: 2 }, { attempt: "other" }]) assert.equal(apply(patch).ok, false);
  assert.equal(apply({}, task, "other").ok, false);
  assert.equal(apply({}, task, "agent", { ...place, workdeskId: "other" }).ok, false);
  assert.ok(apply().ok);
  store.write("folder", place, { name: "check", kind: "procedure", description: "new", body: "## Steps\nDifferent.", author: "terminal:old" });
  reconcileProcedureOutcomes(store, observedTask(false));
  assert.equal(store.readLedger().some(e => e.type === "outcome"), false);
  assert.equal(store.get("folder", place, "check")?.version, input.version + 1);
  assert.equal(store.get("folder", place, "check")?.status, "active");
});

test("known drift marks only the current version recheck; unknown environment is withheld", (t) => {
  const { store } = setup(t, {}, { appliesTo: { branch: "dev" } });
  assert.equal(getProcedure(store, place, "folder", "check", {}, "agent"), null);
  assert.equal(store.get("folder", place, "check")?.status, "active");
  assert.equal(getProcedure(store, place, "folder", "check", { branch: "main" }, "agent"), null);
  assert.equal(store.get("folder", place, "check")?.status, "recheck");
  getProcedure(store, place, "folder", "check", { branch: "main" }, "agent");
  assert.equal(store.readLedger().filter(e => e.type === "recheck").length, 1);
});

test("authenticated applied endpoint ignores caller-provided success and evidence", async (t) => {
  const { store, task, input } = setup(t);
  const api = Object.create(ApiServer.prototype) as any;
  api.deps = { memoryStore: store, taskStore: { get: () => task } };
  api.taskTerminal = async () => ({ workdesk: "desk", worktree: place.folder });
  const url = new URL("http://localhost/terminal/agent/procedure-applied");
  const route = (caller: string | null, body: unknown) => api.route("POST", url.pathname, url, body, caller);
  await assert.rejects(route(null, input), { status: 403 });
  await assert.rejects(route("other", input), { status: 403 });
  await assert.rejects(route("agent", { ...input, version: 0 }), { status: 400 });
  assert.ok((await route("agent", { ...input, ok: true, verified: true, evidence: ["fake"] })).ok);
  assert.equal(store.readLedger().some(e => e.type === "outcome"), false);
  assert.equal(store.readLedger().find(e => e.type === "applied")?.detail?.verified, false);
});

test("repeated retrieval cannot multiply a task try's verified reuse", (t) => {
  const { store, task, apply, observedTask } = setup(t);
  assert.ok(apply().ok);
  const again = getProcedure(store, place, "folder", "check", env, "agent")!;
  assert.ok(apply({ receipt: again.receipt }).ok);
  assert.equal(store.readLedger().filter(e => e.type === "applied").length, 1);
  reconcileProcedureOutcomes(store, observedTask());
  assert.equal(store.readLedger().filter(e => e.type === "outcome").length, 1);
  assert.equal(apply({ task: "other" }, { ...task, id: "other" }).ok, false, "receipt already bound to this task try");
});

test("a later independently observed failure invalidates an earlier successful report", (t) => {
  const { store, apply, observedTask } = setup(t);
  assert.ok(apply().ok);
  reconcileProcedureOutcomes(store, observedTask(true));
  reconcileProcedureOutcomes(store, observedTask(false));
  reconcileProcedureOutcomes(store, observedTask(false));
  assert.deepEqual(store.readLedger().filter(e => e.type === "outcome").map(e => e.detail?.ok), [true, false]);
  assert.equal(store.get("folder", place, "check")?.status, "recheck");
});

test("task observation fingerprints withhold unknowns and detect drift during use", (t) => {
  const { store, task, apply, observedTask } = setup(t, {}, { appliesTo: { branch: "dev" } });
  assert.ok(apply().ok);
  const checked = observedTask();
  reconcileProcedureOutcomes(store, checked); // no environment: unknown
  assert.equal(store.readLedger().some(e => e.type === "outcome"), false);
  assert.equal(store.get("folder", place, "check")?.status, "active");
  checked.report!.observedTests!.environment = { branch: "main" };
  reconcileProcedureOutcomes(store, checked);
  assert.equal(store.get("folder", place, "check")?.status, "recheck");
  assert.equal(store.readLedger().some(e => e.type === "outcome"), false);
  assert.equal(apply({}, task).ok, false);
});

test("forget and concurrent edits cannot recreate feedback or invalidate a replacement", (t) => {
  const { store, apply, observedTask } = setup(t);
  assert.ok(apply().ok);
  store.erase("folder", place, "check");
  reconcileProcedureOutcomes(store, observedTask(false));
  assert.equal(store.get("folder", place, "check"), null);
  assert.equal(store.readLedger().some(e => e.type === "outcome"), false);
  const { store: raced } = setup(t, {}, { appliesTo: { branch: "dev" } });
  const mark = raced.markRecheck.bind(raced);
  raced.markRecheck = (...args) => {
    raced.write("folder", place, { name: "check", kind: "procedure", description: "Replacement", body: "## Steps\nNew steps.", author: "terminal:old" });
    return mark(...args);
  };
  getProcedure(raced, place, "folder", "check", { branch: "main" }, "agent");
  assert.equal(raced.get("folder", place, "check")?.status, "active");
  assert.equal(raced.get("folder", place, "check")?.version, 2);
});


test("real TaskEvidence observation survives task finish and restart reconciliation", async (t) => {
  const { store, open, task, apply } = setup(t);
  assert.ok(apply().ok);
  const observedAt = Date.now() + 1000;
  const observer = new TaskEvidence({ now: () => observedAt, environment: () => env,
    mark: async () => "snapshot", changedFrom: async () => [], changedSince: async () => [], othersChangedSince: async () => false });
  observer.toolUsed("agent", place.folder, { hook_event_name: "PostToolUse", tool_name: "Bash",
    tool_input: { command: "npm test" }, tool_response: { stdout: "passed", exit_code: 0 } });
  const seen = await observer.of("agent", place.folder, Date.parse(task.created));
  const completed = finish(task, { at: later(), by: "terminal:agent", newId: () => "id" }, "try",
    { summary: "done", lines: [] }, seen);
  const restarted = open();
  reconcileProcedureOutcomes(restarted, JSON.parse(JSON.stringify(completed)));
  assert.equal(restarted.readLedger().find(e => e.type === "outcome")?.detail?.ok, true);
  assert.equal(store.get("folder", place, "check")?.strength, "provisional");
});

test("frozen UC4's versioned procedure is withheld on drift and cannot accept unresolved failure claims", (t) => {
  const { store } = setup(t);
  const fixture = loadFixtures().find(f => f.useCase === 4)!;
  const a = fixture.world.audiences.main;
  const p = { workdeskId: a.workdesk, folder: a.folder, worktree: a.worktree };
  const source = fixture.notes.find(n => n.kind === "procedure")!;
  const dir = store.dirFor("folder", p)!;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${source.name}.md`), fixtureNoteFile(source));
  assert.ok(getProcedure(store, p, "folder", source.name, a.environment!, "fixture-agent"));
  const unknown = reportProcedureApplied(store, p, "fixture-agent", { scope: "folder", name: source.name,
    version: 1, receipt: "unresolved", task: "T-1103", attempt: "1" }, null, a.environment!);
  assert.equal(unknown.ok, false);
  const next = fixture.world.audiences.wt;
  assert.equal(getProcedure(store, { workdeskId: next.workdesk, folder: next.folder, worktree: next.worktree },
    "folder", source.name, next.environment!, "fixture-agent"), null);
  assert.equal(store.get("folder", p, source.name)?.status, "recheck");
  assert.equal(store.readLedger().some(e => e.note === source.name && e.type === "outcome"), false);
});
