import type { BrowserCardData } from "../stores/browserCardStore";
import type { Viewport } from "../types";

export interface BrowserMountPartition {
  /** Cards that should mount on the current frame (visible, projected, or connected). */
  immediate: string[];
  /** Off-screen embedded browser cards to stagger-mount, nearest viewport first. */
  deferred: string[];
}

export interface WorldRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Visible world-space bounds for a window of size `screenWidth × screenHeight`. */
export function visibleWorldRect(
  viewport: Viewport,
  screenWidth: number,
  screenHeight: number,
  marginPx = 120,
): WorldRect {
  const scale = viewport.scale > 0 ? viewport.scale : 1;
  return {
    x: (-viewport.x - marginPx) / scale,
    y: (-viewport.y - marginPx) / scale,
    w: (screenWidth + marginPx * 2) / scale,
    h: (screenHeight + marginPx * 2) / scale,
  };
}

export function rectsIntersect(a: WorldRect, b: WorldRect): boolean {
  return (
    a.x < b.x + b.w &&
    a.x + a.w > b.x &&
    a.y < b.y + b.h &&
    a.y + a.h > b.y
  );
}

/**
 * Partitions browser cards into immediate vs staggered-mount queues so
 * switching to a browser-heavy workdesk doesn't spawn N Chromium guest
 * processes on the exact same frame.
 */
export function partitionBrowserCardsForMount(input: {
  cards: readonly BrowserCardData[];
  viewport: Viewport;
  screenWidth: number;
  screenHeight: number;
  projectedIds: ReadonlySet<string>;
  alreadyMountedIds?: ReadonlySet<string>;
}): BrowserMountPartition {
  const viewRect = visibleWorldRect(input.viewport, input.screenWidth, input.screenHeight);
  const viewCx = viewRect.x + viewRect.w / 2;
  const viewCy = viewRect.y + viewRect.h / 2;

  const immediate: string[] = [];
  const deferredWithDist: Array<{ id: string; distSq: number }> = [];

  for (const card of input.cards) {
    const isConnected = card.backend?.kind === "connected-tab";
    const isProjected = input.projectedIds.has(card.id);
    const alreadyMounted = input.alreadyMountedIds?.has(card.id) ?? false;
    const isVisible = rectsIntersect(viewRect, { x: card.x, y: card.y, w: card.w, h: card.h });

    if (isConnected || isProjected || alreadyMounted || isVisible) {
      immediate.push(card.id);
    } else {
      const cx = card.x + card.w / 2;
      const cy = card.y + card.h / 2;
      const dx = cx - viewCx;
      const dy = cy - viewCy;
      deferredWithDist.push({ id: card.id, distSq: dx * dx + dy * dy });
    }
  }

  deferredWithDist.sort((a, b) => a.distSq - b.distSq);
  return {
    immediate,
    deferred: deferredWithDist.map((entry) => entry.id),
  };
}
