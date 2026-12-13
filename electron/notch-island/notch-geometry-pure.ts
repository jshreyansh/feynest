/**
 * Pure macOS hardware notch & multi-display geometry helpers (T-103).
 *
 * Zero Electron imports so unit tests can exercise every resolution, auto-hide,
 * negative-coordinate, and multi-display selection rule directly under Node.
 */

import type { NotchDisplayGeometry, NotchDisplayMode } from "../../shared/notch-island";
import type { NativeScreenMetrics } from "./native-screen-probe";

export interface DisplayLike {
  id: number;
  bounds: { x: number; y: number; width: number; height: number };
  workArea: { x: number; y: number; width: number; height: number };
  scaleFactor: number;
  internal?: boolean;
}

function clampBarHeight(h: number): number {
  return Math.min(30, Math.max(22, Math.round(h)));
}

/**
 * Pure detector turning an Electron Display (plus optional native NSScreen metrics)
 * into a complete NotchDisplayGeometry.
 */
export function detectDisplayNotchGeometry(
  display: DisplayLike,
  options?: {
    platform?: NodeJS.Platform;
    nativeMetrics?: NativeScreenMetrics | null;
  },
): NotchDisplayGeometry {
  const platform = options?.platform ?? process.platform;
  const native = options?.nativeMetrics ?? null;
  const menuBarHeight = Math.max(0, Math.round(display.workArea.y - display.bounds.y));
  const displayBounds = {
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
  };
  const scaleFactor = display.scaleFactor || 1;

  if (platform === "darwin" && native) {
    const hasNotch = native.hasNotch;
    const notchWidth = hasNotch ? native.notchWidth : 0;
    const notchHeight = hasNotch ? native.notchHeight : 0;
    const barHeight = hasNotch
      ? Math.max(20, notchHeight)
      : clampBarHeight(menuBarHeight || native.statusBarThickness || 24);
    return {
      displayId: display.id,
      hasNotch,
      notchWidth,
      notchHeight,
      notchCenterOffset: hasNotch ? native.notchCenterOffset : 0,
      menuBarHeight,
      barHeight,
      source: "native",
      displayBounds,
      scaleFactor,
    };
  }

  // Fallback heuristic (used only before the async native probe returns, or if unavailable):
  // - MBA 1280×832 ("Larger Text") has topInset = 29, notch = 156×28 (~0.122 × width).
  // - MBP 14" 1512×982 has topInset = 37, notch = 186×32 (~0.123 × width).
  const isInternal = display.internal !== false;
  const hasNotch = platform === "darwin" && isInternal && menuBarHeight >= 27;
  const notchWidth = hasNotch ? Math.min(320, Math.max(120, Math.round(display.bounds.width * 0.122))) : 0;
  const notchHeight = hasNotch ? Math.min(40, Math.max(24, menuBarHeight - 1)) : 0;
  const barHeight = hasNotch ? notchHeight : clampBarHeight(menuBarHeight || 24);

  return {
    displayId: display.id,
    hasNotch,
    notchWidth,
    notchHeight,
    notchCenterOffset: 0,
    menuBarHeight,
    barHeight,
    source: "heuristic",
    displayBounds,
    scaleFactor,
  };
}

/**
 * Pure multi-display selector across lid-open + external main, clamshell mode,
 * negative coordinates, and cursor-following scenarios.
 */
export function selectTargetDisplay<T extends DisplayLike>(
  displays: readonly T[],
  primaryDisplay: T,
  mode: NotchDisplayMode,
  options?: {
    cursorDisplayId?: number | null;
    nativeMap?: ReadonlyMap<number, NativeScreenMetrics>;
    platform?: NodeJS.Platform;
  },
): T {
  if (displays.length === 0) return primaryDisplay;

  if (mode === "primary") {
    return primaryDisplay;
  }

  if (mode === "builtin") {
    const internal = displays.find((d) => d.internal === true);
    return internal ?? primaryDisplay;
  }

  if (mode === "cursor") {
    if (typeof options?.cursorDisplayId === "number") {
      const underCursor = displays.find((d) => d.id === options.cursorDisplayId);
      if (underCursor) return underCursor;
    }
    return primaryDisplay;
  }

  // mode === "auto":
  // Prefer a display with a physical hardware notch (preferring the built-in display if multiple).
  // In clamshell mode (built-in absent) or on notchless Macs, falls back cleanly to primaryDisplay.
  const notched = displays.filter((d) => {
    const geom = detectDisplayNotchGeometry(d, {
      platform: options?.platform,
      nativeMetrics: options?.nativeMap?.get(d.id) ?? null,
    });
    return geom.hasNotch;
  });
  if (notched.length > 0) {
    return notched.find((d) => d.internal === true) ?? notched[0];
  }
  return primaryDisplay;
}

/**
 * Dev-only geometry override parser (`FEYNEST_NOTCH_FAKE_GEOMETRY` JSON) for testing
 * 1728 / 2056 / external monitor layouts locally on any Mac. Ignored in packaged builds.
 */
export function parseFakeNotchGeometry(raw: string | undefined): NotchDisplayGeometry | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const bounds = parsed.displayBounds as Record<string, unknown> | undefined;
    if (
      !bounds ||
      typeof bounds.x !== "number" ||
      typeof bounds.y !== "number" ||
      typeof bounds.width !== "number" ||
      typeof bounds.height !== "number" ||
      bounds.width <= 0 ||
      bounds.height <= 0
    ) {
      return null;
    }
    const hasNotch = Boolean(parsed.hasNotch);
    const notchWidth = typeof parsed.notchWidth === "number" && hasNotch ? Math.round(parsed.notchWidth) : 0;
    const notchHeight = typeof parsed.notchHeight === "number" && hasNotch ? Math.round(parsed.notchHeight) : 0;
    const menuBarHeight =
      typeof parsed.menuBarHeight === "number"
        ? Math.round(parsed.menuBarHeight)
        : hasNotch
          ? notchHeight + 1
          : 24;
    const barHeight =
      typeof parsed.barHeight === "number"
        ? Math.round(parsed.barHeight)
        : hasNotch
          ? Math.max(20, notchHeight)
          : clampBarHeight(menuBarHeight || 24);
    return {
      displayId: typeof parsed.displayId === "number" ? parsed.displayId : 9999,
      hasNotch,
      notchWidth,
      notchHeight,
      notchCenterOffset:
        typeof parsed.notchCenterOffset === "number" ? Math.round(parsed.notchCenterOffset) : 0,
      menuBarHeight,
      barHeight,
      source: "native",
      displayBounds: {
        x: Math.round(bounds.x),
        y: Math.round(bounds.y),
        width: Math.round(bounds.width),
        height: Math.round(bounds.height),
      },
      scaleFactor:
        typeof parsed.scaleFactor === "number" && parsed.scaleFactor > 0 ? parsed.scaleFactor : 2,
    };
  } catch {
    return null;
  }
}
