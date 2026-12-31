import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type * as pty from "node-pty";

import {
  useLeftPanelRepoStore,
} from "../src/stores/leftPanelRepoStore";
import { createDiffRefreshScheduler } from "../src/hooks/useWorktreeDiff";
import {
  CODE_CHANGED_NOTE_NOTICE,
  formatBatchedDiffNotesMessage,
  relocateDiffNote,
  sendBatchedDiffNotes,
  useDiffNotesStore,
} from "../src/stores/diffNotesStore";
import { executeChatHandoff } from "../src/actions/chatHandoff";
import {
  getNextNeedsMeState,
  resetNextNeedsMeForTesting,
  visitNextNeedsMe,
  type NeedsMeAnchor,
} from "../src/actions/nextNeedsMeAction";
import { waitingItems, type WaitingItem } from "../src/attention/waitingCount";
import {
  createRehearsalSnapshot,
  isRehearsalStale,
} from "../src/components/RightPanel/MergeRehearsalCard";
import {
  formatCommitButtonLabel,
  formatGitPhaseLabel,
} from "../src/components/RightPanel/GitContent";
import {
  EPHEMERAL_FALLBACK_SURVIVAL_NOTICE,
  PtyManager,
} from "../electron/pty-manager";
import { useProofLensStore } from "../src/lenses/proofLensStore";
import {
  summarizeDecisionFacts,
  UNKNOWN_EFFECT_LABEL,
} from "../src/lenses/DecisionLensOverlay";
import {
  classifyConstraintRule,
  evaluateConstraintRule,
} from "../src/lenses/ConstraintThreadBadge";
import {
  isBlockedWarmCacheEntry,
  warmDependencyCache,
} from "../electron/cow-warm-cache";

function installMemoryLocalStorage() {
  const backing = new Map<string, string>();
  const storage = {
    get length() {
      return backing.size;
    },
    clear() {
      backing.clear();
    },
    getItem(key: string) {
      return backing.has(key) ? backing.get(key)! : null;
    },
    key(index: number) {
      return [...backing.keys()][index] ?? null;
    },
    removeItem(key: string) {
      backing.delete(key);
    },
    setItem(key: string, value: string) {
      backing.set(key, String(value));
    },
  } as Storage;
  const previous = (globalThis as { localStorage?: Storage }).localStorage;
  (globalThis as { localStorage?: Storage }).localStorage = storage;
  return {
    storage,
    restore: () => {
      if (previous === undefined) {
        delete (globalThis as { localStorage?: Storage }).localStorage;
      } else {
        (globalThis as { localStorage?: Storage }).localStorage = previous;
      }
    },
  };
}

