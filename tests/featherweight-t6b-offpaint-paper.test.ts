import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrowserWindowConstructorOptions, Rectangle } from "electron";
import {
  IDLE_REAP_MS,
  isAllowedOffscreenUrl,
  isValidOffscreenPartition,
  MAX_OFFSCREEN_WINDOWS,
  MIN_PAINT_INTERVAL_MS,
  normalizeAllowedOffscreenUrl,
  OFFSCREEN_ACTIVE_FRAME_RATE,
  OFFSCREEN_IDLE_FRAME_RATE,
  OffscreenBrowserPool,
  OffscreenPoolError,
  registerOffscreenBrowserIpc,
  type OffscreenSessionLike,
  type OffscreenWebContentsLike,
  type OffscreenWindowLike,
} from "../electron/offscreen-browser-pool";
import {
  PAPER_MAX_DECODED_RGBA_BYTES,
  PAPER_MAX_HEIGHT,
  PAPER_MAX_WIDTH,
  PaperSnapshotStore,
  type NativeImageFactory,
  type NativeImageLike,
} from "../electron/paper-protocol";
import { GuestDebuggerHub } from "../electron/guest-debugger-hub";
import {
  registerSurfaceLifecycleIpc,
  SurfaceLifecycleController,
} from "../electron/surface-lifecycle";
import {
  artifactSurfaceId,
  browserSurfaceId,
  LIVING_PAPER_IDLE_FREEZE_MS,
  LIVING_PAPER_IDLE_PAPER_MS,
  LIVING_PAPER_WAVE2_MAX_FROZEN,
  LIVING_PAPER_WAVE2_MAX_LIVE,
  LivingPaperLeaseBroker,
  registerSurfaceRuntimeHandle,
  useSurfaceLeaseStore,
  WAKE_BUDGET_FROZEN_MS,
  WAKE_BUDGET_PAPER_MS,
  WAVE2_LIVING_PAPER_BROKER_OPTS,
} from "../src/surfaces/surfaceLeaseStore";
import {
  captureAndDemoteToPaper,
  captureAndFreezeSurface,
  ensureLivingPaperGovernor,
  isLivingPaperGovernorRunning,
  runLivingPaperIdleSweep,
  stopLivingPaperGovernor,
} from "../src/surfaces/surfaceLifecycleDriver";
import { resolveRevealFadeFrame } from "../src/surfaces/revealFade";
import type { FeynestSurfaceBridge } from "../src/surfaces/paperBridge";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function makeFakeNativeImage(width: number, height: number, tag = 1): NativeImageLike {
  const create = (w: number, h: number): NativeImageLike => ({
    isEmpty: () => w <= 0 || h <= 0,
    getSize: () => ({ width: w, height: h }),
    resize: (opts) => create(opts.width ?? w, opts.height ?? h),
    toBitmap: () => {
      const buf = Buffer.alloc(Math.max(4, w * h * 4));
      for (let i = 0; i < buf.length; i += 4) {
        buf[i] = tag & 0xff;
        buf[i + 1] = 90;
        buf[i + 2] = 140;
        buf[i + 3] = 200;
      }
      return buf;
    },
    toJPEG: (q) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, q & 0xff, tag & 0xff, 0xff, 0xd9]),
  });
  return create(width, height);
}

const fakeImageFactory: NativeImageFactory = {
  createFromBitmap(buf, size) {
    return {
      isEmpty: () => buf.byteLength === 0,
      getSize: () => size,
      resize: () => {
        throw new Error("unexpected resize after flatten");
      },
      toBitmap: () => buf,
      toJPEG: (q) => {
        assert.equal(buf[3], 255, "alpha must be flattened before JPEG encode");
        return Buffer.from([0xff, 0xd8, 0xff, 0xe0, q & 0xff, buf[0], 0xff, 0xd9]);
      },
    };
  },
};

interface MockOffscreenWindow extends OffscreenWindowLike {
  readonly options: BrowserWindowConstructorOptions;
  readonly webContents: MockOffscreenWebContents;
  destroyed: boolean;
  destroyCalls: number;
}

interface MockOffscreenWebContents extends OffscreenWebContentsLike {
  currentUrl: string;
  currentTitle: string;
  scrollOffset: { x: number; y: number };
  frameRates: number[];
  flushCount: number;
  captureCount: number;
  onCaptureStart?: () => void;
  emitPaint(dirtyRect: Rectangle, image?: NativeImageLike): void;
  triggerDestroyed(): void;
}

function makeMockOffscreenFactory(
  opts: {
    onCreate?: (win: MockOffscreenWindow) => void;
  } = {},
) {
  let nextId = 500;
  const created: MockOffscreenWindow[] = [];

  const createWindow = (options: BrowserWindowConstructorOptions): MockOffscreenWindow => {
    const id = nextId++;
    const wcListeners = new Map<string, Set<(...args: any[]) => void>>();
    const winListeners = new Map<string, Set<(...args: any[]) => void>>();

    const wc: MockOffscreenWebContents = {
      id,
      currentUrl: "about:blank",
      currentTitle: "Untitled",
      scrollOffset: { x: 0, y: 0 },
      frameRates: [],
      flushCount: 0,
      captureCount: 0,
      isDestroyed: () => win.destroyed,
      getURL: () => wc.currentUrl,
      getTitle: () => wc.currentTitle,
      loadURL: async (url: string) => {
        wc.currentUrl = url;
        wc.currentTitle = `Title for ${url}`;
      },
      setFrameRate: (fps: number) => {
        wc.frameRates.push(fps);
      },
      capturePage: async () => {
        wc.captureCount++;
        wc.onCaptureStart?.();
        return makeFakeNativeImage(1920, 1080, wc.captureCount);
      },
      executeJavaScript: async <T = unknown>() => ({ ...wc.scrollOffset }) as T,
      session: {
        flushStorageData: async () => {
          wc.flushCount++;
        },
      },
      on: (ev: string, fn: (...args: any[]) => void) => {
        const set = wcListeners.get(ev) ?? new Set();
        set.add(fn);
        wcListeners.set(ev, set);
      },
      removeListener: (ev: string, fn: (...args: any[]) => void) => {
        wcListeners.get(ev)?.delete(fn);
      },
      emitPaint: (dirtyRect: Rectangle, image?: NativeImageLike) => {
        const img = image ?? makeFakeNativeImage(1440, 900, 7);
        for (const fn of [...(wcListeners.get("paint") ?? [])]) {
          fn({}, dirtyRect, img);
        }
      },
      triggerDestroyed: () => {
        win.destroyed = true;
        for (const fn of [...(wcListeners.get("destroyed") ?? [])]) fn();
      },
    };

    const win: MockOffscreenWindow = {
      options,
      webContents: wc,
      destroyed: false,
      destroyCalls: 0,
      isDestroyed: () => win.destroyed,
      destroy: () => {
        if (win.destroyed) return;
        win.destroyed = true;
        win.destroyCalls++;
        for (const fn of [...(winListeners.get("closed") ?? [])]) fn();
        for (const fn of [...(wcListeners.get("destroyed") ?? [])]) fn();
      },
      on: (ev: string, fn: (...args: any[]) => void) => {
        const set = winListeners.get(ev) ?? new Set();
        set.add(fn);
        winListeners.set(ev, set);
      },
      removeListener: (ev: string, fn: (...args: any[]) => void) => {
        winListeners.get(ev)?.delete(fn);
      },
    };

    created.push(win);
    opts.onCreate?.(win);
    return win;
  };

  return { createWindow, created };
}

function makeFakeTimerScheduler() {
  let nextId = 1;
  const scheduled = new Map<number, { fn: () => void; ms: number }>();
  const setTimer = (fn: () => void, ms: number) => {
    const id = nextId++;
    scheduled.set(id, { fn, ms });
    return id as unknown as ReturnType<typeof setTimeout>;
  };
  const clearTimer = (id: ReturnType<typeof setTimeout>) => {
    scheduled.delete(id as unknown as number);
  };
  const flushAll = () => {
    for (const [id, item] of [...scheduled.entries()]) {
      scheduled.delete(id);
      item.fn();
    }
  };
  return { setTimer, clearTimer, scheduled, flushAll };
}

// ── 1. OffscreenBrowserPool Security, Hardening, Partition & Cap Tests ───────

