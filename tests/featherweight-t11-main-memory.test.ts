import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient, type SupabaseClient, type Session } from "@supabase/supabase-js";

// Isolate HOME before importing usage-collector / session-search-index so all
// disk caches and scanned directories stay inside a temp folder.
const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-t11-home-"));
const originalHome = process.env.HOME;
process.env.HOME = tempHome;
for (const key of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "KIMI_SHARE_DIR", "WUU_HOME"]) {
  delete process.env[key];
}
fs.mkdirSync(path.join(tempHome, ".feynest"), { recursive: true });

const usage = await import("../electron/usage-collector.ts");
const { NotchAggregator } = await import("../electron/notch-island/notch-aggregator.ts");
const {
  TelemetryService,
  extractFirstUserPrompt,
  rememberSeenEventKey,
  FIRST_PROMPT_HEAD_MAX_BYTES,
  MAX_DELTA_READ_BYTES,
  MAX_SESSION_REMAINDER_BYTES,
  MAX_SEEN_EVENT_KEYS,
} = await import("../electron/telemetry-service.ts");
const {
  readCodexSessionMeta,
  CODEX_META_HEAD_MAX_BYTES,
} = await import("../electron/session-discovery.ts");
const { SessionScanner } = await import("../electron/session-scanner.ts");
const {
  listSessionsForProjects,
  clearSessionIndexCache,
  sessionIndexCacheSize,
  SESSION_INDEX_FILE_CACHE_MAX,
} = await import("../electron/session-search-index.ts");
const {
  ApiServer,
  changeWorktrees,
  pendingWorktreeGitCount,
} = await import("../electron/api-server.ts");
const auth = await import("../electron/auth.ts");
const { DEFAULT_NOTCH_PREFS } = await import("../shared/notch-island.ts");

test.after(() => {
  usage.setUsageFileCacheIdleTtlForTests(null);
  usage.clearUsageFileCache();
  usage.invalidateUsageSummaryCache();
  clearSessionIndexCache();
  auth.resetAuthForTests();
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  fs.rmSync(tempHome, { recursive: true, force: true });
});

function localDateKey(daysAgo: number): string {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, 12, 0, 0);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function makeClaudeUsageLine(daysAgo: number, id: string, output = 50): string {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, 12, 0, 0);
  return JSON.stringify({
    type: "assistant",
    timestamp: d.toISOString(),
    requestId: `req-${id}`,
    cwd: "/tmp/t11-demo",
    message: {
      id: `msg-${id}`,
      model: "claude-opus-4-6",
      usage: {
        input_tokens: 10,
        output_tokens: output,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    },
  });
}

// ---------------------------------------------------------------------------
// 1. B1: UsageCollector memory bounds, idle TTL, heatmapDiskCache release,
//    summary/range LRU caps, and lightweight today-only prewarmUsage
// ---------------------------------------------------------------------------