describe("Phase 2: Honest Diff, Git Status & Git Log + Coalescing", () => {
  it("stores real errors while preserving prior loaded items on refresh failures", () => {
    const wt = "/tmp/repo-truth-test";
    const store = useLeftPanelRepoStore.getState();
    store.evictPath(wt);

    // 1. Diff: initial failure keeps hasLoaded=false and stores real error
    store.beginDiffLoad(wt);
    store.failDiffLoad(wt, new Error("git diff exited 128: fatal: bad object"));
    let diff = useLeftPanelRepoStore.getState().diffByPath[wt];
    assert.equal(diff.hasLoaded, false);
    assert.equal(diff.loaded, false);
    assert.equal(diff.loading, false);
    assert.equal(diff.loadedAt, null);
    assert.equal(diff.error, "git diff exited 128: fatal: bad object");

    // Successful load records items, clears error, and stamps loadedAt
    const sampleFileDiffs = [
      {
        file: {
          name: "src/app.ts",
          additions: 3,
          deletions: 1,
          binary: false,
          isImage: false,
          imageOld: null,
          imageNew: null,
        },
        hunks: ["@@ -1,2 +1,4 @@\n-old\n+new"],
      },
    ];
    store.resolveDiffLoad(wt, sampleFileDiffs, 1700000000000);
    diff = useLeftPanelRepoStore.getState().diffByPath[wt];
    assert.equal(diff.hasLoaded, true);
    assert.equal(diff.error, null);
    assert.equal(diff.loadedAt, 1700000000000);
    assert.equal(diff.fileDiffs.length, 1);

    // Refresh failure preserves previously loaded fileDiffs & loadedAt while recording error
    store.beginDiffLoad(wt);
    assert.equal(useLeftPanelRepoStore.getState().diffByPath[wt].refreshing, true);
    store.failDiffLoad(wt, "index.lock exists");
    diff = useLeftPanelRepoStore.getState().diffByPath[wt];
    assert.equal(diff.hasLoaded, true);
    assert.equal(diff.refreshing, false);
    assert.equal(diff.loadedAt, 1700000000000);
    assert.equal(diff.fileDiffs.length, 1);
    assert.equal(diff.fileDiffs[0].file.name, "src/app.ts");
    assert.equal(diff.error, "index.lock exists");

    // 2. Git Status: refresh failure preserves prior staged/changed entries
    store.resolveGitStatusLoad(
      wt,
      {
        stagedFiles: [{ path: "a.ts", status: "M", staged: true }],
        changedFiles: [{ path: "b.ts", status: "M", staged: false }],
      },
      1700000001000,
    );
    store.beginGitStatusLoad(wt);
    store.failGitStatusLoad(wt, "permission denied");
    const status = useLeftPanelRepoStore.getState().gitStatusByPath[wt];
    assert.equal(status.hasLoaded, true);
    assert.equal(status.loadedAt, 1700000001000);
    assert.equal(status.stagedFiles.length, 1);
    assert.equal(status.changedFiles.length, 1);
    assert.equal(status.error, "permission denied");

    // 3. Git Log: refresh failure preserves prior log entries & branches
    store.resolveGitLogLoad(
      wt,
      {
        branches: [
          {
            name: "main",
            hash: "aaaaaaa",
            isCurrent: true,
            isRemote: false,
            upstream: null,
            ahead: 0,
            behind: 0,
          },
        ],
        count: 200,
        isGitRepo: true,
        logEntries: [
          {
            hash: "aaaaaaa",
            parents: [],
            refs: ["HEAD -> main"],
            author: "Dev",
            date: "2026-12-30T10:00:00Z",
            message: "initial",
          },
        ],
      },
      1700000002000,
    );
    store.beginGitLogLoad(wt, "refresh", 200);
    store.failGitLogLoad(wt, "corrupt loose object");
    const log = useLeftPanelRepoStore.getState().gitLogByPath[wt];
    assert.equal(log.hasLoaded, true);
    assert.equal(log.loadedAt, 1700000002000);
    assert.equal(log.logEntries.length, 1);
    assert.equal(log.branches.length, 1);
    assert.equal(log.error, "corrupt loose object");

    store.evictPath(wt);
  });

  it("coalesces 20 rapid diff refresh triggers into at most 2 fetches", async () => {
    let fetchCount = 0;
    const resolvers: Array<() => void> = [];
    const resolvedPayloads: number[] = [];

    const scheduler = createDiffRefreshScheduler({
      worktreePath: "/tmp/repo-burst",
      fetchDiff: () => {
        fetchCount += 1;
        const n = fetchCount;
        return new Promise((resolve) => {
          resolvers.push(() => resolve({ diff: `diff-${n}`, files: [] }));
        });
      },
      onBegin: () => {},
      onResolve: (_path, payload) => {
        resolvedPayloads.push(Number(payload.diff.replace("diff-", "")));
      },
      onFail: () => {
        assert.fail("should not fail");
      },
    });

    // Fire 20 rapid triggers in a single burst
    for (let i = 0; i < 20; i += 1) {
      scheduler.trigger();
    }

    assert.equal(fetchCount, 1, "only 1 fetch should be in-flight during burst");
    assert.equal(scheduler.isInFlight(), true);
    assert.equal(scheduler.hasQueued(), true);

    // Finish first fetch -> triggers exactly 1 queued follow-up fetch
    resolvers.shift()!();
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(fetchCount, 2, "at most 2 fetches for 20 burst triggers");
    assert.equal(scheduler.isInFlight(), true);
    assert.equal(scheduler.hasQueued(), false);

    // Finish second fetch -> idle
    resolvers.shift()!();
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(fetchCount, 2);
    assert.equal(scheduler.isInFlight(), false);
    assert.deepEqual(resolvedPayloads, [1, 2]);

    scheduler.dispose();
  });

  it("formats honest auto-stage commit button labels and git action phases", () => {
    assert.equal(
      formatCommitButtonLabel({
        amendMode: false,
        stagedCount: 0,
        unstagedCount: 12,
        defaultCommitLabel: "Commit",
        amendLabel: "Amend",
      }),
      "Commit all 12 files",
    );
    assert.equal(
      formatCommitButtonLabel({
        amendMode: false,
        stagedCount: 0,
        unstagedCount: 1,
        defaultCommitLabel: "Commit",
        amendLabel: "Amend",
      }),
      "Commit all 1 file",
    );
    assert.equal(
      formatCommitButtonLabel({
        amendMode: false,
        stagedCount: 2,
        unstagedCount: 5,
        defaultCommitLabel: "Commit",
        amendLabel: "Amend",
      }),
      "Commit",
    );
    assert.equal(formatGitPhaseLabel("staging"), "Staging…");
    assert.equal(formatGitPhaseLabel("hooks"), "Running hooks…");
    assert.equal(formatGitPhaseLabel("committing"), "Committing…");
    assert.equal(formatGitPhaseLabel("pushing"), "Pushing…");
    assert.equal(formatGitPhaseLabel(null), null);
  });
});

