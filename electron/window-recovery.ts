/**
 * When the window's page crashes or hangs, main reloads it in place; the
 * agents keep running and the new page reattaches to them (T-22). A page
 * that crashes again as soon as it loads would reload forever, so reloads
 * are limited: at most `max` within `windowMs`, then the window is left as
 * it is and the person can use Window → Reload.
 */
export interface ReloadLimiter {
  /** True if a reload may happen now; counts it when it may. */
  take(): boolean;
}

export function createReloadLimiter(options: {
  max: number;
  windowMs: number;
  now?: () => number;
}): ReloadLimiter {
  const now = options.now ?? Date.now;
  const taken: number[] = [];
  return {
    take() {
      const at = now();
      while (taken.length > 0 && at - taken[0] >= options.windowMs) taken.shift();
      if (taken.length >= options.max) return false;
      taken.push(at);
      return true;
    },
  };
}

/**
 * Whether a page that went away should be loaded again by itself. A page
 * that closed cleanly did so on purpose (the window is closing or the app
 * quitting); anything else (crashed, killed, out of memory, failed to
 * launch) left the person a blank window.
 */
export function shouldReloadAfterGone(reason: string): boolean {
  return reason !== "clean-exit";
}

/** How long a page may stay unresponsive before it is reloaded. */
export const HANG_RELOAD_AFTER_MS = 15_000;
/**
 * How long after a page went away its window is loaded again. Never from
 * inside render-process-gone itself: Electron 41's main process crashed when
 * the reload ran there.
 */
export const RELOAD_AFTER_GONE_MS = 250;
/** How long after a window load terminals nobody reattached are stopped. */
export const ORPHAN_SWEEP_AFTER_MS = 90_000;
