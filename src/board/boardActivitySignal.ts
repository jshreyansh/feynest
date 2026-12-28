import { create } from "zustand";

/**
 * Lightweight zero-dependency wakeup signal for `BoardLayer`'s lazy shell.
 * Heavy board modules (`agentOps.ts`, `canvasGuide.ts`) bump this when an
 * agent cursor or canvas spotlight activates on a canvas with zero drawings,
 * ensuring `BoardLayerImpl` loads immediately without pulling those modules
 * into the initial startup bundle.
 */
interface BoardActivitySignalState {
  active: boolean;
  wake: () => void;
}

export const useBoardActivitySignal = create<BoardActivitySignalState>((set) => ({
  active: false,
  wake: () => set((s) => (s.active ? s : { active: true })),
}));

export function wakeBoardLayer(): void {
  useBoardActivitySignal.getState().wake();
}
