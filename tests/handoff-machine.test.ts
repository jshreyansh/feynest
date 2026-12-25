import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { DatabaseSync } from "node:sqlite";
import { HandoffMachine, type HandoffEffect } from "../electron/cloud-sessions/handoff-machine";
import { HandoffService, validateMoveRequest, validateBringRequest, validateListRemoteBranchesRequest, validateHandoffId } from "../electron/cloud-sessions/handoff-service";
import { HANDOFF_STAGES, type HandoffRecordV1 } from "../shared/handoff-contract";
import { createInitialCloudExecution } from "../shared/execution-target";
import { git, gitText, snapshot, sha256 } from "../electron/cloud-sessions/handoff-snapshot";
import { validateCloudTerminalId, validateCloudLaunchRequest, validateCloudPatch } from "../electron/cloud-sessions/cloud-registry";

function temporary() { return fs.mkdtempSync(path.join(os.tmpdir(), "handoff-machine-")); }
function record(): HandoffRecordV1 { return { schema: "feynest/handoff/v1", handoffId: "machine-test", direction: "local_to_cloud", sourceTerminalId: "t1", provider: "codex", cwd: "/repo", stage: "preflight", status: "active", owner: "source", ownershipEpoch: 1, createdAt: 1, updatedAt: 1 }; }
function journal(t: any) { const dir = temporary(); const file = path.join(dir, "state.sqlite"); const machine = new HandoffMachine(file); t.after(() => { machine.close(); fs.rmSync(dir, { recursive: true, force: true }); }); machine.create(record()); return { dir, file, machine }; }
function write(repo: string, p: string, bytes: string | Buffer) { const file = path.join(repo, p); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes); }
function fixture() {
  const dir = temporary(); const repo = path.join(dir, "repo"); fs.mkdirSync(repo); git(repo, ["init", "-q", "-b", "main"]); git(repo, ["config", "user.name", "Fixture"]); git(repo, ["config", "user.email", "fixture@invalid"]); write(repo, "source.txt", "base\n"); write(repo, ".gitignore", "/artifacts/\n/.feynest/\n"); git(repo, ["add", "."]); git(repo, ["commit", "-qm", "base"]); return { dir, repo };
}
function service(t: any, extra: Partial<ConstructorParameters<typeof HandoffService>[0]> = {}) {
  const f = fixture(); let quiesced = 0;
  const execution = createInitialCloudExecution("cloud-t", { provider: "codex", cwd: f.repo });
  const s = new HandoffService({ journalFile: path.join(f.dir, "state.sqlite"), worktreeRoot: path.join(f.dir, "worktrees"), getExecution: () => execution, quiesce: async () => { quiesced++; }, ...extra });
  t.after(() => { s.close(); fs.rmSync(f.dir, { recursive: true, force: true }); });
  return { ...f, s, quiesced: () => quiesced, execution };
}
const request = (cwd: string) => ({ terminalId: "t1", cwd, provider: "codex" as const, goal: "Continue source", summary: "Ready for handoff" });

test("SQLite uses WAL and FULL durability, not an in-memory completion flag", (t) => {
  const f = journal(t); const db = new DatabaseSync(f.file);
  assert.equal((db.prepare("PRAGMA journal_mode").get() as any).journal_mode, "wal"); assert.equal((db.prepare("PRAGMA synchronous").get() as any).synchronous, 2); db.close();
  assert.equal(fs.statSync(f.file).mode & 0o777, 0o600);
});

test("all seven stages retain source ownership until committed receipt", (t) => {
  const { machine } = journal(t); const epoch = machine.claim("machine-test").ownershipEpoch; let notices = 0; const off = machine.onChange(() => { notices++; });
  for (const stage of HANDOFF_STAGES) { assert.equal(machine.get("machine-test")?.owner, "source"); const r = machine.advance("machine-test", epoch, stage, { key: `machine-test:${stage}` }); if (stage === "committed") { assert.equal(r.owner, "destination"); assert.equal(r.status, "committed"); } }
  off(); assert.equal(notices, 7); assert.deepEqual(machine.receipt("machine-test", "launching"), { key: "machine-test:launching" });
});

