import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { execFileSync } from "node:child_process";

import { WakeOutbox } from "../electron/wake-outbox";
import { WireAsks, ANSWER_READ_ATTEMPTS, ANSWER_SETTLE_MS } from "../electron/wire-asks";
import { WorkdeskReplyTracker } from "../electron/workdesk-bridge/reply-tracker";
import { DelegationStore } from "../electron/delegation-store";
import { verifyWorktreeMerge } from "../electron/merge-verifier";
import { WorkdeskRegistry } from "../electron/workdesk-registry";
import { startWorkerDaemonServer } from "../electron/worker-daemon/server";
import { WorkerDaemonClient } from "../electron/worker-daemon/client";
import { PtyManager } from "../electron/pty-manager";
import { isToolAllowedInPack, normalizeToolPack, toolPackForRole } from "../shared/mcp-tool-packs";
import { createFeynestBridgeServer } from "../feynest-bridge/src/mcp-server";
import { listToolsOf } from "../feynest-bridge/src/list-tools";
import { parseSpawnArgs } from "../axiom/src/spawn";
import { ingestWakeSnapshot, useWakeVisibilityStore } from "../src/stores/wakeVisibilityStore";
import { ChatEngine } from "../electron/manager-chat/chat-engine";
import { PassThrough } from "node:stream";
import { EventEmitter } from "node:events";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// --- Stage 1: Residual Runtime Edges ---

test("WakeOutbox: busy deliverNow queues for next idle turn, monotonic revision, and 24h expiry visibility", async () => {
  let now = 1_000_000;
  let busy = true;
  const delivered: string[] = [];
  const snapshots: number[] = [];

  const outbox = new WakeOutbox({
    now: () => now,
    coalesceMs: 100,
    retryMs: 500,
    giveUpMs: 10_000,
    isBusy: () => busy,
    hasDraft: () => false,
    recipient: async (id) => ({ id, name: "Manager", running: true, inChat: true }),
    deliver: async (_to, text) => {
      delivered.push(text);
      return { status: "delivered" };
    },
    onChange: (snap) => {
      if (typeof snap.revision === "number") snapshots.push(snap.revision);
    },
  });

  outbox.enqueue({
    key: "w1",
    subscriberId: "mgr-1",
    workdesk: "wd-1",
    source: "watch",
    targetId: "worker-1",
    text: "Worker 1 finished",
    group: "watch",
  });

  // Deliver while busy -> queued for idle honestly instead of silent failure.
  const queued = await outbox.deliverNow("mgr-1", "w1");
  assert.equal(queued.ok, true);
  assert.equal(queued.queuedForIdle, true);
  assert.equal(queued.delivered, 0);
  assert.equal(outbox.snapshot("mgr-1").bySubscriber["mgr-1"]?.held[0]?.deliverQueued, true);

  // Monotonic revisions strictly increase.
  assert.ok(snapshots.length >= 2);
  for (let i = 1; i < snapshots.length; i += 1) {
    assert.ok(snapshots[i] > snapshots[i - 1], "revisions must strictly increase");
  }

  // As soon as Manager becomes idle, pokeSubscriber delivers the priority wake immediately.
  busy = false;
  outbox.pokeSubscriber("mgr-1");
  await outbox.flush();
  assert.equal(delivered.length, 1);
  assert.match(delivered[0], /Worker 1 finished/);

  // 24h (here 10s) expiry records an honest "expired" outcome in recent.
  busy = true;
  outbox.enqueue({
    key: "w-expire",
    subscriberId: "mgr-1",
    workdesk: "wd-1",
    source: "watch",
    targetId: "worker-2",
    text: "Worker 2 expired",
    group: "watch",
  });
  now += 20_000;
  await outbox.flush();
  const expiredEntry = outbox.snapshot("mgr-1").bySubscriber["mgr-1"]?.recent.find((r) => r.key === "w-expire");
  assert.equal(expiredEntry?.deliveryState, "expired");
  assert.ok(typeof expiredEntry?.expiredAt === "number");
});

