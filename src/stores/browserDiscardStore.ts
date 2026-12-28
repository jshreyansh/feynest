import { create } from "zustand";
import type { BrowserCardData } from "./browserCardStore";
import { isSurfaceProtectedFromDiscard } from "../../shared/surface-lease";
import {
  browserSurfaceId,
  isLivingPaperEnabled,
  useSurfaceLeaseStore,
} from "../surfaces/surfaceLeaseStore";
import { isInlineDataUrl } from "../surfaces/paperBridge";

/** Soft cap on live embedded Chromium `<webview>` guests on the active workdesk. */
export const BROWSER_SOFT_LIVE_LIMIT = 6;
/** Minimum idle time (ms) before an off-screen/hidden browser card can be discarded. */
export const BROWSER_IDLE_DISCARD_MS = 5 * 60_000;

export function browserMemoryPolicy(memory?: { totalBytes: number; availableBytes: number }) {
  const low = !!memory && memory.totalBytes > 0 && memory.totalBytes <= 8 * 1024 ** 3;
  const pressure = !!memory && memory.totalBytes > 0 && memory.availableBytes / memory.totalBytes < 0.12;
  return { maxLive: pressure ? 2 : low ? 4 : BROWSER_SOFT_LIVE_LIMIT,
    idleMs: pressure ? 30_000 : low ? 120_000 : BROWSER_IDLE_DISCARD_MS };
}
let memorySnapshot: { totalBytes: number; availableBytes: number } | undefined;
let lastMemoryRead = 0;
function currentMemoryPolicy() {
  if (typeof window !== "undefined" && window.feynest?.app?.getMemoryInfo && Date.now() - lastMemoryRead > 15_000) {
    lastMemoryRead = Date.now();
    void window.feynest.app.getMemoryInfo().then(info => { memorySnapshot = info; }).catch(error => { memorySnapshot = undefined; console.warn("[BrowserDiscard] memory info unavailable; using default limits", error); });
  }
  return browserMemoryPolicy(memorySnapshot);
}

export interface DiscardedBrowserSnapshot {
  thumbnail: string | null;
  discardedAt: number;
}

export interface DiscardPolicyInput {
  cards: readonly BrowserCardData[];
  mountedIds: ReadonlySet<string>;
  visibleIds: ReadonlySet<string>;
  projectedIds: ReadonlySet<string>;
  audibleIds: ReadonlySet<string>;
  drivenIds: ReadonlySet<string>;
  discardedIds: ReadonlySet<string>;
  lastActiveAt: Readonly<Record<string, number>>;
  now: number;
  maxLive?: number;
  idleMs?: number;
}

/**
 * Selects oldest idle off-screen embedded browser cards to discard when the
 * number of live `<webview>` guests exceeds `maxLive`.
 *
 * Protection invariants: NEVER discards visible, Grid-projected, audible,
 * agent-driven/held, connected-tab, recently-used (`< idleMs`), or (when
 * Living Paper is active) pinned/protected cards.
 */
export function selectDiscardCandidates(input: DiscardPolicyInput): string[] {
  const livingPaper = isLivingPaperEnabled();
  const surfaceState = livingPaper ? useSurfaceLeaseStore.getState() : null;
  const policy = currentMemoryPolicy();

  // When Living Paper is active and no explicit maxLive override is passed,
  // share one unified 4-page live pool with live artifacts.
  let maxLive = input.maxLive ?? policy.maxLive;
  if (livingPaper && input.maxLive === undefined && surfaceState) {
    const unifiedCap = Math.min(policy.maxLive, 4);
    const liveArtifactCount = Object.values(surfaceState.surfaces).filter(
      (rec) =>
        rec.kind === "artifact" &&
        (rec.state === "live" || rec.state === "pinned" || rec.state === "waking"),
    ).length;
    maxLive = Math.max(1, unifiedCap - liveArtifactCount);
  }
  const idleMs = input.idleMs ?? policy.idleMs;

  const liveEmbedded: BrowserCardData[] = [];
  for (const card of input.cards) {
    if (card.backend?.kind === "connected-tab") continue;
    if (!input.mountedIds.has(card.id)) continue;
    if (input.discardedIds.has(card.id)) continue;
    liveEmbedded.push(card);
  }

  const excess = liveEmbedded.length - maxLive;
  if (excess <= 0) return [];

  const eligible: Array<{ id: string; lastUsed: number }> = [];
  for (const card of liveEmbedded) {
    if (input.visibleIds.has(card.id)) continue;
    if (input.projectedIds.has(card.id)) continue;
    if (input.audibleIds.has(card.id)) continue;
    if (input.drivenIds.has(card.id)) continue;
    if (surfaceState) {
      const sid = browserSurfaceId(card.id);
      if (surfaceState.pinnedIds[sid] || surfaceState.projectedIds[sid]) continue;
      const rec = surfaceState.surfaces[sid];
      if (rec && isSurfaceProtectedFromDiscard(rec)) continue;
    }
    const lastUsed = input.lastActiveAt[card.id] ?? 0;
    if (input.now - lastUsed < idleMs) continue;
    eligible.push({ id: card.id, lastUsed });
  }

  eligible.sort((a, b) => a.lastUsed - b.lastUsed);
  return eligible.slice(0, excess).map((entry) => entry.id);
}

