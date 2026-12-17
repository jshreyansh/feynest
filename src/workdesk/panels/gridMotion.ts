import { create } from "zustand";

/**
 * What the grid's panels are doing between two resting layouts (T-111), for
 * the views that have to know: a panel's contents, a browser's page, a tab
 * waiting for its panel to arrive. Set by the engine a few times per move,
 * never per frame.
 */
export type PanelPhase =
  /** Under the pointer. */
  | "carried"
  /** On its way to its place in the grid, or back into the main pane. */
  | "landing"
  /** On its way back to its tab. */
  | "leaving";

interface GridMotionStore {
  phases: Record<string, PanelPhase>;
  setPhase: (key: string, phase: PanelPhase | null) => void;
  /** A browser's page as it last looked, shown while its panel moves: the page itself can't be laid over the others. */
  pictures: Record<string, string>;
  setPicture: (key: string, picture: string) => void;
  clearPicture: (key: string) => void;
  reset: () => void;
}

export const useGridMotion = create<GridMotionStore>((set) => ({
  phases: {},
  setPhase: (key, phase) =>
    set((s) => {
      if ((s.phases[key] ?? null) === phase) return s;
      const { [key]: _was, ...rest } = s.phases;
      return { phases: phase ? { ...rest, [key]: phase } : rest };
    }),
  pictures: {},
  setPicture: (key, picture) => set((s) => ({ pictures: { ...s.pictures, [key]: picture } })),
  clearPicture: (key) =>
    set((s) => {
      if (!(key in s.pictures)) return s;
      const { [key]: _was, ...rest } = s.pictures;
      return { pictures: rest };
    }),
  reset: () => set({ phases: {}, pictures: {} }),
}));

/** While a panel is carried the others only show where they'd go: terminals keep their size till it's let go. */
export const isCarrying = (): boolean => Object.values(useGridMotion.getState().phases).includes("carried");

const frames = new Set<() => void>();
/** Called after each frame in which the grid's boxes moved: for what has to follow a box on screen without being in it. */
export function onGridFrame(fn: () => void): () => void {
  frames.add(fn);
  return () => void frames.delete(fn);
}
export function emitGridFrame(): void {
  for (const fn of frames) fn();
}

/** What other places may ask of the grid while it shows: a browser's own bar sits outside it (CanvasCardLayer). */
export interface GridHandle {
  press: (event: PointerEvent, key: string, source: HTMLElement) => void;
  minimise: (key: string) => void;
}
let handle: GridHandle | null = null;
export function provideGrid(next: GridHandle | null): void {
  handle = next;
}
export const grid = (): GridHandle | null => handle;

/** Controls in a bar keep their press; anywhere else on it picks the panel up. */
export function isBarControl(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest("button, a, input, textarea, select, label, [role=button], [role=switch], [role=radio], [contenteditable=true], [data-no-grab]");
}
