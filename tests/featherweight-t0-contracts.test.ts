import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_FEATHERWEIGHT_FLAGS,
  FEATHERWEIGHT_FLAG_ENV_VARS,
  FEATHERWEIGHT_FLAG_KEYS,
  FEATHERWEIGHT_FLAG_SPECS,
  isFeatherweightFlagEnabled,
  parseFeatherweightEnvBoolean,
  parseFeatherweightFlagConfig,
  resolveFeatherweightFlags,
  resolveFeatherweightFlagsWithSources,
  serializeFeatherweightFlagConfig,
} from "../shared/featherweight-flags";
import {
  canAutoApproveWhenWindowClosed,
  clampPipeRingBufferBytes,
  computePipeReplaySlice,
  createPendingApproval,
  DAEMON_PIPE_MIN_PROTOCOL_VERSION,
  DAEMON_PIPE_PROTOCOL_VERSION,
  DAEMON_PTY_LEGACY_PROTOCOL_VERSION,
  DEFAULT_PIPE_RING_BUFFER_BYTES,
  expirePendingApprovalOnExit,
  isDaemonPipeEvent,
  isDaemonPipeRequest,
  MAX_PIPE_RING_BUFFER_BYTES,
  MIN_PIPE_RING_BUFFER_BYTES,
  negotiateDaemonPipeProtocol,
  resolvePendingApproval,
  type PipeChunk,
} from "../shared/daemon-pipe-protocol";
import {
  canSurfaceAnimate,
  computeSurfaceBudgetPolicy,
  createDefaultSurfaceSnapshot,
  createNoopSurfaceLeaseBroker,
  DEFAULT_UNIFIED_SURFACE_LIVE_BUDGET,
  isSurfaceProtectedFromDiscard,
  selectSurfaceEvictions,
  type SurfaceLeaseRecord,
} from "../shared/surface-lease";
import {
  APP_HOST_LAZY_VIEW_IDS,
  createLazyViewRegistry,
  createLocaleChunkRegistry,
  LAZY_VIEW_DESCRIPTORS,
  LAZY_VIEW_IDS,
  LOCALE_CHUNK_DESCRIPTORS,
} from "../shared/lazy-views";
import {
  FEATHERWEIGHT_FLAGS_FILENAME,
  readFeatherweightFlagsFromDisk,
  runStartupPhases,
  type StartupPhaseTiming,
} from "../electron/startup-phases";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

describe("Featherweight Wave 0 (T0) — Feature Flags", () => {
  it("defaults livingPaper to true (v0.67) and all other rollback switches to false", () => {
    for (const key of FEATHERWEIGHT_FLAG_KEYS) {
      const expectedDefault = key === "livingPaper";
      assert.equal(DEFAULT_FEATHERWEIGHT_FLAGS[key], expectedDefault);
      assert.equal(FEATHERWEIGHT_FLAG_SPECS[key].defaultValue, expectedDefault);
      assert.ok(FEATHERWEIGHT_FLAG_ENV_VARS[key].startsWith("FEYNEST_FW_"));
    }
    const resolved = resolveFeatherweightFlags();
    assert.deepEqual(resolved, {
      pipeChats: false,
      daemonUserTerminals: false,
      livingPaper: true,
      compressedTranscripts: false,
      sharedArtifactProcess: false,
    });
    assert.equal(isFeatherweightFlagEnabled(resolved, "livingPaper"), true);
    assert.equal(isFeatherweightFlagEnabled(resolved, "pipeChats"), false);
  });

  it("parses strict boolean env values and ignores unrecognized strings", () => {
    for (const truthy of ["1", "true", "TRUE", " yes ", "On"]) {
      assert.equal(parseFeatherweightEnvBoolean(truthy), true);
    }
    for (const falsy of ["0", "false", "FALSE", " no ", "Off"]) {
      assert.equal(parseFeatherweightEnvBoolean(falsy), false);
    }
    for (const invalid of [undefined, "", "   ", "enabled", "2", "nope"]) {
      assert.equal(parseFeatherweightEnvBoolean(invalid), null);
    }
  });

  it("applies precedence env > config > default and supports instant rollback", () => {
    const configJson = serializeFeatherweightFlagConfig({
      pipeChats: true,
      livingPaper: true,
      compressedTranscripts: true,
    });

    const snapshot = resolveFeatherweightFlagsWithSources({
      config: configJson,
      env: {
        FEYNEST_FW_LIVING_PAPER: "0", // env rollback overrides true config
        FEYNEST_FW_DAEMON_USER_TERMINALS: "true", // env enables
        FEYNEST_FW_SHARED_ARTIFACT_PROCESS: "invalid-typo", // ignored -> stays false default
      },
    });

    assert.deepEqual(snapshot.flags, {
      pipeChats: true,
      daemonUserTerminals: true,
      livingPaper: false,
      compressedTranscripts: true,
      sharedArtifactProcess: false,
    });
    assert.deepEqual(snapshot.sources, {
      pipeChats: "config",
      daemonUserTerminals: "env",
      livingPaper: "env",
      compressedTranscripts: "config",
      sharedArtifactProcess: "default",
    });
  });

  it("safely ignores corrupt or unknown keys in persisted config payloads", () => {
    assert.deepEqual(parseFeatherweightFlagConfig("{not valid json"), {});
    assert.deepEqual(parseFeatherweightFlagConfig(null), {});
    assert.deepEqual(parseFeatherweightFlagConfig(["pipeChats"]), {});
    assert.deepEqual(
      parseFeatherweightFlagConfig({
        pipeChats: "yes",
        livingPaper: true,
        unknownFlag: true,
      }),
      { livingPaper: true },
    );
  });
});