interface BrowserDiscardState {
  /** Cards whose `<webview>` guest is currently discarded to reclaim Chromium RAM. */
  discarded: Record<string, DiscardedBrowserSnapshot>;
  /** Last timestamp (ms) each card was visible, focused, or woken. */
  lastActiveAt: Record<string, number>;
  /** Cards explicitly woken (e.g. by BrowserService) that must mount immediately even if off-screen. */
  forcedAwake: Record<string, true>;
  touch: (cardId: string, now?: number) => void;
  touchMany: (cardIds: Iterable<string>, now?: number) => void;
  discard: (cardId: string, thumbnail: string | null, now?: number) => void;
  wake: (cardId: string, now?: number, opts?: { force?: boolean }) => void;
  clearForcedAwake: (cardId: string) => void;
  prune: (validIds: ReadonlySet<string>) => void;
}

export const useBrowserDiscardStore = create<BrowserDiscardState>((set) => ({
  discarded: {},
  lastActiveAt: {},
  forcedAwake: {},

  touch: (cardId, now = Date.now()) =>
    set((s) => ({ lastActiveAt: { ...s.lastActiveAt, [cardId]: now } })),

  touchMany: (cardIds, now = Date.now()) =>
    set((s) => {
      let changed = false;
      const next = { ...s.lastActiveAt };
      for (const id of cardIds) {
        if ((next[id] ?? 0) < now - 15_000) {
          next[id] = now;
          changed = true;
        }
      }
      return changed ? { lastActiveAt: next } : s;
    }),

  discard: (cardId, thumbnail, now = Date.now()) => {
    const livingPaper = isLivingPaperEnabled();
    // Under Living Paper, NEVER retain base64 `data:` strings in Zustand heap;
    // keep only protocol-served `feynest-paper://` URLs (or null).
    const safeThumb = livingPaper && isInlineDataUrl(thumbnail) ? null : thumbnail;
    if (livingPaper) {
      const store = useSurfaceLeaseStore.getState();
      const sid = browserSurfaceId(cardId);
      const rec = store.surfaces[sid];
      if (store.projectedIds[sid] || (rec && isSurfaceProtectedFromDiscard(rec))) {
        return;
      }
      store.demoteToPaper(sid, {
        ...(safeThumb ? { snapshotPath: safeThumb, capturedAt: now } : {}),
        stale: true,
      });
    }
    set((s) => {
      const { [cardId]: _forced, ...forcedAwake } = s.forcedAwake;
      return {
        forcedAwake,
        discarded: {
          ...s.discarded,
          [cardId]: { thumbnail: safeThumb, discardedAt: now },
        },
      };
    });
  },

  wake: (cardId, now = Date.now(), opts) => {
    const wantForce = opts?.force ?? true;
    if (isLivingPaperEnabled()) {
      useSurfaceLeaseStore
        .getState()
        .wakeSurface(browserSurfaceId(cardId), wantForce ? "agent_active" : "focus", { now });
    }
    set((s) => {
      const wasDiscarded = cardId in s.discarded;
      const needsForce = wantForce && !(cardId in s.forcedAwake);
      const needsTouch = (s.lastActiveAt[cardId] ?? 0) < now - 15_000;
      if (!wasDiscarded && !needsForce && !needsTouch) return s;

      let discarded = s.discarded;
      if (wasDiscarded) {
        const { [cardId]: _gone, ...rest } = s.discarded;
        discarded = rest;
      }
      const forcedAwake = needsForce
        ? { ...s.forcedAwake, [cardId]: true as const }
        : s.forcedAwake;
      const lastActiveAt =
        wasDiscarded || needsTouch
          ? { ...s.lastActiveAt, [cardId]: now }
          : s.lastActiveAt;
      return { discarded, forcedAwake, lastActiveAt };
    });
  },

  clearForcedAwake: (cardId) => {
    if (isLivingPaperEnabled()) {
      useSurfaceLeaseStore.getState().releaseSurfaceLease(browserSurfaceId(cardId), "agent_active");
    }
    set((s) => {
      if (!(cardId in s.forcedAwake)) return s;
      const { [cardId]: _gone, ...forcedAwake } = s.forcedAwake;
      return { forcedAwake };
    });
  },

  prune: (validIds) =>
    set((s) => {
      let changed = false;
      const discarded: Record<string, DiscardedBrowserSnapshot> = {};
      const lastActiveAt: Record<string, number> = {};
      const forcedAwake: Record<string, true> = {};
      for (const [id, v] of Object.entries(s.discarded)) {
        if (validIds.has(id)) discarded[id] = v;
        else changed = true;
      }
      for (const [id, v] of Object.entries(s.lastActiveAt)) {
        if (validIds.has(id)) lastActiveAt[id] = v;
        else changed = true;
      }
      for (const [id, v] of Object.entries(s.forcedAwake)) {
        if (validIds.has(id)) forcedAwake[id] = v;
        else changed = true;
      }
      return changed ? { discarded, lastActiveAt, forcedAwake } : s;
    }),
}));