test("wakeVisibilityStore uses monotonic revision to drop out-of-order snapshots even with equal timestamps", () => {
  ingestWakeSnapshot({
    updatedAt: 5000,
    revision: 10,
    bySubscriber: {
      "sub-rev": { subscriberId: "sub-rev", pausedAfterStop: true, held: [], recent: [] },
    },
  });
  assert.equal(useWakeVisibilityStore.getState().bySubscriber["sub-rev"]?.pausedAfterStop, true);

  // Older revision with a newer wall-clock timestamp must be ignored.
  ingestWakeSnapshot({
    updatedAt: 9999,
    revision: 9,
    bySubscriber: {
      "sub-rev": { subscriberId: "sub-rev", pausedAfterStop: false, held: [], recent: [] },
    },
  });
  assert.equal(useWakeVisibilityStore.getState().bySubscriber["sub-rev"]?.pausedAfterStop, true);

  // Newer revision with an older wall-clock timestamp is accepted.
  ingestWakeSnapshot({
    updatedAt: 4000,
    revision: 11,
    bySubscriber: {
      "sub-rev": { subscriberId: "sub-rev", pausedAfterStop: false, held: [], recent: [] },
    },
  });
  assert.equal(useWakeVisibilityStore.getState().bySubscriber["sub-rev"]?.pausedAfterStop, false);
});

test("WireAsks accepts legitimate identical repeat reply when turn id advances and rescues late flush on sweep", async () => {
  let now = 10_000;
  let currentReply = { status: "ready" as const, text: "Done.", turn: "turn-1" };
  const answers: string[] = [];

  const asks = new WireAsks({
    now: () => now,
    wait: async () => {},
    changed: () => {},
    isTargetWorking: () => false,
    readReply: () => currentReply,
    answer: async (_ask, text) => {
      answers.push(text);
    },
  });

  asks.register({
    id: "ask-repeat",
    askerId: "mgr",
    askerTitle: "Manager",
    targetId: "w1",
    targetTitle: "Worker",
    question: "Did you finish step 2?",
    cwd: "/tmp",
    at: now,
  });
  asks.started("ask-repeat");

  // New turn happens to reply with identical text "Done.", but turn id changed to "turn-2".
  currentReply = { status: "ready", text: "Done.", turn: "turn-2" };
  await asks.turnEnded("w1");
  assert.equal(answers.length, 1);
  assert.match(answers[0], /Done\./);

  // Late transcript flush rescue on sweep().
  let phase = "stale";
  const answers2: string[] = [];
  const asks2 = new WireAsks({
    now: () => now,
    wait: async () => {},
    changed: () => {},
    isTargetWorking: () => false,
    readReply: () =>
      phase === "stale"
        ? { status: "ready", text: "OLD", turn: "t1" }
        : { status: "ready", text: "FRESH-LATE", turn: "t2" },
    answer: async (_ask, text) => {
      answers2.push(text);
    },
  });
  asks2.register({
    id: "ask-late",
    askerId: "mgr",
    askerTitle: "Manager",
    targetId: "w2",
    targetTitle: "Worker 2",
    question: "Status?",
    cwd: "/tmp",
    at: now,
  });
  asks2.started("ask-late");
  await asks2.turnEnded("w2");
  assert.equal(answers2.length, 0);

  // Transcript flushes later; sweep rescues it instead of hanging until 30m timeout.
  phase = "fresh";
  now += ANSWER_SETTLE_MS * ANSWER_READ_ATTEMPTS + 1000;
  await asks2.sweep();
  assert.equal(answers2.length, 1);
  assert.match(answers2[0], /FRESH-LATE/);
});

