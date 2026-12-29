import { create } from "zustand";
import { useCanvasStore } from "../stores/canvasStore";
import {
  artifactSurfaceId,
  isLivingPaperEnabled,
  useSurfaceLeaseStore,
} from "../surfaces/surfaceLeaseStore";

/**
 * Which artifact tiles have their page loaded. Each loaded page is a
 * Chromium process of its own (20 to 140 MB), so a tile's page loads when
 * the tile is on screen at a size you can use it, stays loaded when it goes
 * off screen or the canvas zooms out (so it keeps its place), and gives way
 * to others only past ARTIFACT_SOFT_LIVE_LIMIT. Its thumbnail stands in.
 *
 * When `livingPaper` feature flag is active (`shared/featherweight-flags.ts`),
 * live artifact pages share ONE unified 4-page budget with managed browsers
 * via `useSurfaceLeaseStore` instead of maintaining a separate 6-page pool.
 *
 * Nothing loads or unloads while the canvas is moving.
 */

/** How many pages stay loaded before those out of view give way. Pages in view always load. */
export const ARTIFACT_SOFT_LIVE_LIMIT = 6;
/** A page the person has used is kept this long after it goes out of view. */
export const USED_PAGE_KEEP_MS = 5 * 60_000;
/** One step a tick: a page loads, or waits for the canvas to stop. */
export const STEP_MS = 120;

export interface LivePage {
  live: boolean;
  /** In view, at a size it can be used. */
  wanted: boolean;
  /** When it was last in view. */
  seenAt: number;
  /** The person has clicked or typed in it since it loaded. */
  used: boolean;
  /** Playing sound now. */
  audible: () => boolean;
}

/** The pages to unload: past the limit, those longest out of view, never one in view, playing, or used lately. */
export function pagesToUnload(pages: ReadonlyMap<string, LivePage>, now: number, limit = ARTIFACT_SOFT_LIVE_LIMIT): string[] {
  const live = [...pages].filter(([, p]) => p.live);
  const excess = live.length - limit;
  if (excess <= 0) return [];
  return live
    .filter(([, p]) => !p.wanted && !(p.used && now - p.seenAt < USED_PAGE_KEEP_MS) && !p.audible())
    .sort(([, a], [, b]) => a.seenAt - b.seenAt)
    .slice(0, excess)
    .map(([id]) => id);
}

export const useLivePagesStore = create<{ live: Record<string, true> }>(() => ({ live: {} }));

const pages = new Map<string, LivePage>();
let timer: ReturnType<typeof setTimeout> | null = null;
let movedAt = 0;
let watchingCanvas = false;

function publish() {
  useLivePagesStore.setState({ live: Object.fromEntries([...pages].filter(([, p]) => p.live).map(([id]) => [id, true as const])) });
}

function schedule(ms = STEP_MS) {
  timer ??= setTimeout(step, ms);
}

function step() {
  timer = null;
  if (isLivingPaperEnabled()) {
    // Under Living Paper, the unified 4-page broker (`useSurfaceLeaseStore`)
    // governs live artifact slots across browsers + artifacts.
    const brokerState = useSurfaceLeaseStore.getState();
    const nextLive: Record<string, true> = {};
    for (const [id, page] of pages) {
      const sid = artifactSurfaceId(id);
      const rec = brokerState.surfaces[sid];
      const isLive = !!rec && (rec.state === "live" || rec.state === "pinned" || rec.state === "waking");
      page.live = isLive;
      if (isLive) nextLive[id] = true;
    }
    useLivePagesStore.setState({ live: nextLive });
    return;
  }
  const now = Date.now();
  if (now - movedAt < STEP_MS) return schedule();
  const next = [...pages.values()].find((p) => p.wanted && !p.live);
  if (next) next.live = true;
  const gone = pagesToUnload(pages, now);
  for (const id of gone) Object.assign(pages.get(id)!, { live: false, used: false });
  if (next || gone.length > 0) publish();
  if ([...pages.values()].some((p) => p.wanted && !p.live)) return schedule();
  // Still over the limit: only pages kept for now are left, so look again later.
  const live = [...pages.values()].filter((p) => p.live);
  if (live.length > ARTIFACT_SOFT_LIVE_LIMIT && live.some((p) => !p.wanted)) schedule(60_000);
}

/** Runs the next step soon, even when a later look is already set. */
function soon() {
  if (timer) clearTimeout(timer);
  timer = null;
  schedule();
}

/** A tile is on the canvas; call what it returns when it goes. */
export function registerPage(id: string, audible: () => boolean): () => void {
  if (!watchingCanvas) {
    watchingCanvas = true;
    useCanvasStore.subscribe((s, prev) => {
      if (s.viewport !== prev.viewport) movedAt = Date.now();
    });
    useSurfaceLeaseStore.subscribe((s, prev) => {
      if (s.livingPaperEnabled !== prev.livingPaperEnabled && pages.size > 0) {
        soon();
      }
    });
  }
  pages.set(id, { live: false, wanted: false, seenAt: 0, used: false, audible });
  return () => {
    const wasLive = pages.get(id)?.live;
    pages.delete(id);
    if (wasLive) publish();
  };
}

export function setPageWanted(id: string, wanted: boolean): void {
  const page = pages.get(id);
  if (!page || page.wanted === wanted) return;
  page.wanted = wanted;
  page.seenAt = Date.now();
  if (isLivingPaperEnabled()) {
    const store = useSurfaceLeaseStore.getState();
    const sid = artifactSurfaceId(id);
    const audible = page.audible();
    store.setGuardReason(sid, "media_playing", audible);
    if (!wanted && !audible) {
      // Off-screen / zoomed-out / Grid-hidden artifacts release transient
      // interaction leases so freeze-first idle demotion can reclaim them.
      store.releaseSurfaceLease(sid, "focus");
      store.releaseSurfaceLease(sid, "hover");
    }
    soon();
    return;
  }
  soon();
}

export function markPageUsed(id: string): void {
  const page = pages.get(id);
  if (page?.live) page.used = true;
  if (isLivingPaperEnabled()) {
    useSurfaceLeaseStore.getState().wakeSurface(artifactSurfaceId(id), "focus");
  }
}
