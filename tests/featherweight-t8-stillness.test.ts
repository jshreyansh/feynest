import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  applyStillnessAttributes,
  computeStillnessAttributes,
  createWindowStillnessController,
  type AttributeTargetLike,
} from "../src/hooks/useWindowStillness";
import {
  shouldAnimateWireMotion,
  wireIntersectsViewport,
} from "../src/canvas/ConnectionLayer";
import {
  MAX_RAF_DT_MS,
  MIN_PET_IDLE_TIMER_MS,
  computePetIdleIntervalMs,
  createPetAnimationScheduler,
  resolvePetLoopMode,
  type PetLoopStateInput,
} from "../src/pet/petAnimationScheduler";
import {
  MAX_OVERVIEW_PREVIEWS,
  MAX_PARKED_TABS,
  OverviewPreviewCache,
  reconcileParkedTabs,
  recordParkedTab,
} from "../src/workdesk/workdeskRetention";
import {
  IDLE_DESTROY_MS,
  NotchIslandController,
  NotchWindow,
  type NotchBrowserWindowLike,
} from "../electron/notch-island/notch-window";
import { DEFAULT_NOTCH_PREFS } from "../shared/notch-island";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function createFakeAttributeTarget() {
  const attrs = new Map<string, string>();
  let writeCount = 0;
  const target: AttributeTargetLike = {
    getAttribute: (name) => attrs.get(name) ?? null,
    setAttribute: (name, value) => {
      writeCount += 1;
      attrs.set(name, value);
    },
  };
  return {
    target,
    attrs,
    getWriteCount: () => writeCount,
  };
}

function createFakeTimerHub() {
  let nextId = 1;
  const pending = new Map<number, { fn: () => void; ms: number }>();
  const setTimer = (fn: () => void, ms: number) => {
    const id = nextId++;
    pending.set(id, { fn, ms });
    return id as unknown as ReturnType<typeof setTimeout>;
  };
  const clearTimer = (handle: ReturnType<typeof setTimeout>) => {
    pending.delete(handle as unknown as number);
  };
  const fireAll = () => {
    for (const [id, entry] of [...pending.entries()]) {
      if (!pending.has(id)) continue;
      pending.delete(id);
      entry.fn();
    }
  };
  return { setTimer, clearTimer, pending, fireAll };
}

