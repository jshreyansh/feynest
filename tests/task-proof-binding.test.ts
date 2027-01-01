import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TaskStore } from "../electron/task-store.ts";
import { TaskRunner, type RunnerDeps, type TaskTerminal } from "../electron/task-runner.ts";
import { CheckpointStore } from "../electron/checkpoints.ts";
import { parseFindings, pickVerifierCli, verifyTaskFinish } from "../electron/task-verifier.ts";
import { lastJsonObject, readonlyArgs } from "../electron/readonly-agent-run.ts";
import { proofFile } from "../electron/task-proof-files.ts";
import { thenOnDone } from "../electron/workdesk-bridge/then-on-done.ts";
import { WorkdeskBridgeService } from "../electron/workdesk-bridge/bridge-service.ts";
import { WorkdeskLinkStore } from "../electron/workdesk-bridge/link-store.ts";
import { parseNewTask } from "../shared/task-ops.ts";
import { OUTDATED, addThenClause, boundTrees, changeLine, doneWhenHash, hasVerifiedDoneWhenProof, outdateProof, type Observed, type ReportVerifier, type Task } from "../shared/task.ts";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
const confirmAll = (task: Task): ReportVerifier => ({ cli: "codex", label: "Codex", crossVendor: true, passed: true, summary: "ok", at: new Date().toISOString(), findings: task.doneWhen.map((l) => ({ line: l.id, verdict: "confirmed", text: "read it" })) });

function repo(t: TestContext): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "proof-repo-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir });
  git("init", "-q");
  fs.writeFileSync(path.join(dir, "a.ts"), "1\n");
  git("add", ".");
  git("commit", "-qm", "one");
  return dir;
}
const commitAll = (dir: string) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "two"], { cwd: dir });

function world(t: TestContext, over: Partial<RunnerDeps> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "proof-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new TaskStore(root);
  const checkpoints = new CheckpointStore();
  const author: TaskTerminal = { id: "a", name: "A", type: "claude", workdesk: "w", worktree: "/worktree", running: true, agent: true, here: true } as TaskTerminal;
  const w = { store, checkpoints, author, root, seen: { files: [{ path: "a.ts", kind: "changed" }], known: true, shared: false } as Observed };
  const deps: RunnerDeps = {
    store,
    terminal: async (id) => (id === "a" ? author : null),
    send: async () => ({ status: "delivered" }),
    unsend: () => {}, flush: async () => {}, hasMail: () => false, busy: () => false, interrupt: () => true,
    snapshot: () => null, tokens: () => null, observe: async () => w.seen, landed: async () => null,
    inChat: () => false, awaits: () => false, cantOpen: async () => null, reaches: async () => false, reach: async () => "", now: () => Date.now(),
    treeOf: async (dir) => {
      const r = await checkpoints.treeOf(dir);
      return "tree" in r ? r : null;
    },
    ...over,
  };
  const runner = new TaskRunner(deps);
  t.after(() => runner.stop());
  const begin = async (input: object = {}) => {
    const task = store.create("w", parseNewTask({ title: "Fix it", doneWhen: ["One works", "Two works"], ...input }), "user");
    await runner.handOver({ workdesk: "w", id: task.id, terminal: "a", by: "user" });
    return task.id;
  };
  const finish = (id: string, lines?: object[]) => runner.agentFinish("a", id, { summary: "Did it", wants_check: true, lines: lines ?? store.get("w", id)!.doneWhen.map((l) => ({ line: l.id, checked: true, how: "looked" })) });
  const settled = async (id: string) => {
    for (let i = 0; i < 400; i += 1) {
      const v = store.get("w", id)?.report?.verifier;
      if (v && v.state !== "checking") return store.get("w", id)!;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("the check never settled");
  };
  return { ...w, w, runner, begin, finish, settled };
}

test("a folder's tree is its files: edits change it, committing them doesn't, a sibling's don't count", async (t) => {
  const dir = repo(t);
  const store = new CheckpointStore();
  const tree = async (d = dir) => { const r = await store.treeOf(d); assert.ok("tree" in r); return r; };
  const first = await tree();
  fs.writeFileSync(path.join(dir, "a.ts"), "2\n");
  const edited = await tree();
  assert.notEqual(edited.tree, first.tree);
  commitAll(dir);
  const committed = await tree();
  assert.equal(committed.tree, edited.tree);
  assert.notEqual(committed.head, edited.head);
  fs.mkdirSync(path.join(dir, "pkg")); fs.mkdirSync(path.join(dir, "other"));
  fs.writeFileSync(path.join(dir, "pkg", "x.ts"), "x");
  const pkg = await tree(path.join(dir, "pkg"));
  fs.writeFileSync(path.join(dir, "other", "y.ts"), "y");
  await tree();
  assert.equal((await tree(path.join(dir, "pkg"))).tree, pkg.tree);
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), "plain-"));
  t.after(() => fs.rmSync(plain, { recursive: true, force: true }));
  assert.deepEqual(await store.treeOf(plain), { reason: "not-git" });
});