test("epochs fence two independent connections and stale callbacks", (t) => {
  const { machine, file } = journal(t); const other = new HandoffMachine(file); const old = machine.claim("machine-test").ownershipEpoch; const current = other.claim("machine-test").ownershipEpoch;
  assert.ok(current > old); assert.throws(() => machine.advance("machine-test", old, "preflight"), /Stale/); assert.equal(machine.get("machine-test")?.stage, "preflight"); other.close();
});

for (const target of ["preflight", "quiescing", "snapshotted", "pushed"] as const) test(`rollback at ${target} preserves source ownership and rejects old epochs`, (t) => {
  const { machine } = journal(t); for (const stage of HANDOFF_STAGES) { if (stage === target) break; machine.advance("machine-test", 1, stage); }
  const r = machine.rollback("machine-test", 1); assert.equal(r.owner, "source"); assert.equal(r.status, "rolled_back"); assert.equal(r.ownershipEpoch, 2); assert.throws(() => machine.advance("machine-test", 1, target), /Stale/);
});

test("launch and later rollback require confirmed destination cancellation", (t) => {
  const { machine } = journal(t); for (const stage of ["preflight", "quiescing", "snapshotted", "pushed"] as const) machine.advance("machine-test", 1, stage);
  assert.throws(() => machine.rollback("machine-test", 1), /not confirmed/); assert.equal(machine.rollback("machine-test", 1, true).owner, "source");
});