test("OffscreenBrowserPool creates strictly hardened offscreen BrowserWindows and refuses artifact / invalid partitions", async () => {
  const store = new PaperSnapshotStore();
  const factory = makeMockOffscreenFactory();
  const pool = new OffscreenBrowserPool({
    paperStore: store,
    createWindow: factory.createWindow,
    nativeImageFactory: fakeImageFactory,
    autoReapIntervalMs: 0,
  });

  try {
    // Valid identity partition succeeds with strict Electron hardening flags.
    const acq = await pool.acquire({
      workdeskId: "wd-1",
      tileId: "browser:b1",
      url: "https://example.com/dashboard",
      partition: "persist:identity-identity-default",
      width: 1200,
      height: 800,
    });
    assert.equal(acq.reused, false);
    assert.equal(acq.partition, "persist:identity-identity-default");
    assert.equal(factory.created.length, 1);

    const win = factory.created[0];
    assert.equal(win.options.show, false, "offscreen window must NEVER show");
    assert.equal(win.options.paintWhenInitiallyHidden, true);
    assert.equal(win.options.webPreferences?.offscreen, true, "must set offscreen: true");
    assert.equal(win.options.webPreferences?.partition, "persist:identity-identity-default");
    assert.equal(win.options.webPreferences?.nodeIntegration, false);
    assert.equal(win.options.webPreferences?.contextIsolation, true);
    assert.equal(win.options.webPreferences?.sandbox, true);
    assert.equal(win.options.webPreferences?.webSecurity, true);
    assert.equal(win.options.webPreferences?.webviewTag, false);
    assert.equal(win.webContents.frameRates[0], OFFSCREEN_IDLE_FRAME_RATE);

    // Switching driven bumps frame rate to 10 Hz, then back to 1 Hz.
    assert.equal(pool.setDriven("browser:b1", true), true);
    assert.equal(win.webContents.frameRates.at(-1), OFFSCREEN_ACTIVE_FRAME_RATE);
    assert.equal(pool.setDriven("browser:b1", false), true);
    assert.equal(win.webContents.frameRates.at(-1), OFFSCREEN_IDLE_FRAME_RATE);

    // Refuses artifact partitions and invalid partitions!
    const badPartitions = [
      "persist:feynest-artifacts",
      "persist:feynest-artifacts-0123456789abcdef",
      "feynest-artifact-imported-0123456789abcdef01234567",
      "persist:other-partition",
      "default",
      "",
      "persist:identity-../escape",
      "persist:identity-foo bar",
    ];
    for (const bad of badPartitions) {
      assert.equal(isValidOffscreenPartition(bad), false, `must reject partition ${bad}`);
      await assert.rejects(
        () =>
          pool.acquire({
            workdeskId: "wd-1",
            tileId: "browser:bad-part",
            url: "https://example.com",
            partition: bad,
          }),
        (err: unknown) => err instanceof OffscreenPoolError && err.code === "invalid_partition",
      );
    }

    // Refuses non-http/https/about:blank URLs.
    const badUrls = [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "feynest-artifact://0123456789abcdef01234567/index.html",
      "feynest-paper://paper/wd-1/browser:b1?v=1",
      "data:text/html,<h1>hi</h1>",
    ];
    for (const badUrl of badUrls) {
      assert.equal(isAllowedOffscreenUrl(badUrl), false, `must reject URL ${badUrl}`);
      await assert.rejects(
        () =>
          pool.acquire({
            workdeskId: "wd-1",
            tileId: "browser:bad-url",
            url: badUrl,
            partition: "persist:identity-identity-default",
          }),
        (err: unknown) => err instanceof OffscreenPoolError && err.code === "invalid_url",
      );
    }
  } finally {
    pool.dispose();
  }
});

test("OffscreenBrowserPool enforces MAX_OFFSCREEN_WINDOWS = 3 cap, LRU idle eviction, and IDLE_REAP_MS = 60_000 reap", async () => {
  let now = 10_000;
  const store = new PaperSnapshotStore({ now: () => now });
  const factory = makeMockOffscreenFactory();
  const pool = new OffscreenBrowserPool({
    paperStore: store,
    createWindow: factory.createWindow,
    nativeImageFactory: fakeImageFactory,
    autoReapIntervalMs: 0,
    now: () => now,
  });

  try {
    assert.equal(pool.maxWindows, MAX_OFFSCREEN_WINDOWS);
    assert.equal(pool.idleReapMs, IDLE_REAP_MS);

    // Open 3 offscreen windows (b1 idle oldest, b2 idle newer, b3 driven).
    now = 10_000;
    await pool.acquire({
      workdeskId: "wd-1",
      tileId: "browser:b1",
      url: "https://example.com/1",
      partition: "persist:identity-identity-default",
      driven: false,
    });
    now = 11_000;
    await pool.acquire({
      workdeskId: "wd-1",
      tileId: "browser:b2",
      url: "https://example.com/2",
      partition: "persist:identity-identity-default",
      driven: false,
    });
    now = 12_000;
    await pool.acquire({
      workdeskId: "wd-1",
      tileId: "browser:b3",
      url: "https://example.com/3",
      partition: "persist:identity-identity-default",
      driven: true,
    });
    assert.equal(pool.size(), 3);

    // Opening 4th window evicts LRU idle non-driven b1 cleanly (never touches driven b3).
    now = 13_000;
    await pool.acquire({
      workdeskId: "wd-1",
      tileId: "browser:b4",
      url: "https://example.com/4",
      partition: "persist:identity-identity-default",
      driven: true,
    });
    assert.equal(pool.size(), 3);
    assert.equal(pool.has("browser:b1"), false, "LRU idle b1 must be evicted");
    assert.equal(factory.created[0].destroyed, true);
    assert.equal(pool.has("browser:b2"), true);
    assert.equal(pool.has("browser:b3"), true);
    assert.equal(pool.has("browser:b4"), true);

    // If all 3 windows are actively driven, opening a 4th rejects with capacity_reached.
    pool.setDriven("browser:b2", true);
    await assert.rejects(
      () =>
        pool.acquire({
          workdeskId: "wd-1",
          tileId: "browser:b5",
          url: "https://example.com/5",
          partition: "persist:identity-identity-default",
          driven: true,
        }),
      (err: unknown) => err instanceof OffscreenPoolError && err.code === "capacity_reached",
    );

    // Mark b2 idle and advance past IDLE_REAP_MS (60s) -> b2 reaped, driven b3 & b4 survive!
    pool.setDriven("browser:b2", false);
    now += IDLE_REAP_MS - 1;
    assert.deepEqual(pool.reapIdle(now), []);
    now += 1;
    assert.deepEqual(pool.reapIdle(now), ["browser:b2"]);
    assert.equal(pool.has("browser:b2"), false);
    assert.equal(pool.has("browser:b3"), true);
    assert.equal(pool.has("browser:b4"), true);

    // clearWorkdesk closes remaining windows in wd-1 cleanly.
    assert.equal(pool.clearWorkdesk("wd-1"), 2);
    assert.equal(pool.size(), 0);
  } finally {
    pool.dispose();
  }
});

// ── 2. 1 Hz Dirty-Gated Paint Refresh ────────────────────────────────────────

test("OffscreenBrowserPool skips empty dirtyRect and throttles 60 Hz paints to <= 1 snapshot/sec", async () => {
  let now = 50_000;
  const store = new PaperSnapshotStore({ now: () => now });
  const factory = makeMockOffscreenFactory();
  const timers = makeFakeTimerScheduler();
  const updates: string[] = [];

  const pool = new OffscreenBrowserPool({
    paperStore: store,
    createWindow: factory.createWindow,
    nativeImageFactory: fakeImageFactory,
    autoReapIntervalMs: 0,
    now: () => now,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    onPaperUpdated: (meta) => updates.push(meta.url),
  });

  try {
    await pool.acquire({
      workdeskId: "wd-1",
      tileId: "browser:paint-1",
      url: "https://example.com/stream",
      partition: "persist:identity-identity-default",
      driven: true,
    });
    const wc = factory.created[0].webContents;

    // 1. Empty dirtyRect paints are skipped with ZERO PaperSnapshotStore writes.
    wc.emitPaint({ x: 0, y: 0, width: 0, height: 100 });
    wc.emitPaint({ x: 0, y: 0, width: 100, height: 0 });
    wc.emitPaint({ x: 0, y: 0, width: 0, height: 0 });
    assert.equal(store.stats().count, 0);
    assert.equal(updates.length, 0);

    // 2. Rapid 60 Hz burst (60 dirty paints across 960 ms):
    //    First paint at t=50_000 persists immediately; remaining 59 coalesce into
    //    ONE trailing timer (<= 1 snapshot per second!).
    for (let i = 0; i < 60; i++) {
      wc.emitPaint({ x: 0, y: 0, width: 800, height: 600 }, makeFakeNativeImage(2560, 1600, i + 1));
      now += 16; // ~60 Hz
    }
    assert.equal(updates.length, 1, "at most 1 snapshot stored during 960ms burst");
    assert.equal(timers.scheduled.size, 1, "trailing flush coalesced into single timer");

    const stored1 = store.get("wd-1", "browser:paint-1");
    assert.ok(stored1);
    assert.equal(stored1.version, 1);
    assert.ok(stored1.width <= PAPER_MAX_WIDTH);
    assert.ok(stored1.height <= PAPER_MAX_HEIGHT);
    assert.ok(stored1.decodedRgbaBytes <= PAPER_MAX_DECODED_RGBA_BYTES);

    // 3. Advance past MIN_PAINT_INTERVAL_MS (1000ms) and fire trailing timer -> version 2 stored.
    now = 50_000 + MIN_PAINT_INTERVAL_MS;
    timers.flushAll();
    assert.equal(updates.length, 2, "trailing frame flushes cleanly at 1s boundary");
    assert.equal(store.get("wd-1", "browser:paint-1")?.version, 2);

    const summary = pool.getSummary("browser:paint-1");
    assert.equal(summary?.paintStoredCount, 2);
    assert.ok((summary?.paintSkippedCount ?? 0) >= 62);
  } finally {
    pool.dispose();
  }
});