test("B1: UsageCollector bounds parsedFiles <= 250, parsedRecords <= 15000, sweeps on idle TTL, releases heatmapDiskCache, and caps summary/range caches", async () => {
  const claudeDir = path.join(tempHome, ".claude", "projects", "-tmp-t11-usage");
  fs.mkdirSync(claudeDir, { recursive: true });
  usage.invalidateUsageSummaryCache();
  usage.clearUsageFileCache();

  assert.equal(usage.PARSED_FILES_MAX, 250);
  assert.equal(usage.PARSED_RECORDS_MAX, 15_000);
  assert.equal(usage.USAGE_SUMMARY_CACHE_MAX, 14);
  assert.equal(usage.USAGE_RANGE_SUMMARY_CACHE_MAX, 6);

  try {
    // Seed 260 files × 80 records = 20,800 records (exceeds BOTH 250 files and 15,000 records).
    for (let i = 0; i < 260; i++) {
      const lines = Array.from({ length: 80 }, (_, n) =>
        makeClaudeUsageLine(n % 3, `f${i}-${n}`),
      );
      fs.writeFileSync(path.join(claudeDir, `session-${i}.jsonl`), `${lines.join("\n")}\n`);
    }

    const range = await usage.collectUsageRange(localDateKey(3), localDateKey(0));
    assert.equal(range.totalOutput, 260 * 80 * 50);

    const stats = usage.usageFileCacheStats();
    assert.ok(
      stats.files <= 250,
      `expected parsedFiles <= 250, got ${stats.files}`,
    );
    assert.ok(
      stats.records <= 15_000,
      `expected parsedRecords <= 15000, got ${stats.records}`,
    );
    assert.ok(stats.records > 0, "cache should still retain recent entries up to cap");

    // Idle TTL sweep releases all parsedFiles records.
    const swept = usage.sweepUsageFileCacheIfIdle(
      Date.now() + usage.USAGE_FILE_CACHE_IDLE_TTL_MS + 100,
    );
    assert.equal(swept, true);
    assert.equal(usage.usageFileCacheStats().files, 0);
    assert.equal(usage.usageFileCacheStats().records, 0);

    // Timer-based idle TTL sweep works automatically as well.
    usage.setUsageFileCacheIdleTtlForTests(25);
    await usage.collectUsage(localDateKey(0));
    assert.ok(usage.usageFileCacheStats().files > 0);
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(usage.usageFileCacheStats().files, 0);
    assert.equal(usage.usageFileCacheStats().records, 0);
    usage.setUsageFileCacheIdleTtlForTests(null);

    // Heatmap collection releases heatmapDiskCache immediately on completion.
    const heatmap = await usage.collectHeatmapData();
    assert.ok(Object.keys(heatmap).length > 0);
    assert.equal(
      usage.usageCacheDiagnostics().heatmapDiskCacheLoaded,
      false,
      "heatmapDiskCache must be null after collectHeatmapData",
    );

    await usage.collectWorkdeskActivity({ skipCache: true });
    assert.equal(
      usage.usageCacheDiagnostics().heatmapDiskCacheLoaded,
      false,
      "heatmapDiskCache must be null after collectWorkdeskActivity",
    );

    // Cap usageSummaryCache (<= 14) and usageRangeSummaryCache (<= 6).
    usage.invalidateUsageSummaryCache();
    for (let d = 0; d < 18; d++) {
      await usage.collectUsage(localDateKey(d + 5));
    }
    assert.ok(
      usage.usageCacheDiagnostics().summaryCacheSize <= 14,
      `expected summaryCacheSize <= 14, got ${usage.usageCacheDiagnostics().summaryCacheSize}`,
    );

    for (let r = 0; r < 9; r++) {
      await usage.collectUsageRange(localDateKey(r + 12), localDateKey(r + 10));
    }
    assert.ok(
      usage.usageCacheDiagnostics().rangeSummaryCacheSize <= 6,
      `expected rangeSummaryCacheSize <= 6, got ${usage.usageCacheDiagnostics().rangeSummaryCacheSize}`,
    );

    // prewarmUsage is today-only and releases parsedFiles afterward.
    usage.invalidateUsageSummaryCache();
    usage.clearUsageFileCache();
    await usage.prewarmUsage();
    const diagAfterPrewarm = usage.usageCacheDiagnostics();
    assert.equal(diagAfterPrewarm.summaryCacheSize, 1, "prewarmUsage caches only today's summary");
    assert.equal(diagAfterPrewarm.rangeSummaryCacheSize, 0, "prewarmUsage does not pre-parse multi-day ranges");
    assert.equal(diagAfterPrewarm.parsedFiles, 0, "prewarmUsage releases parsedFiles after building today's summary");
    assert.equal(diagAfterPrewarm.parsedRecords, 0, "prewarmUsage releases parsedRecords after building today's summary");
    assert.equal(diagAfterPrewarm.heatmapDiskCacheLoaded, false);
  } finally {
    fs.rmSync(claudeDir, { recursive: true, force: true });
    usage.invalidateUsageSummaryCache();
    usage.clearUsageFileCache();
  }
});

// ---------------------------------------------------------------------------
// 2. B2: NotchAggregator.buildSnapshot makes ZERO transcriptOf() calls
// ---------------------------------------------------------------------------

test("B2: NotchAggregator.buildSnapshot never calls chatEngine.transcriptOf()", () => {
  let transcriptOfCalls = 0;

  const fakeChatEngine = {
    listSessions: () => [
      {
        terminalId: "term-chat-1",
        agent: "claude",
        cwd: "/tmp/repo",
        approvals: [],
        questions: [],
      },
      {
        terminalId: "term-chat-2",
        agent: "codex",
        cwd: "/tmp/repo",
        approvals: [
          {
            requestId: "req-1",
            toolName: "Bash",
            input: { command: "ls -la" },
          },
        ],
        questions: [],
      },
    ],
    transcriptOf: () => {
      transcriptOfCalls += 1;
      throw new Error("buildSnapshot must NOT replay transcripts via transcriptOf()");
    },
  };

  const aggregator = new NotchAggregator({
    chatEngine: fakeChatEngine as never,
    telemetryService: {
      listTerminalSnapshots: () => [],
      getTerminalSnapshot: () => null,
    } as never,
    ptyManager: {
      findByTerminal: () => undefined,
      getOutput: () => [],
    } as never,
    taskStore: {
      list: () => [],
      all: () => [],
    } as never,
    taskRunner: {} as never,
    customAgentStore: { get: () => undefined } as never,
    harnessProfileStore: { getProfile: () => undefined } as never,
    getBrowserAsks: () => [],
    answerBrowserAsk: () => false,
    listSavedTerminals: () => [],
    getActiveWorkdesk: () => ({ id: "desk-1", name: "Main" }),
    getManagerTerminalId: () => "term-chat-1",
    jumpToTarget: () => {},
  });

  const geometry = {
    displayId: 1,
    hasNotch: true,
    notchWidth: 186,
    notchHeight: 32,
    notchCenterOffset: 0,
    menuBarHeight: 37,
    barHeight: 32,
    source: "native" as const,
    displayBounds: { x: 0, y: 0, width: 1512, height: 982 },
    scaleFactor: 2,
  };

  for (let i = 0; i < 5; i++) {
    const { snapshot } = aggregator.buildSnapshot({
      surface: "pill",
      geometry,
      prefs: DEFAULT_NOTCH_PREFS,
      activeTab: "agents",
      miniChatTerminalId: null,
    });
    assert.equal(snapshot.agents.length, 2);
    assert.equal(snapshot.pending.length, 1);
  }

  assert.equal(transcriptOfCalls, 0);
});

