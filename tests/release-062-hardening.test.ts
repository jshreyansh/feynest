import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ApiServer } from "../electron/api-server.ts";
import { DelegationLifecycle, restartWakes } from "../electron/delegation-lifecycle.ts";
import { DelegationStore } from "../electron/delegation-store.ts";
import { verificationEnv, verifyWorktreeMerge } from "../electron/merge-verifier.ts";
import { NodeWatches } from "../electron/node-watches.ts";
import { terminalCredentials } from "../electron/terminal-credentials.ts";
import { WorkdeskReplyTracker, type PendingWorkdeskReply } from "../electron/workdesk-bridge/reply-tracker.ts";
import type { AgentActivity } from "../shared/agent-activity.ts";
import type { DelegationTerminal } from "../electron/delegation-policy.ts";
import { listPackTools, packCanWrite } from "../shared/mcp-tool-packs.ts";

/** What the 0.62.0 audit found in the delegation kernel, each as it was found. */

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "r062-")));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function until(what: string, check: () => boolean, ms = 3_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) assert.fail(`Timed out waiting for: ${what}`);
    await sleep(5);
  }
}

// ── P1-8: a delegation follows its worker ───────────────────────────

const act = (turn: "active" | "waiting_human" | "ended", over: { outcome?: string; jobs?: number; life?: string } = {}): AgentActivity => ({
  life: over.life ?? "live",
  turn: turn === "ended" ? { state: "ended", outcome: over.outcome ?? "completed", at: 1 } : { state: turn, since: 1 },
  work: { state: over.jobs ? "holding" : "none", jobs: over.jobs ?? 0 },
}) as unknown as AgentActivity;

function lifecycle(over: { activity?: () => AgentActivity | null } = {}) {
  const state: { activity: AgentActivity | null } = { activity: act("active") };
  const did: string[] = [];
  let life: DelegationLifecycle;
  const store = new DelegationStore({ onGuardrailTrip: (trip) => life.guardrailTripped(trip) });
  life = new DelegationLifecycle({
    store,
    activityOf: over.activity ?? (() => state.activity),
    interrupt: (id) => did.push(`interrupt ${id}`),
    terminate: (id) => did.push(`terminate ${id}`),
    settleMs: 15, recheckMs: 15, stopGraceMs: 30,
  });
  const begin = (extra = {}) => store.beginAttempt({ kind: "worker", workdeskId: "d", subscriberId: "m", targetId: "w", targetTitle: "W", ...extra });
  const see = (activity: AgentActivity, ...kinds: string[]) => {
    state.activity = activity;
    life.observe("w", activity, kinds.map((kind) => ({ kind })) as never);
  };
  const now = () => store.list({ targetId: "w" })[0].state;
  return { store, life, state, did, begin, see, now };
}

test("P1-8: queued, running, needs you, running, finished with its process still open, then told", async () => {
  const h = lifecycle();
  const rec = h.begin({ initialState: "queued" });
  assert.equal(h.now(), "queued");
  h.see(act("active"), "turn_started");
  assert.equal(h.now(), "running");
  h.see(act("waiting_human"));
  assert.equal(h.now(), "waiting_human");
  h.see(act("active"));
  assert.equal(h.now(), "running");
  h.see(act("ended"), "turn_completed");
  await until("it to finish", () => h.now() === "completed");
  assert.deepEqual(h.did, [], "a finished worker isn't stopped");
  h.life.delivered([{ subscriberId: "someone-else", targetId: "w" }]);
  assert.equal(h.now(), "completed");
  h.life.delivered([{ subscriberId: "m", targetId: "w" }]);
  assert.equal(h.now(), "acknowledged");

  // A turn nobody who delegated asked for doesn't open it again.
  h.see(act("active"), "turn_started");
  assert.equal(h.now(), "acknowledged");
  h.see(act("ended"), "turn_completed");
  assert.equal(h.now(), "acknowledged");

  // More work from its delegator is a new attempt, and the process closing later ends nothing twice.
  h.life.prompted("m", "w", undefined, false);
  h.see(act("active"), "turn_started");
  assert.equal(h.now(), "running");
  assert.equal(h.store.get(rec.delegationId)!.attemptNumber, 2);
  h.see(act("ended"), "turn_completed");
  await until("it to finish again", () => h.now() === "completed");
  h.life.exited("w", 1);
  assert.equal(h.now(), "completed");
});

