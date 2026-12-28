/**
 * Intent-filtered hover pre-wake controller (Featherweight Feynest — Track T6).
 *
 * Prevents accidental wakes when the user flies their pointer across the canvas:
 * - Requires pointer dwell >= `HOVER_WAKE_DWELL_MS` (120 ms) inside the tile.
 * - Rejects fast fly-overs (`speed > HOVER_WAKE_MAX_SPEED_PX_PER_S = 400 px/s`).
 * - Ignores pointer events while the canvas is animating/panning or zoomed out.
 */

export const HOVER_WAKE_DWELL_MS = 120;
export const HOVER_WAKE_MAX_SPEED_PX_PER_S = 400;

export interface HoverWakeControllerOptions {
  dwellMs?: number;
  maxSpeedPxPerSec?: number;
  canWake?: () => boolean;
  onWake: () => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

export interface HoverWakeController {
  onPointerEnter(x: number, y: number): void;
  onPointerMove(x: number, y: number): void;
  onPointerLeave(): void;
  cancel(): void;
}

export function createHoverWakeController(
  opts: HoverWakeControllerOptions,
): HoverWakeController {
  const dwellMs = opts.dwellMs ?? HOVER_WAKE_DWELL_MS;
  const maxSpeed = opts.maxSpeedPxPerSec ?? HOVER_WAKE_MAX_SPEED_PX_PER_S;
  const now = opts.now ?? Date.now;
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((id) => clearTimeout(id));

  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastX = 0;
  let lastY = 0;
  let lastAt = 0;
  let inside = false;
  let fired = false;

  const clear = () => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  };

  const arm = () => {
    clear();
    if (!inside || fired) return;
    if (opts.canWake && !opts.canWake()) return;
    timer = setTimer(() => {
      timer = null;
      if (!inside || fired) return;
      if (opts.canWake && !opts.canWake()) return;
      fired = true;
      opts.onWake();
    }, dwellMs);
  };

  return {
    onPointerEnter(x: number, y: number) {
      inside = true;
      fired = false;
      lastX = x;
      lastY = y;
      lastAt = now();
      arm();
    },
    onPointerMove(x: number, y: number) {
      if (!inside || fired) return;
      const t = now();
      const dtSec = Math.max(0.001, (t - lastAt) / 1000);
      const dist = Math.hypot(x - lastX, y - lastY);
      const speed = dist / dtSec;
      lastX = x;
      lastY = y;
      lastAt = t;

      if (opts.canWake && !opts.canWake()) {
        clear();
        return;
      }
      if (speed > maxSpeed) {
        // Fast fly-over: reset dwell timer so passing cursor does not wake the tile.
        arm();
      } else if (timer === null) {
        arm();
      }
    },
    onPointerLeave() {
      inside = false;
      fired = false;
      clear();
    },
    cancel() {
      inside = false;
      fired = false;
      clear();
    },
  };
}