test("the check runs in the try's checkout, not the task's folder, and is bound to its files", async (t) => {
  const dir = repo(t);
  let checkedIn: string | null = null;
  const x = world(t, { verifyFinish: async (task, _cli, cwd) => { checkedIn = cwd; return confirmAll(task); } });
  x.author.worktree = dir;
  const id = await x.begin({ folder: "/task/folder" });
  await x.finish(id);
  const task = await x.settled(id);
  assert.equal(checkedIn, dir);
  const binding = task.report!.verifier!.binding!;
  assert.equal(binding.dir, dir);
  assert.match(binding.tree!, /^[0-9a-f]{40}$/);
  assert.equal(binding.doneWhen, doneWhenHash(task));
});

test("an edit during the check makes it no answer; one after it outdates it; a commit doesn't", async (t) => {
  const dir = repo(t);
  let during = true;
  const x = world(t, { verifyFinish: async (task) => { if (during) fs.writeFileSync(path.join(dir, "a.ts"), "during\n"); return confirmAll(task); } });
  x.author.worktree = dir;
  const id = await x.begin();
  await x.finish(id);
  let task = await x.settled(id);
  assert.equal(task.report!.verifier!.state, "couldnt");
  assert.equal(task.report!.verifier!.passed, false);
  assert.match(task.report!.verifier!.summary, /Files changed while/);
  assert.equal(task.report!.verifier!.findings, undefined);

  during = false;
  await x.runner.verifyAgain("w", id);
  task = await x.settled(id);
  assert.equal(task.report!.verifier!.passed, true);
  commitAll(dir);
  task = (await x.runner.checkProofFresh("w", id))!;
  assert.equal(task.report!.verifier!.outdated, undefined);
  fs.writeFileSync(path.join(dir, "a.ts"), "after\n");
  task = (await x.runner.checkProofFresh("w", id))!;
  assert.ok(task.report!.verifier!.outdated);
  assert.equal(task.report!.verifier!.passed, true, "kept in sight as it was said");
  assert.deepEqual(boundTrees(task), []);
});

test("requirements changed during the check, and a check left over from before a restart, are no answer", async (t) => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const x = world(t, { verifyFinish: async (task) => { await held; return confirmAll(task); } });
  const id = await x.begin();
  await x.finish(id);
  assert.equal(x.store.get("w", id)!.report!.verifier!.state, "checking");
  x.store.change("w", id, "user", (task, ctx) => changeLine(task, ctx, { op: "remove", id: task.doneWhen[0].id }));
  const other = new TaskRunner({ ...(x.runner as unknown as { deps: RunnerDeps }).deps });
  t.after(() => other.stop());
  other.start();
  const task = x.store.get("w", id)!;
  assert.equal(task.report!.verifier!.state, "couldnt");
  assert.match(task.report!.verifier!.summary, /Feynest closed/);
  release();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(x.store.get("w", id)!.report!.verifier!.state, "couldnt", "a late answer doesn't replace it");
});

