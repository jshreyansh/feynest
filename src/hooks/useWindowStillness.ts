import { useEffect } from "react";
import { canSurfaceAnimate } from "../../shared/surface-lease";
import { isCanvasDragActive, subscribeCanvasDrag } from "../canvas/canvasDrag";
import { useCanvasStore } from "../stores/canvasStore";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { useSurfaceLeaseStore } from "../surfaces/surfaceLeaseStore";

/**
 * Featherweight Feynest Wave 2 — Track T8: Window & Surface Stillness Controller.
 *
 * Writes `data-window-still`, `data-canvas-moving`, and `data-grid-active`
 * directly onto `document.documentElement` with ZERO React tree re-renders so
 * `src/styles/stillness.css` and canvas/pet animation loops can pause GPU
 * compositing whenever the window is hidden, blurred, inactive with no leased
 * motion, in Grid mode, or mid pan/zoom/drag.
 */

export const DEFAULT_IDLE_STILL_MS = 15_000;
export const DEFAULT_CANVAS_MOVE_SETTLE_MS = 140;
const ACTIVITY_THROTTLE_MS = 250;

export interface StillnessStateInput {
  documentHidden: boolean;
  windowFocused: boolean;
  userIdle: boolean;
  hasLeasedMotion?: boolean;
  canvasMoving: boolean;
  gridActive: boolean;
}

export interface StillnessAttributes {
  "data-window-still": "true" | "false";
  "data-canvas-moving": "true" | "false";
  "data-grid-active": "true" | "false";
}

export interface AttributeTargetLike {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}

const DEFAULT_ATTRIBUTES: StillnessAttributes = {
  "data-window-still": "false",
  "data-canvas-moving": "false",
  "data-grid-active": "false",
};

let currentStillness: StillnessAttributes = { ...DEFAULT_ATTRIBUTES };
const stillnessListeners = new Set<(attrs: StillnessAttributes) => void>();

function notifyStillness(next: StillnessAttributes): void {
  if (
    currentStillness["data-window-still"] === next["data-window-still"] &&
    currentStillness["data-canvas-moving"] === next["data-canvas-moving"] &&
    currentStillness["data-grid-active"] === next["data-grid-active"]
  ) {
    return;
  }
  currentStillness = next;
  for (const listener of [...stillnessListeners]) {
    listener(next);
  }
}

/**
 * Pure stillness attribute computation.
 *
 * `data-window-still="true"` when:
 * - `documentHidden` is true, OR
 * - `windowFocused` is false (window blurred / behind another app), OR
 * - `userIdle` is true AND no surface holds an active animation lease (`!hasLeasedMotion`).
 */
export function computeStillnessAttributes(
  input: StillnessStateInput,
): StillnessAttributes {
  const windowStill =
    input.documentHidden ||
    !input.windowFocused ||
    (input.userIdle && !input.hasLeasedMotion);

  return {
    "data-window-still": windowStill ? "true" : "false",
    "data-canvas-moving": input.canvasMoving ? "true" : "false",
    "data-grid-active": input.gridActive ? "true" : "false",
  };
}

/**
 * Applies stillness attributes directly to `document.documentElement` (or a mock
 * target in tests), skipping redundant DOM writes when values are unchanged.
 */
export function applyStillnessAttributes(
  target: AttributeTargetLike | null | undefined,
  attrs: StillnessAttributes,
): boolean {
  let changed = false;
  if (target) {
    for (const key of [
      "data-window-still",
      "data-canvas-moving",
      "data-grid-active",
    ] as const) {
      if (target.getAttribute(key) !== attrs[key]) {
        target.setAttribute(key, attrs[key]);
        changed = true;
      }
    }
  }
  notifyStillness(attrs);
  return changed;
}

/** Reads the latest stillness snapshot without subscribing a React tree. */
export function getCurrentStillness(): StillnessAttributes {
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    const domStill = root?.getAttribute("data-window-still");
    const domMoving = root?.getAttribute("data-canvas-moving");
    const domGrid = root?.getAttribute("data-grid-active");
    return {
      "data-window-still":
        document.hidden || domStill === "true"
          ? "true"
          : domStill === "false"
            ? "false"
            : currentStillness["data-window-still"],
      "data-canvas-moving":
        domMoving === "true"
          ? "true"
          : domMoving === "false"
            ? "false"
            : currentStillness["data-canvas-moving"],
      "data-grid-active":
        domGrid === "true"
          ? "true"
          : domGrid === "false"
            ? "false"
            : currentStillness["data-grid-active"],
    };
  }
  return currentStillness;
}

/** Convenience predicate for non-CSS animation loops (rAF / SMIL / timers). */
export function isWindowStill(): boolean {
  return getCurrentStillness()["data-window-still"] === "true";
}