describe("Featherweight T8 — Window & Surface Stillness Controller", () => {
  it("computes data-window-still, data-canvas-moving, and data-grid-active accurately", () => {
    // Focused, visible, active user -> not still
    assert.deepEqual(
      computeStillnessAttributes({
        documentHidden: false,
        windowFocused: true,
        userIdle: false,
        hasLeasedMotion: false,
        canvasMoving: false,
        gridActive: false,
      }),
      {
        "data-window-still": "false",
        "data-canvas-moving": "false",
        "data-grid-active": "false",
      },
    );

    // Document hidden -> still even if leased motion exists
    assert.equal(
      computeStillnessAttributes({
        documentHidden: true,
        windowFocused: true,
        userIdle: false,
        hasLeasedMotion: true,
        canvasMoving: false,
        gridActive: false,
      })["data-window-still"],
      "true",
    );

    // Window blurred -> still even if leased motion exists
    assert.equal(
      computeStillnessAttributes({
        documentHidden: false,
        windowFocused: false,
        userIdle: false,
        hasLeasedMotion: true,
        canvasMoving: false,
        gridActive: false,
      })["data-window-still"],
      "true",
    );

    // User idle without leased motion -> still
    assert.equal(
      computeStillnessAttributes({
        documentHidden: false,
        windowFocused: true,
        userIdle: true,
        hasLeasedMotion: false,
        canvasMoving: true,
        gridActive: true,
      })["data-window-still"],
      "true",
    );

    // User idle WITH leased motion on focused visible window -> stays awake
    assert.deepEqual(
      computeStillnessAttributes({
        documentHidden: false,
        windowFocused: true,
        userIdle: true,
        hasLeasedMotion: true,
        canvasMoving: true,
        gridActive: true,
      }),
      {
        "data-window-still": "false",
        "data-canvas-moving": "true",
        "data-grid-active": "true",
      },
    );
  });

  it("transitions DOM attributes cleanly and tracks initialCanvasDragging & canvasSettleMs=0 without sticking", () => {
    const dom = createFakeAttributeTarget();
    const timers = createFakeTimerHub();

    const ctrl = createWindowStillnessController({
      target: dom.target,
      idleMs: 1000,
      canvasSettleMs: 140,
      initialHidden: false,
      initialFocused: true,
      initialGridActive: false,
      initialCanvasAnimating: false,
      initialCanvasDragging: true,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    assert.equal(dom.attrs.get("data-window-still"), "false");
    assert.equal(dom.attrs.get("data-canvas-moving"), "true");
    assert.equal(dom.attrs.get("data-grid-active"), "false");

    // Ending the initial drag must clear data-canvas-moving back to "false"
    ctrl.setCanvasDragging(false);
    assert.equal(dom.attrs.get("data-canvas-moving"), "false");
    const writesAfterDragEnd = dom.getWriteCount();

    // Redundant apply writes nothing to DOM
    assert.equal(applyStillnessAttributes(dom.target, ctrl.getAttributes()), false);
    assert.equal(dom.getWriteCount(), writesAfterDragEnd);

    // Blur -> still="true" immediately; focus -> still="false" immediately
    ctrl.setWindowFocused(false);
    assert.equal(dom.attrs.get("data-window-still"), "true");
    ctrl.setWindowFocused(true);
    assert.equal(dom.attrs.get("data-window-still"), "false");

    // Inactivity timer fires -> still="true" (no leased motion)
    timers.fireAll();
    assert.equal(dom.attrs.get("data-window-still"), "true");

    // Pointer/keyboard interaction clears still immediately
    ctrl.noteUserInteraction();
    assert.equal(dom.attrs.get("data-window-still"), "false");

    // Grid active + viewport pan/zoom -> settle back to false after debounce
    ctrl.setGridActive(true);
    assert.equal(dom.attrs.get("data-grid-active"), "true");

    ctrl.noteViewportChange();
    assert.equal(dom.attrs.get("data-canvas-moving"), "true");
    timers.fireAll();
    assert.equal(dom.attrs.get("data-canvas-moving"), "false");

    // Document hidden -> still="true"; visible -> still="false"
    ctrl.setDocumentHidden(true);
    assert.equal(dom.attrs.get("data-window-still"), "true");
    ctrl.setDocumentHidden(false);
    assert.equal(dom.attrs.get("data-window-still"), "false");

    ctrl.dispose();
    assert.equal(timers.pending.size, 0, "dispose clears all timers");

    // canvasSettleMs: 0 never leaves data-canvas-moving permanently stuck true
    const zeroDom = createFakeAttributeTarget();
    const zeroCtrl = createWindowStillnessController({
      target: zeroDom.target,
      idleMs: 0,
      canvasSettleMs: 0,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });
    zeroCtrl.noteViewportChange();
    assert.equal(zeroDom.attrs.get("data-canvas-moving"), "false");
    zeroCtrl.dispose();
  });
});

describe("Featherweight T8 — Stillness CSS & GPU Compositor Diet Invariants", () => {
  it("pauses only infinite/ambient loops (never universal *), preserves Grid-projected browsers, and removes permanent GPU promotion", () => {
    const indexCss = stripCssComments(readRepoFile("src/index.css"));
    const stillnessCss = stripCssComments(readRepoFile("src/styles/stillness.css"));
    const gridPanelsCss = stripCssComments(readRepoFile("src/workdesk/panels/gridPanels.css"));
    const worktreeLabels = readRepoFile("src/canvas/WorktreeLabelLayer.tsx");
    const waypoints = readRepoFile("src/canvas/SpatialWaypointsLayer.tsx");

    assert.match(indexCss, /@import\s+["']\.\/styles\/stillness\.css["'];/);

    // B1 regression guard: NEVER pause universal `*` (would freeze one-shot opacity: 0 entrances!)
    assert.doesNotMatch(
      stillnessCss,
      /(?:^|[\s,}])\*(?:::before|::after)?\s*[,{][^}]*animation-play-state\s*:\s*paused/m,
      "stillness.css must NEVER apply animation-play-state: paused to universal * selectors",
    );

    // B1: Spotlight ring pauses its infinite pulse while letting its one-shot entrance finish
    assert.match(
      stillnessCss,
      /\.tc-bd-spotlight-ring\s*\{[^}]*animation-play-state:\s*paused,\s*running\s*!important/,
    );

    // B2 regression guard: uses real [data-scene-card] selector for non-projected canvas browsers
    // and never references nonexistent [data-surface-leased="grid"|"none"] or [data-in-viewport=...]
    assert.match(
      stillnessCss,
      /\[data-grid-active="true"\]\s+#canvas-card-layer\s+\[data-surface-tile\]\[data-scene-card\]/,
    );
    assert.doesNotMatch(stillnessCss, /data-surface-leased="(?:grid|none)"/);
    assert.doesNotMatch(stillnessCss, /data-in-viewport/);

    // Zero permanent will-change on .tc-seat in src/index.css
    const seatBlockMatch = indexCss.match(/\.tc-seat\s*\{([^}]*)\}/);
    assert.ok(seatBlockMatch, ".tc-seat rule must exist");
    assert.doesNotMatch(seatBlockMatch[1], /will-change\s*:/, ".tc-seat must not permanently set will-change");

    // .tc-seat-breathe avoids box-shadow repaints
    const seatBreatheMatch = indexCss.match(/@keyframes\s+tc-seat-breathe\s*\{([\s\S]*?)\n\}/);
    assert.ok(seatBreatheMatch, "tc-seat-breathe keyframes must exist");
    assert.doesNotMatch(seatBreatheMatch[1], /box-shadow\s*:/);

    // .tc-br-driven drops backdrop-filter GPU readback over live webviews
    const drivenMatch = indexCss.match(/\.tc-br-driven\s*\{([^}]*)\}/);
    assert.ok(drivenMatch, ".tc-br-driven rule must exist");
    assert.doesNotMatch(drivenMatch[1], /backdrop-filter\s*:/);

    // Every infinite animation in src/index.css uses stepped cadence (no 60-120 Hz smooth loops)
    const infiniteDecls = indexCss.match(/animation\s*:[^;]*\binfinite\b[^;]*;/g) ?? [];
    assert.ok(infiniteDecls.length > 0, "expected stepped infinite declarations in src/index.css");
    for (const decl of infiniteDecls) {
      assert.match(decl, /steps\(/, `infinite animation must be stepped: ${decl}`);
    }

    // Zero canvas-label backdrop-filter GPU layers
    assert.doesNotMatch(worktreeLabels, /backdropFilter|backdrop-filter/);
    assert.doesNotMatch(waypoints, /backdropFilter|backdrop-filter/);

    // Quiet Surface v1.0 compliance in stillness.css (0 hex colors, 0 backdrop-filter)
    assert.doesNotMatch(stillnessCss, /#[0-9a-fA-F]{3,8}\b/, "stillness.css must not hardcode #hex colors");
    assert.doesNotMatch(stillnessCss, /backdrop-filter\s*:/, "stillness.css must not add backdrop-filter");

    // Stillness pause gates present for all required contexts and explicit infinite selectors
    assert.match(stillnessCss, /\[data-window-still="true"\]/);
    assert.match(stillnessCss, /prefers-reduced-motion:\s*reduce/);
    assert.match(stillnessCss, /\[data-surface-leased="false"\]/);
    assert.match(stillnessCss, /\[data-grid-active="true"\]/);
    assert.match(stillnessCss, /\[data-canvas-moving="true"\]/);
    assert.match(stillnessCss, /\.tc-working-word/);
    assert.match(stillnessCss, /\.tc-br-loading::after/);
    assert.match(stillnessCss, /\[style\*="tc-spin"\]/);
    assert.match(stillnessCss, /animation-play-state:\s*paused\s*!important/);

    // Preserve Golden Opacity Rule browser projection transparency exceptions
    assert.match(gridPanelsCss, /\.tc-wd-main\[data-window\]\s*\{[^}]*background:\s*transparent/);
    assert.match(indexCss, /\.tc-pane\[data-browser\]:not\(\[data-phase\]\)\s*\{[^}]*background:\s*transparent/);
  });
});

describe("Featherweight T8 — ConnectionLayer SMIL Gating & Render Isolation", () => {
  it("never animates idle wires, isolates stillness/viewport subscriptions into ActiveWireMotionLayer, and leaves RestingWiresLayer pure", () => {
    const base = {
      hasActiveTransfer: true,
      windowStill: false,
      gridActive: false,
      overviewOpacity: 0,
      canvasMoving: false,
      reducedMotion: false,
      endpointsInViewport: true,
    };

    // Idle wires never animate
    assert.equal(shouldAnimateWireMotion({ ...base, hasActiveTransfer: false }), false);

    // Active wire animates when awake, visible, settled, and in viewport
    assert.equal(shouldAnimateWireMotion(base), true);

    // Suppressed under stillness, grid, overview, canvas movement, reduced motion, or off-viewport
    assert.equal(shouldAnimateWireMotion({ ...base, windowStill: true }), false);
    assert.equal(shouldAnimateWireMotion({ ...base, gridActive: true }), false);
    assert.equal(shouldAnimateWireMotion({ ...base, overviewOpacity: 1 }), false);
    assert.equal(shouldAnimateWireMotion({ ...base, canvasMoving: true }), false);
    assert.equal(shouldAnimateWireMotion({ ...base, reducedMotion: true }), false);
    assert.equal(shouldAnimateWireMotion({ ...base, endpointsInViewport: false }), false);

    // Viewport intersection check
    const view = { x: 0, y: 0, w: 1000, h: 800 };
    assert.equal(
      wireIntersectsViewport(
        { x: 100, y: 100, w: 200, h: 150 },
        { x: 500, y: 200, w: 200, h: 150 },
        view,
      ),
      true,
    );
    assert.equal(
      wireIntersectsViewport(
        { x: 2000, y: 2000, w: 200, h: 150 },
        { x: 2500, y: 2200, w: 200, h: 150 },
        view,
      ),
      false,
    );

    // B3 regression guards:
    const connectionSrc = readRepoFile("src/canvas/ConnectionLayer.tsx");
    assert.match(connectionSrc, /shouldAnimateWireMotion\(/);

    // RestingWiresLayer has ZERO stillness/grid subscriptions
    const restingStart = connectionSrc.indexOf("export function RestingWiresLayer()");
    const restingEnd = connectionSrc.indexOf("function curveMidpoint(");
    assert.ok(restingStart >= 0 && restingEnd > restingStart);
    const restingSlice = connectionSrc.slice(restingStart, restingEnd);
    assert.doesNotMatch(restingSlice, /subscribeStillness|useWorkdeskViewStore|viewWorldRect/);

    // ActiveWireMotionLayer owns live viewport + resize + stillness subscriptions and is only mounted when active
    const activeLayerStart = connectionSrc.indexOf("const ActiveWireMotionLayer = memo(");
    const connLayerStart = connectionSrc.indexOf("export function ConnectionLayer()");
    assert.ok(activeLayerStart >= 0 && connLayerStart > activeLayerStart);
    const activeLayerSlice = connectionSrc.slice(activeLayerStart, connLayerStart);
    const connLayerSlice = connectionSrc.slice(connLayerStart);

    assert.match(activeLayerSlice, /useCanvasStore\(\(s\) => s\.viewport\)/);
    assert.match(activeLayerSlice, /addEventListener\("resize"/);
    assert.match(activeLayerSlice, /subscribeStillness/);
    assert.doesNotMatch(connLayerSlice, /subscribeStillness/);
    assert.match(
      connLayerSlice,
      /\(activeCallMotionItems\.length > 0 \|\| activeFlightMotionItems\.length > 0\) && \(\s*<ActiveWireMotionLayer/,
    );
  });
});

describe("Featherweight T8 — PetOverlay Stillness Scheduler (Zero Idle rAF & Clamped Physics dt)", () => {
  it("schedules 0 rAF when idle/sleeping/hidden/still/grid, reschedules idle interval changes, and clamps dt <= 50ms across stalls", () => {
    const state: PetLoopStateInput = {
      enabled: true,
      documentHidden: false,
      windowStill: false,
      gridActive: false,
      isGrabbed: false,
      isThrown: false,
      hasMoveTarget: false,
      state: "sleeping",
      isMoving: false,
    };

    let rafCounter = 0;
    let rafCancelled = 0;
    const rafCallbacks = new Map<number, (ts: number) => void>();
    const timers = createFakeTimerHub();
    let idleTicks = 0;
    const observedDts: number[] = [];
    let clock = 1000;

    const scheduler = createPetAnimationScheduler({
      getState: () => state,
      now: () => clock,
      onIdleTick: () => {
        idleTicks += 1;
      },
      onRafTick: (_ts, dt) => {
        observedDts.push(dt);
      },
      requestFrame: (cb) => {
        const id = ++rafCounter;
        rafCallbacks.set(id, cb);
        return id;
      },
      cancelFrame: (id) => {
        if (rafCallbacks.delete(id)) rafCancelled += 1;
      },
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    const flushNextRaf = (ts: number) => {
      const first = [...rafCallbacks.entries()][0];
      assert.ok(first, "expected a pending rAF callback");
      rafCallbacks.delete(first[0]);
      first[1](ts);
    };

    // Sleeping on awake canvas: 0 rAF, uses 800ms stepped timer
    assert.equal(scheduler.sync(), "idle-timer");
    assert.equal(rafCounter, 0, "sleeping pet must schedule 0 rAF");
    assert.equal(scheduler.hasActiveRaf(), false);
    assert.equal(scheduler.hasActiveTimer(), true);
    assert.equal([...timers.pending.values()][0].ms, 800);
    assert.ok(computePetIdleIntervalMs("sleeping", false) >= 800);

    // Polish #4: switching state from sleeping (800ms) -> worried (250ms) reschedules idle timer immediately
    state.state = "worried";
    assert.equal(scheduler.sync(), "idle-timer");
    assert.equal(timers.pending.size, 1);
    assert.equal([...timers.pending.values()][0].ms, MIN_PET_IDLE_TIMER_MS);
    assert.equal(rafCounter, 0);

    // Idle timer ticks cleanly without ever touching rAF
    timers.fireAll();
    assert.equal(idleTicks, 1);
    assert.equal(rafCounter, 0);

    // Window still / blurred / hidden / grid / disabled -> 0 rAF AND 0 timers
    state.windowStill = true;
    assert.equal(scheduler.sync(), "stopped");
    assert.equal(scheduler.hasActiveRaf(), false);
    assert.equal(scheduler.hasActiveTimer(), false);
    assert.equal(timers.pending.size, 0);

    state.windowStill = false;
    state.documentHidden = true;
    assert.equal(resolvePetLoopMode(state), "stopped");
    state.documentHidden = false;
    state.gridActive = true;
    assert.equal(resolvePetLoopMode(state), "stopped");
    state.gridActive = false;
    state.enabled = false;
    assert.equal(resolvePetLoopMode(state), "stopped");

    // B4 regression test: active motion clamps dt <= MAX_RAF_DT_MS (50ms) across a 5000ms stall
    state.enabled = true;
    state.isThrown = true;
    assert.equal(scheduler.sync(), "raf");
    assert.equal(scheduler.hasActiveRaf(), true);

    // Frame 1 (initial): 16ms default
    clock = 1000;
    flushNextRaf(clock);
    assert.equal(observedDts[0], 16);

    // Frame 2 (normal 16ms frame): exact 16ms
    clock += 16;
    flushNextRaf(clock);
    assert.equal(observedDts[1], 16);

    // Frame 3 (5000ms stall!): clamped strictly to MAX_RAF_DT_MS (50ms)
    clock += 5000;
    flushNextRaf(clock);
    assert.equal(observedDts[2], MAX_RAF_DT_MS);
    assert.ok(observedDts[2] <= 50);

    // Blur mid-throw cancels pending rAF and resets lastRafTs; resuming 5000ms later gets clean 16ms dt
    state.windowStill = true;
    assert.equal(scheduler.sync(), "stopped");
    assert.equal(scheduler.hasActiveRaf(), false);
    assert.equal(rafCancelled, 1);

    clock += 5000;
    state.windowStill = false;
    assert.equal(scheduler.sync(), "raf");
    flushNextRaf(clock);
    assert.equal(observedDts[3], 16);

    // Settling transitions back to idle-timer and cancels rAF immediately
    state.isThrown = false;
    assert.equal(scheduler.sync(), "idle-timer");
    assert.equal(scheduler.hasActiveRaf(), false);

    scheduler.dispose();

    // Static guard: PetOverlayImpl and ParticleLayer no longer call raw requestAnimationFrame directly
    assert.doesNotMatch(readRepoFile("src/pet/PetOverlayImpl.tsx"), /\brequestAnimationFrame\s*\(/);
    assert.doesNotMatch(readRepoFile("src/pet/ParticleLayer.tsx"), /\brequestAnimationFrame\s*\(/);
  });
});

describe("Featherweight T8 — WorkdeskView Parked Tab LRU & Overview Preview Retention", () => {
  it("caps parked tabs to MAX_PARKED_TABS = 3 (LRU) and reconciles closed/active keys", () => {
    assert.equal(MAX_PARKED_TABS, 3);

    let parked: string[] = [];
    for (const key of ["file:/a", "file:/b", "file:/c", "session:1", "terminal:m1"]) {
      parked = recordParkedTab(parked, key);
    }
    assert.deepEqual(parked, ["file:/c", "session:1", "terminal:m1"]);

    // Re-parking an existing key promotes it to MRU without duplicating
    parked = recordParkedTab(parked, "file:/c");
    assert.deepEqual(parked, ["session:1", "terminal:m1", "file:/c"]);

    // Adding one more evicts the oldest ("session:1")
    parked = recordParkedTab(parked, "file:/d");
    assert.deepEqual(parked, ["terminal:m1", "file:/c", "file:/d"]);

    // Reconcile drops closed cards and currently open/panel cards
    const valid = new Set(["terminal:m1", "file:/c"]); // file:/d closed
    const active = new Set(["file:/c"]); // file:/c reopened as active tab
    assert.deepEqual(reconcileParkedTabs(parked, valid, active), ["terminal:m1"]);
  });

  it("bounds Overview preview PNGs by LRU, drops stale workdesks/closed cards, and revokes blob URLs", () => {
    const revoked: string[] = [];
    const cache = new OverviewPreviewCache({
      maxEntries: 3,
      revokeBlobUrl: (url) => revoked.push(url),
    });

    assert.ok(MAX_OVERVIEW_PREVIEWS > 0);

    // Sync 4 previews with maxEntries=3 -> oldest blob URL evicted & revoked
    const res1 = cache.sync(
      {
        b1: "blob:preview-1",
        b2: "blob:preview-2",
        b3: "data:image/png;base64,AAA",
        b4: "blob:preview-4",
      },
      new Set(["b1", "b2", "b3", "b4"]),
      "wd-1",
    );
    assert.equal(Object.keys(res1).length, 3);
    assert.equal(cache.size(), 3);
    assert.deepEqual(revoked, ["blob:preview-1"]);

    // Refreshing b2 with a new blob URL revokes the old one
    cache.sync(
      {
        b2: "blob:preview-2-v2",
        b3: "data:image/png;base64,AAA",
        b4: "blob:preview-4",
      },
      new Set(["b2", "b3", "b4"]),
      "wd-1",
    );
    assert.deepEqual(revoked, ["blob:preview-1", "blob:preview-2"]);

    // Closing b4 drops & revokes it immediately
    const res2 = cache.sync(
      {
        b2: "blob:preview-2-v2",
        b3: "data:image/png;base64,AAA",
      },
      new Set(["b2", "b3"]),
      "wd-1",
    );
    assert.deepEqual(Object.keys(res2).sort(), ["b2", "b3"]);
    assert.deepEqual(revoked, ["blob:preview-1", "blob:preview-2", "blob:preview-4"]);

    // Switching workdesk drops & revokes remaining wd-1 blob previews
    const res3 = cache.sync({}, new Set(), "wd-2");
    assert.deepEqual(res3, {});
    assert.equal(cache.size(), 0);
    assert.deepEqual(revoked, [
      "blob:preview-1",
      "blob:preview-2",
      "blob:preview-4",
      "blob:preview-2-v2",
    ]);

    // Static guards: unmount-on-hide host + stable browserIdsKey memoization
    const workdeskSrc = readRepoFile("src/workdesk/WorkdeskView.tsx");
    assert.match(workdeskSrc, /function OverviewSnapshotsHost/);
    assert.match(workdeskSrc, /browserIdsKey/);
    assert.match(workdeskSrc, /recordParkedTab\(/);
    assert.match(workdeskSrc, /reconcileParkedTabs\(/);
  });
});

describe("Featherweight T8 — Lazy Notch Island BrowserWindow & Idle Reclaim", () => {
  function createMockAggregator(options: { runningCount?: number; urgentCount?: number } = {}) {
    return {
      buildSnapshot: (input: {
        surface: "hidden" | "pill" | "drawer" | "peek";
        geometry: unknown;
        prefs: unknown;
        activeTab: string;
        miniChatTerminalId: string | null;
      }) => ({
        snapshot: {
          surface: input.surface,
          geometry: input.geometry,
          prefs: input.prefs,
          activeTab: input.activeTab,
          miniChatTerminalId: input.miniChatTerminalId,
          runningCount: options.runningCount ?? 0,
          urgentCount: options.urgentCount ?? 0,
          agents: [],
          pending: [],
          usage: [],
          workdeskName: "Empty",
          managerTerminalId: null,
          updatedAt: Date.now(),
        },
        hasNewUrgent: false,
      }),
      getMiniChat: () => null,
      refreshExternalUsage: async () => {},
      resolveChatApproval: () => ({ ok: true as const, outcome: "answered" as const }),
      answerChatQuestion: () => ({ ok: true as const, outcome: "answered" as const }),
      answerTerminalPrompt: () => true,
      answerBrowserAsk: () => true,
      answerTaskAsk: async () => ({ ok: true as const }),
      sendReply: () => true,
      jumpToTarget: () => {},
    };
  }

  function createFakeBrowserWindowFactory(options: { rejectLoad?: boolean } = {}) {
    let created = 0;
    let destroyed = 0;
    const windows: Array<{
      win: NotchBrowserWindowLike;
      emitLoad: () => void;
      sent: Array<{ channel: string; payload: unknown }>;
      events: string[];
      isClickThrough: () => boolean;
    }> = [];

    const factory = (): NotchBrowserWindowLike => {
      created += 1;
      let isDestroyed = false;
      let visible = false;
      let focused = false;
      let clickThrough = true;
      let bounds = { x: 0, y: 0, width: 680, height: 480 };
      const winListeners = new Map<string, Array<(...args: unknown[]) => void>>();
      const wcListeners = new Map<string, Array<(...args: unknown[]) => void>>();
      const sent: Array<{ channel: string; payload: unknown }> = [];
      const events: string[] = [];

      const emit = (map: Map<string, Array<(...args: unknown[]) => void>>, ev: string) => {
        for (const fn of [...(map.get(ev) ?? [])]) fn();
      };

      const win: NotchBrowserWindowLike = {
        webContents: {
          on: (event, listener) => {
            const list = wcListeners.get(event) ?? [];
            list.push(listener);
            wcListeners.set(event, list);
          },
          send: (channel, payload) => {
            sent.push({ channel, payload });
            events.push(`send:${channel}`);
          },
        },
        isDestroyed: () => isDestroyed,
        isVisible: () => visible && !isDestroyed,
        isFocused: () => focused && !isDestroyed,
        show: () => {
          visible = true;
          events.push("show");
        },
        showInactive: () => {
          visible = true;
          events.push("showInactive");
        },
        hide: () => {
          visible = false;
          focused = false;
          events.push("hide");
        },
        focus: () => {
          focused = true;
          events.push("focus");
        },
        blur: () => {
          focused = false;
          events.push("blur");
        },
        destroy: () => {
          if (isDestroyed) return;
          isDestroyed = true;
          visible = false;
          focused = false;
          destroyed += 1;
          events.push("destroy");
          emit(winListeners, "closed");
        },
        setAlwaysOnTop: () => {},
        setVisibleOnAllWorkspaces: () => {},
        setIgnoreMouseEvents: (ignore) => {
          clickThrough = ignore;
          events.push(`ignoreMouse:${ignore}`);
        },
        setBounds: (next) => {
          bounds = { ...bounds, ...next };
        },
        getBounds: () => ({ ...bounds }),
        setFocusable: () => {},
        loadURL: () =>
          options.rejectLoad ? Promise.reject(new Error("ERR_ABORTED")) : Promise.resolve(),
        loadFile: () =>
          options.rejectLoad ? Promise.reject(new Error("ERR_ABORTED")) : Promise.resolve(),
        on: (event, listener) => {
          const list = winListeners.get(event) ?? [];
          list.push(listener);
          winListeners.set(event, list);
        },
      };

      windows.push({
        win,
        emitLoad: () => emit(wcListeners, "did-finish-load"),
        sent,
        events,
        isClickThrough: () => clickThrough,
      });
      return win;
    };

    return {
      factory,
      windows,
      getCreated: () => created,
      getDestroyed: () => destroyed,
    };
  }

  function createFakeMainWindow(initial: { visible: boolean; focused: boolean }) {
    let visible = initial.visible;
    let focused = initial.focused;
    const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    return {
      win: {
        isVisible: () => visible,
        isFocused: () => focused,
        isDestroyed: () => false,
        webContents: {},
        on: (event: string, listener: (...args: unknown[]) => void) => {
          const list = listeners.get(event) ?? [];
          list.push(listener);
          listeners.set(event, list);
        },
      },
      emit(event: string) {
        if (event === "show") visible = true;
        if (event === "hide" || event === "minimize") {
          visible = false;
          focused = false;
        }
        if (event === "focus") focused = true;
        if (event === "blur") focused = false;
        for (const fn of [...(listeners.get(event) ?? [])]) fn();
      },
    };
  }

  function createNoopOsApis() {
    const display = {
      id: 1,
      bounds: { x: 0, y: 0, width: 1512, height: 982 },
      workArea: { x: 0, y: 37, width: 1512, height: 945 },
      scaleFactor: 2,
    };
    return {
      ipc: { handle: () => {} },
      screenApi: {
        getAllDisplays: () => [display] as never,
        getPrimaryDisplay: () => display as never,
        getCursorScreenPoint: () => ({ x: 500, y: 500 }),
        getDisplayNearestPoint: () => display as never,
        on: () => ({}) as never,
        removeListener: () => ({}) as never,
      },
      powerMonitorApi: {
        on: () => ({}) as never,
        removeListener: () => ({}) as never,
      },
      globalShortcutApi: {
        register: () => true,
        unregister: () => {},
      },
    };
  }

  it("B5: never eagerly spawns BrowserWindow on macOS startup when attachMainWindow runs on a hidden mainWindow before start()", async () => {
    const mockWin = createFakeBrowserWindowFactory();
    const osApis = createNoopOsApis();
    const mainWin = createFakeMainWindow({ visible: false, focused: false });

    const notch = new NotchWindow({
      aggregator: createMockAggregator() as never,
      getMainWindow: () => mainWin.win as never,
      preloadPath: "/tmp/preload.js",
      prodHtmlPath: "/tmp/notch.html",
      createBrowserWindow: mockWin.factory,
      platform: "darwin",
      blurDebounceMs: 20,
      idleDestroyMs: 50,
      skipNativeProbe: true,
      ...osApis,
    });

    // Exact electron/main.ts startup order: attachMainWindow(hiddenWin) BEFORE start()!
    notch.attachMainWindow(mainWin.win as never);
    notch.start();

    // Advance well past blurDebounceMs -> MUST STILL have 0 BrowserWindows!
    await new Promise((r) => setTimeout(r, 45));
    assert.equal(
      mockWin.getCreated(),
      0,
      "attachMainWindow(hiddenMainWin) -> start() must NOT arm blurTimer or create a BrowserWindow",
    );
    assert.equal(notch.hasWindow(), false);

    // Once user actually switches away (mainWindow blurs after being shown), Notch lazily creates
    mainWin.emit("focus");
    mainWin.emit("show");
    assert.equal(mockWin.getCreated(), 0);

    mainWin.emit("blur");
    await new Promise((r) => setTimeout(r, 45));
    assert.equal(mockWin.getCreated(), 1);
    assert.equal(notch.hasWindow(), true);
    // B6: still hidden & click-through until did-finish-load delivers initial snapshot!
    assert.equal(notch.isVisible(), false);
    assert.equal(mockWin.windows[0].isClickThrough(), true);

    mockWin.windows[0].emitLoad();
    assert.equal(notch.isVisible(), true);
    const sendIdx = mockWin.windows[0].events.indexOf("send:notch:state");
    const revealIdx = mockWin.windows[0].events.indexOf("showInactive");
    assert.ok(sendIdx >= 0 && revealIdx > sendIdx, "notch:state must be sent BEFORE showInactive()");
    assert.equal(mockWin.windows[0].events.includes("show"), false, "pill must use showInactive(), never show()");

    notch.destroy();
  });

  it("B6/B7/B8: keeps update() surface synced, reveals only after did-finish-load, avoids idle-destroy starvation, and catches mid-load rejections", async () => {
    assert.equal(IDLE_DESTROY_MS, 30_000);
    assert.equal(NotchWindow, NotchIslandController);

    const mockWin = createFakeBrowserWindowFactory();
    const osApis = createNoopOsApis();

    const notch = new NotchWindow({
      aggregator: createMockAggregator() as never,
      getMainWindow: () => null,
      preloadPath: "/tmp/preload.js",
      prodHtmlPath: "/tmp/notch.html",
      createBrowserWindow: mockWin.factory,
      platform: "darwin",
      idleDestroyMs: 50,
      skipNativeProbe: true,
      ...osApis,
    });

    // Startup on empty idle workdesk -> 0 BrowserWindows created!
    notch.start();
    assert.equal(mockWin.getCreated(), 0);
    assert.equal(notch.hasWindow(), false);
    assert.equal(notch.isVisible(), false);

    // Hidden updates and disabled preferences still create 0 BrowserWindows
    notch.update({ visible: false });
    notch.setPreferences({ ...DEFAULT_NOTCH_PREFS, enabled: false });
    notch.update({ visible: true });
    assert.equal(mockWin.getCreated(), 0);

    // Re-enable preferences -> still 0 BrowserWindows until visible
    notch.setPreferences({ ...DEFAULT_NOTCH_PREFS, enabled: true });
    assert.equal(mockWin.getCreated(), 0);

    // B6 & B7: First visible snapshot lazily creates window, stays hidden until did-finish-load
    notch.update({ visible: true, surface: "pill" });
    assert.equal(mockWin.getCreated(), 1);
    assert.equal(notch.hasWindow(), true);
    assert.equal(notch.isVisible(), false, "must stay hidden before did-finish-load");
    assert.equal(mockWin.windows[0].isClickThrough(), true);

    mockWin.windows[0].emitLoad();
    assert.equal(notch.isVisible(), true);
    const firstSnap = mockWin.windows[0].sent[0]?.payload as { surface?: string } | undefined;
    assert.equal(firstSnap?.surface, "pill", "did-finish-load must deliver update()'s pill surface");
    assert.ok(
      mockWin.windows[0].events.indexOf("send:notch:state") <
        mockWin.windows[0].events.indexOf("showInactive"),
      "initial notch:state must be sent before showInactive()",
    );

    // Hide, then re-show BEFORE idle grace expires -> cancels reclaim and reuses window
    notch.update({ visible: false });
    assert.equal(notch.isVisible(), false);
    assert.equal(notch.hasWindow(), true);
    await new Promise((r) => setTimeout(r, 15));
    notch.show();
    assert.equal(notch.isVisible(), true);
    assert.equal(mockWin.getCreated(), 1);
    assert.equal(mockWin.getDestroyed(), 0);

    // B7 & B8: update({ visible: false }) arms idle destroy; repeated hidden updates MUST NOT starve the timer!
    notch.update({ visible: false });
    assert.equal(notch.isVisible(), false);
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 18));
      notch.update({ visible: false });
    }
    // 4 * 18ms = 72ms > 50ms idleDestroyMs: window MUST be reclaimed despite repeated hidden updates!
    assert.equal(mockWin.getDestroyed(), 1, "repeated hidden updates must not starve idle-destroy timer");
    assert.equal(notch.hasWindow(), false);
    assert.equal(notch.isVisible(), false);

    // Showing again after reclaim lazily recreates a fresh BrowserWindow
    notch.update({ visible: true, surface: "peek" });
    assert.equal(mockWin.getCreated(), 2);
    assert.equal(notch.isVisible(), false);
    mockWin.windows[1].emitLoad();
    assert.equal(notch.isVisible(), true);
    const peekSnap = mockWin.windows[1].sent[0]?.payload as { surface?: string } | undefined;
    assert.equal(peekSnap?.surface, "peek");
    assert.equal(mockWin.windows[1].events.includes("showInactive"), true);
    assert.equal(mockWin.windows[1].events.includes("show"), false);

    // B8: Disabling prefs reclaims hidden window immediately
    notch.setPreferences({ ...DEFAULT_NOTCH_PREFS, enabled: false });
    assert.equal(mockWin.getDestroyed(), 2);
    assert.equal(notch.hasWindow(), false);

    notch.destroy();

    // B8: Mid-load destroy with rejecting loadFile() produces ZERO unhandledRejection!
    let unhandledCount = 0;
    const onUnhandled = () => {
      unhandledCount += 1;
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const rejectWin = createFakeBrowserWindowFactory({ rejectLoad: true });
      const notchReject = new NotchWindow({
        aggregator: createMockAggregator() as never,
        getMainWindow: () => null,
        preloadPath: "/tmp/preload.js",
        prodHtmlPath: "/tmp/notch.html",
        createBrowserWindow: rejectWin.factory,
        platform: "darwin",
        idleDestroyMs: 50,
        skipNativeProbe: true,
        ...osApis,
      });
      notchReject.start();
      notchReject.update({ visible: true, surface: "pill" });
      notchReject.destroy();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(unhandledCount, 0, "mid-load destroy must catch loadFile/loadURL rejection cleanly");
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
    }
  });
});