// ---------------------------------------------------------------------------
// 3. B3: Bounded <= 64 KiB head reads in extractFirstUserPrompt &
//    readCodexSessionMeta, single first-prompt scan, 1 MiB delta cap,
//    and > 256 KiB sessionRemainder discard
// ---------------------------------------------------------------------------

test("B3: extractFirstUserPrompt and readCodexSessionMeta read <= 64 KiB on multi-MB JSONL files", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-t11-head-"));
  try {
    const claudeFile = path.join(dir, "huge-claude.jsonl");
    const codexFile = path.join(dir, "huge-codex.jsonl");
    const fillerLine = `${JSON.stringify({ type: "progress", data: "x".repeat(4000) })}\n`;
    const bigPad = fillerLine.repeat(1200); // ~4.8 MB

    fs.writeFileSync(
      claudeFile,
      `${JSON.stringify({ type: "system", subtype: "init" })}\n` +
        `${JSON.stringify({ type: "user", message: { role: "user", content: "Fix the memory leak" } })}\n` +
        bigPad,
      "utf-8",
    );

    fs.writeFileSync(
      codexFile,
      `${JSON.stringify({
        type: "session_meta",
        payload: {
          id: "codex-uuid-123",
          cwd: "/tmp/huge-codex-repo",
          timestamp: "2026-12-28T10:00:00.000Z",
        },
      })}\n` + bigPad,
      "utf-8",
    );

    assert.ok(fs.statSync(claudeFile).size > 4 * 1024 * 1024);
    assert.ok(fs.statSync(codexFile).size > 4 * 1024 * 1024);

    let readFileSyncCalls = 0;
    const readSyncLengths: number[] = [];
    const origReadFileSync = fs.readFileSync;
    const origReadSync = fs.readSync;

    t.mock.method(fs, "readFileSync", (...args: Parameters<typeof fs.readFileSync>) => {
      if (args[0] === claudeFile || args[0] === codexFile) {
        readFileSyncCalls += 1;
      }
      return origReadFileSync.apply(fs, args);
    });
    t.mock.method(fs, "readSync", (...args: Parameters<typeof fs.readSync>) => {
      const len = typeof args[3] === "number" ? args[3] : (args[1] as Buffer).length;
      readSyncLengths.push(len);
      return origReadSync.apply(fs, args);
    });

    const prompt = extractFirstUserPrompt(claudeFile, "claude");
    assert.equal(prompt, "Fix the memory leak");

    const meta = readCodexSessionMeta(codexFile);
    assert.equal(meta.sessionId, "codex-uuid-123");
    assert.equal(meta.cwd, "/tmp/huge-codex-repo");
    assert.equal(meta.timestampMs, Date.parse("2026-12-28T10:00:00.000Z"));

    assert.equal(readFileSyncCalls, 0, "must never call whole-file readFileSync");
    assert.equal(readSyncLengths.length, 2);
    for (const len of readSyncLengths) {
      assert.ok(
        len <= FIRST_PROMPT_HEAD_MAX_BYTES && len <= CODEX_META_HEAD_MAX_BYTES,
        `expected readSync length <= 64 KiB, got ${len}`,
      );
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("B3: TelemetryService.readSessionDelta scans missing prompt at most once, caps delta reads to 1 MiB, and discards > 256 KiB remainders", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-t11-delta-"));
  const sessionFile = path.join(dir, "session.jsonl");
  const service = new TelemetryService({
    now: () => 1_700_000_000_000,
    sessionPollIntervalMs: 60_000,
  });

  try {
    // 1. Write > 64 KiB of non-prompt lines so attachSessionSource finds no prompt and sets firstPromptScannedOnce.
    const noPromptLine = `${JSON.stringify({ type: "system", subtype: "tick", pad: "a".repeat(2000) })}\n`;
    fs.writeFileSync(sessionFile, noPromptLine.repeat(40), "utf-8"); // ~80 KiB

    service.registerTerminal({
      terminalId: "term-delta",
      worktreePath: "/tmp/repo",
      provider: "claude",
      ptyId: 42,
    });
    service.attachSessionSource({
      terminalId: "term-delta",
      provider: "claude",
      sessionId: "sess-delta",
      sessionFile,
      confidence: "strong",
    });

    const internal = service as unknown as {
      terminals: Map<string, {
        sessionOffset: number;
        sessionRemainder: string;
        discardingOversizedLine: boolean;
        firstPromptScannedOnce: boolean;
      }>;
      readSessionDelta: (state: unknown) => Promise<void>;
    };
    const state = internal.terminals.get("term-delta")!;
    assert.equal(state.firstPromptScannedOnce, true, "file >= 64 KiB with no prompt is marked scanned once");

    // 2. Append > 1.3 MiB of data: a single readSessionDelta tick must read at most MAX_DELTA_READ_BYTES (1 MiB).
    const offsetBefore = state.sessionOffset;
    const bulkLine = `${JSON.stringify({ type: "progress", pad: "b".repeat(4000) })}\n`;
    fs.appendFileSync(sessionFile, bulkLine.repeat(350), "utf-8"); // ~1.4 MiB
    await internal.readSessionDelta(state);
    assert.equal(
      state.sessionOffset - offsetBefore,
      MAX_DELTA_READ_BYTES,
      "single delta tick must cap read size to 1 MiB",
    );

    // Drain remaining bytes
    await internal.readSessionDelta(state);
    assert.equal(state.sessionOffset, fs.statSync(sessionFile).size);

    // 3. Append a > 256 KiB partial line (no newline): sessionRemainder must be discarded ("").
    const hugePartial = `{"type":"progress","blob":"${"z".repeat(MAX_SESSION_REMAINDER_BYTES + 10_000)}`;
    fs.appendFileSync(sessionFile, hugePartial, "utf-8");
    await internal.readSessionDelta(state);
    assert.equal(state.sessionRemainder, "", "remainder > 256 KiB must be discarded");
    assert.equal(state.discardingOversizedLine, true);

    // Finish the oversized line with a newline and append a valid turn_complete event after it.
    fs.appendFileSync(
      sessionFile,
      `"}\n${JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" } })}\n`,
      "utf-8",
    );
    await internal.readSessionDelta(state);
    assert.equal(state.discardingOversizedLine, false);
    assert.equal(service.getTerminalSnapshot("term-delta")?.turn_state, "turn_complete");
  } finally {
    service.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 4. B5: TelemetryService.unregisterTerminal() & openCodeEventKeys <= 5000
// ---------------------------------------------------------------------------

test("B5: TelemetryService.unregisterTerminal removes state/pty mappings and openCodeEventKeys caps at 5000", () => {
  const service = new TelemetryService({ now: () => 1_700_000_000_000 });
  const internal = service as unknown as {
    terminals: Map<string, { openCodeEventKeys: Set<string> }>;
    ptyToTerminal: Map<number, string>;
  };

  try {
    for (let i = 0; i < 50; i++) {
      service.registerTerminal({
        terminalId: `term-${i}`,
        worktreePath: "/tmp/repo",
        provider: "opencode",
        ptyId: 1000 + i,
      });
    }
    assert.equal(internal.terminals.size, 50);
    assert.equal(internal.ptyToTerminal.size, 50);

    // Feed 10,000 event keys into terminal 0's openCodeEventKeys via rememberSeenEventKey
    const seen = internal.terminals.get("term-0")!.openCodeEventKeys;
    for (let k = 0; k < 10_000; k++) {
      rememberSeenEventKey(seen, `ev-${k}`);
    }
    assert.equal(seen.size, MAX_SEEN_EVENT_KEYS);
    assert.equal(seen.has("ev-0"), false, "oldest event keys must be evicted");
    assert.equal(seen.has("ev-4999"), false);
    assert.equal(seen.has("ev-5000"), true, "newest 5000 keys must be retained");
    assert.equal(seen.has("ev-9999"), true);

    // Unregister 49 of the 50 terminals
    for (let i = 1; i < 50; i++) {
      assert.equal(service.unregisterTerminal(`term-${i}`), true);
    }
    assert.equal(service.unregisterTerminal("does-not-exist"), false);
    assert.equal(internal.terminals.size, 1);
    assert.equal(internal.ptyToTerminal.size, 1);
    assert.equal(service.getTerminalSnapshot("term-1"), null);
    assert.ok(service.getTerminalSnapshot("term-0"));
    assert.equal(service.terminalForPty(1001), null);
    assert.equal(service.terminalForPty(1000), "term-0");
  } finally {
    service.dispose();
  }
});

// ---------------------------------------------------------------------------
// 5. B6: session-search-index fileCache LRU <= 2,000
// ---------------------------------------------------------------------------

test("B6: session-search-index caps fileCache at LRU 2000 entries", async () => {
  assert.equal(SESSION_INDEX_FILE_CACHE_MAX, 2_000);
  clearSessionIndexCache();

  const projectDir = "/tmp/t11-search-project";
  const encodedDir = path.join(
    tempHome,
    ".claude",
    "projects",
    projectDir.replace(/\//g, "-"),
  );
  fs.mkdirSync(encodedDir, { recursive: true });

  try {
    const sampleLine = `${JSON.stringify({
      type: "user",
      cwd: projectDir,
      message: { role: "user", content: "hello" },
    })}\n`;
    for (let i = 0; i < 2_050; i++) {
      fs.writeFileSync(path.join(encodedDir, `s-${i}.jsonl`), sampleLine);
    }

    const entries = await listSessionsForProjects([projectDir]);
    assert.equal(entries.length, 2_050);
    assert.equal(
      sessionIndexCacheSize(),
      2_000,
      `fileCache must be capped at 2000, got ${sessionIndexCacheSize()}`,
    );
  } finally {
    clearSessionIndexCache();
    fs.rmSync(encodedDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 6. B6: ApiServer.forgetTerminal() & worktreeGit settle cleanup &
//    SessionScanner.start() non-blocking deferral
// ---------------------------------------------------------------------------

test("B6: ApiServer.forgetTerminal cleans per-terminal maps and changeWorktrees cleans worktreeGit on settle", async () => {
  // Inspect forgetTerminal via prototype on a lightweight mock shape of ApiServer's private maps.
  const forgotten: string[] = [];
  const fakeServer = {
    launchBriefs: new Map([["term-x", { at: "now" }]]),
    lastTurnState: new Map([["term-x", "turn_complete"]]),
    chatAsksWaiting: new Map([["term-x", [{ askId: "a1", text: "hi", from: { kind: "terminal", id: "t2" } }]]]),
    movingAgents: new Map([["term-x", true]]),
    deps: { secretShield: { forget: (id: string) => forgotten.push(`secrets ${id}`) } },
    workerAdmission: { planEnded: (id: string) => forgotten.push(`plan ${id}`) },
  };
  ApiServer.prototype.forgetTerminal.call(fakeServer, "term-x");

  assert.equal(fakeServer.launchBriefs.size, 0);
  assert.equal(fakeServer.lastTurnState.size, 0);
  assert.equal(fakeServer.chatAsksWaiting.size, 0);
  assert.equal(fakeServer.movingAgents.size, 0);
  assert.deepEqual(forgotten, ["secrets term-x", "plan term-x"]);

  // changeWorktrees should clean worktreeGit even when git fails.
  const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-t11-nongit-"));
  try {
    await assert.rejects(() => changeWorktrees(nonGitDir, ["worktree", "list"], 5_000));
    // Allow microtask finally handler to flush
    await Promise.resolve();
    assert.equal(pendingWorktreeGitCount(), 0);
  } finally {
    fs.rmSync(nonGitDir, { recursive: true, force: true });
  }
});

test("B3: SessionScanner.start defers initial scan off the caller's synchronous turn when deferInitialScan is true", async () => {
  const scanner = new SessionScanner();
  let calledSynchronously = false;
  let calledAsync = false;

  const done = new Promise<void>((resolve) => {
    let inStart = true;
    scanner.start(
      () => {
        if (inStart) calledSynchronously = true;
        else calledAsync = true;
        scanner.stop();
        resolve();
      },
      { deferInitialScan: true },
    );
    inStart = false;
  });

  await done;
  assert.equal(calledSynchronously, false, "SessionScanner.start({ deferInitialScan: true }) must not run initial scan synchronously");
  assert.equal(calledAsync, true);
});

// ---------------------------------------------------------------------------
// 7. B2-Startup: electron/auth.ts instant local hydrate, non-blocking verify,
//    and offline clearSession() bug fix
// ---------------------------------------------------------------------------

function makeSavedSession(): Session {
  return {
    access_token: "access-tok-123",
    refresh_token: "refresh-tok-456",
    expires_in: 3600,
    token_type: "bearer",
    user: {
      id: "user-t11",
      app_metadata: {},
      user_metadata: {
        user_name: "featherweight",
        avatar_url: "https://example.com/avatar.png",
      },
      aud: "authenticated",
      created_at: "2026-01-01T00:00:00.000Z",
      email: "fw@example.com",
    },
  };
}

function makeMockSupabase(
  setSessionImpl: () => Promise<{ data: { session: Session | null }; error: unknown }>,
  opts?: { emitInitialNullSession?: boolean },
): SupabaseClient {
  return {
    auth: {
      onAuthStateChange: (cb: (event: string, session: Session | null) => void) => {
        if (opts?.emitInitialNullSession) {
          queueMicrotask(() => cb("INITIAL_SESSION", null));
        }
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
      setSession: setSessionImpl,
      signOut: async () => ({ error: null }),
    },
  } as unknown as SupabaseClient;
}

test("B2-Startup: initAuth hydrates cached user in < 50 ms even when Supabase hangs, and preserves auth.json on offline/timeout/5xx errors", async () => {
  const authDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-t11-auth-"));
  const authFile = path.join(authDir, "auth.json");
  const deviceIdFile = path.join(authDir, "device-id");
  const saved = makeSavedSession();

  try {
    // Case 1: Hanging network (10s) — initAuth must NOT block and must hydrate optimistically immediately.
    auth.resetAuthForTests();
    fs.writeFileSync(authFile, JSON.stringify(saved), "utf-8");
    let releaseHang!: () => void;
    auth.configureAuthForTests({
      authFile,
      deviceIdFile,
      isConfigured: () => true,
      createSupabaseClient: () =>
        makeMockSupabase(
          () =>
            new Promise((resolve) => {
              releaseHang = () => resolve({ data: { session: saved }, error: null });
            }),
          { emitInitialNullSession: true },
        ),
    });

    const t0 = performance.now();
    await auth.initAuth();
    const elapsedMs = performance.now() - t0;

    assert.ok(elapsedMs < 50, `initAuth should return immediately (< 50 ms), took ${elapsedMs.toFixed(1)} ms`);
    assert.equal(auth.getAuthUser()?.username, "featherweight");
    assert.equal(auth.isLoggedIn(), true);
    assert.ok(auth.getDeviceId().length > 0);
    assert.equal(fs.existsSync(authFile), true);

    // Flush INITIAL_SESSION(null) microtask — must NOT clear auth.json or log user out.
    await Promise.resolve();
    assert.equal(fs.existsSync(authFile), true, "INITIAL_SESSION(null) must not delete auth.json");
    assert.equal(auth.getAuthUser()?.username, "featherweight");

    releaseHang();
    await auth.getPendingAuthVerification();

    // Case 2: Offline TypeError("fetch failed") thrown by setSession — must preserve auth.json & user!
    auth.resetAuthForTests();
    fs.writeFileSync(authFile, JSON.stringify(saved), "utf-8");
    auth.configureAuthForTests({
      authFile,
      deviceIdFile,
      isConfigured: () => true,
      createSupabaseClient: () =>
        makeMockSupabase(async () => {
          throw new TypeError("fetch failed");
        }),
    });

    auth.initAuthSync();
    assert.equal(auth.getAuthUser()?.username, "featherweight");
    await auth.verifyAuthInBackground({ timeoutMs: 200 });
    assert.equal(fs.existsSync(authFile), true, "offline TypeError must NOT delete auth.json");
    assert.equal(auth.getAuthUser()?.username, "featherweight");

    // Case 3: Timeout — must preserve auth.json & user!
    auth.resetAuthForTests();
    fs.writeFileSync(authFile, JSON.stringify(saved), "utf-8");
    auth.configureAuthForTests({
      authFile,
      deviceIdFile,
      isConfigured: () => true,
      createSupabaseClient: () =>
        makeMockSupabase(() => new Promise(() => {})),
    });

    auth.initAuthSync();
    await auth.verifyAuthInBackground({ timeoutMs: 30 });
    assert.equal(fs.existsSync(authFile), true, "timeout must NOT delete auth.json");
    assert.equal(auth.getAuthUser()?.username, "featherweight");

    // Case 4: HTTP 503 transient outage — must preserve auth.json & user!
    auth.resetAuthForTests();
    fs.writeFileSync(authFile, JSON.stringify(saved), "utf-8");
    auth.configureAuthForTests({
      authFile,
      deviceIdFile,
      isConfigured: () => true,
      createSupabaseClient: () =>
        makeMockSupabase(async () => ({
          data: { session: null },
          error: { status: 503, message: "Service Unavailable" },
        })),
    });

    auth.initAuthSync();
    await auth.verifyAuthInBackground({ timeoutMs: 200 });
    assert.equal(fs.existsSync(authFile), true, "HTTP 503 must NOT delete auth.json");
    assert.equal(auth.getAuthUser()?.username, "featherweight");

    // Case 5: Explicit HTTP 401 invalid_grant — MUST clear auth.json and log user out!
    auth.resetAuthForTests();
    fs.writeFileSync(authFile, JSON.stringify(saved), "utf-8");
    auth.configureAuthForTests({
      authFile,
      deviceIdFile,
      isConfigured: () => true,
      createSupabaseClient: () =>
        makeMockSupabase(async () => ({
          data: { session: null },
          error: { status: 401, code: "invalid_grant", message: "Invalid Refresh Token" },
        })),
    });

    auth.initAuthSync();
    assert.equal(auth.getAuthUser()?.username, "featherweight");
    await auth.verifyAuthInBackground({ timeoutMs: 200 });
    assert.equal(fs.existsSync(authFile), false, "HTTP 401 rejection MUST delete auth.json");
    assert.equal(auth.getAuthUser(), null);

    // Case 6: Explicit HTTP 400 refresh_token_not_found — MUST clear auth.json and log user out!
    auth.resetAuthForTests();
    fs.writeFileSync(authFile, JSON.stringify(saved), "utf-8");
    auth.configureAuthForTests({
      authFile,
      deviceIdFile,
      isConfigured: () => true,
      createSupabaseClient: () =>
        makeMockSupabase(async () => ({
          data: { session: null },
          error: { status: 400, code: "refresh_token_not_found", message: "Invalid Refresh Token: Refresh Token Not Found" },
        })),
    });

    auth.initAuthSync();
    await auth.verifyAuthInBackground({ timeoutMs: 200 });
    assert.equal(fs.existsSync(authFile), false, "HTTP 400 rejection MUST delete auth.json");
    assert.equal(auth.getAuthUser(), null);
  } finally {
    auth.resetAuthForTests();
    fs.rmSync(authDir, { recursive: true, force: true });
  }
});

test("B2-Startup: isExplicitAuthRejection classifies auth vs network errors accurately", () => {
  assert.equal(auth.isExplicitAuthRejection(new TypeError("fetch failed")), false);
  assert.equal(auth.isExplicitAuthRejection({ name: "AbortError", message: "aborted" }), false);
  assert.equal(auth.isExplicitAuthRejection({ name: "TimeoutError", message: "timed out" }), false);
  assert.equal(auth.isExplicitAuthRejection({ name: "AuthRetryableFetchError", status: 0, message: "network" }), false);
  assert.equal(auth.isExplicitAuthRejection({ name: "AuthUnknownError", message: "Unexpected token <" }), false);
  assert.equal(auth.isExplicitAuthRejection({ status: 500, message: "Internal Server Error" }), false);
  assert.equal(auth.isExplicitAuthRejection({ status: 503, message: "Service Unavailable" }), false);
  assert.equal(auth.isExplicitAuthRejection({ status: 408, message: "Request Timeout" }), false);
  assert.equal(auth.isExplicitAuthRejection({ status: 429, message: "Too Many Requests" }), false);
  assert.equal(auth.isExplicitAuthRejection({ status: 401, message: "invalid_grant" }), true);
  assert.equal(auth.isExplicitAuthRejection({ status: 400, message: "Invalid Refresh Token" }), true);
  assert.equal(auth.isExplicitAuthRejection({ code: "refresh_token_already_used", message: "token used" }), true);
});

function makeExpiredJwtSession(): Session {
  const b64url = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = b64url({ alg: "HS256", typ: "JWT" });
  const payload = b64url({
    exp: 1_000_000_000, // 2001-09-09 — expired, forcing GoTrueClient._callRefreshToken
    iat: 999_990_000,
    sub: "user-t11-real",
    email: "fw@example.com",
    role: "authenticated",
    user_metadata: { user_name: "featherweight-real" },
  });
  const sig = b64url({ sig: "test" });
  return {
    access_token: `${header}.${payload}.${sig}`,
    refresh_token: "real-refresh-token-123",
    expires_in: 3600,
    expires_at: 1_000_000_000,
    token_type: "bearer",
    user: {
      id: "user-t11-real",
      app_metadata: {},
      user_metadata: {
        user_name: "featherweight-real",
        avatar_url: "https://example.com/avatar.png",
      },
      aud: "authenticated",
      created_at: "2026-01-01T00:00:00.000Z",
      email: "fw@example.com",
    },
  };
}

test("B2-Startup: real GoTrueClient SIGNED_OUT during verify preserves auth.json on 500/429/408/captive-portal HTML/timeout and clears on 400/401 invalid_grant", async () => {
  const authDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-t11-real-auth-"));
  const authFile = path.join(authDir, "auth.json");
  const deviceIdFile = path.join(authDir, "device-id");
  const saved = makeExpiredJwtSession();

  const runRealGoTrueCase = async (
    mockFetch: typeof fetch,
    timeoutMs = 500,
  ) => {
    auth.resetAuthForTests();
    fs.writeFileSync(authFile, JSON.stringify(saved), "utf-8");
    const observedEvents: string[] = [];

    auth.configureAuthForTests({
      authFile,
      deviceIdFile,
      isConfigured: () => true,
      fetch: mockFetch,
      createSupabaseClient: (customFetch) => {
        const realClient = createClient("https://auth.feynest.invalid", "test-anon-key", {
          auth: {
            autoRefreshToken: false,
            persistSession: false,
            flowType: "pkce",
          },
          global: {
            fetch: customFetch,
          },
        });
        realClient.auth.onAuthStateChange((event) => {
          observedEvents.push(event);
        });
        return realClient;
      },
    });

    auth.initAuthSync();
    assert.equal(auth.getAuthUser()?.username, "featherweight-real");
    await auth.verifyAuthInBackground({ timeoutMs });
    return { observedEvents };
  };

  try {
    // 1. HTTP 500 JSON: real GoTrueClient._callRefreshToken emits SIGNED_OUT before returning,
    //    yet auth.json and currentUser MUST be preserved!
    const res500 = await runRealGoTrueCase(async () =>
      new Response(JSON.stringify({ msg: "Internal Server Error" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      }),
    );
    assert.ok(
      res500.observedEvents.includes("SIGNED_OUT"),
      "real GoTrueClient emits SIGNED_OUT on HTTP 500",
    );
    assert.equal(fs.existsSync(authFile), true, "HTTP 500 must NOT delete auth.json");
    assert.equal(auth.getAuthUser()?.username, "featherweight-real");

    // 2. HTTP 429 JSON: real GoTrueClient emits SIGNED_OUT, auth.json MUST be preserved!
    const res429 = await runRealGoTrueCase(async () =>
      new Response(JSON.stringify({ msg: "Too Many Requests" }), {
        status: 429,
        headers: { "content-type": "application/json" },
      }),
    );
    assert.ok(res429.observedEvents.includes("SIGNED_OUT"));
    assert.equal(fs.existsSync(authFile), true, "HTTP 429 must NOT delete auth.json");
    assert.equal(auth.getAuthUser()?.username, "featherweight-real");

    // 3. HTTP 408 JSON: real GoTrueClient emits SIGNED_OUT, auth.json MUST be preserved!
    const res408 = await runRealGoTrueCase(async () =>
      new Response(JSON.stringify({ msg: "Request Timeout" }), {
        status: 408,
        headers: { "content-type": "application/json" },
      }),
    );
    assert.ok(res408.observedEvents.includes("SIGNED_OUT"));
    assert.equal(fs.existsSync(authFile), true, "HTTP 408 must NOT delete auth.json");
    assert.equal(auth.getAuthUser()?.username, "featherweight-real");

    // 4. Captive-portal HTTP 200 HTML: non-JSON response triggers GoTrueClient retryable
    //    parse error; verify timeout aborts cleanly and MUST preserve auth.json!
    let html200Fetches = 0;
    await runRealGoTrueCase(
      async () => {
        html200Fetches += 1;
        return new Response("<!doctype html><html><body>Captive Portal Sign In</body></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      },
      120,
    );
    assert.ok(html200Fetches >= 1);
    assert.equal(fs.existsSync(authFile), true, "HTTP 200 captive-portal HTML must NOT delete auth.json");
    assert.equal(auth.getAuthUser()?.username, "featherweight-real");

    // 5. Captive-portal HTTP 500 HTML (triggers AuthUnknownError + SIGNED_OUT): MUST preserve auth.json!
    const res500Html = await runRealGoTrueCase(async () =>
      new Response("<html><body>Gateway Error</body></html>", {
        status: 500,
        headers: { "content-type": "text/html" },
      }),
    );
    assert.ok(res500Html.observedEvents.includes("SIGNED_OUT"));
    assert.equal(fs.existsSync(authFile), true, "HTTP 500 HTML must NOT delete auth.json");
    assert.equal(auth.getAuthUser()?.username, "featherweight-real");

    // 6. Timeout aborts the in-flight HTTP fetch via AbortSignal and preserves auth.json!
    let fetchAborted = false;
    await runRealGoTrueCase(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          const onAbort = () => {
            fetchAborted = true;
            reject(signal?.reason ?? Object.assign(new Error("aborted"), { name: "AbortError" }));
          };
          if (signal?.aborted) {
            onAbort();
            return;
          }
          signal?.addEventListener("abort", onAbort, { once: true });
        }),
      30,
    );
    assert.equal(fetchAborted, true, "verifyAuthInBackground timeout must abort the underlying fetch");
    assert.equal(fs.existsSync(authFile), true, "aborted timeout must NOT delete auth.json");
    assert.equal(auth.getAuthUser()?.username, "featherweight-real");

    // 7. Late post-timeout SIGNED_OUT (even from a fetch ignoring AbortSignal) must NOT delete auth.json!
    let finishLateFetch!: () => void;
    await runRealGoTrueCase(
      () =>
        new Promise<Response>((resolve) => {
          finishLateFetch = () =>
            resolve(
              new Response(JSON.stringify({ msg: "Internal Server Error" }), {
                status: 500,
                headers: { "content-type": "application/json" },
              }),
            );
        }),
      25,
    );
    assert.equal(fs.existsSync(authFile), true);
    assert.equal(auth.getAuthUser()?.username, "featherweight-real");
    finishLateFetch();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(fs.existsSync(authFile), true, "late post-timeout response must NOT delete auth.json");
    assert.equal(auth.getAuthUser()?.username, "featherweight-real");

    // 8. HTTP 400 invalid_grant MUST clear auth.json and log user out!
    await runRealGoTrueCase(async () =>
      new Response(
        JSON.stringify({
          error: "invalid_grant",
          error_description: "Invalid Refresh Token: Refresh Token Not Found",
        }),
        {
          status: 400,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    assert.equal(fs.existsSync(authFile), false, "HTTP 400 invalid_grant MUST delete auth.json");
    assert.equal(auth.getAuthUser(), null);

    // 9. HTTP 401 invalid_grant MUST clear auth.json and log user out!
    await runRealGoTrueCase(async () =>
      new Response(
        JSON.stringify({
          error: "invalid_grant",
          msg: "Invalid Refresh Token",
        }),
        {
          status: 401,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    assert.equal(fs.existsSync(authFile), false, "HTTP 401 invalid_grant MUST delete auth.json");
    assert.equal(auth.getAuthUser(), null);
  } finally {
    auth.resetAuthForTests();
    fs.rmSync(authDir, { recursive: true, force: true });
  }
});
