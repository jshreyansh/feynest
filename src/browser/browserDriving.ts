import { create } from "zustand";
import { getBrowserWebview } from "../canvas/browserWebviewRegistry";
import { useBrowserCardStore } from "../stores/browserCardStore";
import { useBrowserDiscardStore } from "../stores/browserDiscardStore";
import { wireEndsOf } from "../canvas/wireEnds";
import type { BrowserAnswer, BrowserAsk } from "../../shared/browser-permission";

/**
 * The window's half of agents driving browser tiles
 * (electron/browser-service.ts): who drives each tile, for the bar on it;
 * which browsers a terminal may use; and keeping a driven tile drawn when it's
 * off screen or behind the grid, since a hidden page drops input.
 */
export interface TileDriving {
  driver: string | null;
  held: "user" | "stopped" | null;
  /** Steps agents are waiting for the person to allow here, oldest first. */
  asks: BrowserAsk[];
}
interface DrivingState {
  byCard: Record<string, TileDriving>;
  /** Asks being answered now: their buttons wait. */
  answering: Record<string, true>;
}
export const useBrowserDrivingStore = create<DrivingState>(() => ({ byCard: {}, answering: {} }));

const NO_ASKS: BrowserAsk[] = [];

/** What agents ask on one tile now. */
export function useTileAsks(cardId: string): BrowserAsk[] {
  return useBrowserDrivingStore((s) => s.byCard[cardId]?.asks ?? NO_ASKS);
}

/** Everything agents ask on every tile, oldest first: kept the same list while nothing changes. */
let allCache: { byCard: DrivingState["byCard"]; list: BrowserAsk[] } | null = null;
export function allBrowserAsks(byCard: DrivingState["byCard"]): BrowserAsk[] {
  if (allCache?.byCard === byCard) return allCache.list;
  const list = Object.values(byCard).flatMap((x) => x.asks ?? NO_ASKS).sort((a, b) => a.at - b.at);
  allCache = { byCard, list: list.length ? list : NO_ASKS };
  return allCache.list;
}
export function useAllBrowserAsks(): BrowserAsk[] {
  return useBrowserDrivingStore((s) => allBrowserAsks(s.byCard));
}

/**
 * The person's answer to an ask, on the tile or in Needs you. Main tells every
 * window the new list once it's taken, so the ask goes from both places.
 */
export async function answerBrowserAsk(askId: string, answer: BrowserAnswer): Promise<boolean> {
  if (useBrowserDrivingStore.getState().answering[askId]) return false;
  useBrowserDrivingStore.setState((s) => ({ answering: { ...s.answering, [askId]: true } }));
  try {
    return await window.feynest.browser.answerAsk(askId, answer);
  } finally {
    useBrowserDrivingStore.setState((s) => {
      const { [askId]: _done, ...rest } = s.answering;
      return { answering: rest };
    });
  }
}

let started = false;
export function startBrowserDriving(): () => void {
  if (started || !window.feynest?.browser?.onDriver) return () => {};
  started = true;
  const off = window.feynest.browser.onDriver(({ cardId, driver, held, asks }) => {
    useBrowserDrivingStore.setState((s) => ({ byCard: { ...s.byCard, [cardId]: { driver, held, asks: asks?.length ? asks : NO_ASKS } } }));
  });
  return () => {
    started = false;
    off();
  };
}

/** Every browser a terminal is wired to, newest wire first, with what's on it. */
export function browserBindingsForTerminal(terminalId: string) {
  const cards = useBrowserCardStore.getState().cards;
  return wireEndsOf("terminal", terminalId)
    .filter((end) => end.kind === "browser" && end.can.includes("read") && cards[end.id])
    .sort((a, b) => b.createdAt - a.createdAt)
    .filter((end, i, all) => all.findIndex((x) => x.id === end.id) === i)
    .map((end) => ({ browserId: end.id, access: end.can.includes("drive") ? ("drive" as const) : ("read" as const), title: cards[end.id].title ?? "", url: cards[end.id].url ?? "" }));
}

/** The tile's outer element: what's moved to keep it drawn. */
function cardElement(cardId: string): HTMLElement | null {
  const wv = getBrowserWebview(cardId);
  return (wv?.closest("[data-browser-card]") as HTMLElement | null) ?? null;
}

/**
 * Keeps a tile drawn while an agent drives it. When it's off screen, or the
 * grid hides it, its element is placed inside the window, nearly transparent
 * and behind everything: Chromium then draws it and takes input, and the
 * person sees nothing move. Its place on the canvas doesn't change.
 */
export function wakeBrowserTile(cardId: string): boolean {
  // Rehydrate discarded or staggered-deferred browser tiles so BrowserService
  // can drive them seamlessly without failing on a missing webContentsId.
  useBrowserDiscardStore.getState().wake(cardId);
  const el = cardElement(cardId);
  if (!el) return false;
  if (el.dataset.awake === "1") return true;
  const r = el.getBoundingClientRect();
  const onScreen = r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight && getComputedStyle(el).visibility !== "hidden";
  if (onScreen) return true;
  // How far the canvas scales it, so the move lands it on screen.
  const scale = el.offsetWidth ? r.width / el.offsetWidth : 1;
  el.style.setProperty("--tc-awake-x", `${(-r.left + 24) / (scale || 1)}px`);
  el.style.setProperty("--tc-awake-y", `${(-r.top + 24) / (scale || 1)}px`);
  el.dataset.awake = "1";
  return true;
}

export function sleepBrowserTile(cardId: string): void {
  useBrowserDiscardStore.getState().clearForcedAwake(cardId);
  const el = cardElement(cardId);
  if (!el || el.dataset.awake !== "1") return;
  delete el.dataset.awake;
  el.style.removeProperty("--tc-awake-x");
  el.style.removeProperty("--tc-awake-y");
}