describe("Phase 2: Persistent Diff Line Notes & Relocation", () => {
  it("persists notes in localStorage, relocates exact matches, and reports changed code honestly", async () => {
    const mem = installMemoryLocalStorage();
    try {
      useDiffNotesStore.getState().resetForTesting();
      const wt = "/tmp/repo-notes";

      const added = useDiffNotesStore.getState().addNote(wt, {
        filePath: "src/auth.ts",
        side: "new",
        startLine: 2,
        endLine: 3,
        snippet: "const token = readToken();\nif (!token) return null;",
        diffFingerprint: "df_1",
        note: "Check expiry before returning token",
      });

      // Simulate restart by clearing memory state and re-hydrating from localStorage
      useDiffNotesStore.setState({ notesByWorktree: {} });
      useDiffNotesStore.getState().hydrateFromStorage();
      const restored = useDiffNotesStore.getState().notesByWorktree[wt];
      assert.equal(restored?.length, 1);
      assert.equal(restored[0].id, added.id);
      assert.equal(restored[0].note, "Check expiry before returning token");

      // Exact match at original lines
      const exact = relocateDiffNote(restored[0], [
        "export function getSession() {",
        "const token = readToken();",
        "if (!token) return null;",
        "return token;",
      ]);
      assert.equal(exact.status, "exact");
      assert.equal(exact.startLine, 2);
      assert.equal(exact.endLine, 3);
      assert.equal(exact.warning, null);

      // Moved down by 2 lines -> follows exact match
      const moved = relocateDiffNote(restored[0], [
        "// header",
        "// extra",
        "export function getSession() {",
        "const token = readToken();",
        "if (!token) return null;",
        "return token;",
      ]);
      assert.equal(moved.status, "moved");
      assert.equal(moved.startLine, 4);
      assert.equal(moved.endLine, 5);
      assert.equal(moved.warning, null);

      // Code edited -> honestly reports changed without guessing
      const changed = relocateDiffNote(restored[0], [
        "export function getSession() {",
        "const token = readFreshToken();",
        "if (!token) throw new Error('missing');",
      ]);
      assert.equal(changed.status, "changed");
      assert.equal(changed.warning, CODE_CHANGED_NOTE_NOTICE);

      // Batched send with failed delivery keeps note undelivered
      const failedReceipt = await sendBatchedDiffNotes(
        {
          worktreePath: wt,
          targetTerminalId: "term-1",
          targetLabel: "Codex",
        },
        {
          sendToChat: async () => false,
          findTerminal: () => null,
          getManagerTerminalId: () => null,
        },
      );
      assert.equal(failedReceipt.delivered, false);
      assert.equal(useDiffNotesStore.getState().notesByWorktree[wt][0].deliveredAt, null);

      // Batched send with successful delivery records receipt & marks deliveredAt
      const sentMessages: string[] = [];
      const relMap = new Map([[added.id, changed]]);
      const okReceipt = await sendBatchedDiffNotes(
        {
          worktreePath: wt,
          targetTerminalId: "term-1",
          targetLabel: "Codex",
          relocations: relMap,
        },
        {
          sendToChat: async (_id, text) => {
            sentMessages.push(text);
            return true;
          },
          findTerminal: () => null,
          getManagerTerminalId: () => null,
          now: () => 1700000050000,
        },
      );
      assert.equal(okReceipt.delivered, true);
      assert.equal(okReceipt.count, 1);
      assert.equal(okReceipt.deliveredAt, 1700000050000);
      assert.match(sentMessages[0], /The code changed since this note/);
      assert.equal(
        useDiffNotesStore.getState().notesByWorktree[wt][0].deliveredAt,
        1700000050000,
      );

      // Verify formatted batch message helper
      const formatted = formatBatchedDiffNotesMessage(wt, [restored[0]], relMap);
      assert.match(formatted, /src\/auth\.ts:L2-L3/);
      assert.match(formatted, /Check expiry before returning token/);
    } finally {
      useDiffNotesStore.getState().resetForTesting();
      mem.restore();
    }
  });
});