test("follow-ups need every line proved now: one confirmed line, no git, an edit or new requirements don't do", () => {
  const line = (id: string) => ({ id, text: id, proof: { src: "says" as const, text: "said", at: "t" } });
  const base = { title: "t", body: "", leaveAlone: "", history: [], closed: { as: "done", at: "t", by: "user", how: "" }, doneWhen: [line("one"), line("two")], report: { at: "t", files: [], facts: [], reasons: [] } } as unknown as Task;
  const withCheck = (v: Partial<ReportVerifier>, tree: string | null = "abc"): Task => ({ ...base, report: { ...base.report!, verifier: { ...confirmAll(base), binding: { tree, doneWhen: doneWhenHash(base), dir: "/d" }, ...v } } });
  assert.equal(hasVerifiedDoneWhenProof(withCheck({})), true);
  assert.equal(hasVerifiedDoneWhenProof(withCheck({ findings: [{ line: "one", verdict: "confirmed", text: "x" }] })), false);
  assert.equal(hasVerifiedDoneWhenProof(withCheck({ findings: [...confirmAll(base).findings!, { verdict: "worth-checking", text: "broken" }] })), false);
  assert.equal(hasVerifiedDoneWhenProof(withCheck({}, null)), false);
  assert.equal(hasVerifiedDoneWhenProof(outdateProof(withCheck({}), "files")), false);
  const ctx = { at: "t", by: "user" as const, newId: () => "new" };
  for (const op of [{ op: "add", text: "three" }, { op: "text", id: "one", text: "other" }, { op: "remove", id: "one" }] as const) assert.equal(hasVerifiedDoneWhenProof(changeLine(withCheck({}), ctx, op)), false, op.op);
  assert.equal(hasVerifiedDoneWhenProof(changeLine(withCheck({}), ctx, { op: "move", id: "one", by: 1 })), true);
  // Saved before checks were bound: it means what it meant.
  assert.equal(hasVerifiedDoneWhenProof(withCheck({ binding: undefined, findings: undefined })), true);
});

test("work sent back and finished again is checked itself, while the earlier check still runs", async (t) => {
  const dir = repo(t);
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let calls = 0;
  // One clock reading for both: the earlier answer is told apart by its report, not by when it began.
  const x = world(t, { now: () => 1_800_000_000_000, verifyFinish: async (task) => { calls += 1; if (calls === 1) { await held; return { ...confirmAll(task), summary: "about the first" }; } return { ...confirmAll(task), summary: "about the second" }; } });
  x.author.worktree = dir;
  const id = await x.begin();
  await x.finish(id);
  for (let i = 0; calls < 1 && i < 300; i += 1) await new Promise((r) => setTimeout(r, 10));
  await x.runner.handOver({ workdesk: "w", id, terminal: "a", by: "user", note: "fix" });
  await x.finish(id);
  const task = await x.settled(id);
  assert.equal(calls, 2);
  assert.equal(task.report!.verifier!.summary, "about the second");
  release();
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(x.store.get("w", id)!.report!.verifier!.summary, "about the second");
});

test("each proof stands on its own files: a later check doesn't bring older tests up to date", async (t) => {
  const dir = repo(t);
  const x = world(t, { verifyFinish: async (task) => confirmAll(task) });
  x.author.worktree = dir;
  const tree = async () => { const r = await x.checkpoints.treeOf(dir); assert.ok("tree" in r); return r.tree; };
  x.w.seen = { ...x.w.seen, tests: { command: "npm test", passed: true, after: true, at: new Date().toISOString(), binding: { tree: await tree(), doneWhen: "", dir } } };
  const id = await x.begin();
  await x.finish(id);
  await x.settled(id);
  fs.writeFileSync(path.join(dir, "a.ts"), "later\n");
  await x.runner.verifyAgain("w", id);
  const checked = await x.settled(id);
  assert.equal(checked.report!.verifier!.binding!.tree, await tree());
  const task = (await x.runner.checkProofFresh("w", id))!;
  assert.equal(task.report!.observedTests!.outdated, OUTDATED.files);
  assert.equal(task.report!.verifier!.outdated, undefined, "what didn't move still counts");
});