describe("Featherweight Wave 0 (T0) — Contract 1: Daemon Pipe Session Protocol", () => {
  it("negotiates protocol versions safely without ever killing running agents", () => {
    const legacy = negotiateDaemonPipeProtocol({
      daemonProtocolVersion: DAEMON_PTY_LEGACY_PROTOCOL_VERSION,
    });
    assert.equal(legacy.compatible, false);
    assert.equal(legacy.mode, "legacy_pty_only");
    assert.equal(legacy.allowKillRunningAgents, false);

    const v3Ok = negotiateDaemonPipeProtocol({
      daemonProtocolVersion: DAEMON_PIPE_PROTOCOL_VERSION,
      capabilities: ["pty", "pipe", "pending_approvals", "exit_records"],
    });
    assert.equal(v3Ok.compatible, true);
    assert.equal(v3Ok.mode, "pipe_and_pty");
    assert.equal(v3Ok.allowKillRunningAgents, false);
    assert.ok(v3Ok.capabilities.includes("pipe"));

    const v3MissingPipe = negotiateDaemonPipeProtocol({
      daemonProtocolVersion: DAEMON_PIPE_MIN_PROTOCOL_VERSION,
      capabilities: ["pty"],
    });
    assert.equal(v3MissingPipe.compatible, false);
    assert.equal(v3MissingPipe.mode, "legacy_pty_only");

    const future = negotiateDaemonPipeProtocol({
      daemonProtocolVersion: DAEMON_PIPE_PROTOCOL_VERSION + 1,
    });
    assert.equal(future.compatible, false);
    assert.equal(future.mode, "unsupported_future");
    assert.equal(future.allowKillRunningAgents, false);
  });

  it("enforces closed-window pending-approval safety (never auto-approves)", () => {
    const pending = createPendingApproval({
      approvalId: "appr-1",
      sessionId: "chat-1",
      instanceId: "inst-1",
      requestId: "req-1",
      kind: "tool_approval",
      toolName: "Bash",
      summary: "Run pnpm test",
      requestedAt: 1000,
      windowStateAtRequest: "window_closed",
    });

    assert.equal(pending.defaultAction, "wait");
    assert.equal(pending.status, "pending");
    assert.deepEqual(pending.notifyChannels, ["mac_notification", "phone_push"]);
    assert.equal(canAutoApproveWhenWindowClosed(pending), false);

    const resolved = resolvePendingApproval(pending, {
      resolution: "allow",
      resolvedBy: "phone",
      resolvedAt: 2000,
    });
    assert.equal(resolved.status, "resolved");
    assert.equal(resolved.resolution, "allow");
    assert.equal(resolved.resolvedBy, "phone");
    assert.equal(resolved.resolvedAt, 2000);

    // Double settlement must fail so duplicate RPCs cannot overwrite a decision.
    assert.throws(
      () =>
        resolvePendingApproval(resolved, {
          resolution: "deny",
          resolvedBy: "desktop",
        }),
      /already resolved/,
    );

    // Expiring on process exit never records an approval.
    const expired = expirePendingApprovalOnExit(pending, 3000);
    assert.equal(expired.status, "expired_session_exited");
    assert.equal(expired.resolvedBy, "session_exit");
    assert.equal(expired.resolution, undefined);
  });

  it("clamps ring buffer size and computes incremental & truncated replay slices", () => {
    assert.equal(clampPipeRingBufferBytes(undefined), DEFAULT_PIPE_RING_BUFFER_BYTES);
    assert.equal(clampPipeRingBufferBytes(1024), MIN_PIPE_RING_BUFFER_BYTES);
    assert.equal(clampPipeRingBufferBytes(999_999_999), MAX_PIPE_RING_BUFFER_BYTES);

    const empty = computePipeReplaySlice([], 0);
    assert.deepEqual(empty.chunks, []);
    assert.deepEqual(empty.cursor, {
      afterSeq: 0,
      oldestBufferedSeq: 0,
      latestSeq: 0,
      truncated: false,
    });

    const ring: PipeChunk[] = [
      { seq: 5, stream: "stdout", encoding: "utf8", data: "five", at: 105 },
      { seq: 6, stream: "stderr", encoding: "utf8", data: "six", at: 106 },
      { seq: 7, stream: "stdout", encoding: "utf8", data: "seven", at: 107 },
    ];

    const fullFromStart = computePipeReplaySlice(ring, 0);
    assert.equal(fullFromStart.chunks.length, 3);
    assert.equal(fullFromStart.cursor.truncated, true); // seq 1..4 evicted

    const behindRing = computePipeReplaySlice(ring, 2);
    assert.equal(behindRing.chunks.length, 3);
    assert.equal(behindRing.cursor.truncated, true);

    const exactTail = computePipeReplaySlice(ring, 5);
    assert.deepEqual(
      exactTail.chunks.map((c) => c.seq),
      [6, 7],
    );
    assert.equal(exactTail.cursor.truncated, false);
  });

  it("classifies wire request and event frames cleanly", () => {
    assert.equal(
      isDaemonPipeRequest({
        id: 1,
        op: "pipe_attach",
        sessionId: "chat-1",
        afterSeq: 4,
      }),
      true,
    );
    assert.equal(isDaemonPipeRequest({ id: 1, op: "spawn" }), false);
    assert.equal(
      isDaemonPipeEvent({
        event: "pipe_data",
        sessionId: "chat-1",
        instanceId: "inst-1",
        seq: 1,
        stream: "stdout",
        encoding: "utf8",
        data: "hi",
        at: 1,
      }),
      true,
    );
    assert.equal(isDaemonPipeEvent({ id: 1, ok: true }), false);
  });
});

