import { create } from "zustand";
import type { MemoryScope } from "../../../shared/memory";

/**
 * What the Memory panel opens on: the agent whose start it shows, and the
 * layer. "What this agent started with" sets them before it opens the panel.
 */
interface MemoryFocus {
  agentId: string | null;
  layer: MemoryScope | null;
  setAgent: (id: string | null) => void;
  setLayer: (layer: MemoryScope | null) => void;
}

export const useMemoryFocus = create<MemoryFocus>((set) => ({
  agentId: null,
  layer: null,
  setAgent: (agentId) => set({ agentId }),
  setLayer: (layer) => set({ layer }),
}));