describe("Phase 2: Truthful Chat Handoff Receipt", () => {
  const baseFound = {
    project: { id: "proj-1", name: "App", path: "/tmp/app", worktrees: [] },
    worktree: { id: "wt-1", name: "main", path: "/tmp/app", terminals: [] },
    terminal: { id: "term-src", type: "claude" } as any,
  };
  const target = {
    key: "harness:codex",
    kind: "harness" as const,
    label: "Codex",
    subtitle: "Default CLI",
    terminalType: "codex" as const,
    isCurrent: false,
  };

  it("reports opened=true, started=false, delivered=false and NEVER says 'Continued in' when startTerminalChat returns false", async () => {
    const notices: Array<{ type: string; message: string; actions?: string[] }> = [];
    const copied: string[] = [];
    let shouldStart = false;
    let shouldSend = false;

    const receipt = await executeChatHandoff(
      {
        terminalId: "term-src",
        target,
        brief: "Continue fixing auth bug",
        takeOverManager: false,
      },
      {
        findTerminal: () => baseFound as any,
        currentManagerId: () => null,
        hasChatMode: () => true,
        createTerminalInScene: () => ({ id: "term-new" } as any),
        setTerminalChatMode: () => {},
        openListedLiveChat: () => {},
        visibleCanvasCenter: () => ({ x: 0, y: 0 }),
        startTerminalChat: async () => shouldStart,
        sendToManagerChat: async () => shouldSend,
        notify: (type, message, _action, _label, options) => {
          notices.push({
            type,
            message,
            actions: options?.actions?.map((a) => a.label),
          });
          return "n1";
        },
        copyText: async (text) => {
          copied.push(text);
          return true;
        },
      },
    );

    assert.equal(receipt.opened, true);
    assert.equal(receipt.started, false);
    assert.equal(receipt.delivered, false);
    assert.equal(receipt.terminalId, "term-new");
    assert.ok(receipt.error);

    assert.equal(
      notices.some((n) => n.message.includes("Continued in")),
      false,
      "Must NEVER claim 'Continued in' when brief was not delivered",
    );
    assert.equal(notices.length, 1);
    assert.equal(notices[0].type, "warn");
    assert.equal(notices[0].message, "Opened Codex. The brief wasn't sent.");
    assert.deepEqual(notices[0].actions, ["Send again", "Copy brief"]);

    // Copy helper works
    assert.equal(await receipt.copyBrief?.(), true);
    assert.deepEqual(copied, ["Continue fixing auth bug"]);

    // Retry succeeds once agent starts and accepts message
    shouldStart = true;
    shouldSend = true;
    const retryReceipt = await receipt.retry?.();
    assert.equal(retryReceipt?.started, true);
    assert.equal(retryReceipt?.delivered, true);
    assert.equal(
      notices.some((n) => n.message === "Continued in Codex"),
      true,
    );
  });

  it("reports started=true, delivered=false when sendToManagerChat fails", async () => {
    const notices: Array<{ type: string; message: string }> = [];
    const receipt = await executeChatHandoff(
      {
        terminalId: "term-src",
        target,
        brief: "Carry on with tests",
        takeOverManager: false,
      },
      {
        findTerminal: () => baseFound as any,
        currentManagerId: () => null,
        hasChatMode: () => true,
        createTerminalInScene: () => ({ id: "term-new-2" } as any),
        setTerminalChatMode: () => {},
        openListedLiveChat: () => {},
        visibleCanvasCenter: () => ({ x: 0, y: 0 }),
        startTerminalChat: async () => true,
        sendToManagerChat: async () => false,
        notify: (type, message) => {
          notices.push({ type, message });
          return "n2";
        },
      },
    );

    assert.equal(receipt.opened, true);
    assert.equal(receipt.started, true);
    assert.equal(receipt.delivered, false);
    assert.equal(
      notices.some((n) => n.message.includes("Continued in")),
      false,
    );
    assert.equal(notices[0]?.message, "Opened Codex. The brief wasn't sent.");
  });
});