describe("Featherweight Wave 0 (T0) — Contract 2: Living Paper Surface Lease Broker", () => {
  const makeRecord = (overrides: Partial<SurfaceLeaseRecord>): SurfaceLeaseRecord => ({
    surfaceId: "surface-1",
    kind: "browser",
    workdeskId: "wd-1",
    state: "paper",
    reasons: [],
    snapshot: createDefaultSurfaceSnapshot(),
    leasedAt: null,
    lastInteractedAt: 1000,
    headless: false,
    hasUnsavedInput: false,
    ...overrides,
  });

  it("computes memory-aware unified budget policies", () => {
    const normal = computeSurfaceBudgetPolicy({
      totalBytes: 16 * 1024 ** 3,
      availableBytes: 6 * 1024 ** 3,
    });
    assert.equal(normal.pressureLevel, "normal");
    assert.equal(normal.maxLive, DEFAULT_UNIFIED_SURFACE_LIVE_BUDGET);

    const lowRam = computeSurfaceBudgetPolicy({
      totalBytes: 8 * 1024 ** 3,
      availableBytes: 3 * 1024 ** 3,
    });
    assert.equal(lowRam.pressureLevel, "low_ram");
    assert.equal(lowRam.maxLive, 3);

    const critical = computeSurfaceBudgetPolicy({
      totalBytes: 16 * 1024 ** 3,
      availableBytes: 1 * 1024 ** 3,
    });
    assert.equal(critical.pressureLevel, "critical");
    assert.equal(critical.maxLive, 2);
  });

  it("enforces stillness by default via canSurfaceAnimate", () => {
    assert.equal(canSurfaceAnimate(undefined), false);
    assert.equal(canSurfaceAnimate(makeRecord({ state: "paper" })), false);
    assert.equal(canSurfaceAnimate(makeRecord({ state: "waking", reasons: ["hover"] })), false);
    assert.equal(canSurfaceAnimate(makeRecord({ state: "frozen", reasons: ["focus"] })), false);
    assert.equal(canSurfaceAnimate(makeRecord({ state: "live", reasons: [] })), false);
    assert.equal(
      canSurfaceAnimate(makeRecord({ state: "live", reasons: ["agent_active"], headless: true })),
      false,
    );
    assert.equal(
      canSurfaceAnimate(makeRecord({ state: "live", reasons: ["hover"], headless: false })),
      true,
    );
    assert.equal(
      canSurfaceAnimate(makeRecord({ state: "pinned", reasons: ["pinned"], headless: false })),
      true,
    );
  });

  it("shares one unified live budget across browsers and artifacts, freezing first and protecting active/unsaved tiles", () => {
    const policy = computeSurfaceBudgetPolicy(undefined, {
      maxLive: 2,
      maxFrozen: 1,
      idleFreezeMs: 1000,
      idlePaperMs: 5000,
    });
    const now = 10_000;

    const records: SurfaceLeaseRecord[] = [
      // Protected pinned browser
      makeRecord({ surfaceId: "b-pinned", kind: "browser", state: "pinned", reasons: ["pinned"], lastInteractedAt: 100 }),
      // Protected unsaved form artifact
      makeRecord({ surfaceId: "a-unsaved", kind: "artifact", state: "live", hasUnsavedInput: true, lastInteractedAt: 200 }),
      // Protected media browser
      makeRecord({ surfaceId: "b-media", kind: "browser", state: "live", reasons: ["media_playing"], lastInteractedAt: 300 }),
      // Eligible idle artifact (oldest)
      makeRecord({ surfaceId: "a-idle-old", kind: "artifact", state: "live", reasons: [], lastInteractedAt: 500 }),
      // Eligible idle browser (newer)
      makeRecord({ surfaceId: "b-idle-new", kind: "browser", state: "live", reasons: [], lastInteractedAt: 800 }),
      // Already frozen, deeply idle -> should demote to paper when frozen exceeds maxFrozen
      makeRecord({ surfaceId: "b-frozen-old", kind: "browser", state: "frozen", reasons: [], lastInteractedAt: 400 }),
    ];

    assert.equal(isSurfaceProtectedFromDiscard(records[0]!), true);
    assert.equal(isSurfaceProtectedFromDiscard(records[1]!), true);
    assert.equal(isSurfaceProtectedFromDiscard(records[2]!), true);
    assert.equal(isSurfaceProtectedFromDiscard(records[3]!), false);

    const decision = selectSurfaceEvictions(records, policy, now);
    assert.deepEqual(decision.freeze, ["a-idle-old", "b-idle-new"]);
    assert.deepEqual(decision.paper, ["b-frozen-old"]);
  });

  it("provides a rollback-safe noop broker with optional strict stillness check", () => {
    const legacyBroker = createNoopSurfaceLeaseBroker({ legacyAlwaysAnimate: true });
    assert.equal(legacyBroker.canAnimate("anything"), true);

    const strictBroker = createNoopSurfaceLeaseBroker({ legacyAlwaysAnimate: false });
    const unregister = strictBroker.register({
      surfaceId: "art-1",
      kind: "artifact",
      workdeskId: "wd-1",
      initialState: "paper",
    });
    assert.equal(strictBroker.canAnimate("art-1"), false);
    strictBroker.acquireLease("art-1", "focus");
    assert.equal(strictBroker.canAnimate("art-1"), true);
    strictBroker.updateSnapshot("art-1", { snapshotPath: "/tmp/s.png", capturedAt: 123, scrollY: 42 });
    strictBroker.markStale("art-1", true);
    assert.equal(strictBroker.getSurface("art-1")?.snapshot.stale, true);
    assert.equal(strictBroker.getSurface("art-1")?.snapshot.scrollY, 42);
    unregister();
    assert.equal(strictBroker.getSurface("art-1"), undefined);
  });
});

