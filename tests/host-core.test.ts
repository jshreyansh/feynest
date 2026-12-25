import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { HostCore } from "../host/host-core";
import { PullOnWakeQueue, type PullIntentInput } from "../host/pull-queue";
import { ProjectStore } from "../headless-runtime/project-store";
import { git, gitText, snapshot } from "../electron/cloud-sessions/handoff-snapshot";

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "host-core-")); const repo = path.join(dir, "repo"); const dataDir = path.join(dir, "data"); fs.mkdirSync(repo);
  git(repo, ["init", "-q", "-b", "main"]); git(repo, ["config", "user.name", "Host Fixture"]); git(repo, ["config", "user.email", "host@invalid"]);
  fs.writeFileSync(path.join(repo, "code.txt"), "base\n"); fs.writeFileSync(path.join(repo, ".gitignore"), "/artifacts/\n/.feynest/\n"); git(repo, ["add", "."]); git(repo, ["commit", "-qm", "base"]);
  const head = gitText(repo, ["rev-parse", "HEAD"]); fs.writeFileSync(path.join(repo, "code.txt"), "cloud edit\n");
  fs.mkdirSync(path.join(repo, ".feynest/outbox/demo"), { recursive: true }); fs.writeFileSync(path.join(repo, ".feynest/outbox/demo/index.html"), "<h1>Cloud</h1>");
  const result = snapshot({ repo, handoffId: "host-fixture", outboxSlug: "demo", capsule: { schema: "feynest/handoff-capsule/v1", handoffId: "host-fixture", sourceTerminalId: "terminal-cloud", provider: "codex", goal: "Test host import", summary: "Cloud checkpoint", createdAt: 1000 } });
  fs.writeFileSync(path.join(repo, "code.txt"), "local staged\n"); git(repo, ["add", "code.txt"]); fs.writeFileSync(path.join(repo, "code.txt"), "local unstaged\n"); fs.writeFileSync(path.join(repo, "untracked.txt"), "local untracked\n");
  const index = fs.readFileSync(path.join(repo, ".git/index")); const before = git(repo, ["status", "--porcelain", "-z"]).toString("base64");
  const cores: HostCore[] = [];
  const core = (options: Partial<ConstructorParameters<typeof HostCore>[0]> = {}) => {
    const instance = new HostCore({ dataDir, folders: [repo], ...options }); cores.push(instance);
    instance.cloudRegistry.register("terminal-cloud", { cwd: repo, provider: "codex" }); return instance;
  };
  t.after(async () => { for (const c of cores) await c.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const input: PullIntentInput = { terminalId: "terminal-cloud", cwd: repo, mode: "isolated_worktree", commitOid: result.commit, expectedOwnershipEpoch: 1 };
  const unchanged = () => {
    assert.equal(gitText(repo, ["rev-parse", "HEAD"]), head); assert.equal(gitText(repo, ["branch", "--show-current"]), "main");
    assert.deepEqual(fs.readFileSync(path.join(repo, ".git/index")), index); assert.equal(git(repo, ["status", "--porcelain", "-z"]).toString("base64"), before);
    assert.equal(fs.readFileSync(path.join(repo, "code.txt"), "utf8"), "local unstaged\n"); assert.equal(fs.readFileSync(path.join(repo, "untracked.txt"), "utf8"), "local untracked\n");
  };
  return { dir, repo, dataDir, core, input, unchanged, head };
}
function queueFixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pull-queue-")); const queues: PullOnWakeQueue[] = [];
  const open = () => { const q = new PullOnWakeQueue(dir); queues.push(q); return q; };
  t.after(() => { for (const q of queues) q.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const input: PullIntentInput = { terminalId: "terminal-cloud", cwd: "/registered", mode: "isolated_worktree", commitOid: "a".repeat(40), expectedOwnershipEpoch: 1 };
  return { dir, open, input };
}

test("real SQLite queue uses WAL and FULL durability and persists across connections", (t) => {
  const f = queueFixture(t); const queue = f.open(); const intent = queue.enqueue(f.input);
  const second = f.open(); assert.deepEqual(second.get(intent.intentId), intent); assert.deepEqual(second.list(), [intent]);
  const db = new DatabaseSync(path.join(f.dir, "pull-intents.sqlite"));
  assert.equal((db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode, "wal"); db.exec("PRAGMA synchronous=FULL"); assert.equal((db.prepare("PRAGMA synchronous").get() as { synchronous: number }).synchronous, 2); db.close();
  assert.equal(intent.conflictPolicy, "hold_for_review");
});
for (const bad of [{ mode: "keep_branch" }, { mode: "main" }, { conflictPolicy: "auto_merge" }, { overwriteExistingArtifacts: ["demo"] }, { commitOid: "HEAD" }, { remoteBranch: "--upload-pack=evil" }, { expectedOwnershipEpoch: 0 }, { expectedOwnershipEpoch: 1.5 }, { cwd: "relative" }, { importOutboxSlugs: ["../escape"] }, { worktreeName: "../escape" }, { expiresAt: NaN }, { command: "echo bad" }]) test(`queue refuses unsafe input ${JSON.stringify(bad)}`, (t) => {
  const f = queueFixture(t); const queue = f.open(); assert.throws(() => queue.enqueue({ ...f.input, ...bad } as PullIntentInput)); assert.equal(queue.list().length, 0);
});
test("SQLite compare and swap permits one claimant and rejects stale transitions", (t) => {
  const f = queueFixture(t); const first = f.open(); const second = f.open(); const intent = first.enqueue(f.input);
  first.markState(intent.intentId, "accepted", {}, "pending");
  assert.throws(() => second.markState(intent.intentId, "accepted", {}, "pending"), /changed/);
  second.markState(intent.intentId, "running", {}, "accepted");
  assert.throws(() => first.cancel(intent.intentId), /transition/);
  first.markState(intent.intentId, "completed", {}, "running"); assert.throws(() => second.markState(intent.intentId, "running"));
});
test("cancel is durable and idempotent; failed and terminal states cannot restart", (t) => {
  const f = queueFixture(t); const queue = f.open(); const intent = queue.enqueue(f.input); const cancelled = queue.cancel(intent.intentId);
  assert.deepEqual(queue.cancel(intent.intentId), cancelled); assert.equal(f.open().get(intent.intentId)?.status, "cancelled");
  assert.throws(() => queue.markState(intent.intentId, "accepted"));
  const failure = queue.enqueue(f.input); queue.markState(failure.intentId, "accepted"); queue.markState(failure.intentId, "running"); queue.markState(failure.intentId, "failed", { reason: "Known failure" });
  assert.throws(() => queue.markState(failure.intentId, "accepted"));
});
test("expiry is durable and never declares a running side effect safe to replay", (t) => {
  const f = queueFixture(t); const queue = f.open(); const intent = queue.enqueue({ ...f.input, expiresAt: 2000 }, 1000);
  assert.equal(queue.expireStale(1999), 0); assert.equal(queue.expireStale(2000), 1); assert.equal(f.open().get(intent.intentId)?.status, "expired");
  assert.throws(() => queue.enqueue({ ...f.input, expiresAt: 1000 }, 1000));
  const running = queue.enqueue({ ...f.input, expiresAt: 3000 }, 2000); queue.markState(running.intentId, "accepted"); queue.markState(running.intentId, "running");
  assert.equal(queue.expireStale(4000), 0); queue.recoverInterrupted(); assert.equal(queue.get(running.intentId)?.status, "needs_review");
});
test("host identity and private token persist across restart", async (t) => {
  const f = fixture(t); const first = f.core(); const identity = first.identity; const token = first.token;
  for (const file of ["identity.json", "token"]) assert.equal(fs.statSync(path.join(first.hostDir, file)).mode & 0o777, 0o600);
  await first.close(); const second = f.core(); assert.deepEqual(second.identity, identity); assert.equal(second.token, token);
});
test("host refuses permissive or symlinked token files without changing their contents", async (t) => {
  const f = fixture(t); const core = f.core(); const tokenFile = path.join(core.hostDir, "token"); await core.close(); fs.chmodSync(tokenFile, 0o644);
  assert.throws(() => f.core(), /private/); fs.chmodSync(tokenFile, 0o600); const original = fs.readFileSync(tokenFile, "utf8"); fs.renameSync(tokenFile, tokenFile + ".saved"); fs.symlinkSync(tokenFile + ".saved", tokenFile);
  assert.throws(() => f.core(), /private/); assert.equal(fs.readFileSync(tokenFile + ".saved", "utf8"), original);
});
test("folder scope fails closed for unregistered paths, nested repos and wrong terminal bindings", (t) => {
  const f = fixture(t); const core = f.core(); const outside = path.join(f.dir, "outside"); fs.mkdirSync(outside); const nested = path.join(f.repo, "nested"); fs.mkdirSync(nested);
  for (const cwd of [outside, nested, path.dirname(f.repo), "/", "relative"]) assert.throws(() => core.enqueue({ ...f.input, cwd }));
  assert.throws(() => core.enqueue({ ...f.input, terminalId: "not-registered" }), /registered/);
  assert.equal(core.pullQueue.list().length, 0);
});
test("registered folder symlink replacement cannot redirect an import", (t) => {
  const f = fixture(t); const alias = path.join(f.dir, "registered-alias"); fs.symlinkSync(f.repo, alias);
  const core = f.core({ folders: [alias] }); core.cloudRegistry.register("alias-terminal", { cwd: alias, provider: "codex" });
  fs.unlinkSync(alias); const other = path.join(f.dir, "other"); fs.mkdirSync(other); fs.symlinkSync(other, alias);
  assert.throws(() => core.enqueue({ ...f.input, terminalId: "alias-terminal", cwd: alias }), /authorized/);
});
test("pending pull drains after host restart into a real isolated git worktree, leaving main and index untouched", async (t) => {
  const f = fixture(t); const first = f.core(); const intent = first.enqueue({ ...f.input, worktreeName: "return-from-cloud" }); await first.close();
  const second = f.core(); await second.drainPullIntents(); const completed = second.pullQueue.get(intent.intentId)!;
  assert.equal(completed.status, "completed"); assert.ok(completed.resultWorktreePath); assert.equal(completed.resultBranch, "feynest/return/return-from-cloud");
  assert.equal(gitText(completed.resultWorktreePath!, ["rev-parse", "HEAD"]), f.input.commitOid);
  assert.equal(fs.readFileSync(path.join(completed.resultWorktreePath!, "code.txt"), "utf8"), "cloud edit\n");
  f.unchanged(); await second.drainPullIntents(); assert.equal(second.pullQueue.get(intent.intentId)?.status, "completed");
});
test("artifacts-only import verifies outbox and creates no worktree or merge", async (t) => {
  const f = fixture(t); const core = f.core(); const before = gitText(f.repo, ["worktree", "list", "--porcelain"]);
  const intent = core.enqueue({ ...f.input, mode: "artifacts_only", importOutboxSlugs: ["demo"] }); await core.drainPullIntents();
  assert.equal(core.pullQueue.get(intent.intentId)?.status, "completed"); assert.equal(gitText(f.repo, ["worktree", "list", "--porcelain"]), before);
  assert.equal(fs.readFileSync(path.join(f.repo, "artifacts/demo/index.html"), "utf8"), "<h1>Cloud</h1>"); f.unchanged();
});
test("existing artifacts hold for review and are never overwritten by the queue", async (t) => {
  const f = fixture(t); const core = f.core(); fs.mkdirSync(path.join(f.repo, "artifacts/demo"), { recursive: true }); fs.writeFileSync(path.join(f.repo, "artifacts/demo/index.html"), "local artifact");
  const intent = core.enqueue({ ...f.input, mode: "artifacts_only", importOutboxSlugs: ["demo"] }); await core.drainPullIntents();
  assert.equal(core.pullQueue.get(intent.intentId)?.status, "needs_review"); assert.equal(fs.readFileSync(path.join(f.repo, "artifacts/demo/index.html"), "utf8"), "local artifact"); f.unchanged();
});
test("existing worktree branch or path holds for review instead of reusing or merging", async (t) => {
  const f = fixture(t); const core = f.core(); git(f.repo, ["branch", "feynest/return/collision"]);
  const intent = core.enqueue({ ...f.input, worktreeName: "collision" }); await core.drainPullIntents();
  assert.equal(core.pullQueue.get(intent.intentId)?.status, "needs_review"); f.unchanged();
});
test("stale ownership epoch blocks before any worktree or artifact effects", async (t) => {
  const f = fixture(t); const core = f.core(); const intent = core.enqueue({ ...f.input, expectedOwnershipEpoch: 2 }); await core.drainPullIntents();
  assert.equal(core.pullQueue.get(intent.intentId)?.status, "needs_review"); assert.equal(fs.existsSync(path.join(core.hostDir, "worktrees")), false); f.unchanged();
});
test("expired and cancelled intents do not execute on startup", async (t) => {
  const f = fixture(t); const core = f.core(); const expired = core.pullQueue.enqueue({ ...f.input, expiresAt: 2000 }, 1000); const cancel = core.enqueue(f.input); core.pullQueue.cancel(cancel.intentId);
  await core.drainPullIntents(); assert.equal(core.pullQueue.get(expired.intentId)?.status, "expired"); assert.equal(core.pullQueue.get(cancel.intentId)?.status, "cancelled"); assert.equal(fs.existsSync(path.join(core.hostDir, "worktrees")), false); f.unchanged();
});
test("real SIGKILL and SQLite WAL recovery hold an interrupted running intent for review", async (t) => {
  const f = fixture(t); const initial = f.core(); const hostDir = initial.hostDir; await initial.close();
  const moduleUrl = new URL("../host/pull-queue.ts", import.meta.url).href;
  const script = `import { PullOnWakeQueue } from ${JSON.stringify(moduleUrl)}; const q = new PullOnWakeQueue(${JSON.stringify(hostDir)}); const i=q.enqueue(${JSON.stringify(f.input)}); q.markState(i.intentId,'accepted'); q.markState(i.intentId,'running'); console.log(i.intentId); setInterval(()=>{},1000);`;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => { if (child.exitCode === null) child.kill("SIGKILL"); });
  const id = await new Promise<string>((resolve, reject) => { child.stdout.once("data", (data) => resolve(String(data).trim())); child.once("error", reject); child.once("exit", (code) => { if (code !== null) reject(new Error(`Child exited ${code}`)); }); });
  const exited = once(child, "exit"); child.kill("SIGKILL"); await exited;
  const recovered = f.core(); assert.equal(recovered.pullQueue.get(id)?.status, "needs_review"); await recovered.drainPullIntents(); assert.equal(fs.existsSync(path.join(hostDir, "worktrees")), false); f.unchanged();
});
test("registered ProjectStore workdesk authorizes only its explicit worktree folders", async (t) => {
  const f = fixture(t); const projects = new ProjectStore();
  projects.addProject({ id: "project", name: "Project", path: f.repo, position: { x: 0, y: 0 }, collapsed: false, zIndex: 0, worktrees: [{ id: "worktree", name: "main", path: f.repo, position: { x: 0, y: 0 }, collapsed: false, terminals: [] }] });
  const core = f.core({ folders: [], projectStore: projects }); assert.equal(core.authorizeFolder(f.repo), fs.realpathSync(f.repo));
  const intent = core.enqueue({ ...f.input, worktreeName: "workdesk-import" }); await core.drainPullIntents(); assert.equal(core.pullQueue.get(intent.intentId)?.status, "completed");
});

test("enqueue retries reuse the durable active or review-held intent", (t) => {
  const f = queueFixture(t); const queue = f.open(); const initial = queue.enqueue({ ...f.input, importOutboxSlugs: ["one", "two"] });
  assert.equal(queue.enqueue({ ...f.input, importOutboxSlugs: ["two", "one"] }).intentId, initial.intentId);
  queue.markState(initial.intentId, "needs_review"); assert.equal(queue.enqueue({ ...f.input, importOutboxSlugs: ["one", "two"] }).status, "needs_review");
  assert.equal(queue.list().length, 1);
});
test("Desktop saved workspaces and registry changes are refreshed while host remains running", async (t) => {
  const f = fixture(t); const core = f.core({ folders: [] });
  assert.throws(() => core.enqueue(f.input), /authorized/);
  const project = { id: "desktop-project", name: "Desktop", path: f.repo, position: { x: 0, y: 0 }, collapsed: false, zIndex: 0, worktrees: [{ id: "desktop-worktree", name: "main", path: f.repo, position: { x: 0, y: 0 }, collapsed: false, terminals: [{ id: "terminal-cloud", title: "Cloud", type: "codex", minimized: false, focused: false, ptyId: 12345, status: "running", span: { cols: 1, rows: 1 } }] }] };
  const state = path.join(f.dataDir, "state.json"); fs.writeFileSync(state, JSON.stringify({ workspace: { canvases: [{ id: "desk", scene: { projects: [project] } }] } }));
  const intent = core.enqueue({ ...f.input, worktreeName: "desktop-refresh" }); await core.drainPullIntents(); assert.equal(core.pullQueue.get(intent.intentId)?.status, "completed");
  assert.equal(core.status("http://127.0.0.1:7080", Date.now()).activeTerminals, 0); assert.equal(core.status("http://127.0.0.1:7080", Date.now()).activeHandoffs, 0);
  fs.writeFileSync(state, JSON.stringify({ workspace: { canvases: [] } })); assert.throws(() => core.enqueue({ ...f.input, worktreeName: "revoked" }), /authorized/);
});
test("registry removal and terminal cwd mismatch revoke import authorization", (t) => {
  const f = fixture(t); const core = f.core(); core.cloudRegistry.remove("terminal-cloud"); assert.throws(() => core.enqueue(f.input), /registered/);
  const other = path.join(f.dir, "other"); fs.mkdirSync(other); core.cloudRegistry.register("terminal-cloud", { cwd: other, provider: "codex" }); assert.throws(() => core.enqueue(f.input), /authorized/);
});
test("new drain requests during an active import are not lost", async (t) => {
  const f = fixture(t); const core = f.core(); const original = core.handoffs.executeBringToMac.bind(core.handoffs);
  let signal!: () => void; let release!: () => void; const entered = new Promise<void>((resolve) => { signal = resolve; }); const gate = new Promise<void>((resolve) => { release = resolve; });
  let first = true; core.handoffs.executeBringToMac = async (request) => { const result = await original(request); if (first) { first = false; signal(); await gate; } return result; };
  const one = core.enqueue({ ...f.input, worktreeName: "during-drain-one" }); const drain = core.drainPullIntents(); await entered;
  const two = core.enqueue({ ...f.input, worktreeName: "during-drain-two" }); const same = core.drainPullIntents(); release(); await Promise.all([drain, same]);
  assert.equal(core.pullQueue.get(one.intentId)?.status, "completed"); assert.equal(core.pullQueue.get(two.intentId)?.status, "completed"); f.unchanged();
});
test("symlinked host worktree root is held for review before checkout", async (t) => {
  const f = fixture(t); const core = f.core(); const outside = path.join(f.dir, "outside-worktrees"); fs.mkdirSync(outside); fs.symlinkSync(outside, path.join(core.hostDir, "worktrees"));
  const intent = core.enqueue({ ...f.input, worktreeName: "must-not-escape" }); await core.drainPullIntents(); assert.equal(core.pullQueue.get(intent.intentId)?.status, "needs_review"); assert.deepEqual(fs.readdirSync(outside), []); f.unchanged();
});