// ── 3. Security Guard: secretLocks + Monotonic secretLockEpoch ABA Blocking ──

test("OffscreenBrowserPool blocks paint & handoff frames when secretLocks is active or secretLockEpoch toggles (ABA)", async () => {
  let now = 80_000;
  let secretLocked = false;
  let secretEpoch = 0;
  const store = new PaperSnapshotStore({ now: () => now });
  const factory = makeMockOffscreenFactory();
  const timers = makeFakeTimerScheduler();

  const pool = new OffscreenBrowserPool({
    paperStore: store,
    createWindow: factory.createWindow,
    nativeImageFactory: fakeImageFactory,
    autoReapIntervalMs: 0,
    now: () => now,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    guards: {
      isSecretLocked: () => secretLocked,
      getSecretLockEpoch: () => secretEpoch,
    },
  });

  try {
    // Case A: Active secretLock blocks paint completely.
    secretLocked = true;
    await pool.acquire({
      workdeskId: "wd-1",
      tileId: "browser:sec-active",
      url: "https://login.example.com",
      partition: "persist:identity-identity-default",
    });
    factory.created[0].webContents.emitPaint({ x: 0, y: 0, width: 640, height: 480 });
    assert.equal(store.get("wd-1", "browser:sec-active"), null, "active secretLock must block paint");
    const lockedHandoff = await pool.handoffToLive("browser:sec-active");
    assert.ok(lockedHandoff);
    assert.equal(lockedHandoff.paper, null);
    assert.equal(lockedHandoff.paperBlocked, true);
    assert.equal(factory.created[0].destroyed, true);

    // Case B: ABA toggle (`false -> true -> false`, epoch 0 -> 1) during throttle window
    //         blocks BOTH the queued trailing frame AND delayed post-toggle paints!
    secretLocked = false;
    secretEpoch = 10;
    await pool.acquire({
      workdeskId: "wd-1",
      tileId: "browser:sec-aba",
      url: "https://bank.example.com",
      partition: "persist:identity-identity-default",
    });
    const wcB = factory.created[1].webContents;

    // Clean initial paint at t=80_000 -> v1 stored.
    wcB.emitPaint({ x: 0, y: 0, width: 640, height: 480 });
    assert.equal(store.get("wd-1", "browser:sec-aba")?.version, 1);

    // Second paint 100ms later queues a trailing timer at epoch=10.
    now += 100;
    wcB.emitPaint({ x: 0, y: 0, width: 640, height: 480 });
    assert.equal(timers.scheduled.size, 1);

    // Blind sign-in ABA pulse occurs BEFORE trailing timer fires: locked goes true -> false, epoch 10 -> 11!
    secretLocked = true;
    secretEpoch = 11;
    secretLocked = false;

    now = 80_000 + MIN_PAINT_INTERVAL_MS;
    timers.flushAll();
    assert.equal(
      store.get("wd-1", "browser:sec-aba"),
      null,
      "ABA secretLockEpoch increment must block trailing paint AND evict any prior snapshot (B2)",
    );

    // Delayed compositor frame arriving after ABA pulse (even while secretLocked=false) is ALSO blocked!
    now += MIN_PAINT_INTERVAL_MS;
    wcB.emitPaint({ x: 0, y: 0, width: 640, height: 480 });
    assert.equal(
      store.get("wd-1", "browser:sec-aba"),
      null,
      "delayed paint frame after ABA toggle must never persist",
    );

    // Case C: Mid-handoff ABA pulse during capturePage() discards handoff snapshot too!
    secretLocked = false;
    secretEpoch = 20;
    await pool.acquire({
      workdeskId: "wd-1",
      tileId: "browser:sec-handoff-aba",
      url: "https://sso.example.com",
      partition: "persist:identity-identity-default",
    });
    const wcC = factory.created[2].webContents;
    wcC.onCaptureStart = () => {
      secretLocked = true;
      secretEpoch = 21;
      secretLocked = false;
    };
    const abaHandoff = await pool.handoffToLive("browser:sec-handoff-aba");
    assert.ok(abaHandoff);
    assert.equal(abaHandoff.paper, null);
    assert.equal(abaHandoff.paperBlocked, true);
    assert.equal(store.get("wd-1", "browser:sec-handoff-aba"), null);
    assert.equal(factory.created[2].destroyed, true);
  } finally {
    pool.dispose();
  }
});

// ── 4. Seamless handoffToLive() & SurfaceLifecycleController Integration ─────

test("handoffToLive returns exact URL/title/partition/scrollOffset, stores guarded paper, and destroys offscreen window", async () => {
  const store = new PaperSnapshotStore();
  const hub = new GuestDebuggerHub();
  const factory = makeMockOffscreenFactory();
  const controller = new SurfaceLifecycleController({
    paperStore: store,
    debuggerHub: hub,
    nativeImageFactory: fakeImageFactory,
  });
  const pool = controller.createOffscreenPool({
    createWindow: factory.createWindow,
    autoReapIntervalMs: 0,
  });

  try {
    await pool.acquire({
      workdeskId: "wd-main",
      tileId: "browser:agent-1",
      url: "https://docs.example.com/start",
      partition: "persist:identity-identity-work",
      driven: true,
    });
    const win = factory.created[0];
    win.webContents.currentUrl = "https://docs.example.com/results?q=paper";
    win.webContents.currentTitle = "Search Results";
    win.webContents.scrollOffset = { x: 12, y: 480 };

    const handoff = await pool.handoffToLive("browser:agent-1");
    assert.ok(handoff);
    assert.equal(handoff.tileId, "browser:agent-1");
    assert.equal(handoff.workdeskId, "wd-main");
    assert.equal(handoff.url, "https://docs.example.com/results?q=paper");
    assert.equal(handoff.title, "Search Results");
    assert.equal(handoff.partition, "persist:identity-identity-work");
    assert.deepEqual(handoff.scrollOffset, { x: 12, y: 480 });
    assert.equal(handoff.paperBlocked, false);
    assert.ok(handoff.paper?.url.startsWith("feynest-paper://paper/wd-main/browser:agent-1?v="));
    assert.equal(win.webContents.flushCount, 1, "storage flushed before live handoff");

    // Offscreen window is destroyed BEFORE handoff resolves so two pages never coexist!
    assert.equal(win.destroyed, true);
    assert.equal(win.destroyCalls, 1);
    assert.equal(pool.has("browser:agent-1"), false);
    assert.equal(pool.size(), 0);

    // IPC sender validation via registerSurfaceLifecycleIpc({ offscreenPool }).
    const handlers = new Map<string, (event: any, ...args: any[]) => any>();
    registerSurfaceLifecycleIpc({
      ipcMain: { handle: (ch: string, fn: any) => handlers.set(ch, fn) } as any,
      controller,
      isAppSender: (ev: any) => ev?.sender?.id === 1,
    });
    assert.ok(handlers.has("surface:offscreen-acquire"));
    assert.ok(handlers.has("surface:offscreen-handoff"));
    assert.ok(handlers.has("surface:offscreen-close"));
    assert.ok(handlers.has("surface:offscreen-status"));

    // Untrusted sender rejected!
    await assert.rejects(
      () =>
        handlers.get("surface:offscreen-acquire")!({ sender: { id: 999 } }, {
          workdeskId: "wd-main",
          tileId: "browser:x",
          url: "https://example.com",
          partition: "persist:identity-identity-default",
        }),
      /only for the app window/,
    );

    // Standalone registerOffscreenBrowserIpc also works directly.
    const standalone = new Map<string, any>();
    registerOffscreenBrowserIpc({
      ipcMain: { handle: (ch: string, fn: any) => standalone.set(ch, fn) } as any,
      pool,
      isAppSender: () => true,
    });
    assert.equal(standalone.size, 5);
  } finally {
    controller.dispose();
  }
});

// ── 5. Wave 2 Freeze-First Demotion, Idle Auto-Demotion & Adaptive Budget ────