/** Subscribes to DOM stillness transitions (fires ONLY when an attribute flips). */
export function subscribeStillness(
  listener: (attrs: StillnessAttributes) => void,
): () => void {
  stillnessListeners.add(listener);
  return () => {
    stillnessListeners.delete(listener);
  };
}

export interface StillnessControllerOptions {
  target: AttributeTargetLike | null;
  idleMs?: number;
  canvasSettleMs?: number;
  initialHidden?: boolean;
  initialFocused?: boolean;
  initialGridActive?: boolean;
  initialCanvasAnimating?: boolean;
  initialCanvasDragging?: boolean;
  /** @deprecated Prefer `initialCanvasAnimating` / `initialCanvasDragging`. */
  initialCanvasMoving?: boolean;
  initialHasLeasedMotion?: boolean;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
}

export interface WindowStillnessController {
  getAttributes(): StillnessAttributes;
  setDocumentHidden(hidden: boolean): StillnessAttributes;
  setWindowFocused(focused: boolean): StillnessAttributes;
  noteUserInteraction(): StillnessAttributes;
  setHasLeasedMotion(hasLeasedMotion: boolean): StillnessAttributes;
  setGridActive(gridActive: boolean): StillnessAttributes;
  setCanvasAnimating(animating: boolean): StillnessAttributes;
  setCanvasDragging(dragging: boolean): StillnessAttributes;
  noteViewportChange(): StillnessAttributes;
  dispose(): void;
}

/**
 * Pure, timer-injectable state machine behind `useWindowStillness()`.
 * Keeps all state transitions deterministic and fast with zero React renders.
 */
export function createWindowStillnessController(
  options: StillnessControllerOptions,
): WindowStillnessController {
  const idleMs = Math.max(0, options.idleMs ?? DEFAULT_IDLE_STILL_MS);
  const canvasSettleMs = Math.max(
    0,
    options.canvasSettleMs ?? DEFAULT_CANVAS_MOVE_SETTLE_MS,
  );
  const setTimer = options.setTimer ?? globalThis.setTimeout.bind(globalThis);
  const clearTimer =
    options.clearTimer ?? globalThis.clearTimeout.bind(globalThis);

  let documentHidden = options.initialHidden ?? false;
  let windowFocused = options.initialFocused ?? true;
  let userIdle = false;
  let hasLeasedMotion = options.initialHasLeasedMotion ?? false;
  let gridActive = options.initialGridActive ?? false;
  let canvasAnimating =
    options.initialCanvasAnimating ?? options.initialCanvasMoving ?? false;
  let canvasDragging = options.initialCanvasDragging ?? false;
  let viewportSettling = false;
  let disposed = false;

  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let canvasSettleTimer: ReturnType<typeof setTimeout> | null = null;

  const clearIdleTimer = () => {
    if (idleTimer !== null) {
      clearTimer(idleTimer);
      idleTimer = null;
    }
  };

  const clearCanvasSettleTimer = () => {
    if (canvasSettleTimer !== null) {
      clearTimer(canvasSettleTimer);
      canvasSettleTimer = null;
    }
  };

  const sync = (): StillnessAttributes => {
    const attrs = computeStillnessAttributes({
      documentHidden,
      windowFocused,
      userIdle,
      hasLeasedMotion,
      canvasMoving: canvasAnimating || canvasDragging || viewportSettling,
      gridActive,
    });
    if (!disposed) {
      applyStillnessAttributes(options.target, attrs);
    }
    return attrs;
  };

  const armIdleTimer = () => {
    clearIdleTimer();
    if (disposed || idleMs <= 0 || documentHidden || !windowFocused) return;
    idleTimer = setTimer(() => {
      idleTimer = null;
      if (disposed) return;
      userIdle = true;
      sync();
    }, idleMs);
  };

  // Initial sync & idle timer setup
  armIdleTimer();
  sync();

  return {
    getAttributes: () =>
      computeStillnessAttributes({
        documentHidden,
        windowFocused,
        userIdle,
        hasLeasedMotion,
        canvasMoving: canvasAnimating || canvasDragging || viewportSettling,
        gridActive,
      }),

    setDocumentHidden(hidden: boolean) {
      documentHidden = hidden;
      if (hidden) {
        clearIdleTimer();
      } else {
        userIdle = false;
        armIdleTimer();
      }
      return sync();
    },

    setWindowFocused(focused: boolean) {
      windowFocused = focused;
      if (focused) {
        userIdle = false;
        armIdleTimer();
      } else {
        clearIdleTimer();
      }
      return sync();
    },

    noteUserInteraction() {
      userIdle = false;
      armIdleTimer();
      return sync();
    },

    setHasLeasedMotion(leased: boolean) {
      hasLeasedMotion = leased;
      return sync();
    },

    setGridActive(active: boolean) {
      gridActive = active;
      return sync();
    },

    setCanvasAnimating(animating: boolean) {
      canvasAnimating = animating;
      return sync();
    },

    setCanvasDragging(dragging: boolean) {
      canvasDragging = dragging;
      return sync();
    },

    noteViewportChange() {
      clearCanvasSettleTimer();
      if (disposed || canvasSettleMs <= 0) {
        viewportSettling = false;
        return sync();
      }
      viewportSettling = true;
      canvasSettleTimer = setTimer(() => {
        canvasSettleTimer = null;
        if (disposed) return;
        viewportSettling = false;
        sync();
      }, canvasSettleMs);
      return sync();
    },

    dispose() {
      disposed = true;
      clearIdleTimer();
      clearCanvasSettleTimer();
    },
  };
}

