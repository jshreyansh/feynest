/**
 * macOS hardware notch & display geometry detection (T-103).
 *
 * Uses Electron's Display metrics (zero child-process overhead):
 * - On notched MacBooks (14"/16" MBP, M2/M3/M4 MBA), macOS reserves a taller
 *   menu bar (`workArea.y - bounds.y >= 32`, typically 37–38pt) compared to
 *   24–25pt on notchless MacBooks and external monitors.
 * - Automatically falls back to the floating dynamic pill layout whenever the
 *   target display has no physical notch.
 */

import { screen, type Display } from "electron";
import type { NotchDisplayGeometry } from "../../shared/notch-island";

/**
 * Pure heuristic turning an Electron Display shape into NotchDisplayGeometry.
 * Exported for unit testing.
 */
export function detectDisplayNotchGeometry(
  display: Pick<Display, "bounds" | "workArea" | "scaleFactor" | "internal">,
  platform: NodeJS.Platform = process.platform,
): NotchDisplayGeometry {
  const topInset = Math.max(0, display.workArea.y - display.bounds.y);
  // Notched MacBooks have internal display + top menu bar >= 32pt (37–38pt native).
  // Some external monitors or menu-bar-hidden setups have topInset 0 or 24–25pt.
  const isInternal = display.internal !== false;
  const hasNotch = platform === "darwin" && isInternal && topInset >= 32;

  // Apple MacBook notch cutout is ~179–180pt on 13.6"/14"/15" and ~200pt on 16".
  const notchWidth = hasNotch ? (display.bounds.width >= 1700 ? 200 : 180) : 0;
  const notchHeight = hasNotch ? Math.min(40, Math.max(32, topInset)) : 32;

  return {
    hasNotch,
    notchWidth,
    notchHeight,
    displayBounds: {
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
    },
    scaleFactor: display.scaleFactor || 1,
  };
}

/**
 * Picks the display where the Notch Island should sit:
 * prefers the primary display (which on macOS owns the active menu bar & notch),
 * or falls back to the display under the cursor if multi-monitor.
 */
export function resolveTargetNotchGeometry(preferCursorDisplay = false): NotchDisplayGeometry {
  let display: Display;
  if (preferCursorDisplay) {
    try {
      display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    } catch {
      display = screen.getPrimaryDisplay();
    }
  } else {
    display = screen.getPrimaryDisplay();
  }
  return detectDisplayNotchGeometry(display);
}
