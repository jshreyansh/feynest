import { create } from "zustand";
import type { MemoryScope } from "../../../shared/memory";

/**
 * What the Memory panel opens on: the agent whose start it shows, and the
 * layer. "What this agent started with" sets them before it opens the panel.
 */
interface MemoryFocus {
  history: boolean;
  historyId: string | null;
  historyNonce: number;
  historyRef: string | null;
  showHistory: (id?: string | null, ref?: string | null) => void;
  agentId: string | null;
  layer: MemoryScope | null;
  setAgent: (id: string | null) => void;
  setLayer: (layer: MemoryScope | null) => void;
}

export const useMemoryFocus = create<MemoryFocus>((set) => ({
  history: false,
  historyId: null,
  historyNonce: 0,
  historyRef: null,
  showHistory: (historyId = null, historyRef = null) => set(s => ({ history: true, historyId, historyRef, historyNonce: s.historyNonce + 1 })),
  agentId: null,
  layer: null,
  setAgent: (agentId) => set({ agentId }),
  setLayer: (layer) => set({ layer, history: false }),
}));
