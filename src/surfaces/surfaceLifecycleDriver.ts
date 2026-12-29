import {
  isSurfaceProtectedFromDiscard,
  type SurfaceLifecycleState,
  type SurfaceMemorySample,
} from "../../shared/surface-lease";
import {
  fetchHostMemorySample,
  getSurfacePaperBridge,
  isProtocolPaperUrl,
  type FeynestSurfaceBridge,
} from "./paperBridge";
import {
  getLivingPaperBroker,
  getSurfaceRuntimeHandle,
  LIVING_PAPER_SWEEP_INTERVAL_MS,
  useSurfaceLeaseStore,
} from "./surfaceLeaseStore";

/**
 * Renderer-side Living Paper freeze-first lifecycle & idle auto-demotion driver
 * (Featherweight Feynest Wave 2 — Track T6b).
 *
 * Bridges `useSurfaceLeaseStore` with mounted `<webview>` runtime handles and
 * main-process `window.feynest.surfaces`:
 * 1. Captures guarded `feynest-paper://` snapshots BEFORE freezing or demoting
 *    background tiles, aborting cleanly on `secretLocks`/auth redaction, active
 *    live guards, or mid-capture user interaction races.
 * 2. Syncs main-process CDP freeze/unfreeze (`setLifecycleState("frozen"|"active")`)
 *    on every `live <-> frozen` transition, reverting cleanly if main blocks freeze.
 * 3. Runs a lightweight 15s idle governor ONLY while `livingPaper` is enabled,
 *    and subscribes to `onPaperUpdated` push events from `OffscreenBrowserPool`.
 */

export interface SurfaceTransitionResult {
  ok: boolean;
  reason?:
    | "disabled"
    | "missing"
    | "wrong_state"
    | "protected"
    | "raced"
    | "redacted"
    | "guarded"
    | "main_blocked";
  paperUrl?: string | null;
}

export interface SurfaceDriverOptions {
  bridge?: FeynestSurfaceBridge | null;
  now?: () => number;
  memory?: SurfaceMemorySample;
}

let governorEpoch = 0;
let nextTransitionToken = 0;
const inFlightTransitions = new Map<string, number>();

function resolveBridge(override?: FeynestSurfaceBridge | null): FeynestSurfaceBridge | null {
  return override !== undefined ? override : getSurfacePaperBridge();
}