test("a folder that can't be read isn't called changed, and its proof counts again once it can", async (t) => {
  const dir = repo(t);
  let gone = false;
  const real = new CheckpointStore();
  const x = world(t, { verifyFinish: async (task) => confirmAll(task), treeOf: async (d) => { const r = gone ? null : await real.treeOf(d); return r && "tree" in r ? r : null; } });
  x.author.worktree = dir;
  const id = await x.begin();
  await x.finish(id);
  await x.settled(id);
  gone = true;
  let task = (await x.runner.checkProofFresh("w", id))!;
  assert.equal(task.report!.verifier!.outdated, OUTDATED.gone);
  const closed = await x.runner.close("w", id, "done", "user");
  assert.equal(hasVerifiedDoneWhenProof(closed), false);
  gone = false;
  task = (await x.runner.checkProofFresh("w", id))!;
  assert.equal(task.report!.verifier!.outdated, undefined);
  assert.equal(hasVerifiedDoneWhenProof(task), true);
  gone = true;
  await x.runner.checkProofFresh("w", id);
  gone = false;
  fs.writeFileSync(path.join(dir, "a.ts"), "other\n");
  task = (await x.runner.checkProofFresh("w", id))!;
  assert.equal(task.report!.verifier!.outdated, OUTDATED.files);
});

test("a second agent's no, or one still looking, holds follow-ups that rest on the author's word and tests", () => {
  const says = (id: string, src = "says") => ({ id, text: id, proof: { src, text: "said", at: "t" } });
  const base = { title: "t", body: "", history: [], closed: { as: "done", at: "t", by: "user", how: "" }, doneWhen: [says("one"), says("two")], report: { at: "t", files: [], facts: [], reasons: [], observedTests: { command: "npm test", passed: true, after: true, at: "t" } } } as unknown as Task;
  const check = (v: Partial<ReportVerifier>, task = base): boolean => hasVerifiedDoneWhenProof({ ...task, report: { ...task.report!, verifier: { ...confirmAll(task), passed: false, binding: { tree: "abc", doneWhen: doneWhenHash(task), dir: "/d" }, ...v } } });
  const no = { line: "one", verdict: "worth-checking" as const, text: "Not met" };
  assert.equal(hasVerifiedDoneWhenProof(base), true);
  assert.equal(check({ findings: [no] }), false);
  assert.equal(check({ findings: [{ verdict: "worth-checking", text: "broken" }] }), false);
  assert.equal(check({ findings: undefined, summary: "FAIL" }), false, "a plain no is about all of it");
  assert.equal(check({ state: "checking", binding: undefined, findings: undefined }), false);
  assert.equal(check({ findings: [no], outdated: OUTDATED.files }), true, "a no about other files holds nothing");
  assert.equal(check({ findings: [no], outdated: OUTDATED.gone }), false);
  assert.equal(check({ findings: [{ ...no, unsure: true }] }), true, "not being able to tell isn't a no");
  const saw = { ...base, doneWhen: [says("one", "saw"), says("two")] } as Task;
  assert.equal(check({ findings: [no] }, saw), true, "what Feynest saw stands");
  const none = { ...base, doneWhen: [] } as Task;
  assert.equal(check({ findings: [{ verdict: "worth-checking", text: "broken" }] }, none), false);
  assert.equal(check({ findings: [], passed: true }, none), true);
});