test("P1-8: a worker that left a job running hasn't finished, and an error or a stop isn't a success", async () => {
  const h = lifecycle();
  h.begin();
  h.see(act("ended", { jobs: 1 }), "turn_completed");
  await sleep(60);
  assert.equal(h.now(), "running");
  h.state.activity = act("ended");
  await until("it to finish", () => h.now() === "completed");

  for (const outcome of ["error", "aborted"]) {
    const bad = lifecycle();
    bad.begin();
    bad.see(act("ended", { outcome }), outcome === "error" ? "errored" : "turn_completed");
    await until("it to fail", () => bad.now() === "failed");
  }
});

test("P1-8: the turn limit counts real turns, trips once, fails the work and stops the worker", async () => {
  const h = lifecycle();
  h.begin({ maxTurns: 2 });
  h.see(act("ended", { jobs: 1 }), "turn_completed");
  h.see(act("active"), "turn_started");
  assert.equal(h.now(), "running");
  h.see(act("ended", { jobs: 1 }), "turn_completed");
  assert.equal(h.now(), "failed");
  assert.match(h.store.list()[0].error!, /turn limit \(2\/2/);
  // The next turn, which the job was about to start, is stopped too.
  h.see(act("active"), "turn_started");
  assert.deepEqual(h.did, ["interrupt w"]);
  assert.equal(h.now(), "failed");
});

test("P1-8: the duration limit interrupts, then ends a process that ignores it", async () => {
  const h = lifecycle();
  h.begin({ maxDurationMs: 1 });
  h.see(act("active"));
  h.store.checkGuardrails(Date.now() + 10);
  assert.deepEqual(h.did, ["interrupt w"]);
  await until("it to be ended", () => h.did.length === 2);
  assert.deepEqual(h.did, ["interrupt w", "terminate w"]);
  assert.equal(h.now(), "failed");
});

test("P1-8: cancel stops the worker, late results change nothing, and one that finished can't be cancelled", async () => {
  const h = lifecycle();
  const rec = h.begin();
  assert.equal(h.life.cancel(rec.delegationId, "No longer needed"), true);
  assert.deepEqual(h.did, ["interrupt w"]);
  h.see(act("ended", { outcome: "aborted" }), "turn_completed");
  await sleep(60);
  assert.deepEqual(h.did, ["interrupt w"], "it stopped, so its process stays");
  h.life.exited("w", 0);
  assert.equal(h.now(), "cancelled");
  assert.deepEqual(h.store.completeAttempt(rec.delegationId, rec.attemptId, { ok: true }), { accepted: false, reason: "cancelled" });
  h.see(act("active"), "turn_started");
  assert.equal(h.now(), "cancelled", "a cancelled one isn't started again");

  const done = lifecycle();
  const finished = done.begin();
  done.store.completeAttempt(finished.delegationId, finished.attemptId, { ok: true, summary: "Built it" });
  assert.equal(done.life.cancel(finished.delegationId, "x"), false);
  assert.equal(done.now(), "completed");
  assert.equal(done.store.get(finished.delegationId)!.outcomeSummary, "Built it");
  assert.deepEqual(done.did, []);
});

test("P1-8: a late success can't turn a failure round", () => {
  const h = lifecycle();
  const rec = h.begin();
  h.life.exited("w", 9);
  assert.equal(h.now(), "failed");
  assert.deepEqual(h.store.completeAttempt(rec.delegationId, rec.attemptId, { ok: true }), { accepted: false, reason: "already_completed" });
  assert.deepEqual(h.store.completeByTarget("w", { ok: true }), []);
  assert.equal(h.now(), "failed");
});

test("P1-8: main sends activity, exits, deliveries and cancels through the lifecycle", () => {
  const main = fs.readFileSync(new URL("../electron/main.ts", import.meta.url), "utf8");
  assert.match(main, /delegationLifecycle\.observe\(terminalId, act, changes\)/);
  assert.match(main, /delegationLifecycle\.exited\(terminalId, exitCode\)/);
  assert.match(main, /delegationLifecycle\.delivered\(items\)/);
  assert.match(main, /delegationLifecycle\.guardrailTripped\(trip\)/);
  assert.match(main, /return \{ ok: delegationLifecycle\.cancel\(/);
  assert.doesNotMatch(main, /delegationStore\.(cancelAttempt|completeByTarget)\(/);
});

// ── Repositories ────────────────────────────────────────────────────

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
let repos = 0;
function repository(): string {
  const repo = path.join(root, `repo${repos++}`);
  fs.mkdirSync(path.join(repo, "packages", "app"), { recursive: true });
  git(repo, "init", "-qb", "main");
  fs.writeFileSync(path.join(repo, "a.txt"), "base\n");
  fs.writeFileSync(path.join(repo, "packages", "app", "b.txt"), "b\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  return repo;
}
function worktree(repo: string, name: string, commit = true): string {
  const at = path.join(repo, ".worktrees", name);
  git(repo, "worktree", "add", "-qb", name, at);
  if (commit) {
    fs.writeFileSync(path.join(at, `${name}.txt`), name);
    git(at, "add", ".");
    git(at, "commit", "-qm", name);
  }
  return at;
}

// ── P1-10, P1-11 and the merge check's P2s ──────────────────────────

test("P1-10: a worktree with uncommitted work isn't said to merge: its files are named and nothing runs", async () => {
  const repo = repository();
  const at = worktree(repo, "wip");
  fs.writeFileSync(path.join(at, "new file.js"), "syntax error(((");
  fs.writeFileSync(path.join(at, "a.txt"), "edited");
  git(at, "mv", "wip.txt", "renamed.txt");
  const marker = path.join(root, "ran-dirty");
  const before = git(repo, "worktree", "list");
  const res = await verifyWorktreeMerge({ repoPath: repo, worktreePath: at, verifyCommand: `touch '${marker}'` });
  assert.equal(res.ok, false);
  assert.equal(res.dirtyWorktree, true);
  assert.equal(res.verifyRan, false);
  assert.deepEqual([...res.uncommittedFiles!].sort(), ["a.txt", "new file.js", "renamed.txt"]);
  assert.match(res.error!, /commit/i);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(git(repo, "worktree", "list"), before);

  git(at, "add", ".");
  git(at, "commit", "-qm", "all of it");
  const clean = await verifyWorktreeMerge({ repoPath: repo, worktreePath: at });
  assert.equal(clean.ok, true);
  assert.equal(clean.dirtyWorktree ?? false, false);
});

test("P1-11: a check that runs over is stopped with everything it started, near its limit", async () => {
  const repo = repository();
  const at = worktree(repo, "slow");
  const pids = path.join(root, "pids");
  const began = Date.now();
  const res = await verifyWorktreeMerge({
    repoPath: repo, worktreePath: at, timeoutMs: 1_000,
    verifyCommand: `trap '' TERM; (trap '' TERM; sh -c 'echo $PPID' >> '${pids}'; while :; do sleep 0.1; done) & echo started; while :; do sleep 0.1; done`,
  });
  const took = Date.now() - began;
  assert.equal(res.timedOut, true);
  assert.equal(res.ok, false);
  assert.match(res.outputTail, /started/);
  assert.ok(took < 3_000, `took ${took} ms`);
  for (const pid of fs.readFileSync(pids, "utf8").trim().split("\n").map(Number)) {
    await until(`${pid} to be gone`, () => { try { process.kill(pid, 0); return false; } catch { return true; } });
  }
});

test("merge check: a branch that reads as an option is refused, and the repository's hooks don't run", async () => {
  const repo = repository();
  const at = worktree(repo, "hooked");
  const marker = path.join(root, "hook-ran");
  for (const hook of ["post-checkout", "pre-merge-commit", "post-merge", "commit-msg", "prepare-commit-msg", "reference-transaction"]) {
    fs.writeFileSync(path.join(repo, ".git", "hooks", hook), `#!/bin/sh\necho ${hook} >> '${marker}'\n`, { mode: 0o755 });
  }
  const res = await verifyWorktreeMerge({ repoPath: repo, worktreePath: at, targetBranch: "main" });
  assert.equal(res.ok, true, res.error);
  assert.equal(fs.existsSync(marker), false);
  for (const targetBranch of ["-f", "--orphan=x", " --detach"]) {
    const bad = await verifyWorktreeMerge({ repoPath: repo, worktreePath: at, targetBranch });
    assert.equal(bad.ok, false);
    assert.equal(bad.verifyRan, false);
    assert.match(bad.error!, /branch/i);
  }
});

test("merge check: the command doesn't get what lets a process act as Feynest", async () => {
  assert.deepEqual(
    verificationEnv({ PATH: "/bin", FEYNEST_TERMINAL_TOKEN: "s", TACIT_X: "s", ELECTRON_RUN_AS_NODE: "1", AXIOM_Y: "s", feynest_socket: "s" }),
    { PATH: "/bin", CI: "1" },
  );
  const repo = repository();
  const at = worktree(repo, "env");
  process.env.FEYNEST_TERMINAL_TOKEN = "top-secret";
  try {
    const res = await verifyWorktreeMerge({ repoPath: repo, worktreePath: at, verifyCommand: "env" });
    assert.equal(res.ok, true);
    assert.doesNotMatch(res.outputTail, /top-secret|FEYNEST_/);
    assert.match(res.outputTail, /CI=1/);
  } finally {
    delete process.env.FEYNEST_TERMINAL_TOKEN;
  }
});

// ── P1-9: a spawn is settled before anything is made ────────────────

function api(t: { after(fn: () => void): void }, folder: string, opts: { cap?: number; open?: () => object | undefined; authorize?: () => Promise<void>; copyFilesFor?: (repo: string) => Promise<string[]> } = {}) {
  const terminals = new Map<string, DelegationTerminal>();
  const log: string[] = [];
  const packs = new Map<string, string>();
  const cancelled: string[] = [];
  const delegations = new DelegationStore();
  const add = (id: string, parent?: string, manager = false, workdesk = "desk") => {
    const terminal = { id, type: "codex", here: true, manager, workdesk, worktree: folder, origin: parent ? "agent" : "user", openedBy: parent, autoApprove: false } as DelegationTerminal;
    terminals.set(id, terminal);
    return terminal;
  };
  add("root"); add("manager", undefined, true); add("other"); add("far-manager", undefined, true, "elsewhere");
  const wire = fs.mkdtempSync(path.join(root, "api-"));
  const server = new ApiServer({
    getWindow: () => null, wireStatePath: path.join(wire, "wire.json"), workerCaps: { terminals: opts.cap ?? 8, browsers: 8 },
    nodeEvents: { append() {} }, telemetryService: { getTerminalSnapshot: () => null },
    recordDecision() {}, recordAgentPrompt() {}, delegations,
    authorizeWorkerLaunch: opts.authorize,
    copyFilesFor: opts.copyFilesFor,
    registerToolPack: (id: string, pack: string | null) => {
      log.push(pack ? `pack ${pack}` : "pack gone");
      if (pack) packs.set(id, pack); else packs.delete(id);
    },
    cancelDelegation: (id: string, reason: string) => { cancelled.push(id); return delegations.cancelAttempt(id, reason); },
    projectScanner: { listWorktrees: () => [] },
    watches: { notePromptSent() {}, episodeOf: () => undefined, register: () => ({ watch_id: "w", state: "watching", confidence: "full" }) },
  } as never);
  const internal = server as unknown as Record<string, any>;
  internal.taskTerminal = async (id: string) => terminals.get(id) ?? null;
  internal.findNode = async (id: string) => (terminals.has(id) ? { id, kind: "terminal", startedBy: "user", terminalType: "codex", ptyId: 1 } : null);
  internal.submitToTerminal = async () => ({ ok: true });
  internal.terminalBusyState = async () => "idle";
  internal.reachesAgent = async () => false;
  internal.execRenderer = async (script: string) => {
    const call = /window\.__tcApi\.(\w+)\((.*)\)$/.exec(script)!;
    const args = JSON.parse(`[${call[2]}]`);
    switch (call[1]) {
      case "workdeskManager": return { here: true, manager: "Manager" };
      case "isWorkspaceManager": return terminals.get(args[0])?.manager === true;
      case "getActiveCanvasId": return "desk";
      case "countManagerWorkers": return { terminals: [...terminals.values()].filter((x) => x.origin === "agent").length, browsers: 0 };
      case "getProjects": return [{ id: "p", path: folder, worktrees: [{ id: "w", path: folder }] }];
      case "syncWorktrees": return null;
      case "spawnTerminal": {
        log.push("open");
        const refused = opts.open?.();
        if (refused) return refused;
        add(args[0].newTerminalId, args[0].requesterTerminalId);
        return { ok: true, id: args[0].newTerminalId, name: args[0].name, folder: args[0].folder ?? folder };
      }
      default: throw new Error(`Unexpected renderer operation ${call[1]}`);
    }
  };
  const post = (actor: string | null, pathname: string, body: unknown = {}) => internal.route("POST", pathname, new URL(`http://localhost${pathname}`), body, actor);
  const spawn = (actor: string, body: object) => post(actor, `/terminal/${actor}/spawn-terminal`, { type: "codex", prompt: "Do it", ...body });
  t.after(() => server.stop());
  return { server, internal, terminals, log, packs, cancelled, delegations, post, spawn, add };
}
const left = (repo: string) => ({ worktrees: git(repo, "worktree", "list").trim().split("\n").length, branches: git(repo, "branch").trim().split("\n").length, status: git(repo, "status", "--porcelain") });

test("P1-9: a denied spawn leaves no worktree, branch, pack or record, whichever check refuses it", async (t) => {
  const repo = repository();
  const before = left(repo);
  const elsewhere = repository();
  const elsewhereBefore = left(elsewhere);
  const cases: Array<[string, Parameters<typeof api>[2], string, object]> = [
    ["the worker limit", { cap: 0 }, "manager", {}],
    ["the permission check", { authorize: async () => { throw Object.assign(new Error("denied"), { status: 403 }); } }, "manager", {}],
    ["a folder that isn't the workdesk's", {}, "manager", { folder: elsewhere }],
    ["the window", { open: () => ({ ok: false, reason: "no", code: "not_a_workdesk_folder" }) }, "manager", {}],
    ["the window failing", { open: () => { throw new Error("gone"); } }, "manager", {}],
  ];
  for (const [why, opts, actor, body] of cases) {
    const h = api(t, repo, opts);
    await assert.rejects(h.spawn(actor, { isolate: "worktree", role: "implementor", ...body }), why);
    assert.deepEqual(left(repo), before, why);
    assert.equal(h.packs.size, 0, why);
    assert.equal(h.delegations.list().length, 0, why);
  }
  assert.deepEqual(left(elsewhere), elsewhereBefore);
  const child = api(t, repo);
  child.add("kid", "manager");
  await assert.rejects(child.spawn("kid", { isolate: "worktree" }), (e: { status?: number }) => e.status === 403);
  assert.deepEqual(left(repo), before);
});

test("P1-9: the tool pack is in place before the worker opens", async (t) => {
  const h = api(t, repository());
  const res = await h.spawn("manager", { role: "reviewer" });
  assert.deepEqual(h.log, ["pack reviewer", "open"]);
  assert.equal(h.packs.get(res.id), "reviewer");
  assert.equal(h.delegations.get(res.delegation_id)!.toolPack, "reviewer");
});

test("P1-9: from a subfolder the repository is found, and a second writer in it gets a worktree that says what it lacks", async (t) => {
  const repo = repository();
  const h = api(t, path.join(repo, "packages", "app"));
  const first = await h.spawn("manager", { role: "implementor", name: "One" });
  assert.equal(first.isolation_mode, "shared_single_writer");
  fs.writeFileSync(path.join(repo, "a.txt"), "not committed\n");
  const second = await h.spawn("manager", { role: "implementor", name: "Two" });
  assert.equal(second.isolation_mode, "worktree");
  assert.ok(second.worktree_path.startsWith(path.join(repo, ".worktrees")), second.worktree_path);
  assert.match(second.checkout_warning, /1 uncommitted file\(s\).*a\.txt/);
});

test("isolation that can't be had starts nothing and leaves nothing, unless sharing is asked for", async (t) => {
  const repo = repository();
  const h = api(t, repo);
  await assert.rejects(h.spawn("manager", { isolate: "worktre" }), (e: { status?: number; code?: string }) => e.status === 400 && e.code === "invalid_isolate");
  await h.spawn("manager", { role: "implementor", name: "One" });
  // Fails after git has made the branch and the folder.
  const hook = path.join(repo, ".git", "hooks", "post-checkout");
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const before = { ...left(repo), records: h.delegations.list().length, terminals: h.terminals.size };
  await assert.rejects(h.spawn("manager", { role: "implementor", name: "Two" }), (e: { status?: number; code?: string; message: string }) => {
    assert.match(e.message, /Nothing was started.*isolate: "shared"/);
    return e.status === 409 && e.code === "isolation_failed";
  });
  assert.deepEqual({ ...left(repo), records: h.delegations.list().length, terminals: h.terminals.size }, before);
  const shared = await h.spawn("manager", { role: "implementor", name: "Two", isolate: "shared" });
  assert.equal(shared.isolation_mode, "shared_explicit");
  assert.match(shared.checkout_warning, /1 other active writer/);
});

test("a worker's own worktree gets what the folder's settings say to copy, besides .env", async (t) => {
  const repo = repository();
  fs.writeFileSync(path.join(repo, ".git", "info", "exclude"), ".env\nAGENTS.md\n.worktrees\n");
  fs.writeFileSync(path.join(repo, ".env"), "A=1");
  fs.writeFileSync(path.join(repo, "AGENTS.md"), "read me");
  const h = api(t, repo, { copyFilesFor: async () => ["AGENTS.md"] });
  await h.spawn("manager", { isolate: "worktree" });
  const at = h.delegations.list()[0].worktreePath!;
  assert.equal(fs.readFileSync(path.join(at, ".env"), "utf8"), "A=1");
  assert.equal(fs.readFileSync(path.join(at, "AGENTS.md"), "utf8"), "read me");
});

test("a worker is told which .env files its worktree went without", async (t) => {
  const repo = repository();
  fs.writeFileSync(path.join(repo, ".git", "info", "exclude"), ".env*\n.worktrees\n");
  fs.writeFileSync(path.join(repo, ".env"), "A=1");
  fs.writeFileSync(path.join(repo, ".env.local"), "B=2", { mode: 0o000 });
  fs.symlinkSync(path.join(repo, ".env"), path.join(repo, ".env.development.local"));
  const h = api(t, repo);
  const res = await h.spawn("manager", { isolate: "worktree" });
  assert.equal(res.isolation_mode, "worktree", "it still starts");
  const at = h.delegations.list()[0].worktreePath!;
  assert.equal(fs.readFileSync(path.join(at, ".env"), "utf8"), "A=1");
  assert.match(res.checkout_warning, /Not every file.*\.env\.local.*\.env\.development\.local: it's a symlink/);
});

test("limits that mean nothing are refused, and ones over the most are reduced out loud", async (t) => {
  const h = api(t, repository());
  for (const limits of [{ max_turns: 0 }, { max_turns: 2.5 }, { max_turns: "3" }, { max_duration_minutes: -1 }, { max_duration_minutes: Number.NaN }]) {
    await assert.rejects(h.spawn("manager", limits), (e: { status?: number; code?: string }) => e.status === 400 && e.code === "invalid_limit", JSON.stringify(limits));
  }
  assert.equal(h.delegations.list().length, 0);
  const made = await h.spawn("manager", { max_turns: 500, max_duration_minutes: 30 });
  assert.deepEqual(made.limits, { max_duration_minutes: 30, max_turns: 200 });
  assert.match(made.limit_note, /max_turns was reduced from 500 to 200/);
  assert.doesNotMatch(made.limit_note, /minutes/);
  const { maxTurns, maxDurationMs } = h.delegations.list()[0].guardrails!;
  assert.deepEqual({ maxTurns, maxDurationMs }, { maxTurns: 200, maxDurationMs: 30 * 60_000 });
});

test("a manager can't open more agents than its approved plan has, until that plan's work is over", async (t) => {
  const h = api(t, repository());
  h.server.planApproved("manager", 2);
  await h.spawn("manager", { role: "researcher" });
  const last = await h.spawn("manager", { role: "researcher" });
  const over = () => assert.rejects(h.spawn("manager", { role: "researcher" }), (e: { status?: number; code?: string }) => e.status === 409 && e.code === "plan_cap_reached");
  await over();
  assert.equal(h.server.planFull("manager"), true);
  // A word from the person while they work isn't the end of the plan.
  h.server.planMayBeOver("manager");
  await over();
  for (const rec of h.delegations.list()) h.delegations.completeAttempt(rec.delegationId, rec.attemptId, { ok: true });
  h.server.planMayBeOver("manager");
  assert.equal((await h.spawn("manager", { role: "researcher" })).ok, true);
  assert.ok(last.id);
});

test("outside git a worker shares the folder, and says so", async (t) => {
  const folder = fs.mkdtempSync(path.join(root, "plain-"));
  const res = await api(t, folder).spawn("manager", { role: "implementor" });
  assert.equal(res.isolation_mode, "non_git");
  assert.match(res.checkout_warning, /isn't in a git repository/);
});

test("P1-9: writers are counted by what their tools allow, not by what they're called", async (t) => {
  assert.deepEqual((["full", "implementor", "browser", "researcher", "reviewer", "curator"] as const).filter(packCanWrite), ["full", "implementor", "browser"]);
  const repo = repository();
  // Called a reviewer, given an implementor's tools: it writes.
  const h = api(t, repo);
  await h.spawn("manager", { role: "reviewer", tool_pack: "implementor", name: "Writes" });
  const next = await h.spawn("manager", { role: "implementor", name: "Next" });
  assert.equal(next.isolation_mode, "worktree");
  // One that only reads takes no one's place.
  const reader = api(t, repository());
  await reader.spawn("manager", { role: "researcher", name: "Reads" });
  const writer = await reader.spawn("manager", { role: "implementor", name: "Writes" });
  assert.equal(writer.isolation_mode, "shared_single_writer");
});

// ── Who may ask ─────────────────────────────────────────────────────

test("cancelling a delegation: whoever made it or its workdesk's manager, and nobody else", async (t) => {
  const h = api(t, repository());
  const make = () => h.delegations.beginAttempt({ kind: "worker", workdeskId: "desk", subscriberId: "root", targetId: "x", targetTitle: "X" }).delegationId;
  const denied = (e: { status?: number }) => e.status === 403;
  for (const actor of [null, "other", "far-manager"]) await assert.rejects(h.post(actor, "/delegations/cancel", { delegationId: make() }), denied, String(actor));
  await assert.rejects(h.post("root", "/delegations/cancel", { delegationId: "no-such" }), denied);
  assert.deepEqual(h.cancelled, []);
  for (const actor of ["root", "manager"]) assert.equal((await h.post(actor, "/delegations/cancel", { delegationId: make() })).ok, true);
});

test("the merge check needs a proven manager, and workers' tools don't have it", async (t) => {
  const h = api(t, repository());
  await assert.rejects(h.post(null, "/worktree/verify-merge", { repoPath: "/x", worktreePath: "/y" }), (e: { status?: number }) => e.status === 403);
  for (const pack of ["implementor", "browser", "researcher", "reviewer", "curator"] as const) assert.ok(!listPackTools(pack).includes("verify_worktree_merge"), pack);
});

test("over HTTP: a terminal's name without its proof is refused, not taken as no terminal at all", async (t) => {
  const h = api(t, repository());
  const port = await h.server.start();
  const token = h.internal.token ?? h.internal.authToken ?? h.internal.apiToken;
  const call = (headers: Record<string, string>) => fetch(`http://127.0.0.1:${port}/worktree/verify-merge`, {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...headers }, body: JSON.stringify({ repoPath: "", worktreePath: "" }),
  });
  const forged = await call({ "x-feynest-terminal": "manager", "x-feynest-terminal-token": "forged" });
  assert.equal(forged.status, 403);
  assert.match(await forged.text(), /credentials/);
  assert.equal((await call({})).status, 403, "the app's token alone isn't a manager");
  assert.equal((await call({ "x-feynest-terminal": "other", "x-feynest-terminal-token": terminalCredentials.tokenFor("other") })).status, 403);
  const manager = await call({ "x-feynest-terminal": "manager", "x-feynest-terminal-token": terminalCredentials.tokenFor("manager") });
  assert.notEqual(manager.status, 403, await manager.text());
});

// ── Restarts ────────────────────────────────────────────────────────

test("restart: the manager is told of interrupted work, once, and a worker that survived is still watched", () => {
  const file = path.join(root, "ledger.json");
  const before = new DelegationStore({ file });
  for (const id of ["alive", "exited", "cut"]) before.beginAttempt({ kind: "worker", workdeskId: "d", subscriberId: "m", targetId: id, targetTitle: id, worktreePath: `/wt/${id}`, branch: `b/${id}` });
  const summary = new DelegationStore({ file }).reconcileOnRestart(new Set(["alive"]), new Map([["exited", { exitCode: 0 }]]));
  const wakes = restartWakes(summary);
  assert.deepEqual(wakes.map((w) => w.targetId), ["exited", "cut"]);
  assert.match(wakes[1].text, /interrupted.*not confirmed done.*\/wt\/cut \(branch b\/cut\)/s);
  assert.ok(wakes.every((w) => w.subscriberId === "m"));

  const told: string[] = [];
  const watches = new NodeWatches({
    launchId: "new", activityOf: () => null, titleOf: (id: string) => id,
    outbox: { enqueue: (w: { targetId?: string }) => told.push(w.targetId ?? "") },
    afterRestart: (w: { targetId: string }) => (w.targetId === "alive" ? "survived" : w.targetId === "exited" ? "reported" : "interrupted"),
  } as never);
  const saved = ["alive", "exited", "cut"].map((id) => ({ id: `w-${id}`, subscriberId: "m", workdesk: "d", targetId: id, targetTitle: id, launchId: "old", createdAt: Date.now() }));
  assert.deepEqual(watches.restart(saved as never).map((w) => w.targetId), ["exited", "cut"]);
  assert.deepEqual(told, ["cut"], "the one the ledger already reported isn't said twice");
  assert.equal(watches.isWatching?.("m", "alive") ?? true, true);
  watches.dispose();
});

test("restart: a message still waiting for its answer is kept, and quitting doesn't fail it", async () => {
  const pendingRepliesFile = path.join(root, "pending.json");
  const replies: string[] = [], failures: string[] = [];
  const deps = { pendingRepliesFile, onReply: (e: PendingWorkdeskReply, text: string) => void replies.push(`${e.cardId}: ${text}`), onFailure: (e: PendingWorkdeskReply) => void failures.push(e.cardId) };
  const entry = (cardId: string, sentAt = Date.now()): PendingWorkdeskReply => ({ cardId, fromWorkdeskId: "a", fromLabel: "A", toWorkdeskId: "b", toLabel: "B", targetManagerId: "mb", sentAt });
  const first = new WorkdeskReplyTracker(deps);
  first.track(entry("c1"));
  first.track(entry("c2"));
  first.track(entry("ancient", 1));
  assert.equal(fs.statSync(pendingRepliesFile).mode & 0o777, 0o600);
  first.close();
  first.onTargetExited("mb");

  const second = new WorkdeskReplyTracker(deps);
  assert.equal(second.pendingCount(), 2);
  assert.deepEqual(failures, []);
  await second.onChatTurnEnded("mb", (id) => (id === "c2" ? { seenPrompt: true, text: "Done" } : { seenPrompt: false, text: null }));
  assert.deepEqual(replies, ["c2: Done"]);
  // A terminal's next turn can't be matched to a message from before.
  assert.equal(await second.onPtyTurnEnded("mb", () => ({ status: "ready", text: "About something else" })), false);
  assert.equal(second.consumeExplicitReply("b", "a")?.cardId, "c1");
  assert.equal(new WorkdeskReplyTracker(deps).pendingCount(), 0);

  fs.writeFileSync(pendingRepliesFile, "{half");
  assert.equal(new WorkdeskReplyTracker(deps).pendingCount(), 0);
});