describe("Featherweight Wave 0 (T0) — Contract 3: Lazy View & Locale Registry", () => {
  it("inventories all heavy views and locale files and matches real files on disk", () => {
    for (const required of ["settings", "board", "tasks", "memory", "pet"] as const) {
      assert.ok(LAZY_VIEW_IDS.includes(required), `missing required view descriptor: ${required}`);
    }
    for (const id of APP_HOST_LAZY_VIEW_IDS) {
      assert.equal(LAZY_VIEW_DESCRIPTORS[id].host, "App");
    }
    for (const id of LAZY_VIEW_IDS) {
      const desc = LAZY_VIEW_DESCRIPTORS[id];
      const absPath = path.join(REPO_ROOT, desc.modulePath);
      assert.ok(fs.existsSync(absPath), `descriptor ${id} points to missing file: ${desc.modulePath}`);
    }

    assert.equal(LOCALE_CHUNK_DESCRIPTORS.en.eager, true);
    assert.equal(LOCALE_CHUNK_DESCRIPTORS.zh.eager, false);
    assert.equal(LOCALE_CHUNK_DESCRIPTORS.zh.fallbackLocale, "en");
    for (const locale of ["en", "zh"] as const) {
      for (const file of LOCALE_CHUNK_DESCRIPTORS[locale].files) {
        assert.ok(
          fs.existsSync(path.join(REPO_ROOT, file)),
          `locale ${locale} chunk file missing: ${file}`,
        );
      }
    }
  });

  it("deduplicates concurrent preloads and tracks lifecycle transitions", async () => {
    const registry = createLazyViewRegistry();
    let calls = 0;
    let resolveLoad!: (value: { ok: true }) => void;
    registry.registerLoader("settings", () => {
      calls++;
      return new Promise((resolve) => {
        resolveLoad = resolve;
      });
    });

    const p1 = registry.preload<{ ok: true }>("settings");
    const p2 = registry.preload<{ ok: true }>("settings");
    assert.equal(registry.getState("settings").status, "loading");
    assert.equal(calls, 1);

    resolveLoad({ ok: true });
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.deepEqual(r1, { ok: true });
    assert.deepEqual(r2, { ok: true });
    assert.equal(registry.getState("settings").status, "loaded");

    // Subsequent preload serves cached value without re-invoking loader.
    const r3 = await registry.preload<{ ok: true }>("settings");
    assert.deepEqual(r3, { ok: true });
    assert.equal(calls, 1);
  });

  it("tracks eager primary locale vs on-demand secondary locale loading", async () => {
    const locales = createLocaleChunkRegistry();
    assert.equal(locales.isLoaded("en"), true);
    assert.equal(locales.isLoaded("zh"), false);

    locales.registerLoader("zh", async () => ({ hello: "你好" }));
    const loaded = await locales.loadLocale<{ hello: string }>("zh");
    assert.deepEqual(loaded, { hello: "你好" });
    assert.equal(locales.isLoaded("zh"), true);
  });
});

