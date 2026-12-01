export type PickerSide = "above" | "below" | "right" | "left";
export interface PickerAnchor { left: number; right: number; top: number; bottom: number }
const EDGE = 8;
const GAP = 6;

/** Pick a side once per opening; a taller next step scrolls instead of flipping. */
export function pickerSide(a: PickerAnchor, width: number, height: number, viewport: { width: number; height: number }, beside: boolean): PickerSide {
  if (beside) return viewport.width - a.right - GAP >= width || a.left < width + GAP ? "right" : "left";
  const below = viewport.height - a.bottom - GAP - EDGE;
  const above = a.top - GAP - EDGE;
  return height <= below || below >= above ? "below" : "above";
}

export function pickerPlacement(a: PickerAnchor, width: number, height: number, viewport: { width: number; height: number }, side: PickerSide, align: "left" | "right", topOffset = 0) {
  const actualWidth = Math.min(width, Math.max(0, viewport.width - EDGE * 2));
  const limit = Math.max(0, viewport.height - EDGE * 2);
  const desiredLeft = side === "right" ? a.right + GAP : side === "left" ? a.left - GAP - actualWidth : align === "right" ? a.right - actualWidth : a.left;
  const left = Math.max(EDGE, Math.min(desiredLeft, viewport.width - actualWidth - EDGE));
  if (side === "above") {
    const bottom = Math.max(EDGE, Math.min(a.top - GAP, viewport.height - EDGE));
    const maxHeight = Math.min(limit, Math.max(0, bottom - EDGE));
    return { left, top: bottom - Math.min(height, maxHeight), maxHeight };
  }
  // Beside a vertical rail, the top stays anchored while a longer profile list scrolls.
  const top = Math.max(EDGE, Math.min(side === "below" ? a.bottom + GAP : a.top + topOffset, viewport.height - EDGE));
  return { left, top, maxHeight: Math.min(limit, Math.max(0, viewport.height - EDGE - top)) };
}