test("a follow-up that can't start yet is looked at once per change, and starts when the check settles", async (t) => {
  const dir = repo(t);
  let verdict: "confirmed" | "worth-checking" = "worth-checking";
  const x = world(t, { verifyFinish: async (task) => ({ ...confirmAll(task), passed: verdict === "confirmed", findings: task.doneWhen.map((l) => ({ line: l.id, verdict, text: "t" })) }) });
  x.author.worktree = dir;
  const service = new WorkdeskBridgeService({
    messagesFile: path.join(x.root, "messages.json"),
    linkStore: new WorkdeskLinkStore(path.join(x.root, "links.json")),
    taskStore: x.store,
    listLocalWorkdesks: () => ["w", "next", "apart"].map((id) => ({ id, name: id, status: "online" as const })),
    deliverToManager: async () => ({ status: "working" as const }),
  });
  service.createLink({ fromWorkdeskId: "w", partner: { hostId: "self", workdeskId: "next" }, userApproved: true });
  const id = await x.begin();
  await x.finish(id);
  await x.settled(id);
  for (const workdeskId of ["next", "apart"]) x.store.change("w", id, "user", (k, ctx) => addThenClause(k, ctx, { title: workdeskId, policy: "auto", target: { hostId: "self", workdeskId } }));
  let looks = 0;
  // What electron/main.ts does on each change.
  x.store.on("changed", ({ task }: { task: Task }) => {
    void thenOnDone({
      get: (w, k) => x.store.get(w, k),
      checkProofFresh: (w, k) => x.runner.checkProofFresh(w, k),
      evaluate: (k) => { looks += 1; service.evaluateTaskThenClauses(k); },
    }, task);
  });
  t.after(() => void x.store.removeAllListeners("changed"));
  const quiet = async () => {
    for (let same = 0, last = -1, n = 0; same < 5; n += 1) {
      assert.ok(n < 60, `still going after ${looks} looks`);
      await new Promise((r) => setTimeout(r, 100));
      same = looks === last ? same + 1 : 0;
      last = looks;
    }
  };
  const outcomes = () => x.store.get("w", id)!.then!.map((c) => (c.createdTaskRef ? "started" : c.outcome));
  await x.runner.close("w", id, "done", "user");
  await quiet();
  assert.ok(looks >= 1);
  assert.deepEqual(outcomes(), ["skipped_unproved", "skipped_unproved"]);
  verdict = "confirmed";
  await x.runner.verifyAgain("w", id);
  await x.settled(id);
  await quiet();
  assert.deepEqual(outcomes(), ["started", "skipped_unlinked"]);
  assert.equal(x.store.all().filter((k) => k.workdesk === "next").length, 1);
});

test("a task with no Done when can pass its check, and isn't said to have had lines", () => {
  const clean = parseFindings('{"lines":[],"findings":[]}', 0, [])!;
  assert.equal(clean.passed, true);
  assert.match(clean.summary, /no Done when/);
  assert.equal(parseFindings('{"lines":[],"findings":[]}', 1, [])!.passed, false);
  assert.equal(parseFindings('{"lines":[]}', 0, [])!.passed, false, "it never said there were no problems");
  assert.equal(parseFindings('{"lines":[],"findings":[{"file":"a.ts"}]}', 0, [])!.passed, false);
});

test("another vendor is claimed only when the author's is known, and it's kept past its terminal", async (t) => {
  assert.equal(pickVerifierCli(null, ["codex"])?.crossVendor, false);
  assert.equal(pickVerifierCli("claude", ["codex"])?.crossVendor, true);
  const asked: Array<string | null> = [];
  let open = true;
  const author = { id: "a", name: "A", type: "claude", workdesk: "w", worktree: repo(t), running: true, agent: true, here: true } as TaskTerminal;
  const x = world(t, { terminal: async () => (open ? author : null), verifyFinish: async (task, cli) => { asked.push(cli); return confirmAll(task); } });
  const id = await x.begin();
  await x.finish(id);
  await x.settled(id);
  open = false;
  await x.runner.verifyAgain("w", id);
  await x.settled(id);
  assert.deepEqual(asked, ["claude", "claude"]);
});