test("Wave 2 freeze-first lifecycle transitions live -> frozen -> paper and scales adaptively with memory", async () => {
  let clock = 100_000;
  const broker = new LivingPaperLeaseBroker({
    ...WAVE2_LIVING_PAPER_BROKER_OPTS,
    now: () => clock,
  });

  // Default normal budget: 3 active live + 1 warm frozen (<= 4 total mounted).
  const normalBudget = broker.getBudget({
    totalBytes: 16 * 1024 ** 3,
    availableBytes: 8 * 1024 ** 3,
  });
  assert.equal(normalBudget.maxLive, LIVING_PAPER_WAVE2_MAX_LIVE);
  assert.equal(normalBudget.maxFrozen, LIVING_PAPER_WAVE2_MAX_FROZEN);

  // Low-RAM (8 GB) or moderate pressure (< 20% available): 2 live + 1 frozen.
  const lowRamBudget = broker.getBudget({
    totalBytes: 8 * 1024 ** 3,
    availableBytes: 3 * 1024 ** 3,
  });
  assert.equal(lowRamBudget.maxLive, 2);
  assert.equal(lowRamBudget.maxFrozen, 1);

  // Critical pressure (< 12% available): 2 live + 0 frozen (evict frozen immediately).
  const criticalBudget = broker.getBudget({
    totalBytes: 16 * 1024 ** 3,
    availableBytes: 1.5 * 1024 ** 3,
  });
  assert.equal(criticalBudget.maxLive, 2);
  assert.equal(criticalBudget.maxFrozen, 0);

  // Register 4 browsers + 6 artifacts (= 10 tiles) under Wave 2 defaults ->
  // 3 active live + 1 frozen + 6 paper!
  for (let i = 1; i <= 4; i++) {
    clock += 100;
    broker.register({
      surfaceId: browserSurfaceId(`b${i}`),
      kind: "browser",
      workdeskId: "wd-1",
      initialState: "live",
      now: clock,
    });
  }
  for (let i = 1; i <= 6; i++) {
    clock += 100;
    broker.register({
      surfaceId: artifactSurfaceId(`a${i}`),
      kind: "artifact",
      workdeskId: "wd-1",
      initialState: "live",
      now: clock,
    });
  }

  const all = broker.listSurfaces();
  assert.equal(all.filter((r) => r.state === "live").length, 3, "3 active live slots");
  assert.equal(all.filter((r) => r.state === "frozen").length, 1, "1 warm frozen slot");
  assert.equal(all.filter((r) => r.state === "paper").length, 6, "remaining 6 demoted to paper");

  // Advance idle past LIVING_PAPER_IDLE_FREEZE_MS (45s): untouched live tiles freeze first,
  // pushing oldest frozen tiles into paper!
  clock += LIVING_PAPER_IDLE_FREEZE_MS + 1_000;
  broker.reconcile(clock);
  assert.equal(broker.listSurfaces({ state: "live" }).length, 0, "untouched background tiles left live");
  assert.equal(broker.listSurfaces({ state: "frozen" }).length, 1, "maxFrozen=1 kept warm");
  assert.equal(broker.listSurfaces({ state: "paper" }).length, 9);

  // Advance past LIVING_PAPER_IDLE_PAPER_MS (3m): final frozen tile demotes to paper too!
  clock += LIVING_PAPER_IDLE_PAPER_MS + 1_000;
  broker.reconcile(clock);
  assert.equal(broker.listSurfaces({ state: "frozen" }).length, 0);
  assert.equal(broker.listSurfaces({ state: "paper" }).length, 10);
});

// ── 6. Guarded Idle Capture-Before-Freeze, Race Abort & Wake Latency Gates ───

test("Synchronous frozen wake (< 50 ms / <= 300 ms budget), paper wake latency, guarded idle capture, and pinned/Grid protection", async () => {
  let clock = 200_000;
  useSurfaceLeaseStore.getState().resetForTests({
    enabled: true,
    wave2Defaults: true,
    now: () => clock,
  });

  const store = useSurfaceLeaseStore.getState();
  const b1 = browserSurfaceId("b1");
  const a1 = artifactSurfaceId("a1");
  const pinnedId = browserSurfaceId("pinned-1");
  const gridId = browserSurfaceId("grid-1");

  const unsubs = [
    store.registerSurface({ surfaceId: b1, kind: "browser", workdeskId: "wd-1", initialState: "live", now: clock }),
    store.registerSurface({ surfaceId: a1, kind: "artifact", workdeskId: "wd-1", initialState: "live", now: clock }),
    store.registerSurface({ surfaceId: pinnedId, kind: "browser", workdeskId: "wd-1", initialState: "live", now: clock }),
    store.registerSurface({ surfaceId: gridId, kind: "browser", workdeskId: "wd-1", initialState: "paper", now: clock }),
  ];
  useSurfaceLeaseStore.getState().setPinLive(pinnedId, true, clock);
  useSurfaceLeaseStore.getState().setProjected(gridId, true, clock);

  let revealSyncCount = 0;
  const lifecycleCalls: Array<{ tileId: string; state: "active" | "frozen" }> = [];
  let captureCount = 0;

  const unregHandleB1 = registerSurfaceRuntimeHandle({
    surfaceId: b1,
    kind: "browser",
    workdeskId: "wd-1",
    getWebContentsId: () => 701,
    getScrollOffset: () => ({ x: 0, y: 240 }),
    revealSync: () => {
      revealSyncCount++;
    },
  });
  const unregHandleA1 = registerSurfaceRuntimeHandle({
    surfaceId: a1,
    kind: "artifact",
    workdeskId: "wd-1",
    getWebContentsId: () => 702,
    revealSync: () => {
      revealSyncCount++;
    },
  });

  const mockBridge: FeynestSurfaceBridge = {
    capturePaper: async (args) => {
      captureCount++;
      return {
        ok: true,
        url: `feynest-paper://paper/${args.workdeskId}/${args.tileId}?v=${captureCount}`,
        width: 1024,
        height: 768,
        bytes: 42_000,
        capturedAt: clock,
        version: captureCount,
      };
    },
    setLifecycleState: async (args) => {
      lifecycleCalls.push({ tileId: args.tileId, state: args.state });
      return { ok: true, mode: args.state === "frozen" ? "cdp-frozen" : "cdp-active" };
    },
  };

  try {
    // 1. Guarded idle sweep freezes untouched b1 & a1 (capturing feynest-paper:// FIRST),
    //    while pinned & Grid-projected tiles stay strictly live/pinned!
    clock += LIVING_PAPER_IDLE_FREEZE_MS + 1_000;
    const sweep1 = await runLivingPaperIdleSweep({ bridge: mockBridge, now: () => clock });
    assert.ok(sweep1.frozen.includes(b1) || sweep1.frozen.includes(a1));
    assert.equal(useSurfaceLeaseStore.getState().surfaces[pinnedId]?.state, "pinned");
    assert.equal(useSurfaceLeaseStore.getState().surfaces[gridId]?.state, "live");

    // Ensure b1 is frozen with a protocol paper snapshot (never base64 data: URL).
    if (useSurfaceLeaseStore.getState().surfaces[b1]?.state !== "frozen") {
      useSurfaceLeaseStore.getState().wakeSurface(b1, "focus", { immediateLive: true, now: clock });
      useSurfaceLeaseStore.getState().releaseSurfaceLease(b1, "focus", clock);
      const res = await captureAndFreezeSurface(b1, { bridge: mockBridge, now: () => clock });
      assert.equal(res.ok, true);
    }
    assert.equal(useSurfaceLeaseStore.getState().surfaces[b1]?.state, "frozen");
    assert.ok(
      useSurfaceLeaseStore.getState().surfaces[b1]?.snapshot.snapshotPath?.startsWith("feynest-paper://"),
      "guarded paper snapshot stored before freeze",
    );
    assert.equal(useSurfaceLeaseStore.getState().isSurfaceLeased(b1), false, "frozen tile is unleased for T8 stillness");
    assert.ok(lifecycleCalls.some((c) => c.tileId === b1 && c.state === "frozen"));

    // 2. Synchronous frozen -> live wake: < 50 ms in unit test (budget <= 300 ms)!
    const t0 = performance.now();
    useSurfaceLeaseStore.getState().wakeSurface(b1, "focus", { immediateLive: true, now: clock });
    const elapsedMs = performance.now() - t0;

    assert.equal(useSurfaceLeaseStore.getState().surfaces[b1]?.state, "live");
    assert.equal(useSurfaceLeaseStore.getState().isSurfaceLeased(b1), true);
    assert.ok(revealSyncCount >= 1, "revealSync invoked synchronously on frozen -> live");
    assert.ok(elapsedMs < 50, `synchronous frozen wake took ${elapsedMs}ms (must be < 50ms)`);

    const frozenDiag = useSurfaceLeaseStore.getState().getWakeDiagnostics();
    assert.equal(frozenDiag.lastWakeKind, "frozen-to-live");
    assert.ok(frozenDiag.lastFrozenWakeLatencyMs !== null && frozenDiag.lastFrozenWakeLatencyMs < 50);
    assert.ok(frozenDiag.lastFrozenWakeLatencyMs! <= WAKE_BUDGET_FROZEN_MS);
    assert.equal(frozenDiag.withinBudgets.frozen, true);

    // 3. Paper demotion & paper -> waking -> live wake latency tracking (<= 1,000 ms budget).
    useSurfaceLeaseStore.getState().releaseSurfaceLease(b1, "focus", clock);
    const demoteRes = await captureAndDemoteToPaper(b1, { bridge: mockBridge, now: () => clock });
    assert.equal(demoteRes.ok, true);
    assert.equal(useSurfaceLeaseStore.getState().surfaces[b1]?.state, "paper");
    assert.deepEqual(
      {
        x: useSurfaceLeaseStore.getState().surfaces[b1]?.snapshot.scrollX,
        y: useSurfaceLeaseStore.getState().surfaces[b1]?.snapshot.scrollY,
      },
      { x: 0, y: 240 },
      "scroll offset preserved on paper demotion",
    );

    useSurfaceLeaseStore.getState().wakeSurface(b1, "focus", { now: clock, perfNow: 1000 });
    assert.equal(useSurfaceLeaseStore.getState().surfaces[b1]?.state, "waking");
    useSurfaceLeaseStore.getState().markSurfaceLive(b1, clock + 120, 1120);
    assert.equal(useSurfaceLeaseStore.getState().surfaces[b1]?.state, "live");

    const paperDiag = useSurfaceLeaseStore.getState().getWakeDiagnostics();
    assert.equal(paperDiag.lastWakeKind, "paper-to-live");
    assert.equal(paperDiag.lastWakeLatencyMs, 120);
    assert.equal(paperDiag.lastPaperWakeLatencyMs, 120);
    assert.ok(paperDiag.lastPaperWakeLatencyMs! <= WAKE_BUDGET_PAPER_MS);
    assert.equal(paperDiag.withinBudgets.paper, true);

    // 4. Redacted secretLock capture refuses freeze and marks surface redacted.
    const redactingBridge: FeynestSurfaceBridge = {
      capturePaper: async () => ({
        ok: false,
        blocked: true,
        reasons: ["secret_lock"],
        placeholder: "redacted",
        url: null,
      }),
    };
    useSurfaceLeaseStore.getState().releaseSurfaceLease(b1, "focus", clock);
    const redactedRes = await captureAndFreezeSurface(b1, { bridge: redactingBridge, now: () => clock });
    assert.equal(redactedRes.ok, false);
    assert.equal(redactedRes.reason, "redacted");
    assert.equal(useSurfaceLeaseStore.getState().surfaces[b1]?.state, "live", "secret-locked tile must stay live");
    assert.equal(useSurfaceLeaseStore.getState().redactedReasons[b1], "secret_lock");

    // 5. Mid-capture user focus race aborts freeze cleanly.
    const racingBridge: FeynestSurfaceBridge = {
      capturePaper: async (args) => {
        // User clicks tile while capturePaper is in flight!
        useSurfaceLeaseStore.getState().wakeSurface(b1, "focus", { immediateLive: true, now: clock });
        return {
          ok: true,
          url: `feynest-paper://paper/${args.workdeskId}/${args.tileId}?v=99`,
          capturedAt: clock,
        };
      },
    };
    useSurfaceLeaseStore.getState().setRedacted(b1, null);
    useSurfaceLeaseStore.getState().releaseSurfaceLease(b1, "focus", clock);
    const raceRes = await captureAndFreezeSurface(b1, { bridge: racingBridge, now: () => clock });
    assert.equal(raceRes.ok, false);
    assert.equal(raceRes.reason, "raced");
    assert.equal(useSurfaceLeaseStore.getState().surfaces[b1]?.state, "live");

    // 6. Main-process freeze rejection (e.g. DevTools opened) reverts tile cleanly to live!
    const mainBlockingBridge: FeynestSurfaceBridge = {
      capturePaper: async (args) => ({
        ok: true,
        url: `feynest-paper://paper/${args.workdeskId}/${args.tileId}?v=100`,
        capturedAt: clock,
      }),
      setLifecycleState: async () => ({ ok: false, mode: "blocked", reasons: ["devtools_open"] }),
    };
    useSurfaceLeaseStore.getState().releaseSurfaceLease(b1, "focus", clock);
    const mainBlockedRes = await captureAndFreezeSurface(b1, {
      bridge: mainBlockingBridge,
      now: () => clock,
    });
    assert.equal(mainBlockedRes.ok, false);
    assert.equal(mainBlockedRes.reason, "main_blocked");
    assert.equal(useSurfaceLeaseStore.getState().surfaces[b1]?.state, "live");
  } finally {
    unregHandleB1();
    unregHandleA1();
    for (const u of unsubs) u();
    useSurfaceLeaseStore.getState().resetForTests({ enabled: false });
  }
});