for (const stage of HANDOFF_STAGES) for (const point of ["before_effect", "after_effect", "after_journal"] as const) test(`crash recovery at ${stage}/${point} keeps stable effect keys`, async () => {
  const dir = temporary(); const file = path.join(dir, "state.sqlite"); let machine = new HandoffMachine(file);
  try {
    machine.create(record()); const seen = new Map<string, unknown>(); let crashed = false; let actualLaunches = 0;
    const effects = Object.fromEntries(HANDOFF_STAGES.map((s) => [s, ((ctx) => { if (!seen.has(ctx.key)) { if (s === "launching") actualLaunches++; seen.set(ctx.key, { key: ctx.key }); } return seen.get(ctx.key); }) satisfies HandoffEffect]));
    await assert.rejects(machine.run("machine-test", 1, effects, (s, p) => { if (!crashed && s === stage && p === point) { crashed = true; throw new Error("simulated crash"); } }), /simulated crash/);
    const saved = machine.get("machine-test")!; machine.close(); machine = new HandoffMachine(file);
    if (saved.status !== "committed") {
      const epoch = machine.claim("machine-test").ownershipEpoch;
      if (stage === "launching" && point === "after_effect") {
        await assert.rejects(machine.run("machine-test", epoch, effects), /outcome is unknown/); assert.equal(actualLaunches, 1); assert.equal(machine.get("machine-test")?.owner, "source");
        // An independent destination receipt is needed to reconcile this launch.
        machine.advance("machine-test", epoch, "launching", seen.get("machine-test:launching"));
      }
      await machine.run("machine-test", epoch, effects);
    }
    assert.equal(machine.get("machine-test")?.status, "committed"); assert.equal(actualLaunches, 1);
    for (const key of seen.keys()) assert.match(key, /^machine-test:(preflight|quiescing|snapshotted|pushed|launching|verified|committed)$/);
  } finally { machine.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("an async effect cannot commit after another claimant advances the epoch", async (t) => {
  const { machine } = journal(t); let release!: () => void; const wait = new Promise<void>((r) => { release = r; });
  const run = machine.run("machine-test", 1, { preflight: async () => { await wait; return null; } }); machine.claim("machine-test"); release(); await assert.rejects(run, /Stale/); assert.equal(machine.get("machine-test")?.stage, "preflight");
});

test("service prepares lossless snapshot, pauses source and does not invent a destination launch", async (t) => {
  const f = service(t); write(f.repo, "source.txt", "staged\n"); git(f.repo, ["add", "source.txt"]); write(f.repo, "source.txt", "working\n");
  const before = { index: sha256(fs.readFileSync(path.join(f.repo, ".git/index"))), status: git(f.repo, ["status", "--porcelain", "-z"]).toString("base64"), head: gitText(f.repo, ["rev-parse", "HEAD"]) };
  const result = await f.s.startMoveToCloud(request(f.repo)); assert.equal(result.ok, true); assert.equal(result.record?.stage, "pushed"); assert.equal(result.record?.owner, "source"); assert.equal(f.quiesced(), 1); assert.equal(f.s.sourceFrozen("t1"), true);
  assert.equal(sha256(fs.readFileSync(path.join(f.repo, ".git/index"))), before.index); assert.equal(git(f.repo, ["status", "--porcelain", "-z"]).toString("base64"), before.status); assert.equal(gitText(f.repo, ["rev-parse", "HEAD"]), before.head);
  const retry = await f.s.startMoveToCloud(request(f.repo)); assert.equal(retry.record?.handoffId, result.record?.handoffId); assert.equal(f.quiesced(), 1);
  const rolled = f.s.rollbackHandoff(result.record!.handoffId); assert.equal(rolled.ok, true); assert.equal(f.s.sourceFrozen("t1"), false); assert.equal(gitText(f.repo, ["rev-parse", result.record!.wipRef!]), result.record?.snapshotCommitOid);
});

test("service never persists a capsule containing a detected secret", async (t) => {
  const f = service(t); const req = request(f.repo); req.summary = "sk-" + "m".repeat(32); const result = await f.s.startMoveToCloud(req);
  assert.equal(result.ok, false); assert.equal(result.blockers?.[0].code, "secret_detected"); assert.equal(f.s.listHandoffs().length, 0); assert.equal(f.quiesced(), 0); assert.ok(!JSON.stringify(result).includes(req.summary));
});

test("push to a local bare origin is verified without checking out or changing source branch", async (t) => {
  const f = service(t); const bare = path.join(f.dir, "origin.git"); fs.mkdirSync(bare); git(bare, ["init", "--bare", "-q"]); git(f.repo, ["remote", "add", "origin", bare]);
  const head = gitText(f.repo, ["rev-parse", "HEAD"]); const result = await f.s.startMoveToCloud({ ...request(f.repo), pushRemote: true }); assert.equal(result.ok, true); assert.ok(result.record?.remoteBranch);
  assert.equal(gitText(bare, ["rev-parse", `refs/heads/${result.record!.remoteBranch}`]), result.record?.snapshotCommitOid); assert.equal(gitText(f.repo, ["rev-parse", "HEAD"]), head);
});

test("missing or failed push rolls back source ownership and retains WIP evidence", async (t) => {
  const f = service(t); const result = await f.s.startMoveToCloud({ ...request(f.repo), pushRemote: true }); assert.equal(result.ok, false); assert.equal(result.record?.status, "rolled_back"); assert.equal(result.record?.owner, "source"); assert.equal(result.blockers?.[0].code, "no_remote"); assert.ok(result.record?.wipRef); assert.equal(gitText(f.repo, ["rev-parse", result.record!.wipRef!]), result.record?.snapshotCommitOid);
});

test("only a verified injected launcher can commit destination ownership", async (t) => {
  const keys: string[] = []; const f = service(t, { launchDestination: async (_request, record, context) => { assert.equal(record.owner, "source"); keys.push(context.key); return { verified: true, targetTerminalId: "cloud-destination" }; } });
  const result = await f.s.startMoveToCloud(request(f.repo)); assert.equal(result.record?.status, "committed"); assert.equal(result.record?.owner, "destination"); assert.deepEqual(keys, [`${result.record?.handoffId}:launching`]); assert.equal(f.s.rollbackHandoff(result.record!.handoffId).ok, false);
});

test("ambiguous destination launch is fenced, cannot roll back and is never automatically retried", async (t) => {
  let launches = 0; const f = service(t, { launchDestination: async () => { launches++; throw new Error("mutation outcome unknown"); } });
  const first = await f.s.startMoveToCloud(request(f.repo)); assert.equal(first.ok, false); assert.equal(first.record?.stage, "launching"); assert.equal(first.record?.owner, "source"); assert.equal(f.s.rollbackHandoff(first.record!.handoffId).ok, false);
  assert.equal((await f.s.startMoveToCloud(request(f.repo))).ok, false); assert.equal(launches, 1);
});

test("Bring to Mac pins commit, computes divergence and imports into a fresh isolated worktree without merging main", async (t) => {
  const f = service(t); write(f.repo, ".feynest/outbox/demo/index.html", "artifact");
  const snap = snapshot({ repo: f.repo, handoffId: "return-test", outboxSlug: "demo", capsule: { schema: "feynest/handoff-capsule/v1", handoffId: "return-test", sourceTerminalId: "t1", provider: "codex", goal: "Review", summary: "Ready", createdAt: 1 } });
  write(f.repo, "source.txt", "local dirty work\n"); const before = git(f.repo, ["status", "--porcelain", "-z"]).toString("base64"); const head = gitText(f.repo, ["rev-parse", "HEAD"]);
  const preflight = f.s.preflightBringToMac({ terminalId: "cloud-t", cwd: f.repo, commitOid: snap.commit }); assert.equal(preflight.ok, true); assert.equal(preflight.aheadCount, 2); assert.equal(preflight.behindCount, 0); assert.equal(preflight.lastPushedAt, null); assert.equal(preflight.canCancelRemoteTurn, false); assert.ok(preflight.warnings.some((w) => w.code === "remote_cancel_unproven"));
  const result = await f.s.executeBringToMac({ terminalId: "cloud-t", cwd: f.repo, commitOid: snap.commit, mode: "isolated_worktree", importOutboxSlugs: ["demo"] }); assert.equal(result.ok, true); assert.ok(result.worktreePath); assert.equal(gitText(result.worktreePath!, ["rev-parse", "HEAD"]), snap.commit);
  assert.equal(gitText(f.repo, ["rev-parse", "HEAD"]), head); assert.equal(git(f.repo, ["status", "--porcelain", "-z"]).toString("base64"), before); assert.equal(fs.readFileSync(path.join(f.repo, "artifacts/demo/index.html"), "utf8"), "artifact");
});

test("artifacts_only and keep_branch never switch the main checkout", async (t) => {
  const f = service(t); const oid = gitText(f.repo, ["rev-parse", "HEAD"]);
  const artifact = await f.s.executeBringToMac({ terminalId: "cloud-t", cwd: f.repo, commitOid: oid, mode: "artifacts_only" }); assert.equal(artifact.ok, true); assert.equal(artifact.worktreePath, undefined);
  const branch = await f.s.executeBringToMac({ terminalId: "cloud-t", cwd: f.repo, commitOid: oid, mode: "keep_branch" }); assert.equal(branch.ok, true); assert.ok(branch.branch); assert.equal(gitText(f.repo, ["branch", "--show-current"]), "main");
});

test("Claude bring warnings distinguish Git import from quota-consuming teleport", (t) => {
  const f = service(t); if (f.execution.location.kind === "vendor_cloud") f.execution.location.provider = "claude";
  const result = f.s.preflightBringToMac({ terminalId: "cloud-t", cwd: f.repo, commitOid: gitText(f.repo, ["rev-parse", "HEAD"]) }); assert.equal(result.canCancelRemoteTurn, false); assert.ok(result.warnings.some((w) => w.code === "claude_quota_turn"));
});

function ipcHarness(t: any) {
  const dir = temporary(); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = fs.readFileSync(new URL("../electron/main.ts", import.meta.url), "utf8"); const senderBlock = source.slice(source.indexOf("  const cloudSender ="), source.indexOf("  const claudeOperation =")); const handlersBlock = source.slice(source.indexOf("  const scopedHandoff ="), source.indexOf("  // Cloud handoff IPC registration ends here."));
  const frame = {}, contents = { mainFrame: frame }; const handlers = new Map<string, (...args: any[]) => any>(); let calls = 0;
  const stored = { ...record(), cwd: dir };
  const context = { fs, path, mainWindow: { isDestroyed: () => false, webContents: contents }, ipcMain: { handle: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn) },
    statePersistence: { workdeskFolders: () => [dir] }, resolveRegisteredWorktree: async () => ({ ok: false }), validateMoveRequest, validateBringRequest, validateListRemoteBranchesRequest, validateHandoffId,
    handoffService: { preflightMoveToCloud: (r: any) => { calls++; return r; }, startMoveToCloud: (r: any) => { calls++; return r; }, getHandoff: () => stored, listHandoffs: () => [stored], rollbackHandoff: () => { calls++; return { ok: true }; }, preflightBringToMac: (r: any) => { calls++; return r; }, listRemoteBranches: (r: any) => { calls++; return { ok: true, defaultBranch: "main", remoteUrl: null, branches: [], ...r }; }, executeBringToMac: (r: any) => { calls++; return r; } },
  };
  return { dir, context, handlers, block: senderBlock + handlersBlock, event: { sender: contents, senderFrame: frame }, calls: () => calls };
}

test("all eight actual handoff IPC handlers reject foreign senders and non-main frames", async (t) => {
  const ts = await import("typescript"); const h = ipcHarness(t); vm.runInNewContext(ts.transpile(h.block, { target: ts.ScriptTarget.ES2022 }), h.context); assert.equal(h.handlers.size, 8);
  for (const [name, handler] of h.handlers) for (const event of [{ sender: {}, senderFrame: {} }, { sender: h.event.sender, senderFrame: {} }]) await assert.rejects(Promise.resolve().then(() => handler(event)), /app window/, name);
  assert.equal(h.calls(), 0);
});

test("actual IPC validates selectors and workdesk scope before invoking service", async (t) => {
  const ts = await import("typescript"); const h = ipcHarness(t); vm.runInNewContext(ts.transpile(h.block, { target: ts.ScriptTarget.ES2022 }), h.context);
  const move = h.handlers.get("cloudHandoff:startMoveToCloud")!; const bring = h.handlers.get("cloudHandoff:executeBringToMac")!;
  await assert.rejects(move(h.event, { ...request(h.dir), command: "arbitrary" }), /Unknown/); await assert.rejects(move(h.event, request(os.tmpdir())), /registered/);
  await assert.rejects(bring(h.event, { terminalId: "t1", cwd: h.dir, commitOid: "HEAD", mode: "artifacts_only" }), /pinned/); await assert.rejects(bring(h.event, { terminalId: "t1", cwd: h.dir, commitOid: "a".repeat(40), mode: "isolated_worktree", worktreeName: "../escape" }), /Invalid worktree/);
  assert.equal(h.calls(), 0); assert.equal((await move(h.event, request(h.dir))).cwd, fs.realpathSync(h.dir)); assert.equal(h.calls(), 1);
  assert.equal((await h.handlers.get("cloudHandoff:listHandoffs")!(h.event)).length, 1); assert.equal((await h.handlers.get("cloudHandoff:getHandoff")!(h.event, "machine-test")).cwd, h.dir);
});

test("strict validators reject arbitrary keys, duplicate paths and overwrite approvals outside selection", () => {
  for (const req of [{ ...request("/repo"), untrackedAllow: ["../escape"] }, { ...request("/repo"), untrackedAllow: ["a", "a"] }, { ...request("/repo"), pushRemote: "yes" }]) assert.throws(() => validateMoveRequest(req, true));
  assert.throws(() => validateBringRequest({ terminalId: "t1", cwd: "/repo", commitOid: "a".repeat(40), mode: "artifacts_only", importOutboxSlugs: ["demo"], overwriteExistingArtifacts: ["other"] }, true));
});

test("concurrent identical requests join one capture and differing requests cannot hijack it", async (t) => {
  let release!: () => void; const wait = new Promise<void>((r) => { release = r; }); let captures = 0;
  const f = service(t, { quiesce: async () => { captures++; await wait; } });
  const first = f.s.startMoveToCloud(request(f.repo)); const same = f.s.startMoveToCloud(request(f.repo)); assert.equal(same, first);
  const different = await f.s.startMoveToCloud({ ...request(f.repo), goal: "Different task" }); assert.equal(different.ok, false);
  const otherSource = await f.s.startMoveToCloud({ ...request(f.repo), terminalId: "t2" }); assert.equal(otherSource.ok, false);
  release(); assert.equal((await first).ok, true); assert.equal(captures, 1);
});

test("Bring overwrite preflight refuses before creating a worktree or replacing local artifact", async (t) => {
  const f = service(t); write(f.repo, ".feynest/outbox/demo/index.html", "cloud"); write(f.repo, "artifacts/demo/index.html", "local");
  const snap = snapshot({ repo: f.repo, handoffId: "overwrite-test", outboxSlug: "demo", capsule: { schema: "feynest/handoff-capsule/v1", handoffId: "overwrite-test", sourceTerminalId: "t1", provider: "codex", goal: "Review", summary: "Ready", createdAt: 1 } });
  const before = f.s.listHandoffs().length;
  const result = await f.s.executeBringToMac({ terminalId: "cloud-t", cwd: f.repo, commitOid: snap.commit, mode: "isolated_worktree", importOutboxSlugs: ["demo"] });
  assert.equal(result.ok, false); assert.equal(f.s.listHandoffs().length, before); assert.equal(fs.readFileSync(path.join(f.repo, "artifacts/demo/index.html"), "utf8"), "local"); assert.equal(fs.existsSync(path.join(f.dir, "worktrees")), false);
});

test("renderer destination binding commits only after a real session ID and refuses a duplicate destination", async (t) => {
  const f = service(t); const bare = path.join(f.dir, "origin.git"); fs.mkdirSync(bare); git(bare, ["init", "--bare", "-q"]); git(f.repo, ["remote", "add", "origin", bare]);
  const prepared = await f.s.startMoveToCloud({ ...request(f.repo), pushRemote: true }); const r = prepared.record!;
  const launch = { provider: "codex" as const, cwd: f.repo, prompt: `Fetch ${r.remoteBranch} at ${r.snapshotCommitOid}` };
  assert.equal(f.s.bindDestination("destination-1", launch), r.handoffId); assert.equal(f.s.getHandoff(r.handoffId)?.stage, "launching"); assert.equal(f.s.getHandoff(r.handoffId)?.owner, "source");
  assert.throws(() => f.s.bindDestination("destination-2", launch), /already bound/); assert.equal(f.s.rollbackHandoff(r.handoffId).ok, false);
  const execution = createInitialCloudExecution("destination-1", launch); f.s.observeDestination("destination-1", execution); assert.equal(f.s.getHandoff(r.handoffId)?.owner, "source");
  if (execution.location.kind === "vendor_cloud") execution.location.cloudSessionId = "real-thread-id";
  f.s.observeDestination("destination-1", execution); assert.equal(f.s.getHandoff(r.handoffId)?.status, "committed"); assert.equal(f.s.getHandoff(r.handoffId)?.owner, "destination");
  assert.throws(() => f.s.bindDestination("destination-2", launch), /already bound/);
});

test("local bundle is a separate repository containing only the pinned safe graph and selected files", async (t) => {
  const f = service(t); write(f.repo, "keep.txt", "selected"); write(f.repo, ".env", "PRIVATE=excluded"); write(f.repo, "draft.txt", "not selected");
  const head = gitText(f.repo, ["rev-parse", "HEAD"]); const tempIndex = path.join(f.dir, "private-index"); const env = { GIT_INDEX_FILE: tempIndex }; git(f.repo, ["read-tree", head], undefined, env);
  const privateBlob = git(f.repo, ["hash-object", "-w", "--stdin"], "PRIVATE=other-branch").toString().trim(); git(f.repo, ["update-index", "--add", "--cacheinfo", "100644", privateBlob, ".env"], undefined, env);
  const privateTree = git(f.repo, ["write-tree"], undefined, env).toString().trim(); const privateCommit = git(f.repo, ["commit-tree", privateTree, "-p", head], "Other branch\n").toString().trim(); git(f.repo, ["update-ref", "refs/heads/private", privateCommit]);
  const moved = await f.s.startMoveToCloud({ ...request(f.repo), provider: "claude", untrackedAllow: ["keep.txt"], useLocalBundle: true }); assert.equal(moved.ok, true);
  const launch = { provider: "claude" as const, cwd: f.repo, prompt: "Continue source\nReady for handoff", useLocalBundle: true }; f.s.bindDestination("bundle-t", launch);
  const bundle = f.s.bundleCheckout("bundle-t", f.repo); assert.notEqual(bundle, f.repo); assert.equal(gitText(bundle, ["rev-parse", "HEAD"]), moved.record?.snapshotCommitOid);
  assert.equal(fs.existsSync(path.join(bundle, "keep.txt")), true); assert.equal(fs.existsSync(path.join(bundle, ".env")), false); assert.equal(fs.existsSync(path.join(bundle, "draft.txt")), false);
  assert.throws(() => git(bundle, ["cat-file", "-e", privateCommit])); assert.equal(gitText(f.repo, ["rev-parse", "HEAD"]), head);
  write(bundle, "source.txt", "edited after preparation"); assert.throws(() => f.s.bundleCheckout("bundle-t", f.repo), /changed/);
});
