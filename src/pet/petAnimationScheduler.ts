import type { PetState } from "./stateMachine";
import { getFrameInterval } from "./sprites";

/**
 * Featherweight Feynest Wave 2 — Track T8: Stillness-Aware Pet Animation Scheduler.
 *
 * Replaces the unconditional 60–120 Hz `requestAnimationFrame` loop in
 * `PetOverlayImpl.tsx` with a 3-mode scheduler:
 *   1. `"stopped"`    — 0 rAF, 0 timers (hidden, disabled, grid active, or `data-window-still="true"`).
 *   2. `"raf"`        — smooth rAF ONLY while actively grabbed, thrown, or walking (`moveTarget !== null`);
 *                       cancels rAF immediately on the frame motion settles and clamps `dt <= MAX_RAF_DT_MS`.
 *   3. `"idle-timer"` — 0 rAF, gentle stepped `setTimeout` (>= 250ms, matching sprite frame cadence)
 *                       only while the window is focused, visible, and awake on the canvas;
 *                       reschedules immediately when the target frame interval changes.
 */

export type PetLoopMode = "stopped" | "raf" | "idle-timer";

export const MIN_PET_IDLE_TIMER_MS = 250;
/** Upper bound for per-frame physics dt (ms) so stalls/background resumes never explode velocity/position. */
export const MAX_RAF_DT_MS = 50;
const INITIAL_RAF_DT_MS = 16;

export interface PetLoopStateInput {
  enabled: boolean;
  documentHidden: boolean;
  windowStill: boolean;
  gridActive: boolean;
  isGrabbed: boolean;
  isThrown: boolean;
  hasMoveTarget: boolean;
  state: PetState;
  isMoving: boolean;
}

export function resolvePetLoopMode(input: PetLoopStateInput): PetLoopMode {
  if (
    !input.enabled ||
    input.documentHidden ||
    input.windowStill ||
    input.gridActive
  ) {
    return "stopped";
  }
  if (input.isGrabbed || input.isThrown || input.hasMoveTarget) {
    return "raf";
  }
  return "idle-timer";
}

export function computePetIdleIntervalMs(state: PetState, isMoving: boolean): number {
  const base = getFrameInterval(isMoving ? "walking" : state);
  return Math.max(MIN_PET_IDLE_TIMER_MS, base);
}

export interface PetSchedulerEnv {
  getState: () => PetLoopStateInput;
  onRafTick: (timestamp: number, dtMs: number) => void;
  onIdleTick: (timestamp: number) => void;
  now?: () => number;
  requestFrame?: (cb: (ts: number) => void) => number;
  cancelFrame?: (id: number) => void;
  setTimer?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

export interface PetAnimationScheduler {
  sync(): PetLoopMode;
  getMode(): PetLoopMode;
  hasActiveRaf(): boolean;
  hasActiveTimer(): boolean;
  dispose(): void;
}

export function createPetAnimationScheduler(
  env: PetSchedulerEnv,
): PetAnimationScheduler {
  const now = env.now ?? (() => performance.now());
  const requestFrame =
    env.requestFrame ?? ((cb) => globalThis.requestAnimationFrame(cb));
  const cancelFrame =
    env.cancelFrame ?? ((id) => globalThis.cancelAnimationFrame(id));
  const setTimer = env.setTimer ?? globalThis.setTimeout.bind(globalThis);
  const clearTimer = env.clearTimer ?? globalThis.clearTimeout.bind(globalThis);

  let disposed = false;
  let mode: PetLoopMode = "stopped";
  let rafId: number | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let scheduledIdleDelayMs: number | null = null;
  let lastRafTs: number | null = null;

  const stopRaf = () => {
    if (rafId !== null) {
      cancelFrame(rafId);
      rafId = null;
    }
    lastRafTs = null;
  };

  const stopTimer = () => {
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
    scheduledIdleDelayMs = null;
  };

  const scheduleRaf = () => {
    if (disposed || rafId !== null) return;
    rafId = requestFrame((ts) => {
      rafId = null;
      if (disposed) return;
      const dt =
        lastRafTs === null
          ? INITIAL_RAF_DT_MS
          : Math.min(MAX_RAF_DT_MS, Math.max(0, ts - lastRafTs));
      lastRafTs = ts;
      env.onRafTick(ts, dt);
      if (disposed) return;
      // Re-evaluate immediately after tick so settling cancels rAF on the spot.
      sync();
    });
  };

  const scheduleIdleTimer = (state: PetLoopStateInput) => {
    if (disposed) return;
    const delay = computePetIdleIntervalMs(state.state, state.isMoving);
    if (timerId !== null) {
      if (scheduledIdleDelayMs === delay) return;
      stopTimer();
    }
    scheduledIdleDelayMs = delay;
    timerId = setTimer(() => {
      timerId = null;
      scheduledIdleDelayMs = null;
      if (disposed) return;
      env.onIdleTick(now());
      if (disposed) return;
      sync();
    }, delay);
  };

  const sync = (): PetLoopMode => {
    if (disposed) {
      stopRaf();
      stopTimer();
      mode = "stopped";
      return mode;
    }
    const state = env.getState();
    const next = resolvePetLoopMode(state);
    mode = next;
    if (next === "stopped") {
      stopRaf();
      stopTimer();
    } else if (next === "raf") {
      stopTimer();
      scheduleRaf();
    } else {
      stopRaf();
      scheduleIdleTimer(state);
    }
    return mode;
  };

  return {
    sync,
    getMode: () => mode,
    hasActiveRaf: () => rafId !== null,
    hasActiveTimer: () => timerId !== null,
    dispose() {
      disposed = true;
      mode = "stopped";
      stopRaf();
      stopTimer();
    },
  };
}