describe("Phase 2: Opt-In Next Needs Me", () => {
  it("visits waiting asks oldest-first via waitingCount and returns to exact starting anchor", () => {
    resetNextNeedsMeForTesting();

    // Build real WaitingItem list using canonical waitingItems()
    const map = waitingItems({
      workdesks: ["wd-1"],
      active: "wd-1",
      tasks: [],
      requests: [
        {
          id: "req-newer",
          workdesk: "wd-1",
          at: 2000,
          terminal: "t2",
          title: "Newer draw ask",
        } as any,
        {
          id: "req-oldest",
          workdesk: "wd-1",
          at: 1000,
          terminal: "t1",
          title: "Oldest draw ask",
        } as any,
      ],
      agents: ["agent-waiting"],
      browserAsks: [],
    });
    const list: WaitingItem[] = map.get("wd-1") ?? [];
    assert.equal(list.length, 3);

    const startAnchor: NeedsMeAnchor = {
      viewport: { x: 420, y: -180, scale: 0.85 },
      focusedTerminalId: "term-home",
      activeCanvasId: "wd-1",
    };
    const visited: string[] = [];
    let restoredAnchor: NeedsMeAnchor | null = null;

    const deps = {
      collectWaitingItems: () => list,
      captureAnchor: () => startAnchor,
      focusItem: (item: WaitingItem) => {
        visited.push(
          item.kind === "request"
            ? item.request.id
            : item.kind === "agent"
              ? item.terminalId
              : item.kind,
        );
      },
      restoreAnchor: (anchor: NeedsMeAnchor) => {
        restoredAnchor = anchor;
      },
      emit: () => {},
    };

    const r1 = visitNextNeedsMe(deps);
    assert.equal(r1.action, "visited");
    const r2 = visitNextNeedsMe(deps);
    assert.equal(r2.action, "visited");
    const r3 = visitNextNeedsMe(deps);
    assert.equal(r3.action, "visited");
    assert.deepEqual(visited, ["req-oldest", "req-newer", "agent-waiting"]);

    // After the last ask, next press returns to exact saved starting position
    const r4 = visitNextNeedsMe(deps);
    assert.equal(r4.action, "returned");
    assert.deepEqual(restoredAnchor, startAnchor);
    assert.equal(getNextNeedsMeState().active, false);
  });
});

describe("Phase 2: Merge Rehearsal Staleness", () => {
  it("marks rehearsal stale automatically when either branch HEAD moves", () => {
    const snap = createRehearsalSnapshot({
      result: {
        ok: true,
        branch: "feat/truth",
        targetBranch: "main",
        cleanMerge: true,
        conflicts: [],
        verifyRan: true,
        verifyPassed: true,
        verifyExitCode: 0,
        outputTail: "All checks passed",
        durationMs: 412,
      },
      sourceCommitHash: "1111111aaaa",
      targetCommitHash: "2222222bbbb",
      testedAt: 1700000100000,
    });

    assert.equal(isRehearsalStale(snap, "1111111aaaa", "2222222bbbb"), false);
    assert.equal(
      isRehearsalStale(snap, "3333333cccc", "2222222bbbb"),
      true,
      "must become stale when source HEAD moves",
    );
    assert.equal(
      isRehearsalStale(snap, "1111111aaaa", "4444444dddd"),
      true,
      "must become stale when target HEAD moves",
    );
  });
});

describe("Phase 2: Terminal Survival Mark (ephemeralFallback)", () => {
  function createFakeLocalPty(pid = 9001): pty.IPty {
    let exitCb: ((e: { exitCode: number }) => void) | null = null;
    return {
      pid,
      cols: 80,
      rows: 24,
      process: "zsh",
      handleFlowControl: false,
      onData: () => ({ dispose: () => {} }),
      onExit: (cb) => {
        exitCb = cb;
        return { dispose: () => {} };
      },
      resize: () => {},
      write: () => {},
      kill: () => {
        exitCb?.({ exitCode: 0 });
      },
      pause: () => {},
      resume: () => {},
      clear: () => {},
    } as unknown as pty.IPty;
  }

  it("sets ephemeralFallback=true and survivalNotice ONLY when daemon fallback occurs", async () => {
    const tmpCwd = os.tmpdir();
    const failingDaemon = {
      spawnSession: async () => {
        throw new Error("daemon socket ECONNREFUSED");
      },
      listSessions: async () => [],
      attachSession: async () => {
        throw new Error("unavailable");
      },
      clearExited: async () => {},
      disconnect: () => {},
    } as any;

    const manager = new PtyManager({
      spawn: () => createFakeLocalPty(4242),
      buildLaunchSpec: async (opts) => ({
        file: "/bin/zsh",
        args: [],
        cwd: opts.cwd,
        env: {},
      }),
      daemon: failingDaemon,
    });

    // 1. Daemon requested & failed -> falls back to local PTY -> ephemeralFallback=true
    const fallbackId = await manager.create({
      cwd: tmpCwd,
      terminalId: "term-fallback",
      daemonize: true,
    });
    assert.equal(manager.isEphemeralFallback(fallbackId), true);
    const fbMeta = manager.getSessionMetadataByTerminal("term-fallback");
    assert.equal(fbMeta?.ephemeralFallback, true);
    assert.equal(fbMeta?.daemonized, false);
    assert.equal(fbMeta?.survivalNotice, EPHEMERAL_FALLBACK_SURVIVAL_NOTICE);
    assert.match(fbMeta?.ephemeralFallbackReason ?? "", /ECONNREFUSED/);

    // 2. Normal local terminal (daemon NOT requested) -> ephemeralFallback=false, survivalNotice=null
    const plainId = await manager.create({
      cwd: tmpCwd,
      terminalId: "term-plain",
      daemonize: false,
    });
    assert.equal(manager.isEphemeralFallback(plainId), false);
    const plainMeta = manager.getSessionMetadata(plainId);
    assert.equal(plainMeta?.ephemeralFallback, false);
    assert.equal(plainMeta?.survivalNotice, null);

    await manager.destroyAll();
  });
});

