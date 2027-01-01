import { create } from "zustand";
import type { FolderMapResult } from "../../shared/architecture-map";

interface FolderMapStore {
  /** Folders being mapped now. Kept here so leaving Memory doesn't lose sight of one. */
  running: Record<string, true>;
  problems: Record<string, Extract<FolderMapResult, { ok: false }>>;
  /** What the last one came to, until the next. */
  made: Record<string, Extract<FolderMapResult, { ok: true }>["made"]>;
  map: (workdeskId: string, folder: string) => Promise<void>;
}

const without = <V,>(all: Record<string, V>, key: string): Record<string, V> => Object.fromEntries(Object.entries(all).filter(([k]) => k !== key));

export const useFolderMapStore = create<FolderMapStore>((set, get) => ({
  running: {},
  problems: {},
  made: {},
  map: async (workdeskId, folder) => {
    if (get().running[folder]) return;
    set((s) => ({ running: { ...s.running, [folder]: true }, problems: without(s.problems, folder), made: without(s.made, folder) }));
    let result: FolderMapResult;
    try {
      result = (await window.feynest.curator.mapFolder?.(workdeskId, folder)) ?? { ok: false, reason: "failed" };
    } catch (error) {
      result = { ok: false, reason: "failed", error: error instanceof Error ? error.message : String(error) };
    }
    set((s) => ({
      running: without(s.running, folder),
      ...(result.ok ? { made: { ...s.made, [folder]: result.made } } : { problems: { ...s.problems, [folder]: result } }),
    }));
  },
}));
