import { create } from "zustand";
import type { BrowserCardData } from "./browserCardStore";

/** Soft cap on live embedded Chromium `<webview>` guests on the active workdesk. */
export const BROWSER_SOFT_LIVE_LIMIT = 6;
/** Minimum idle time (ms) before an off-screen/hidden browser card can be discarded. */
export const BROWSER_IDLE_DISCARD_MS = 5 * 60_000;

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
 * agent-driven/held, connected-tab, or recently-used (`< idleMs`) cards.
 */
export function selectDiscardCandidates(input: DiscardPolicyInput): string[] {
  const maxLive = input.maxLive ?? BROWSER_SOFT_LIVE_LIMIT;
  const idleMs = input.idleMs ?? BROWSER_IDLE_DISCARD_MS;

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

  discard: (cardId, thumbnail, now = Date.now()) =>
    set((s) => {
      const { [cardId]: _forced, ...forcedAwake } = s.forcedAwake;
      return {
        forcedAwake,
        discarded: {
          ...s.discarded,
          [cardId]: { thumbnail, discardedAt: now },
        },
      };
    }),

  wake: (cardId, now = Date.now(), opts) =>
    set((s) => {
      const wantForce = opts?.force ?? true;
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
    }),

  clearForcedAwake: (cardId) =>
    set((s) => {
      if (!(cardId in s.forcedAwake)) return s;
      const { [cardId]: _gone, ...forcedAwake } = s.forcedAwake;
      return { forcedAwake };
    }),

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