function hasAnyLeasedSurfaceMotion(): boolean {
  const { surfaces } = useSurfaceLeaseStore.getState();
  for (const record of Object.values(surfaces)) {
    if (canSurfaceAnimate(record)) return true;
  }
  return false;
}

/**
 * Mount once at app root (`src/App.tsx`). Drives `data-window-still`,
 * `data-canvas-moving`, and `data-grid-active` directly on
 * `document.documentElement` with zero React re-renders.
 */
export function useWindowStillness(options?: {
  idleMs?: number;
  canvasSettleMs?: number;
}): void {
  const idleMs = options?.idleMs ?? DEFAULT_IDLE_STILL_MS;
  const canvasSettleMs =
    options?.canvasSettleMs ?? DEFAULT_CANVAS_MOVE_SETTLE_MS;

  useEffect(() => {
    if (typeof document === "undefined" || typeof window === "undefined") {
      return;
    }

    const canvasState = useCanvasStore.getState();
    const viewState = useWorkdeskViewStore.getState();

    const controller = createWindowStillnessController({
      target: document.documentElement,
      idleMs,
      canvasSettleMs,
      initialHidden: document.hidden,
      initialFocused:
        typeof document.hasFocus === "function" ? document.hasFocus() : true,
      initialGridActive: viewState.mode === "grid",
      initialCanvasAnimating: canvasState.isAnimating,
      initialCanvasDragging: isCanvasDragActive(),
      initialHasLeasedMotion: hasAnyLeasedSurfaceMotion(),
    });

    const onVisibility = () => {
      controller.setDocumentHidden(document.hidden);
    };
    const onBlur = () => {
      controller.setWindowFocused(false);
    };
    const onFocus = () => {
      controller.setWindowFocused(true);
    };

    let lastInteractionAt = 0;
    const onActivity = () => {
      const now = Date.now();
      if (now - lastInteractionAt < ACTIVITY_THROTTLE_MS) return;
      lastInteractionAt = now;
      controller.noteUserInteraction();
    };
    const onImmediateActivity = () => {
      lastInteractionAt = Date.now();
      controller.noteUserInteraction();
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    window.addEventListener("pointerdown", onImmediateActivity, {
      passive: true,
      capture: true,
    });
    window.addEventListener("keydown", onImmediateActivity, {
      passive: true,
      capture: true,
    });
    window.addEventListener("pointermove", onActivity, {
      passive: true,
      capture: true,
    });
    window.addEventListener("wheel", onActivity, {
      passive: true,
      capture: true,
    });

    const unsubCanvas = useCanvasStore.subscribe((next, prev) => {
      if (next.isAnimating !== prev.isAnimating) {
        controller.setCanvasAnimating(next.isAnimating);
      }
      if (
        next.viewport.x !== prev.viewport.x ||
        next.viewport.y !== prev.viewport.y ||
        next.viewport.scale !== prev.viewport.scale
      ) {
        controller.noteViewportChange();
      }
    });

    const unsubView = useWorkdeskViewStore.subscribe((next, prev) => {
      if (next.mode !== prev.mode) {
        controller.setGridActive(next.mode === "grid");
      }
    });

    const unsubDrag = subscribeCanvasDrag((active) => {
      controller.setCanvasDragging(active);
    });

    const unsubSurfaces = useSurfaceLeaseStore.subscribe(() => {
      controller.setHasLeasedMotion(hasAnyLeasedSurfaceMotion());
    });

    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("pointerdown", onImmediateActivity, {
        capture: true,
      });
      window.removeEventListener("keydown", onImmediateActivity, {
        capture: true,
      });
      window.removeEventListener("pointermove", onActivity, {
        capture: true,
      });
      window.removeEventListener("wheel", onActivity, {
        capture: true,
      });
      unsubCanvas();
      unsubView();
      unsubDrag();
      unsubSurfaces();
      controller.dispose();
    };
  }, [idleMs, canvasSettleMs]);
}