test("a structured answer is judged here, not by the agent", async () => {
  const lines = [{ id: "a", text: "A" }, { id: "b", text: "B" }];
  const say = (o: object) => `Sure!\n\`\`\`json\n${JSON.stringify(o)}\n\`\`\``;
  const both = [{ n: 1, verdict: "confirmed", why: "seen" }, { n: 2, verdict: "confirmed", why: "seen" }];
  assert.equal(parseFindings(say({ lines: both, findings: [] }), 0, lines)?.passed, true);
  assert.equal(parseFindings(say({ lines: both, findings: [] }), 1, lines)?.passed, false);
  assert.equal(parseFindings(say({ lines: both, findings: [{ text: "Leaks", file: "x.ts" }] }), 0, lines)?.passed, false);
  const partial = parseFindings(say({ passed: true, lines: [both[0]] }), 0, lines)!;
  assert.equal(partial.passed, false);
  assert.match(partial.findings[1].text, /^Couldn't check/);
  assert.equal(parseFindings("PASS: fine", 0, lines), null);
  assert.equal(parseFindings('{"lines": [', 0, lines), null);
  assert.deepEqual(lastJsonObject('a {"b":{"c":1}} z'), { b: { c: 1 } });
  const task = { doneWhen: lines, title: "", body: "", report: null } as unknown as Task;
  const slow = await verifyTaskFinish({ task, authorCli: "claude", cwd: "/", installedClis: ["codex"], runCli: async () => { throw new Error("It took longer than 4 minutes."); } });
  assert.equal(slow?.state, "couldnt");
  assert.equal(slow?.label, "Codex");
  assert.equal((await verifyTaskFinish({ task, authorCli: "claude", cwd: "/", installedClis: ["codex"], runCli: async () => ({ stdout: "hm", exitCode: 0 }) }))?.state, "couldnt");
});

test("an agent that can't be held to read-only is never asked", () => {
  assert.equal(pickVerifierCli("claude", ["opencode"]), null);
  assert.equal(pickVerifierCli("opencode", ["opencode", "claude"])?.cli, "claude");
  assert.equal(readonlyArgs("opencode", "x"), null);
  for (const cli of ["claude", "codex", "antigravity"]) assert.ok(readonlyArgs(cli, "x")!.join(" ").match(/plan|read-only/));
});

test("what an agent shows is checked: type, place, links; a bad one is told and the finish goes through", async (t) => {
  const dir = repo(t);
  const outside = fs.mkdtempSync(path.join(os.homedir(), ".proof-test-"));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, "secret.png"), PNG);
  fs.writeFileSync(path.join(dir, "ok.png"), PNG);
  fs.writeFileSync(path.join(dir, "fake.png"), "not a picture at all");
  fs.writeFileSync(path.join(dir, "notes.txt"), "text");
  fs.symlinkSync(path.join(outside, "secret.png"), path.join(dir, "link.png"));
  assert.equal(proofFile(dir, "ok.png", []).kind, "image");
  for (const [file, why] of [["fake.png", /only a picture/], ["notes.txt", /only a picture/], ["missing.png", /isn't there/], ["link.png", /outside/], [path.join(outside, "secret.png"), /outside/]] as const) assert.throws(() => proofFile(dir, file, []), why, file);
  assert.equal(proofFile(dir, path.join(outside, "secret.png"), [outside]).name, "secret.png");

  const kept: string[] = [];
  const x = world(t, {
    keepProof: async (task, from, file, by) => {
      const held = proofFile(from, file, []);
      kept.push(held.path);
      x.store.change("w", task.id, by, (now) => ({ ...now, files: [...now.files, { id: `f${kept.length}`, name: held.name, path: held.path, kind: held.kind, size: 1, at: "t", by }] }));
      return `f${kept.length}`;
    },
  });
  x.author.worktree = dir;
  x.w.seen = { ...x.w.seen, tests: { command: "npm test", passed: true, after: true, at: new Date().toISOString(), binding: { tree: "abc", doneWhen: "", dir } } };
  const id = await x.begin();
  const [one, two] = x.store.get("w", id)!.doneWhen;
  const result = (await x.finish(id, [{ line: one.id, checked: true, how: "looked", show: ["ok.png", "link.png"], test: "npm  test" }, { line: two.id, checked: false, how: "No device" }])) as { not_shown?: string[] };
  const task = x.store.get("w", id)!;
  assert.deepEqual(task.doneWhen[0].proof?.files, ["f1"]);
  assert.equal(task.doneWhen[0].proof?.src, "says", "a picture never makes it seen");
  assert.equal(task.doneWhen[0].proof?.test?.passed, true);
  assert.equal(task.doneWhen[1].proof?.test, undefined, "one run doesn't prove the other line");
  assert.equal(task.doneWhen[1].proof?.src, "no");
  assert.equal(result.not_shown?.length, 1);
  assert.equal(task.report?.observedTests?.binding?.doneWhen, doneWhenHash(task));
  const later = (await x.runner.checkProofFresh("w", id))!;
  assert.ok(later.doneWhen[0].proof?.outdated && later.report?.observedTests?.outdated);
  assert.equal(later.doneWhen[1].proof?.outdated, undefined);
});