describe("Featherweight Wave 0 (T0) — Startup Phases & Modular Seams", () => {
  it("preserves exact Wave 0 sequential startup order when deferAuthAfterWindow is false", async () => {
    const events: string[] = [];
    const timings: StartupPhaseTiming[] = [];
    let clock = 100;

    const result = await runStartupPhases(
      {
        preWindowInfra: async () => {
          events.push("pre_window_infra");
          clock += 20;
        },
        authInit: async () => {
          events.push("auth_init_start");
          await new Promise((r) => setTimeout(r, 10));
          clock += 30;
          events.push("auth_init_done");
        },
        windowCreate: () => {
          events.push("window_create");
          clock += 15;
        },
        postWindowServices: () => {
          events.push("post_window_services");
          clock += 10;
        },
      },
      {
        deferAuthAfterWindow: false,
        now: () => clock,
        onPhaseComplete: (t) => timings.push(t),
      },
    );

    assert.equal(result.authDeferred, false);
    assert.deepEqual(result.order, [
      "pre_window_infra",
      "auth_init",
      "window_create",
      "post_window_services",
    ]);
    assert.deepEqual(events, [
      "pre_window_infra",
      "auth_init_start",
      "auth_init_done",
      "window_create",
      "post_window_services",
    ]);
    assert.equal(timings.length, 4);
    assert.ok(timings.every((t) => t.blocking === true));
  });

  it("supports non-blocking auth after windowCreate for Wave 1 T11 without blocking startup", async () => {
    const events: string[] = [];
    let resolveAuth!: () => void;

    const result = await runStartupPhases(
      {
        preWindowInfra: () => {
          events.push("pre_window_infra");
        },
        authInit: () =>
          new Promise<void>((resolve) => {
            events.push("auth_init_started");
            resolveAuth = () => {
              events.push("auth_init_finished");
              resolve();
            };
          }),
        windowCreate: () => {
          events.push("window_create");
        },
        postWindowServices: () => {
          events.push("post_window_services");
        },
      },
      { deferAuthAfterWindow: true },
    );

    assert.equal(result.authDeferred, true);
    assert.deepEqual(events, [
      "pre_window_infra",
      "window_create",
      "auth_init_started",
      "post_window_services",
    ]);

    resolveAuth();
    await result.authPromise;
    assert.equal(events.at(-1), "auth_init_finished");
    const authTiming = result.timings.find((t) => t.phase === "auth_init");
    assert.equal(authTiming?.blocking, false);
  });

  it("routes deferred auth failures to onDeferredAuthError without rejecting startup", async () => {
    const errors: unknown[] = [];
    const result = await runStartupPhases(
      {
        preWindowInfra: () => {},
        authInit: async () => {
          throw new Error("offline");
        },
        windowCreate: () => {},
        postWindowServices: () => {},
      },
      {
        deferAuthAfterWindow: true,
        onDeferredAuthError: (err) => errors.push(err),
      },
    );
    await result.authPromise;
    assert.equal(errors.length, 1);
    assert.match(String(errors[0]), /offline/);
  });

  it("reads Featherweight flags from disk safely and honors env overrides", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-fw-flags-"));
    try {
      // Missing file -> all false defaults
      const missing = readFeatherweightFlagsFromDisk({ feynestDir: tmpDir, env: {} });
      assert.deepEqual(missing.flags, DEFAULT_FEATHERWEIGHT_FLAGS);

      // Persisted file + env override
      fs.writeFileSync(
        path.join(tmpDir, FEATHERWEIGHT_FLAGS_FILENAME),
        serializeFeatherweightFlagConfig({ pipeChats: true, livingPaper: true }),
        "utf8",
      );
      const merged = readFeatherweightFlagsFromDisk({
        feynestDir: tmpDir,
        env: { FEYNEST_FW_LIVING_PAPER: "0" },
      });
      assert.equal(merged.flags.pipeChats, true);
      assert.equal(merged.sources.pipeChats, "config");
      assert.equal(merged.flags.livingPaper, false);
      assert.equal(merged.sources.livingPaper, "env");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("keeps shared contracts free of Electron/Node imports and wires main/preload/App seams", () => {
    const sharedContractFiles = [
      "shared/featherweight-flags.ts",
      "shared/daemon-pipe-protocol.ts",
      "shared/surface-lease.ts",
      "shared/lazy-views.ts",
    ];
    for (const relPath of sharedContractFiles) {
      const src = fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
      assert.equal(
        /\bfrom\s+["'](electron|node:[^"']+|fs|path|os|child_process|net)["']/.test(src),
        false,
        `${relPath} must remain portable with zero Electron/Node imports`,
      );
    }

    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "electron/main.ts"), "utf8");
    assert.match(mainSrc, /runStartupPhases\(/);
    assert.match(mainSrc, /deferAuthAfterWindow:\s*true/);
    assert.match(mainSrc, /ipcMain\.handle\("featherweight:get-flags"/);
    assert.match(mainSrc, /if\s*\(!isMainWindowSender\(event\)\)\s*throw new Error\("Invalid featherweight flags sender"\)/);

    const preloadSrc = fs.readFileSync(path.join(REPO_ROOT, "electron/preload.ts"), "utf8");
    assert.match(preloadSrc, /featherweight:\s*\{[\s\S]*ipcRenderer\.invoke\("featherweight:get-flags"\)/);

    const typesSrc = fs.readFileSync(path.join(REPO_ROOT, "src/types/index.ts"), "utf8");
    assert.match(typesSrc, /featherweight:\s*\{[\s\S]*FeatherweightFlagsSnapshot/);

    const appSrc = fs.readFileSync(path.join(REPO_ROOT, "src/App.tsx"), "utf8");
    assert.match(appSrc, /from "\.\.\/shared\/lazy-views"/);
    assert.match(appSrc, /<AppLazyViewSlot id="onboarding" \/>/);
    assert.match(appSrc, /LAZY_VIEW_DESCRIPTORS\.settings/);
  });
});