describe("Phase 3: Proof Lens, Decision Lens & Constraint Thread", () => {
  it("Proof Lens enforces 3 states, human-only close, and automatic reopen on diff change", () => {
    const mem = installMemoryLocalStorage();
    try {
      useProofLensStore.getState().resetForTesting();
      const wt = "/tmp/repo-proof";

      const created = useProofLensStore.getState().createPromise({
        worktreePath: wt,
        surfaceId: "browser-1",
        surfaceLabel: "Checkout page",
        viewportWidth: 320,
        mark: {
          kind: "circle",
          points: [
            { x: 0.2, y: 0.7 },
            { x: 0.8, y: 0.7 },
            { x: 0.8, y: 0.9 },
          ],
        },
        statement: "Fits at 320.",
        diffFingerprint: "df_v1",
      });
      assert.equal(created.state, "open");

      // Cannot close before evidence is shown
      assert.equal(
        useProofLensStore.getState().acceptPromise(created.id, "human").ok,
        false,
      );

      // Agent attaches evidence + passing machine check -> moves ONLY to "shown"
      const shown = useProofLensStore.getState().attachEvidence(created.id, {
        viewportWidth: 320,
        beforeImageUrl: "data:image/png;base64,before",
        afterImageUrl: "data:image/png;base64,after",
        diffFingerprint: "df_v1",
        machineCheck: {
          command: "pnpm test:checkout",
          passed: true,
          checkedAt: Date.now(),
        },
        submittedBy: "agent",
      });
      assert.equal(shown?.state, "shown");

      // Agent is forbidden from closing a visual promise
      const agentAttempt = useProofLensStore
        .getState()
        .acceptPromise(created.id, "agent");
      assert.equal(agentAttempt.ok, false);
      assert.equal(
        useProofLensStore.getState().promisesById[created.id].state,
        "shown",
      );

      // Human closes it -> "kept"
      const humanAccept = useProofLensStore
        .getState()
        .acceptPromise(created.id, "human");
      assert.equal(humanAccept.ok, true);
      assert.equal(
        useProofLensStore.getState().promisesById[created.id].state,
        "kept",
      );

      // Diff fingerprint changes -> automatically reopens to "open"
      const reopened = useProofLensStore
        .getState()
        .syncDiffFingerprint(wt, "df_v2");
      assert.deepEqual(reopened, [created.id]);
      const afterChange = useProofLensStore.getState().promisesById[created.id];
      assert.equal(afterChange.state, "open");
      assert.ok(afterChange.reopenedReason);
    } finally {
      useProofLensStore.getState().resetForTesting();
      mem.restore();
    }
  });

  it("Decision Lens outputs strictly factual lines and 'Effect not known' when empty", () => {
    assert.deepEqual(summarizeDecisionFacts(null), [UNKNOWN_EFFECT_LABEL]);
    assert.deepEqual(summarizeDecisionFacts({}), [UNKNOWN_EFFECT_LABEL]);

    const factual = summarizeDecisionFacts({
      command: "pnpm db:migrate",
      folder: "billing-fix",
      blockedAgentsCount: 2,
      mergeRehearsal: {
        cleanMerge: true,
        conflictsCount: 0,
        verifyPassed: true,
        stale: false,
        branch: "billing-fix",
        targetBranch: "main",
      },
    });
    assert.deepEqual(factual, [
      "Runs `pnpm db:migrate` in billing-fix.",
      "2 agents are waiting on it.",
      "Merge rehearsal billing-fix → main: clean merge, check passed.",
    ]);
  });

  it("Constraint Thread separates Enforced path/pattern rules from non-checkable Reminders", () => {
    const reminder = {
      id: "r1",
      statement: "Keep copy warm and concise",
      sectionLabel: "Website",
      tiedBy: "human" as const,
      tiedAt: 1700000000000,
    };
    assert.equal(classifyConstraintRule(reminder), "reminder");
    assert.deepEqual(evaluateConstraintRule(reminder, ["src/memory/tabs.tsx"]), {
      kind: "reminder",
      violatedPaths: [],
      shouldRaiseAsk: false,
    });

    const enforced = {
      id: "r2",
      statement: "Do not move Memory tabs",
      sectionLabel: "Memory",
      protectedPaths: ["src/memory"],
      protectedPatterns: ["\\.env"],
      tiedBy: "human" as const,
      tiedAt: 1700000000000,
    };
    assert.equal(classifyConstraintRule(enforced), "enforced");
    const check = evaluateConstraintRule(enforced, [
      "src/memory/MemoryView.tsx",
      "src/other/foo.ts",
    ]);
    assert.equal(check.kind, "enforced");
    assert.deepEqual(check.violatedPaths, ["src/memory/MemoryView.tsx"]);
    assert.equal(check.shouldRaiseAsk, true);
  });
});