function safeGetWebContentsId(surfaceId: string): number | null {
  const handle = getSurfaceRuntimeHandle(surfaceId);
  if (!handle) return null;
  try {
    const id = handle.getWebContentsId();
    return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

function isProtectedOrInteractive(surfaceId: string): boolean {
  const state = useSurfaceLeaseStore.getState();
  if (state.pinnedIds[surfaceId] || state.projectedIds[surfaceId]) return true;
  const rec = state.surfaces[surfaceId];
  if (!rec) return true;
  if (isSurfaceProtectedFromDiscard(rec)) return true;
  if (rec.reasons.includes("focus") || rec.reasons.includes("hover")) return true;
  return false;
}

/**
 * Captures a guarded `feynest-paper://` snapshot for `surfaceId` if a mounted
 * `<webview>` runtime handle and main bridge are available.
 */
async function captureGuardedPaper(
  surfaceId: string,
  bridge: FeynestSurfaceBridge | null,
  epoch: number,
): Promise<
  | { status: "captured"; url: string; capturedAt: number }
  | { status: "skipped" }
  | { status: "redacted"; reason: string }
  | { status: "guarded"; reason: string }
> {
  if (!bridge?.capturePaper) return { status: "skipped" };
  const handle = getSurfaceRuntimeHandle(surfaceId);
  const wcId = safeGetWebContentsId(surfaceId);
  if (!handle || wcId === null) return { status: "skipped" };

  const cssSize = handle.getCssSize?.() ?? null;
  try {
    const res = await bridge.capturePaper({
      workdeskId: handle.workdeskId,
      tileId: surfaceId,
      webContentsId: wcId,
      ...(cssSize ? { targetCssWidth: cssSize.width, targetCssHeight: cssSize.height } : {}),
      devicePixelRatio: typeof window !== "undefined" ? window.devicePixelRatio : 1.5,
      theme: handle.getTheme?.(),
    });
    if (!useSurfaceLeaseStore.getState().livingPaperEnabled || epoch !== governorEpoch) {
      return { status: "skipped" };
    }
    if (!res) return { status: "skipped" };
    if (res.blocked) {
      const reason = res.reasons?.[0] ?? "guarded";
      if (res.placeholder === "redacted") {
        useSurfaceLeaseStore.getState().setRedacted(surfaceId, reason);
        return { status: "redacted", reason };
      }
      return { status: "guarded", reason };
    }
    if (res.ok && res.url && isProtocolPaperUrl(res.url)) {
      const capturedAt = res.capturedAt ?? Date.now();
      const scroll = handle.getScrollOffset?.();
      useSurfaceLeaseStore.getState().updateSnapshot(surfaceId, {
        snapshotPath: res.url,
        capturedAt,
        ...(typeof res.width === "number" ? { width: res.width } : {}),
        ...(typeof res.height === "number" ? { height: res.height } : {}),
        ...(scroll ? { scrollX: scroll.x, scrollY: scroll.y } : {}),
      });
      return { status: "captured", url: res.url, capturedAt };
    }
    return { status: "skipped" };
  } catch {
    return { status: "skipped" };
  }
}

/**
 * Transitions an idle `live` surface to `frozen`:
 * 1. Captures a guarded `feynest-paper://` snapshot while visible.
 * 2. Re-verifies no focus/hover/guard raced during capture.
 * 3. Moves broker state `live -> frozen` and invokes main CDP freeze.
 * 4. Reverts to `live` cleanly if main rejects freeze (e.g. DevTools/audio).
 */
export async function captureAndFreezeSurface(
  surfaceId: string,
  opts: SurfaceDriverOptions = {},
): Promise<SurfaceTransitionResult> {
  const store = useSurfaceLeaseStore.getState();
  if (!store.livingPaperEnabled) return { ok: false, reason: "disabled" };
  if (inFlightTransitions.has(surfaceId)) return { ok: false, reason: "raced" };

  const initial = store.surfaces[surfaceId];
  if (!initial) return { ok: false, reason: "missing" };
  if (initial.state !== "live") return { ok: false, reason: "wrong_state" };
  if (isProtectedOrInteractive(surfaceId)) return { ok: false, reason: "protected" };

  const initialState = initial.state;
  const initialInteractedAt = initial.lastInteractedAt;
  const bridge = resolveBridge(opts.bridge);
  const now = opts.now ?? Date.now;
  const epoch = governorEpoch;
  const token = ++nextTransitionToken;

  inFlightTransitions.set(surfaceId, token);
  try {
    const cap = await captureGuardedPaper(surfaceId, bridge, epoch);
    if (!useSurfaceLeaseStore.getState().livingPaperEnabled || epoch !== governorEpoch) {
      return { ok: false, reason: "disabled" };
    }
    if (cap.status === "redacted") return { ok: false, reason: "redacted" };
    if (cap.status === "guarded") return { ok: false, reason: "guarded" };

    // Post-capture race check: abort if state changed, user interacted, or guard flipped while capturing.
    const after = useSurfaceLeaseStore.getState().surfaces[surfaceId];
    if (
      !after ||
      after.state !== initialState ||
      after.lastInteractedAt !== initialInteractedAt ||
      isProtectedOrInteractive(surfaceId)
    ) {
      return { ok: false, reason: "raced" };
    }

    const froze = useSurfaceLeaseStore.getState().freezeSurface(surfaceId, now());
    if (!froze) return { ok: false, reason: "protected" };

    const wcId = safeGetWebContentsId(surfaceId);
    if (wcId !== null && bridge?.setLifecycleState) {
      try {
        const res = await bridge.setLifecycleState({
          tileId: surfaceId,
          webContentsId: wcId,
          state: "frozen",
        });
        const latest = useSurfaceLeaseStore.getState();
        if (!latest.livingPaperEnabled || epoch !== governorEpoch) {
          getSurfaceRuntimeHandle(surfaceId)?.revealSync?.();
          notifyMainSurfaceActive(surfaceId, bridge);
          return { ok: false, reason: "disabled" };
        }
        if (res && !res.ok && res.mode === "blocked") {
          // Only revert if the surface is STILL frozen (never resurrect a tile already demoted to paper!).
          if (latest.surfaces[surfaceId]?.state === "frozen") {
            getSurfaceRuntimeHandle(surfaceId)?.revealSync?.();
            latest.revertBlockedFreeze(surfaceId, now());
          }
          return { ok: false, reason: "main_blocked" };
        }
        if (latest.surfaces[surfaceId]?.state !== "frozen") {
          getSurfaceRuntimeHandle(surfaceId)?.revealSync?.();
          notifyMainSurfaceActive(surfaceId, bridge);
          return { ok: false, reason: "raced" };
        }
      } catch {
        const latest = useSurfaceLeaseStore.getState();
        if (!latest.livingPaperEnabled || epoch !== governorEpoch || latest.surfaces[surfaceId]?.state !== "frozen") {
          getSurfaceRuntimeHandle(surfaceId)?.revealSync?.();
          notifyMainSurfaceActive(surfaceId, bridge);
          return {
            ok: false,
            reason: !latest.livingPaperEnabled || epoch !== governorEpoch ? "disabled" : "raced",
          };
        }
        // Keep frozen state using CSS visibility:hidden + content-visibility:hidden fallback.
      }
    }

    return {
      ok: true,
      paperUrl: useSurfaceLeaseStore.getState().surfaces[surfaceId]?.snapshot.snapshotPath ?? null,
    };
  } finally {
    if (inFlightTransitions.get(surfaceId) === token) {
      inFlightTransitions.delete(surfaceId);
    }
  }
}

/**
 * Demotes an unprotected `live` or `frozen` surface to `paper` (unmounting
 * `<webview>`), capturing a guarded `feynest-paper://` snapshot first if needed.
 */
export async function captureAndDemoteToPaper(
  surfaceId: string,
  opts: SurfaceDriverOptions = {},
): Promise<SurfaceTransitionResult> {
  const store = useSurfaceLeaseStore.getState();
  if (!store.livingPaperEnabled) return { ok: false, reason: "disabled" };
  if (inFlightTransitions.has(surfaceId)) return { ok: false, reason: "raced" };

  const initial = store.surfaces[surfaceId];
  if (!initial) return { ok: false, reason: "missing" };
  if (initial.state === "paper") return { ok: false, reason: "wrong_state" };
  if (isProtectedOrInteractive(surfaceId)) return { ok: false, reason: "protected" };

  const initialState = initial.state;
  const initialInteractedAt = initial.lastInteractedAt;
  const bridge = resolveBridge(opts.bridge);
  const epoch = governorEpoch;
  const token = ++nextTransitionToken;
  inFlightTransitions.set(surfaceId, token);
  try {
    const needsCapture =
      initial.state === "live" || !isProtocolPaperUrl(initial.snapshot.snapshotPath);
    if (needsCapture) {
      const cap = await captureGuardedPaper(surfaceId, bridge, epoch);
      if (!useSurfaceLeaseStore.getState().livingPaperEnabled || epoch !== governorEpoch) {
        return { ok: false, reason: "disabled" };
      }
      if (cap.status === "redacted") return { ok: false, reason: "redacted" };
      if (cap.status === "guarded") return { ok: false, reason: "guarded" };
    }

    if (!useSurfaceLeaseStore.getState().livingPaperEnabled || epoch !== governorEpoch) {
      return { ok: false, reason: "disabled" };
    }

    const after = useSurfaceLeaseStore.getState().surfaces[surfaceId];
    if (
      !after ||
      after.state !== initialState ||
      after.lastInteractedAt !== initialInteractedAt ||
      isProtectedOrInteractive(surfaceId)
    ) {
      return { ok: false, reason: "raced" };
    }

    const scroll = getSurfaceRuntimeHandle(surfaceId)?.getScrollOffset?.();
    const demoted = useSurfaceLeaseStore
      .getState()
      .demoteToPaper(surfaceId, scroll ? { scrollX: scroll.x, scrollY: scroll.y } : undefined);
    if (!demoted) return { ok: false, reason: "protected" };

    return {
      ok: true,
      paperUrl: useSurfaceLeaseStore.getState().surfaces[surfaceId]?.snapshot.snapshotPath ?? null,
    };
  } finally {
    if (inFlightTransitions.get(surfaceId) === token) {
      inFlightTransitions.delete(surfaceId);
    }
  }
}

/** Non-blocking main-process CDP unfreeze when a `frozen` surface returns to `live`. */
export function notifyMainSurfaceActive(
  surfaceId: string,
  bridgeOverride?: FeynestSurfaceBridge | null,
): void {
  const bridge = resolveBridge(bridgeOverride);
  if (!bridge?.setLifecycleState) return;
  const wcId = safeGetWebContentsId(surfaceId);
  if (wcId === null) return;
  void bridge
    .setLifecycleState({
      tileId: surfaceId,
      webContentsId: wcId,
      state: "active",
    })
    .catch(() => {
      // Non-fatal: CSS reveal already happened synchronously.
    });
}

/**
 * Runs one complete idle capture + freeze-first + paper demotion sweep using
 * `LivingPaperLeaseBroker.planIdleTransitions(...)` and guarded main captures.
 */
export async function runLivingPaperIdleSweep(
  opts: SurfaceDriverOptions = {},
): Promise<{ frozen: string[]; paper: string[] }> {
  const store = useSurfaceLeaseStore.getState();
  if (!store.livingPaperEnabled) return { frozen: [], paper: [] };

  const now = opts.now ?? Date.now;
  const memory = opts.memory ?? (await fetchHostMemorySample());
  const broker = getLivingPaperBroker();
  const planned = broker.planIdleTransitions(now(), memory);

  const frozen: string[] = [];
  const paper: string[] = [];

  for (const id of planned.freeze) {
    const res = await captureAndFreezeSurface(id, { ...opts, now, memory });
    if (res.ok) frozen.push(id);
  }
  for (const id of planned.paper) {
    const res = await captureAndDemoteToPaper(id, { ...opts, now, memory });
    if (res.ok) paper.push(id);
  }

  return { frozen, paper };
}

// ── Background Governor (Auto-started only in renderer while livingPaper=true) ─

let governorStarted = false;
let sweepInFlight = false;
let sweepTimer: ReturnType<typeof setInterval> | null = null;
let unsubStore: (() => void) | null = null;
let unsubPaperPush: (() => void) | null = null;
let prevStates = new Map<string, SurfaceLifecycleState>();

export function isLivingPaperGovernorRunning(): boolean {
  return governorStarted;
}

function syncMainTransition(
  surfaceId: string,
  prevState: SurfaceLifecycleState | undefined,
  nextState: SurfaceLifecycleState,
): void {
  if (prevState === nextState) return;
  const bridge = getSurfacePaperBridge();
  if (!bridge) return;

  if (prevState === "frozen" && (nextState === "live" || nextState === "pinned")) {
    notifyMainSurfaceActive(surfaceId, bridge);
    return;
  }

  // Synchronous pool-pressure freeze (`enforcePoolCap`): ensure paper snapshot
  // & main CDP freeze are applied cleanly in the background.
  if (
    prevState === "live" &&
    nextState === "frozen" &&
    !inFlightTransitions.has(surfaceId)
  ) {
    const wcId = safeGetWebContentsId(surfaceId);
    if (wcId === null) return;
    const rec = useSurfaceLeaseStore.getState().surfaces[surfaceId];
    const needsPaper = !rec || !isProtocolPaperUrl(rec.snapshot.snapshotPath);
    const epoch = governorEpoch;
    const token = ++nextTransitionToken;
    inFlightTransitions.set(surfaceId, token);
    void (async () => {
      try {
        if (needsPaper) {
          const cap = await captureGuardedPaper(surfaceId, bridge, epoch);
          const mid = useSurfaceLeaseStore.getState();
          if (!mid.livingPaperEnabled || epoch !== governorEpoch) return;
          if (cap.status === "redacted" || cap.status === "guarded") {
            // Guard active in main: restore live ONLY if still frozen (never resurrect paper!).
            if (mid.surfaces[surfaceId]?.state === "frozen") {
              getSurfaceRuntimeHandle(surfaceId)?.revealSync?.();
              mid.revertBlockedFreeze(surfaceId);
            }
            return;
          }
        }
        const beforeFreeze = useSurfaceLeaseStore.getState();
        if (
          !beforeFreeze.livingPaperEnabled ||
          epoch !== governorEpoch ||
          beforeFreeze.surfaces[surfaceId]?.state !== "frozen"
        ) {
          return;
        }
        const res = await bridge.setLifecycleState?.({
          tileId: surfaceId,
          webContentsId: wcId,
          state: "frozen",
        });
        const afterFreeze = useSurfaceLeaseStore.getState();
        if (
          !afterFreeze.livingPaperEnabled ||
          epoch !== governorEpoch ||
          afterFreeze.surfaces[surfaceId]?.state !== "frozen"
        ) {
          getSurfaceRuntimeHandle(surfaceId)?.revealSync?.();
          notifyMainSurfaceActive(surfaceId, bridge);
          return;
        }
        if (res && !res.ok && res.mode === "blocked") {
          getSurfaceRuntimeHandle(surfaceId)?.revealSync?.();
          afterFreeze.revertBlockedFreeze(surfaceId);
        }
      } finally {
        if (inFlightTransitions.get(surfaceId) === token) {
          inFlightTransitions.delete(surfaceId);
        }
      }
    })().catch(() => {
      // Best-effort background sync.
    });
  }
}

function attachPaperPushListener(): void {
  if (unsubPaperPush) return;
  const bridge = getSurfacePaperBridge();
  if (!bridge?.onPaperUpdated) return;
  unsubPaperPush = bridge.onPaperUpdated((payload) => {
    if (!payload || !payload.tileId || !isProtocolPaperUrl(payload.url)) return;
    const store = useSurfaceLeaseStore.getState();
    if (!store.livingPaperEnabled) return;
    if (!store.surfaces[payload.tileId]) return;
    store.updateSnapshot(payload.tileId, {
      snapshotPath: payload.url,
      capturedAt: payload.capturedAt,
      ...(typeof payload.width === "number" ? { width: payload.width } : {}),
      ...(typeof payload.height === "number" ? { height: payload.height } : {}),
      stale: false,
    });
  });
}

function startTimersIfEnabled(): void {
  if (!useSurfaceLeaseStore.getState().livingPaperEnabled) {
    stopLivingPaperGovernor();
    return;
  }

  attachPaperPushListener();
  if (sweepTimer === null) {
    sweepTimer = setInterval(() => {
      if (sweepInFlight) return;
      sweepInFlight = true;
      void runLivingPaperIdleSweep().finally(() => {
        sweepInFlight = false;
      });
    }, LIVING_PAPER_SWEEP_INTERVAL_MS);
    if (typeof (sweepTimer as unknown as { unref?: () => void }).unref === "function") {
      (sweepTimer as unknown as { unref: () => void }).unref();
    }
  }
}

/**
 * Ensures the singleton Living Paper background governor is attached in a
 * browser renderer. Bails immediately with zero subscriptions or timers when
 * `livingPaperEnabled` is `false` (rollback purity), and tears down cleanly
 * whenever `livingPaperEnabled` flips back to `false`.
 */
export function ensureLivingPaperGovernor(): void {
  if (!useSurfaceLeaseStore.getState().livingPaperEnabled) return;
  if (governorStarted || typeof window === "undefined") return;
  governorStarted = true;

  prevStates = new Map(
    Object.values(useSurfaceLeaseStore.getState().surfaces).map((r) => [r.surfaceId, r.state]),
  );

  unsubStore = useSurfaceLeaseStore.subscribe((state, prev) => {
    if (!state.livingPaperEnabled) {
      governorEpoch += 1;
      // On rollback (`true -> false`), unhide & unfreeze any surface previously
      // frozen under Living Paper before tearing down the governor.
      for (const [surfaceId, prevState] of prevStates) {
        if (prevState === "frozen") {
          getSurfaceRuntimeHandle(surfaceId)?.revealSync?.();
          notifyMainSurfaceActive(surfaceId);
        }
      }
      stopLivingPaperGovernor();
      return;
    }
    if (state.livingPaperEnabled !== prev.livingPaperEnabled) {
      startTimersIfEnabled();
    }
    if (state.surfaces !== prev.surfaces) {
      const nextMap = new Map<string, SurfaceLifecycleState>();
      for (const rec of Object.values(state.surfaces)) {
        nextMap.set(rec.surfaceId, rec.state);
        syncMainTransition(rec.surfaceId, prevStates.get(rec.surfaceId), rec.state);
      }
      prevStates = nextMap;
    }
  });

  startTimersIfEnabled();
}

/** Stops the background idle governor and cleans up all timers/subscriptions. */
export function stopLivingPaperGovernor(): void {
  governorEpoch += 1;
  governorStarted = false;
  sweepInFlight = false;
  if (sweepTimer !== null) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }
  if (unsubStore) {
    unsubStore();
    unsubStore = null;
  }
  if (unsubPaperPush) {
    unsubPaperPush();
    unsubPaperPush = null;
  }
  prevStates.clear();
  inFlightTransitions.clear();
}
