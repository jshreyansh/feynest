import type { ConnectionEndpoint, ConnectionEndpointKind } from "../stores/connectionStore";

export interface DropRect {
  kind: ConnectionEndpointKind;
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FlowPoint {
  x: number;
  y: number;
}

/**
 * Normalizes the direction of a hand-drawn wire when the user drags from a
 * passive browser tile to an active terminal/agent. Browsers never start
 * actions (`startsThings: false`), so `browser -> terminal` grants zero
 * capabilities — auto-orienting it to `terminal -> browser` immediately gives
 * the agent `read` + `drive` access without forcing the user to flip it.
 *
 * `note -> terminal` is intentionally left as-is because it means "instructs"
 * (standing context note).
 */
export function orientManualEndpoints(
  from: ConnectionEndpoint,
  to: ConnectionEndpoint,
): { from: ConnectionEndpoint; to: ConnectionEndpoint; reoriented: boolean } {
  if (from.kind === "browser" && to.kind === "terminal") {
    return { from: to, to: from, reoriented: true };
  }
  return { from, to, reoriented: false };
}

/** Distance from a point to an axis-aligned rectangle (0 when inside). */
function distanceToRect(point: FlowPoint, rect: DropRect): number {
  const dx = Math.max(rect.x - point.x, 0, point.x - (rect.x + rect.w));
  const dy = Math.max(rect.y - point.y, 0, point.y - (rect.y + rect.h));
  return Math.hypot(dx, dy);
}

/**
 * Flow-coordinate fallback when `document.elementsFromPoint` didn't hit a
 * `[data-connect-id]` element — e.g. when the pointer is released on the outer
 * half of a target node's connector dot, which protrudes up to `marginFlow`
 * beyond the card's DOM box.
 */
export function findFallbackDropEndpoint(
  point: FlowPoint,
  rects: readonly DropRect[],
  from: ConnectionEndpoint,
  marginFlow: number,
): ConnectionEndpoint | null {
  let best: { rect: DropRect; dist: number } | null = null;
  for (const rect of rects) {
    if (rect.kind === from.kind && rect.id === from.id) continue;
    const dist = distanceToRect(point, rect);
    if (dist > marginFlow) continue;
    if (!best || dist < best.dist) {
      best = { rect, dist };
    }
  }
  return best ? { kind: best.rect.kind, id: best.rect.id } : null;
}