describe("Phase 2: CoW Warm-Cache Pilot Safety Blocklist", () => {
  it("stays disabled by default, blocks .env/.git/outside symlinks, and clones clean allowlisted dirs", async () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "cow-warm-cache-test-"));
    const srcRepo = path.join(tmpBase, "repo");
    const dstWt = path.join(tmpBase, "wt");
    const outsideFile = path.join(tmpBase, "secret-outside.txt");

    try {
      fs.mkdirSync(path.join(srcRepo, "node_modules", "pkg-a"), { recursive: true });
      fs.writeFileSync(path.join(srcRepo, "node_modules", "pkg-a", "index.js"), "module.exports = 1;");
      fs.mkdirSync(path.join(srcRepo, ".git"), { recursive: true });
      fs.writeFileSync(path.join(srcRepo, ".env"), "SECRET=123");
      fs.writeFileSync(path.join(srcRepo, ".env.local"), "TOKEN=abc");
      fs.writeFileSync(outsideFile, "do not leak");
      fs.mkdirSync(dstWt, { recursive: true });

      // 1. Disabled by default
      const disabled = await warmDependencyCache({
        sourceRepoPath: srcRepo,
        targetWorktreePath: dstWt,
        platform: "darwin",
      });
      assert.equal(disabled.ok, false);
      assert.equal(disabled.skipped, true);
      assert.equal(disabled.reason, "disabled");

      // 2. Direct blocklist checks
      assert.equal(isBlockedWarmCacheEntry(".env").blocked, true);
      assert.equal(isBlockedWarmCacheEntry(".env.production").blocked, true);
      assert.equal(isBlockedWarmCacheEntry(".git").blocked, true);
      assert.equal(isBlockedWarmCacheEntry("src").blocked, true);
      assert.equal(isBlockedWarmCacheEntry("node_modules/.git").blocked, true);
      assert.equal(isBlockedWarmCacheEntry("node_modules").blocked, false);
      assert.equal(isBlockedWarmCacheEntry(".pnpm-store").blocked, false);

      // 3. Explicit request for .env & .git is blocked while clean node_modules clones
      const clonedCalls: Array<[string, string]> = [];
      const res = await warmDependencyCache({
        enabled: true,
        sourceRepoPath: srcRepo,
        targetWorktreePath: dstWt,
        requestedDirs: [".env", ".env.local", ".git", "node_modules"],
        platform: "darwin",
        execClone: async (s, d) => {
          clonedCalls.push([s, d]);
        },
      });
      assert.deepEqual(res.clonedDirs, ["node_modules"]);
      assert.equal(clonedCalls.length, 1);
      assert.deepEqual(
        res.blockedEntries.map((b) => b.entry),
        [".env", ".env.local", ".git"],
      );

      // 4. Nested symlink escaping repo root inside node_modules blocks cloning node_modules
      fs.symlinkSync(outsideFile, path.join(srcRepo, "node_modules", "escape-link"));
      const clonedAfterEscape: string[] = [];
      const blockedEscape = await warmDependencyCache({
        enabled: true,
        sourceRepoPath: srcRepo,
        targetWorktreePath: dstWt,
        requestedDirs: ["node_modules"],
        platform: "darwin",
        execClone: async (_s, d) => {
          clonedAfterEscape.push(d);
        },
      });
      assert.deepEqual(blockedEscape.clonedDirs, []);
      assert.equal(clonedAfterEscape.length, 0);
      assert.equal(
        blockedEscape.blockedEntries.some((b) => b.entry.includes("escape-link")),
        true,
      );
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });
});