test("WorkdeskReplyTracker persists held replies across restarts", () => {
  const dir = makeTempDir("feynest-reply-persist-");
  const file = path.join(dir, "held-replies.json");
  try {
    const tracker1 = new WorkdeskReplyTracker({
      heldRepliesFile: file,
      onReply: () => {},
      onFailure: () => {},
    });
    tracker1.queueHeldReply("wd-a", "[Reply from wd-b] All tests passed.");
    assert.equal(tracker1.heldReplyCount("wd-a"), 1);

    const tracker2 = new WorkdeskReplyTracker({
      heldRepliesFile: file,
      onReply: () => {},
      onFailure: () => {},
    });
    assert.equal(tracker2.heldReplyCount("wd-a"), 1);
    assert.deepEqual(tracker2.drainHeldReplies("wd-a"), ["[Reply from wd-b] All tests passed."]);
    assert.equal(tracker2.heldReplyCount("wd-a"), 0);

    const tracker3 = new WorkdeskReplyTracker({
      heldRepliesFile: file,
      onReply: () => {},
      onFailure: () => {},
    });
    assert.equal(tracker3.heldReplyCount("wd-a"), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ChatEngine prepends compaction rehydration summary once on the next turn without triggering unsolicited turns", async () => {
  const sentToDriver: string[] = [];
  let emitLine: ((line: string) => void) | null = null;

  const fakeSpawn = () => {
    const proc = new EventEmitter() as any;
    proc.pid = 424242;
    proc.stdin = new PassThrough();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.kill = () => {
      proc.emit("exit", 0, null);
    };
    proc.stdin.on("data", (buf: Buffer) => {
      for (const line of buf.toString("utf8").split("\n").filter(Boolean)) {
        try {
          const parsed = JSON.parse(line);
          if (parsed.type === "user" && parsed.message?.content) {
            const text = typeof parsed.message.content === "string"
              ? parsed.message.content
              : parsed.message.content.map((c: any) => c.text ?? "").join("");
            sentToDriver.push(text);
          }
        } catch {}
      }
    });
    emitLine = (line: string) => proc.stdout.write(`${line}\n`);
    return proc;
  };

  const engine = new ChatEngine({
    spawn: fakeSpawn as any,
    prepare: async () => ({ command: "claude", bridgeArgs: [], env: {} }),
    onEvent: () => {},
    getCompactionRehydration: () =>
      "[Feynest] Active delegations after compaction:\n- [worker:running] Builder (term-9, attempt del-1:a1)",
  });

  await engine.start({ terminalId: "mgr-compact", agent: "claude", cwd: "/tmp", sessionId: null });
  emitLine!(JSON.stringify({ type: "system", subtype: "init", session_id: "s-1" }));
  emitLine!(JSON.stringify({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual", pre_tokens: 150000 } }));
  await new Promise((r) => setTimeout(r, 20));

  // Compaction itself MUST NOT trigger an unsolicited turn.
  assert.equal(sentToDriver.length, 0);

  // Next real turn gets the active delegations summary prepended once.
  engine.send("mgr-compact", "What is the status?");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sentToDriver.length, 1);
  assert.match(sentToDriver[0], /Active delegations after compaction/);
  assert.match(sentToDriver[0], /What is the status\?/);

  // Subsequent turn does NOT repeat the rehydration block.
  engine.send("mgr-compact", "Thanks!");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sentToDriver.length, 2);
  assert.equal(sentToDriver[1], "Thanks!");

  engine.stopAll("restart");
});

test("Axiom parseSpawnArgs defaults autoApprove to false unless explicitly opted in", () => {
  const defaultArgs = parseSpawnArgs(["--task", "audit code", "--repo", "/tmp/repo"]);
  assert.equal(defaultArgs.autoApprove, false);

  const optedIn = parseSpawnArgs(["--task", "audit code", "--repo", "/tmp/repo", "--auto-approve"]);
  assert.equal(optedIn.autoApprove, true);
});

// --- Phase 2: Durable Delegation Store, Merge Verifier, MCP Tool Packs ---

test("DelegationStore: attempt isolation, idempotent ack, restart reconciliation, guardrails & persistence", () => {
  const dir = makeTempDir("feynest-del-store-");
  const file = path.join(dir, "delegations.json");
  let now = 100_000;
  const trips: string[] = [];

  try {
    const store = new DelegationStore({
      file,
      now: () => now,
      onGuardrailTrip: (trip) => trips.push(trip.reason),
    });

    const a1 = store.beginAttempt({
      delegationId: "del-1",
      kind: "worker",
      workdeskId: "wd-1",
      subscriberId: "mgr-1",
      targetId: "worker-1",
      targetTitle: "Builder",
      cwd: "/repo/.worktrees/b1",
      worktreePath: "/repo/.worktrees/b1",
      branch: "feynest/builder-1",
      isolationMode: "worktree",
      toolPack: "implementor",
      maxTurns: 2,
      maxDurationMs: 60_000,
    });
    assert.equal(a1.attemptId, "del-1:a1");

    // Advance to attempt 2; stale attempt 1 completion MUST be rejected.
    const a2 = store.beginAttempt({
      delegationId: "del-1",
      kind: "worker",
      workdeskId: "wd-1",
      subscriberId: "mgr-1",
      targetId: "worker-1",
      targetTitle: "Builder",
      maxTurns: 2,
    });
    assert.equal(a2.attemptId, "del-1:a2");
    const staleRes = store.completeAttempt("del-1", a1.attemptId, { ok: true, summary: "Stale" });
    assert.deepEqual(staleRes, { accepted: false, reason: "stale_attempt" });

    // Turn guardrail trips once at maxTurns = 2.
    assert.equal(store.recordTargetTurn("worker-1").length, 0);
    assert.equal(store.recordTargetTurn("worker-1").length, 1);
    assert.equal(store.recordTargetTurn("worker-1").length, 0); // idempotent
    assert.equal(trips.length, 1);

    // Compaction summary includes active worker, worktree, pack, and tripped guardrail.
    const rehydration = store.formatRehydrationSummary("mgr-1");
    assert.ok(rehydration);
    assert.match(rehydration, /Builder/);
    assert.match(rehydration, /feynest\/builder-1/);
    assert.match(rehydration, /GUARDRAIL/);

    // Valid attempt 2 completion + idempotent delivery acknowledgement.
    const okRes = store.completeAttempt("del-1", a2.attemptId, { ok: true, summary: "Built cleanly" });
    assert.equal(okRes.accepted, true);
    assert.equal(store.acknowledgeDelivery("del-1", "wrong-id"), false);
    assert.equal(store.acknowledgeDelivery("del-1", a2.deliveryId), true);
    assert.equal(store.acknowledgeDelivery("del-1", a2.deliveryId), true);

    // Cancelled delegation rejects late completion.
    const c1 = store.beginAttempt({
      delegationId: "del-cancel",
      kind: "worker",
      workdeskId: "wd-1",
      subscriberId: "mgr-1",
      targetId: "worker-cancel",
      targetTitle: "Cancelled",
    });
    assert.equal(store.cancelAttempt("del-cancel", "Superseded"), true);
    assert.deepEqual(store.completeAttempt("del-cancel", c1.attemptId, { ok: true }), {
      accepted: false,
      reason: "cancelled",
    });

    // Restart reconciliation: reload from disk and classify alive vs exited-while-closed vs interrupted.
    store.beginAttempt({ delegationId: "del-alive", kind: "worker", workdeskId: "wd-1", subscriberId: "mgr-1", targetId: "w-alive", targetTitle: "Alive Daemon Worker", daemonized: true });
    store.beginAttempt({ delegationId: "del-exited", kind: "worker", workdeskId: "wd-1", subscriberId: "mgr-1", targetId: "w-exited", targetTitle: "Closed-Exit Worker", daemonized: true });
    store.beginAttempt({ delegationId: "del-lost", kind: "worker", workdeskId: "wd-1", subscriberId: "mgr-1", targetId: "w-lost", targetTitle: "Lost Worker" });

    const reloaded = new DelegationStore({ file, now: () => now + 5000 });
    const rec = reloaded.reconcileOnRestart(
      new Set(["w-alive"]),
      new Map([["w-exited", { exitCode: 0, exitedAt: now + 3000 }]]),
    );
    assert.equal(rec.resumedRunning.map((r) => r.delegationId).join(","), "del-alive");
    assert.equal(rec.completedWhileClosed.map((r) => r.delegationId).join(","), "del-exited");
    assert.equal(rec.interrupted.map((r) => r.delegationId).join(","), "del-lost");
    assert.equal(reloaded.get("del-exited")?.state, "completed");
    assert.equal(reloaded.get("del-lost")?.state, "failed");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("verifyWorktreeMerge: verifies clean merge + command, failing command, and merge conflict without mutating primary checkout", async () => {
  const dir = makeTempDir("feynest-merge-verify-");
  const repo = path.join(dir, "repo");
  const wtClean = path.join(repo, ".worktrees", "wt-clean");
  const wtConflict = path.join(repo, ".worktrees", "wt-conflict");

  try {
    fs.mkdirSync(repo, { recursive: true });
    const git = (cwd: string, args: string[]) =>
      execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Feynest Test",
          GIT_AUTHOR_EMAIL: "test@feynest.si",
          GIT_COMMITTER_NAME: "Feynest Test",
          GIT_COMMITTER_EMAIL: "test@feynest.si",
        },
      });

    git(repo, ["init", "-b", "main"]);
    fs.writeFileSync(path.join(repo, ".gitignore"), ".worktrees/\n");
    fs.writeFileSync(path.join(repo, "shared.txt"), "base-line\n");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-m", "init"]);

    // Clean worktree adds a new file.
    git(repo, ["worktree", "add", "-b", "feat/clean", wtClean, "main"]);
    fs.writeFileSync(path.join(wtClean, "feature.txt"), "hello-feature\n");
    git(wtClean, ["add", "."]);
    git(wtClean, ["commit", "-m", "add feature"]);

    // Conflict worktree modifies shared.txt differently from main.
    git(repo, ["worktree", "add", "-b", "feat/conflict", wtConflict, "main"]);
    fs.writeFileSync(path.join(wtConflict, "shared.txt"), "branch-version\n");
    git(wtConflict, ["add", "."]);
    git(wtConflict, ["commit", "-m", "branch edit"]);

    // Advance main on shared.txt to create a real merge conflict.
    fs.writeFileSync(path.join(repo, "shared.txt"), "main-version\n");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-m", "main edit"]);

    // 1. Clean merge + passing verify command
    const passRes = await verifyWorktreeMerge({
      repoPath: repo,
      worktreePath: wtClean,
      verifyCommand: "test -f feature.txt && grep -q hello-feature feature.txt",
    });
    assert.equal(passRes.ok, true);
    assert.equal(passRes.cleanMerge, true);
    assert.equal(passRes.verifyRan, true);
    assert.equal(passRes.verifyPassed, true);
    // Primary checkout was NEVER mutated!
    assert.equal(fs.existsSync(path.join(repo, "feature.txt")), false);

    // 2. Clean merge + failing verify command
    const failVerify = await verifyWorktreeMerge({
      repoPath: repo,
      worktreePath: wtClean,
      verifyCommand: "exit 42",
    });
    assert.equal(failVerify.ok, false);
    assert.equal(failVerify.cleanMerge, true);
    assert.equal(failVerify.verifyPassed, false);
    assert.equal(failVerify.verifyExitCode, 42);

    // 3. Real merge conflict detected cleanly
    const conflictRes = await verifyWorktreeMerge({
      repoPath: repo,
      worktreePath: wtConflict,
    });
    assert.equal(conflictRes.ok, false);
    assert.equal(conflictRes.cleanMerge, false);
    assert.deepEqual(conflictRes.conflicts, ["shared.txt"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Progressive MCP Tool Packs drastically reduce child tool surface while keeping Manager full", async () => {
  assert.equal(toolPackForRole("researcher"), "researcher");
  assert.equal(toolPackForRole("qa"), "reviewer");
  assert.equal(toolPackForRole("dev"), "implementor");
  assert.equal(normalizeToolPack("unknown"), "full");
  assert.equal(isToolAllowedInPack("spawn_terminal", "researcher"), false);
  assert.equal(isToolAllowedInPack("verify_worktree_merge", "implementor"), false, "it runs any command, so only a Manager has it");

  const apiStub = async () => ({});
  const fullTools = await listToolsOf(createFeynestBridgeServer({ terminalId: "m1", api: apiStub, toolPack: "full" }));
  const researcherTools = await listToolsOf(createFeynestBridgeServer({ terminalId: "r1", api: apiStub, toolPack: "researcher" }));
  const implementorTools = await listToolsOf(createFeynestBridgeServer({ terminalId: "i1", api: apiStub, toolPack: "implementor" }));

  assert.ok(fullTools.length >= 60, `Expected full pack >= 60 tools, got ${fullTools.length}`);
  assert.ok(researcherTools.length <= 16, `Expected researcher pack <= 16 tools, got ${researcherTools.length}`);
  assert.ok(implementorTools.length < fullTools.length / 2, `Expected implementor pack < half of full, got ${implementorTools.length}`);
  assert.ok(fullTools.some((t) => t.name === "verify_worktree_merge"));
  assert.ok(!implementorTools.some((t) => t.name === "verify_worktree_merge"));
  assert.ok(!researcherTools.some((t) => t.name === "spawn_terminal"));
});

// --- Phase 3: Unmounted Workdesk Registry & Detached Local Worker Daemon ---

test("WorkdeskRegistry resolves unmounted workdesk Manager launch specs from persisted snapshots", () => {
  const registry = new WorkdeskRegistry({
    loadSnapshot: () => ({
      canvases: [
        {
          id: "wd-unmounted",
          name: "Backend Services",
          workspaceManagerTerminalId: "term-mgr-be",
          projects: [
            {
              id: "p1",
              path: "/tmp/backend",
              worktrees: [
                {
                  id: "wt1",
                  path: "/tmp/backend",
                  terminals: [
                    {
                      id: "term-mgr-be",
                      type: "claude",
                      sessionId: "sess-abc",
                      autoApprove: true,
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }),
  });

  const spec = registry.getManagerSpec("wd-unmounted");
  assert.ok(spec);
  assert.equal(spec.terminalId, "term-mgr-be");
  assert.equal(spec.agent, "claude");
  assert.equal(spec.cwd, "/tmp/backend");
  assert.equal(spec.sessionId, "sess-abc");
  assert.equal(spec.fullAccess, true);

  registry.noteSessionId("term-mgr-be", "sess-updated");
  assert.equal(registry.findByManagerId("term-mgr-be")?.managerSpec?.sessionId, "sess-updated");
});

test("WorkdeskRegistry handles empty snapshots without recursion and reads nested workspace.canvases", () => {
  const emptyRegistry = new WorkdeskRegistry({ loadSnapshot: () => ({ version: 2, workspace: { canvases: [] } }) });
  assert.deepEqual(emptyRegistry.list(), []);
  assert.equal(emptyRegistry.findByManagerId("missing-term"), null);
  assert.equal(emptyRegistry.get("missing-wd"), null);

  const nestedRegistry = new WorkdeskRegistry({
    loadSnapshot: () => ({
      version: 2,
      workspace: {
        canvases: [
          {
            id: "wd-nested",
            name: "Nested Desk",
            scene: {
              workspaceManagerTerminalId: "term-nested-mgr",
              projects: [
                {
                  id: "p1",
                  path: "/tmp/nested",
                  worktrees: [
                    {
                      id: "wt1",
                      path: "/tmp/nested",
                      terminals: [{ id: "term-nested-mgr", type: "codex", sessionId: "sess-nested" }],
                    },
                  ],
                },
              ],
            },
          },
        ],
      },
    }),
  });
  const found = nestedRegistry.findByManagerId("term-nested-mgr");
  assert.ok(found);
  assert.equal(found.id, "wd-nested");
  assert.equal(found.managerSpec?.agent, "codex");
  assert.equal(found.managerSpec?.cwd, "/tmp/nested");
});

test("Local Worker Daemon: auth enforcement, worker survives client disconnect, reattaches with replay, and reports offline exits", async () => {
  const dir = makeTempDir("feynest-daemon-test-");
  const socketPath = path.join(dir, "worker-daemon.sock");
  const metaPath = path.join(dir, "worker-daemon.json");

  // Fake in-process PTY factory so the test validates the REAL Unix socket RPC,
  // auth, replay, detach/reattach, and exit reconciliation deterministically even inside a sandbox.
  const spawnedProcs = new Map<string, {
    pid: number;
    writes: string[];
    killed: boolean;
    emitData: (d: string) => void;
    emitExit: (code: number) => void;
  }>();
  // Beyond any real process id: stopping a worker signals its process group.
  let nextPid = 9_100_000;

  const fakeSpawnPty = (_file: string, _args: string[], opts: any) => {
    const pid = nextPid++;
    const dataCbs = new Set<(d: string) => void>();
    const exitCbs = new Set<(e: { exitCode: number }) => void>();
    const writes: string[] = [];
    const entry = {
      pid,
      writes,
      killed: false,
      emitData: (d: string) => { for (const cb of dataCbs) cb(d); },
      emitExit: (code: number) => { for (const cb of exitCbs) cb({ exitCode: code }); },
    };
    spawnedProcs.set(opts.env?.FEYNEST_TERMINAL_ID ?? `pid-${pid}`, entry);
    return {
      pid,
      cols: opts.cols ?? 80,
      rows: opts.rows ?? 24,
      process: "fake-agent",
      handleFlowControl: false,
      write: (d: string) => writes.push(d),
      resize: () => {},
      clear: () => {},
      pause: () => {},
      resume: () => {},
      kill: () => {
        entry.killed = true;
        entry.emitExit(0);
      },
      onData: (cb: (d: string) => void) => {
        dataCbs.add(cb);
        return { dispose: () => dataCbs.delete(cb) };
      },
      onExit: (cb: (e: { exitCode: number }) => void) => {
        exitCbs.add(cb);
        return { dispose: () => exitCbs.delete(cb) };
      },
    } as any;
  };

  const server = await startWorkerDaemonServer({
    socketPath,
    metaPath,
    idleShutdownMs: 60_000,
    spawnPty: fakeSpawnPty as any,
  });

  try {
    // 1. Socket & meta file are owner-only (0600).
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(socketPath).mode & 0o777, 0o600);
      assert.equal(fs.statSync(metaPath).mode & 0o777, 0o600);
    }

    // 2. Wrong auth token is rejected cleanly.
    const badRes = await new Promise<any>((resolve, reject) => {
      const sock = net.createConnection(socketPath);
      sock.setEncoding("utf8");
      let buf = "";
      sock.on("data", (chunk) => {
        buf += chunk;
        if (buf.includes("\n")) {
          sock.destroy();
          resolve(JSON.parse(buf.trim()));
        }
      });
      sock.on("error", reject);
      sock.write(`${JSON.stringify({ id: 1, op: "auth", token: "bad-token" })}\n`);
    });
    assert.equal(badRes.ok, false);

    // 3. First Feynest instance spawns two daemonized workers.
    const client1 = new WorkerDaemonClient({ socketPath, metaPath });
    const pty1 = new PtyManager({
      daemon: client1,
      buildLaunchSpec: async (opts) => ({
        cwd: opts.cwd,
        file: "/bin/sh",
        args: [],
        env: { FEYNEST_TERMINAL_ID: opts.terminalId ?? "" },
      }),
    });

    const idA = await pty1.create({ cwd: dir, terminalId: "worker-alive", daemonize: true });
    const idB = await pty1.create({ cwd: dir, terminalId: "worker-finishes-offline", daemonize: true });
    assert.equal(pty1.isDaemonized(idA), true);
    assert.equal(pty1.isDaemonized(idB), true);

    spawnedProcs.get("worker-alive")!.emitData("BUILDING-STEP-1\n");
    await new Promise((r) => setTimeout(r, 20));

    // 4. Simulate Feynest Desktop quitting: detachAllDaemonized() leaves BOTH workers alive!
    const detached = pty1.detachAllDaemonized();
    assert.equal(detached, 2);
    assert.equal(spawnedProcs.get("worker-alive")!.killed, false);
    assert.equal(spawnedProcs.get("worker-finishes-offline")!.killed, false);

    // While Feynest is closed: worker-alive prints more output, worker-finishes-offline exits 0!
    spawnedProcs.get("worker-alive")!.emitData("STILL-RUNNING-WHILE-APP-CLOSED\n");
    spawnedProcs.get("worker-finishes-offline")!.emitExit(0);
    await new Promise((r) => setTimeout(r, 20));

    // 5. Simulate Feynest Desktop restarting with a fresh PtyManager + WorkerDaemonClient.
    const client2 = new WorkerDaemonClient({ socketPath, metaPath });
    const pty2 = new PtyManager({ daemon: client2 });
    const reattached = await pty2.reattachFromDaemon();

    assert.equal(reattached.aliveTerminalIds.has("worker-alive"), true);
    assert.equal(reattached.exitedTargets.get("worker-finishes-offline")?.exitCode, 0);

    const reattachedId = pty2.findByTerminal("worker-alive");
    assert.ok(reattachedId !== undefined);
    const replay = pty2.getReplay(reattachedId!);
    assert.match(replay, /BUILDING-STEP-1/);
    assert.match(replay, /STILL-RUNNING-WHILE-APP-CLOSED/);

    // Live writes reach the surviving worker process!
    pty2.write(reattachedId!, "continue\r");
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(spawnedProcs.get("worker-alive")!.writes, ["continue\r"]);

    // Explicit destroy sends kill to the daemon worker.
    await pty2.destroy(reattachedId!);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(spawnedProcs.get("worker-alive")!.killed, true);

    await client2.shutdown();
  } finally {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