// ── 7. Rollback Purity & Quiet Surface v1.0 Static Audit ─────────────────────

test("livingPaper: false rollback purity & Quiet Surface v1.0 / renderer safety checks", async () => {
  useSurfaceLeaseStore.getState().resetForTests({ enabled: false, wave2Defaults: true });
  const id = browserSurfaceId("rollback-1");
  const unsub = useSurfaceLeaseStore.getState().registerSurface({
    surfaceId: id,
    kind: "browser",
    workdeskId: "wd-1",
    initialState: "live",
  });

  try {
    assert.equal(useSurfaceLeaseStore.getState().livingPaperEnabled, false);
    assert.equal(useSurfaceLeaseStore.getState().isSurfaceLeased(id), true);
    assert.equal(useSurfaceLeaseStore.getState().canAnimate(id), true);
    assert.equal(useSurfaceLeaseStore.getState().freezeSurface(id), false);
    assert.equal(useSurfaceLeaseStore.getState().demoteToPaper(id), false);
    assert.deepEqual(await runLivingPaperIdleSweep(), { frozen: [], paper: [] });
  } finally {
    unsub();
    useSurfaceLeaseStore.getState().resetForTests({ enabled: false });
  }

  // Static audit of all owned renderer files in src/surfaces/** for Quiet Surface v1.0 & sandbox safety.
  const surfaceDir = path.join(REPO_ROOT, "src/surfaces");
  for (const entry of fs.readdirSync(surfaceDir)) {
    const full = path.join(surfaceDir, entry);
    if (!fs.statSync(full).isFile()) continue;
    const raw = fs.readFileSync(full, "utf8");
    const stripped = entry.endsWith(".css") ? raw.replace(/\/\*[\s\S]*?\*\//g, "") : raw;
    assert.equal(
      /\.toJPEG\s*\(|\.toPNG\s*\(|\.toBitmap\s*\(/.test(stripped),
      false,
      `src/surfaces/${entry} must never call NativeImage binary encoders`,
    );
    assert.equal(
      /#[0-9a-fA-F]{3,8}\b/.test(stripped),
      false,
      `src/surfaces/${entry} must not contain hardcoded hex colors`,
    );
    assert.equal(
      /Sparkles|Sparkle|✦|✨/.test(stripped),
      false,
      `src/surfaces/${entry} must never contain sparkle icons`,
    );
    assert.equal(
      /backdrop-filter|backdropFilter|\btc-float\b/.test(stripped),
      false,
      `src/surfaces/${entry} must stay opaque (Golden Opacity Rule)`,
    );
  }
});

// ── 8. Adversarial Review Regression Tests (B1–B8 + Polish) ──────────────────

test("B1 regression: offscreen webContents containment, crash-safe deferred destroy, session-scoped guards & listener cleanup", async () => {
  const store = new PaperSnapshotStore();
  const timers = makeFakeTimerScheduler();

  let windowOpenHandler: ((details: { url: string }) => { action: "allow" | "deny" }) | null = null;
  const wcListeners = new Map<string, Set<(...args: any[]) => void>>();
  const downloadListeners: Array<(...args: any[]) => void> = [];
  let permReqHandler:
    | ((wc: { id?: number } | null, perm: string, cb: (ok: boolean) => void) => void)
    | null = null;
  let permCheckHandler: ((wc: { id?: number } | null, perm: string) => boolean) | null = null;
  let permHandlerInstalls = 0;

  const sharedSession: OffscreenSessionLike = {
    prependListener: (_ev, fn) => {
      downloadListeners.unshift(fn);
    },
    setPermissionRequestHandler: (fn) => {
      permHandlerInstalls++;
      permReqHandler = fn;
    },
    setPermissionCheckHandler: (fn) => {
      permCheckHandler = fn;
    },
  };

  let nextId = 800;
  const createdWins: Array<{ id: number; destroyed: boolean; destroyCalls: number }> = [];

  const pool = new OffscreenBrowserPool({
    paperStore: store,
    nativeImageFactory: fakeImageFactory,
    autoReapIntervalMs: 0,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    createWindow: () => {
      const id = nextId++;
      const state = { id, destroyed: false, destroyCalls: 0 };
      createdWins.push(state);
      return {
        isDestroyed: () => state.destroyed,
        destroy: () => {
          state.destroyed = true;
          state.destroyCalls++;
        },
        webContents: {
          id,
          isDestroyed: () => state.destroyed,
          getURL: () => "https://example.com",
          getTitle: () => "Example",
          loadURL: async () => {},
          session: sharedSession,
          setWindowOpenHandler: (fn) => {
            windowOpenHandler = fn;
          },
          on: (ev: string, fn: (...args: any[]) => void) => {
            const set = wcListeners.get(ev) ?? new Set();
            set.add(fn);
            wcListeners.set(ev, set);
          },
          removeListener: (ev: string, fn: (...args: any[]) => void) => {
            wcListeners.get(ev)?.delete(fn);
          },
        },
      };
    },
  });

  try {
    const acq = await pool.acquire({
      workdeskId: "wd-1",
      tileId: "browser:b1-contain",
      url: "https://example.com",
      partition: "persist:identity-identity-default",
    });

    // 1. Popups denied via setWindowOpenHandler.
    assert.ok(windowOpenHandler);
    assert.deepEqual(windowOpenHandler!({ url: "https://evil.example" }), { action: "deny" });

    // 2. will-navigate / will-redirect block disallowed URLs and allow https:.
    const emitNav = (ev: "will-navigate" | "will-redirect", url: string) => {
      let prevented = false;
      for (const fn of wcListeners.get(ev) ?? []) {
        fn({ preventDefault: () => { prevented = true; } }, url);
      }
      return prevented;
    };
    assert.equal(emitNav("will-navigate", "file:///etc/passwd"), true);
    assert.equal(emitNav("will-navigate", "javascript:alert(1)"), true);
    assert.equal(emitNav("will-navigate", "https://safe.example/page"), false);
    assert.equal(emitNav("will-redirect", "file:///etc/shadow"), true);
    assert.equal(emitNav("will-redirect", "https://safe.example/next"), false);

    // 3. will-attach-webview always prevented.
    let webviewPrevented = false;
    for (const fn of wcListeners.get("will-attach-webview") ?? []) {
      fn({ preventDefault: () => { webviewPrevented = true; } });
    }
    assert.equal(webviewPrevented, true);

    // 4. Session guards deny downloads & permissions ONLY for owned offscreen webContents,
    //    leaving live user <webview> cards on the same identity partition unaffected!
    assert.equal(permHandlerInstalls, 1, "session guards installed once per session WeakSet");
    let offscreenPerm: boolean | null = null;
    let liveUserPerm: boolean | null = null;
    permReqHandler!({ id: acq.webContentsId }, "media", (ok) => { offscreenPerm = ok; });
    permReqHandler!({ id: 12345 }, "media", (ok) => { liveUserPerm = ok; });
    assert.equal(offscreenPerm, false, "offscreen permission denied");
    assert.equal(liveUserPerm, true, "live user webview on shared partition allowed");
    assert.equal(permCheckHandler!({ id: acq.webContentsId }, "notifications"), false);
    assert.equal(permCheckHandler!({ id: 12345 }, "notifications"), true);

    let offDlPrevented = false;
    let offDlCancelled = false;
    downloadListeners[0](
      { preventDefault: () => { offDlPrevented = true; } },
      { cancel: () => { offDlCancelled = true; } },
      { id: acq.webContentsId },
    );
    assert.equal(offDlPrevented, true);
    assert.equal(offDlCancelled, true);

    let liveDlPrevented = false;
    downloadListeners[0](
      { preventDefault: () => { liveDlPrevented = true; } },
      { cancel: () => {} },
      { id: 12345 },
    );
    assert.equal(liveDlPrevented, false, "live user download on shared partition unaffected");

    // 5. render-process-gone cleans entry immediately & defers win.destroy() off the event stack!
    for (const fn of [...(wcListeners.get("render-process-gone") ?? [])]) fn();
    assert.equal(pool.has("browser:b1-contain"), false, "entry removed immediately on crash");
    assert.equal(createdWins[0].destroyed, false, "win.destroy() deferred off render-process-gone stack");
    // All wc listeners removed cleanly!
    for (const ev of ["paint", "will-navigate", "will-redirect", "will-attach-webview", "render-process-gone", "destroyed"]) {
      assert.equal(wcListeners.get(ev)?.size ?? 0, 0, `${ev} listener cleaned up`);
    }
    timers.flushAll();
    assert.equal(createdWins[0].destroyed, true, "deferred timer destroys crashed window");

    // Second window on same session does NOT re-install session guards (WeakSet deduplication).
    await pool.acquire({
      workdeskId: "wd-1",
      tileId: "browser:b1-second",
      url: "https://example.com/2",
      partition: "persist:identity-identity-default",
    });
    assert.equal(permHandlerInstalls, 1);
  } finally {
    pool.dispose();
  }
});

test("B2 regression: notifySecretLock immediately evicts previously stored Paper snapshots from memory & disk", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fw-t6b-b2-"));
  try {
    const store = new PaperSnapshotStore({ storageDir: dir });
    const controller = new SurfaceLifecycleController({
      paperStore: store,
      nativeImageFactory: fakeImageFactory,
    });
    const factory = makeMockOffscreenFactory();
    const pool = controller.createOffscreenPool({
      createWindow: factory.createWindow,
      autoReapIntervalMs: 0,
    });

    try {
      await pool.acquire({
        workdeskId: "wd-1",
        tileId: "browser:cred-1",
        url: "https://app.example.com",
        partition: "persist:identity-identity-default",
      });
      factory.created[0].webContents.emitPaint({ x: 0, y: 0, width: 800, height: 600 });
      assert.ok(store.get("wd-1", "browser:cred-1"), "pre-lock snapshot stored");

      // Also put another workdesk snapshot for the same tileId to verify deleteByTile clears all.
      store.put({
        workdeskId: "wd-2",
        tileId: "browser:cred-1",
        jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
        width: 320,
        height: 240,
      });
      assert.equal(store.stats().count, 2);

      // notifySecretLock via controller evicts ALL stored snapshots for tileId immediately!
      controller.notifySecretLock("browser:cred-1");
      assert.equal(store.get("wd-1", "browser:cred-1"), null);
      assert.equal(store.get("wd-2", "browser:cred-1"), null);
      assert.equal(store.stats().count, 0);

      // Direct pool.notifySecretLock also evicts previously stored snapshot.
      store.put({
        workdeskId: "wd-1",
        tileId: "browser:cred-2",
        jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
        width: 320,
        height: 240,
      });
      assert.ok(store.get("wd-1", "browser:cred-2"));
      pool.notifySecretLock("browser:cred-2");
      assert.equal(store.get("wd-1", "browser:cred-2"), null);
    } finally {
      controller.dispose();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("B3 regression: duplicate handoffToLive deduplicates, overlapping acquire waits for handoff, and dispose during loadURL fails closed", async () => {
  const store = new PaperSnapshotStore();
  let resolveSlowLoad: (() => void) | null = null;
  let resolveSlowCapture: ((img: NativeImageLike) => void) | null = null;
  let nextId = 900;
  let captureCalls = 0;

  const createControlledWindow = () => {
    const id = nextId++;
    let destroyed = false;
    let url = "about:blank";
    const win: OffscreenWindowLike = {
      isDestroyed: () => destroyed,
      destroy: () => { destroyed = true; },
      webContents: {
        id,
        isDestroyed: () => destroyed,
        getURL: () => url,
        getTitle: () => `T:${url}`,
        loadURL: (u: string) => {
          url = u;
          if (u.includes("slow-load")) {
            return new Promise<void>((res) => { resolveSlowLoad = res; });
          }
          return Promise.resolve();
        },
        capturePage: () => {
          captureCalls++;
          return new Promise<NativeImageLike>((res) => { resolveSlowCapture = res; });
        },
        executeJavaScript: async <T = unknown>() => ({ x: 5, y: 120 }) as T,
        on: () => {},
        removeListener: () => {},
      },
    };
    return win;
  };

  const pool = new OffscreenBrowserPool({
    paperStore: store,
    createWindow: createControlledWindow,
    nativeImageFactory: fakeImageFactory,
    autoReapIntervalMs: 0,
  });

  try {
    await pool.acquire({
      workdeskId: "wd-1",
      tileId: "browser:race-1",
      url: "https://example.com/start",
      partition: "persist:identity-identity-default",
    });

    // 1. Duplicate concurrent handoffToLive() calls deduplicate to the same in-flight promise (only 1 capturePage!).
    const h1 = pool.handoffToLive("browser:race-1");
    const h2 = pool.handoffToLive("browser:race-1");
    // 2. Overlapping acquire() while handoffToLive is in flight waits for handoff & never reuses handing-off entry!
    const nextAcquire = pool.acquire({
      workdeskId: "wd-1",
      tileId: "browser:race-1",
      url: "https://example.com/fresh",
      partition: "persist:identity-identity-default",
    });

    // Let capturePage finish -> both h1 & h2 resolve identically, THEN nextAcquire opens a brand-new window.
    await new Promise((r) => setTimeout(r, 5));
    assert.ok(resolveSlowCapture, "handoff capturePage started");
    resolveSlowCapture!(makeFakeNativeImage(800, 600, 3));

    const [res1, res2, acqRes] = await Promise.all([h1, h2, nextAcquire]);
    assert.equal(captureCalls, 1, "duplicate handoffToLive must NOT run capturePage twice");
    assert.deepEqual(res1, res2);
    assert.equal(res1?.url, "https://example.com/start");
    assert.equal(acqRes.reused, false, "acquire during handoff must create fresh window after handoff completes");
    assert.notEqual(acqRes.webContentsId, 900);

    // 3. dispose() during an in-flight loadURL fails closed with OffscreenPoolError("disposed").
    const slowAcq = pool.acquire({
      workdeskId: "wd-1",
      tileId: "browser:slow-dispose",
      url: "https://example.com/slow-load",
      partition: "persist:identity-identity-default",
    });
    await new Promise((r) => setTimeout(r, 5));
    pool.dispose();
    resolveSlowLoad?.();
    await assert.rejects(
      () => slowAcq,
      (err: unknown) => err instanceof OffscreenPoolError && err.code === "disposed",
    );
    assert.equal(pool.size(), 0);
  } finally {
    pool.dispose();
  }
});

test("B4 regression: URL control-char rejection & normalization, fail-closed IPC validation, and userGesture=false scroll read", async () => {
  // 1. Control characters rejected before URL parsing; clean URLs normalized.
  for (const bad of [
    "https://example.com/\r\ninjected",
    "https://example.com/\tpath",
    "https://example.com/\u0000nul",
    "https://example.com/\u001fctrl",
    "https://example.com/\u007fdel",
  ]) {
    assert.equal(isAllowedOffscreenUrl(bad), false, `must reject control chars in ${JSON.stringify(bad)}`);
    assert.equal(normalizeAllowedOffscreenUrl(bad), null);
  }
  assert.equal(normalizeAllowedOffscreenUrl("  https://EXAMPLE.COM/path "), "https://example.com/path");
  assert.equal(normalizeAllowedOffscreenUrl("  about:blank "), "about:blank");

  const store = new PaperSnapshotStore();
  let loadedUrl = "";
  let isolatedWorldCalled = false;
  let observedUserGesture: boolean | undefined;

  const pool = new OffscreenBrowserPool({
    paperStore: store,
    nativeImageFactory: fakeImageFactory,
    autoReapIntervalMs: 0,
    createWindow: () => {
      let destroyed = false;
      return {
        isDestroyed: () => destroyed,
        destroy: () => { destroyed = true; },
        webContents: {
          id: 950,
          isDestroyed: () => destroyed,
          getURL: () => loadedUrl,
          getTitle: () => "Norm",
          loadURL: async (u: string) => { loadedUrl = u; },
          executeJavaScriptInIsolatedWorld: async <T = unknown>(_w: number, _s: any, ug?: boolean) => {
            isolatedWorldCalled = true;
            observedUserGesture = ug;
            return { x: 10, y: 20 } as T;
          },
          on: () => {},
          removeListener: () => {},
        },
      };
    },
  });

  try {
    const handlers = new Map<string, (ev: any, raw?: unknown) => any>();
    registerOffscreenBrowserIpc({
      ipcMain: { handle: (ch: string, fn: any) => handlers.set(ch, fn) } as any,
      pool,
      isAppSender: () => true,
    });
    const ev = { sender: { id: 1 } };

    // Fail-closed IPC payload checks.
    assert.equal((await handlers.get("surface:offscreen-acquire")!(ev, [])).ok, false);
    assert.equal((await handlers.get("surface:offscreen-acquire")!(ev, null)).ok, false);
    assert.equal(
      (await handlers.get("surface:offscreen-acquire")!(ev, {
        workdeskId: "wd-1",
        tileId: "browser:b1",
        url: "https://example.com",
        partition: "persist:identity-identity-default",
        width: 9999,
      })).ok,
      false,
    );
    assert.equal(
      (await handlers.get("surface:offscreen-acquire")!(ev, {
        workdeskId: "wd-1",
        tileId: "browser:b1",
        url: "https://example.com",
        partition: "persist:identity-identity-default",
        height: -5,
      })).ok,
      false,
    );
    assert.equal(
      (await handlers.get("surface:offscreen-acquire")!(ev, {
        workdeskId: "wd-1",
        tileId: "browser:b1",
        url: "https://example.com",
        partition: "persist:identity-identity-default",
        driven: "yes",
      })).ok,
      false,
    );
    assert.equal(
      (await handlers.get("surface:offscreen-acquire")!(ev, {
        workdeskId: "wd-1",
        tileId: "browser:b1",
        url: "https://example.com",
        partition: "persist:identity-identity-default",
        theme: "sepia",
      })).ok,
      false,
    );

    // Invalid tileId / non-plain payloads rejected fail-closed on set-driven, handoff, close, status.
    assert.equal(handlers.get("surface:offscreen-set-driven")!(ev, ["bad"]), false);
    assert.equal(handlers.get("surface:offscreen-set-driven")!(ev, { tileId: "../bad", driven: true }), false);
    assert.equal(await handlers.get("surface:offscreen-handoff")!(ev, { tileId: "../bad" }), null);
    assert.equal(handlers.get("surface:offscreen-close")!(ev, { tileId: "../bad" }), false);
    assert.equal(handlers.get("surface:offscreen-status")!(ev, {}), null, "non-undefined status without valid tileId must return null");
    assert.equal(handlers.get("surface:offscreen-status")!(ev, { tileId: "../bad" }), null);
    assert.deepEqual(handlers.get("surface:offscreen-status")!(ev, undefined), []);

    // Valid normalized acquire + handoff verifies normalized URL + isolated world + userGesture=false!
    const okAcq = await handlers.get("surface:offscreen-acquire")!(ev, {
      workdeskId: "wd-1",
      tileId: "browser:norm-1",
      url: "  https://EXAMPLE.COM/test ",
      partition: "persist:identity-identity-default",
      width: 1024,
      height: 768,
      driven: true,
      theme: "dark",
    });
    assert.equal(okAcq.ok, true);
    assert.equal(loadedUrl, "https://example.com/test", "normalized URL passed to loadURL");

    const handoff = await handlers.get("surface:offscreen-handoff")!(ev, { tileId: "browser:norm-1" });
    assert.ok(handoff);
    assert.equal(isolatedWorldCalled, true, "prefers executeJavaScriptInIsolatedWorld");
    assert.equal(observedUserGesture, false, "must pass userGesture=false");
    assert.deepEqual(handoff.scrollOffset, { x: 10, y: 20 });

    // Static check: BrowserCard.tsx must NEVER pass userGesture=true to executeJavaScript.
    const browserCardSrc = fs.readFileSync(path.join(REPO_ROOT, "src/components/BrowserCard.tsx"), "utf8");
    assert.equal(/executeJavaScript\([^)]*,\s*true\s*\)/.test(browserCardSrc), false);
  } finally {
    pool.dispose();
  }
});

test("B5 & B6 regression: rollback purity leaves governor unattached, ArtifactTile keeps bare ArtifactFrame, BrowserCard never promotes paper on agent drive", () => {
  // B6: ensureLivingPaperGovernor() bails immediately when livingPaperEnabled is false.
  stopLivingPaperGovernor();
  useSurfaceLeaseStore.getState().resetForTests({ enabled: false, wave2Defaults: true });
  const prevWindow = (globalThis as any).window;
  (globalThis as any).window = globalThis;
  try {
    ensureLivingPaperGovernor();
    assert.equal(isLivingPaperGovernorRunning(), false, "governor must NOT subscribe when livingPaper=false");

    // Flipping true -> start -> flipping false tears down completely!
    useSurfaceLeaseStore.getState().setLivingPaperEnabled(true);
    ensureLivingPaperGovernor();
    assert.equal(isLivingPaperGovernorRunning(), true);
    useSurfaceLeaseStore.getState().setLivingPaperEnabled(false);
    assert.equal(isLivingPaperGovernorRunning(), false, "governor must tear down immediately on rollback");
  } finally {
    stopLivingPaperGovernor();
    if (prevWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWindow;
    useSurfaceLeaseStore.getState().resetForTests({ enabled: false });
  }

  // B6 static check: ArtifactTile renders bare <ArtifactFrame> when !livingPaper and absolute inset-0 wrapper when livingPaper.
  const artifactTileSrc = fs.readFileSync(path.join(REPO_ROOT, "src/artifacts/ArtifactTile.tsx"), "utf8");
  assert.ok(artifactTileSrc.includes('className="absolute inset-0"'));
  assert.ok(artifactTileSrc.includes("if (livingPaper) ensureLivingPaperGovernor();"));

  // B5 static check: BrowserCard guards paper from promotion on isDrivenByAgent & runs offscreenHandoff without isDrivenByAgent gate.
  const browserCardSrc = fs.readFileSync(path.join(REPO_ROOT, "src/components/BrowserCard.tsx"), "utf8");
  assert.ok(browserCardSrc.includes('curState && curState !== "paper"'));
  assert.equal(browserCardSrc.includes("isDrivenByAgent && bridge?.offscreenHandoff"), false);
  assert.ok(browserCardSrc.includes("handoffInFlightRef"));
});

test("B7 regression: mid-capture interaction race (even if focus released) aborts freeze/demote, and blocked freeze never resurrects paper", async () => {
  let clock = 500_000;
  useSurfaceLeaseStore.getState().resetForTests({
    enabled: true,
    wave2Defaults: true,
    now: () => clock,
  });
  const b1 = browserSurfaceId("b7-race");
  const unsub = useSurfaceLeaseStore.getState().registerSurface({
    surfaceId: b1,
    kind: "browser",
    workdeskId: "wd-1",
    initialState: "live",
    now: clock,
  });
  const unreg = registerSurfaceRuntimeHandle({
    surfaceId: b1,
    kind: "browser",
    workdeskId: "wd-1",
    getWebContentsId: () => 777,
  });

  try {
    // 1. User interacts & releases focus while capturePaper() is in flight (changes lastInteractedAt!).
    const tapDuringCaptureBridge: FeynestSurfaceBridge = {
      capturePaper: async (args) => {
        clock += 50;
        useSurfaceLeaseStore.getState().wakeSurface(b1, "focus", { immediateLive: true, now: clock });
        useSurfaceLeaseStore.getState().releaseSurfaceLease(b1, "focus", clock);
        return {
          ok: true,
          url: `feynest-paper://paper/${args.workdeskId}/${args.tileId}?v=1`,
          capturedAt: clock,
        };
      },
    };
    const raceFreeze = await captureAndFreezeSurface(b1, { bridge: tapDuringCaptureBridge, now: () => clock });
    assert.equal(raceFreeze.ok, false);
    assert.equal(raceFreeze.reason, "raced");
    assert.equal(useSurfaceLeaseStore.getState().surfaces[b1]?.state, "live");

    const raceDemote = await captureAndDemoteToPaper(b1, { bridge: tapDuringCaptureBridge, now: () => clock });
    assert.equal(raceDemote.ok, false);
    assert.equal(raceDemote.reason, "raced");
    assert.equal(useSurfaceLeaseStore.getState().surfaces[b1]?.state, "live");

    // 2. While setLifecycleState("frozen") is in flight, tile gets demoted to "paper",
    //    then main returns blocked -> must NOT resurrect the "paper" tile back to "live"!
    const paperDuringFreezeBridge: FeynestSurfaceBridge = {
      capturePaper: async (args) => ({
        ok: true,
        url: `feynest-paper://paper/${args.workdeskId}/${args.tileId}?v=2`,
        capturedAt: clock,
      }),
      setLifecycleState: async () => {
        useSurfaceLeaseStore.getState().demoteToPaper(b1);
        return { ok: false, mode: "blocked", reasons: ["devtools_open"] };
      },
    };
    const blockedRes = await captureAndFreezeSurface(b1, { bridge: paperDuringFreezeBridge, now: () => clock });
    assert.equal(blockedRes.ok, false);
    assert.equal(blockedRes.reason, "main_blocked");
    assert.equal(
      useSurfaceLeaseStore.getState().surfaces[b1]?.state,
      "paper",
      "blocked freeze must NEVER resurrect a tile already demoted to paper",
    );
  } finally {
    unreg();
    unsub();
    useSurfaceLeaseStore.getState().resetForTests({ enabled: false });
  }
});

test("B8 & Polish regressions: synchronous reveal fade without pin/unpin stickiness, single-sweep maxFrozen cap, and backward clock clamp", async () => {
  // B8: synchronous reveal frame + pin/unpin clears fading cleanly.
  assert.deepEqual(resolveRevealFadeFrame(true, "waking", "live", false), {
    showOverlay: true,
    fading: true,
    revealed: true,
  });
  assert.deepEqual(resolveRevealFadeFrame(true, "frozen", "live", false), {
    showOverlay: true,
    fading: true,
    revealed: true,
  });
  assert.deepEqual(resolveRevealFadeFrame(true, "paper", "pinned", false), {
    showOverlay: true,
    fading: true,
    revealed: true,
  });
  // Steady live re-render during fade keeps fading=true until timer clears it.
  assert.deepEqual(resolveRevealFadeFrame(true, "live", "live", true), {
    showOverlay: true,
    fading: true,
    revealed: false,
  });
  // Pinning or unpinning within 90ms clears fading immediately (never stuck true!).
  assert.deepEqual(resolveRevealFadeFrame(true, "live", "pinned", true), {
    showOverlay: false,
    fading: false,
    revealed: false,
  });
  assert.deepEqual(resolveRevealFadeFrame(true, "pinned", "live", true), {
    showOverlay: false,
    fading: false,
    revealed: false,
  });
  assert.deepEqual(resolveRevealFadeFrame(false, "waking", "live", true), {
    showOverlay: false,
    fading: false,
    revealed: false,
  });

  // Polish #3: single-sweep planIdleTransitions caps freeze to maxFrozen=1 and routes older excess to paper.
  let clock = 10_000;
  const broker = new LivingPaperLeaseBroker({
    ...WAVE2_LIVING_PAPER_BROKER_OPTS,
    now: () => clock,
  });
  broker.register({ surfaceId: "browser:p1", kind: "browser", workdeskId: "wd-1", initialState: "live", now: 10_000 });
  broker.register({ surfaceId: "browser:p2", kind: "browser", workdeskId: "wd-1", initialState: "live", now: 11_000 });
  broker.register({ surfaceId: "browser:p3", kind: "browser", workdeskId: "wd-1", initialState: "live", now: 12_000 });
  clock = 10_000 + LIVING_PAPER_IDLE_FREEZE_MS + 5_000;
  const plan = broker.planIdleTransitions(clock);
  assert.deepEqual(plan.freeze, ["browser:p3"], "only newest maxFrozen=1 tile enters frozen");
  assert.deepEqual(plan.paper.sort(), ["browser:p1", "browser:p2"], "older excess routes directly to paper");

  // Polish #1 & #2: handoff falls back to PaperSnapshotStore without retaining raw NativeImage,
  // and backward clock jumps clamp trailing waitMs <= minPaintIntervalMs.
  let now = 50_000;
  const store = new PaperSnapshotStore({ now: () => now });
  const timers = makeFakeTimerScheduler();
  const factory = makeMockOffscreenFactory();
  const pool = new OffscreenBrowserPool({
    paperStore: store,
    createWindow: factory.createWindow,
    nativeImageFactory: fakeImageFactory,
    autoReapIntervalMs: 0,
    now: () => now,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });
  try {
    await pool.acquire({
      workdeskId: "wd-1",
      tileId: "browser:pol-1",
      url: "https://example.com",
      partition: "persist:identity-identity-default",
    });
    const wc = factory.created[0].webContents;
    wc.emitPaint({ x: 0, y: 0, width: 640, height: 480 });
    // Simulate backward wall-clock jump of 10 seconds!
    now -= 10_000;
    wc.emitPaint({ x: 0, y: 0, width: 640, height: 480 });
    const scheduled = [...timers.scheduled.values()][0];
    assert.ok(scheduled && scheduled.ms <= MIN_PAINT_INTERVAL_MS, "trailing waitMs clamped <= minPaintIntervalMs");

    // Simulate capturePage returning empty on handoff -> falls back cleanly to PaperSnapshotStore meta.
    wc.capturePage = async () => makeFakeNativeImage(0, 0);
    const handoff = await pool.handoffToLive("browser:pol-1");
    assert.ok(handoff?.paper?.url.startsWith("feynest-paper://paper/wd-1/browser:pol-1?v=1"));
  } finally {
    pool.dispose();
  }
});

test("T6b Regression: late dom-ready markSurfaceLive NEVER resurrects frozen/paper tiles past 3+1 pool cap", () => {
  const store = useSurfaceLeaseStore.getState();
  store.resetForTests({ enabled: true, wave2Defaults: true });
  try {
    // Register 4 browsers + 6 artifacts as live in rapid succession (simulating heavy benchmark).
    const cleanups: Array<() => void> = [];
    for (let b = 0; b < 4; b += 1) {
      cleanups.push(
        store.registerSurface({
          surfaceId: `browser:b${b}`,
          kind: "browser",
          workdeskId: "wd-heavy",
          initialState: "live",
          now: 1000 + b * 10,
        }),
      );
    }
    for (let a = 0; a < 6; a += 1) {
      cleanups.push(
        store.registerSurface({
          surfaceId: `artifact:a${a}`,
          kind: "artifact",
          workdeskId: "wd-heavy",
          initialState: "live",
          now: 2000 + a * 10,
        }),
      );
    }

    // Fire late dom-ready `markSurfaceLive` on EVERY registered tile (browsers + artifacts).
    for (let b = 0; b < 4; b += 1) store.markSurfaceLive(`browser:b${b}`, 3000 + b);
    for (let a = 0; a < 6; a += 1) store.markSurfaceLive(`artifact:a${a}`, 3100 + a);

    const surfaces = Object.values(useSurfaceLeaseStore.getState().surfaces);
    const liveCount = surfaces.filter((s) => s.state === "live" || s.state === "pinned" || s.state === "waking").length;
    const frozenCount = surfaces.filter((s) => s.state === "frozen").length;
    const paperCount = surfaces.filter((s) => s.state === "paper").length;
    assert.equal(liveCount, 3, `expected 3 live surfaces, got ${liveCount}`);
    assert.equal(frozenCount, 1, `expected 1 frozen surface, got ${frozenCount}`);
    assert.equal(paperCount, 6, `expected 6 paper surfaces, got ${paperCount}`);

    // Even when a blocked-freeze revert occurs, pool cap (<= 3 live + <= 1 frozen) still holds!
    const frozenTile = surfaces.find((s) => s.state === "frozen")!;
    store.revertBlockedFreeze(frozenTile.surfaceId, 4000);
    const afterRevert = Object.values(useSurfaceLeaseStore.getState().surfaces);
    const liveAfter = afterRevert.filter((s) => s.state === "live" || s.state === "pinned" || s.state === "waking").length;
    const frozenAfter = afterRevert.filter((s) => s.state === "frozen").length;
    assert.ok(liveAfter <= 3, `expected <= 3 live after revertBlockedFreeze, got ${liveAfter}`);
    assert.ok(frozenAfter <= 1, `expected <= 1 frozen after revertBlockedFreeze, got ${frozenAfter}`);
    assert.ok(liveAfter + frozenAfter <= 4, `expected <= 4 mounted after revertBlockedFreeze, got ${liveAfter + frozenAfter}`);

    for (const c of cleanups) c();
  } finally {
    store.resetForTests({ enabled: false });
  }
});