describe("CoW inspection must fail closed", () => {
  it("refuses a dependency tree whose deep entries could not be inspected", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cow-deep-audit-"));
    try {
      const source = path.join(root, "source");
      const target = path.join(root, "target");
      const deep = path.join(source, "node_modules", ...Array(10).fill("nested"));
      fs.mkdirSync(deep, { recursive: true });
      fs.mkdirSync(target);
      fs.writeFileSync(path.join(deep, ".env"), "PRIVATE=value");
      let clones = 0;
      const result = await warmDependencyCache({ enabled: true, platform: "darwin", sourceRepoPath: source, targetWorktreePath: target, execClone: async () => { clones++; } });
      assert.equal(result.ok, false);
      assert.equal(clones, 0);
      assert.ok(result.blockedEntries.some((entry) => entry.reason.includes("inspection depth")));
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});

describe("Git status response ordering", () => {
  it("ignores late status, merge and stash replies after switching folders", async () => {
    const { JSDOM } = await import("jsdom");
    const { createRoot } = await import("react-dom/client");
    const { createElement, act } = await import("react");
    const { useGitStatus } = await import("../src/hooks/useGitStatus");
    const dom = new JSDOM("<div id='root'></div>");
    const previous = { window: globalThis.window, document: globalThis.document, act: (globalThis as any).IS_REACT_ACT_ENVIRONMENT };
    (globalThis as any).window = dom.window;
    (globalThis as any).document = dom.window.document;
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const statusResolvers: Array<(entries: any[]) => void> = [];
    const mergeResolvers: Array<(state: any) => void> = [];
    const stashResolvers: Array<(state: any[]) => void> = [];
    (dom.window as any).feynest = { git: {
      status: () => new Promise((resolve) => statusResolvers.push(resolve)),
      mergeState: () => new Promise((resolve) => mergeResolvers.push(resolve)),
      stashList: () => new Promise((resolve) => stashResolvers.push(resolve)),
      onChanged: () => () => {},
    } };
    let latest!: ReturnType<typeof useGitStatus>;
    function Probe({ folder }: { folder: string }) { latest = useGitStatus(folder); return null; }
    const root = createRoot(dom.window.document.getElementById("root")!);
    try {
      await act(async () => { root.render(createElement(Probe, { folder: "/audit/old" })); });
      await act(async () => { statusResolvers[0]([]); });
      assert.equal(mergeResolvers.length, 1);
      await act(async () => { root.render(createElement(Probe, { folder: "/audit/new" })); });
      await act(async () => { statusResolvers[1]([{ path: "new.txt", staged: false, status: "M" }]); });
      await act(async () => { mergeResolvers[1]({ type: "none" }); stashResolvers[1]([]); });
      await act(async () => { mergeResolvers[0]({ type: "merge", branch: "old" }); stashResolvers[0]([{ index: 0, message: "old" }]); });
      assert.deepEqual(latest.mergeState, { type: "none" });
      assert.deepEqual(latest.stashes, []);
      assert.equal(latest.changedFiles[0].path, "new.txt");
      // Two refreshes for the same folder may resolve in reverse order too.
      let first!: Promise<void>, second!: Promise<void>;
      await act(async () => { first = latest.refresh(); second = latest.refresh(); });
      await act(async () => { statusResolvers[3]([{ path: "newest.txt", staged: false, status: "M" }]); });
      await act(async () => { mergeResolvers[2]({ type: "none" }); stashResolvers[2]([]); await second; });
      await act(async () => { statusResolvers[2]([{ path: "stale.txt", staged: false, status: "M" }]); await first; });
      assert.equal(latest.changedFiles[0].path, "newest.txt");
    } finally {
      await act(async () => { root.unmount(); });
      (globalThis as any).window = previous.window;
      (globalThis as any).document = previous.document;
      (globalThis as any).IS_REACT_ACT_ENVIRONMENT = previous.act;
      dom.window.close();
    }
  });
});
