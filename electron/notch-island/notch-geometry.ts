/**
 * macOS hardware notch & multi-display geometry resolution (T-103).
 *
 * Bridges Electron's `screen` API with the pure geometry/selector helpers in
 * `notch-geometry-pure.ts` and native `NSScreen` metrics from `native-screen-probe.ts`.
 */

import { app, screen } from "electron";
import type { NotchDisplayGeometry, NotchDisplayMode } from "../../shared/notch-island";
import type { NativeScreenMetrics } from "./native-screen-probe";
import {
  detectDisplayNotchGeometry,
  parseFakeNotchGeometry,
  selectTargetDisplay,
  type DisplayLike,
} from "./notch-geometry-pure";

export { detectDisplayNotchGeometry, parseFakeNotchGeometry, selectTargetDisplay, type DisplayLike };

/**
 * Resolves live NotchDisplayGeometry for the current Electron screen topology and mode.
 */
export function resolveTargetNotchGeometry(
  mode: NotchDisplayMode = "auto",
  options?: {
    cursorDisplayId?: number | null;
    preferredDisplayId?: number | null;
    nativeMap?: ReadonlyMap<number, NativeScreenMetrics>;
  },
): NotchDisplayGeometry {
  if (!app?.isPackaged && process.env.FEYNEST_NOTCH_FAKE_GEOMETRY) {
    const fake = parseFakeNotchGeometry(process.env.FEYNEST_NOTCH_FAKE_GEOMETRY);
    if (fake) return fake;
  }

  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();

  // Stay locked to a specific still-connected display when requested (e.g. while drawer is open).
  if (typeof options?.preferredDisplayId === "number") {
    const locked = displays.find((d) => d.id === options.preferredDisplayId);
    if (locked) {
      return detectDisplayNotchGeometry(locked, {
        nativeMetrics: options.nativeMap?.get(locked.id) ?? null,
      });
    }
  }

  let cursorDisplayId = options?.cursorDisplayId ?? null;
  if (mode === "cursor" && cursorDisplayId == null) {
    try {
      cursorDisplayId = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id;
    } catch {
      cursorDisplayId = primary.id;
    }
  }

  const target = selectTargetDisplay(displays, primary, mode, {
    cursorDisplayId,
    nativeMap: options?.nativeMap,
  });

  return detectDisplayNotchGeometry(target, {
    nativeMetrics: options?.nativeMap?.get(target.id) ?? null,
  });
}
