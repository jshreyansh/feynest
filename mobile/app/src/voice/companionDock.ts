/**
 * Whether a bottom bar is on screen with the companion in it. While one is, a minimized
 * call lives there; with none, it floats. Pure (no React Native).
 */

export interface CompanionDock {
  docked: boolean;
  /** How tall what sits right above the bar is (a composer), so nothing is put over it. */
  above: number;
}

const FLOATING: CompanionDock = { docked: false, above: 0 };

/** Every bar on screen now. Two overlap while one screen replaces another, so each is counted. */
const bars = new Map<symbol, number>();
const listeners = new Set<() => void>();
let dock: CompanionDock = FLOATING;

function changed(): void {
  const above = [...bars.values()].at(-1);
  const next = above === undefined ? FLOATING : { docked: true, above };
  if (next.docked === dock.docked && next.above === dock.above) return;
  dock = next;
  for (const l of listeners) l();
}

/** A bar came on screen. Call what it returns when it's gone; again does nothing. */
export function registerCompanionDock(above = 0): () => void {
  const bar = Symbol("bar");
  bars.set(bar, above);
  changed();
  return () => {
    if (bars.delete(bar)) changed();
  };
}

export const companionDock = (): CompanionDock => dock;

export function subscribeCompanionDock(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}
