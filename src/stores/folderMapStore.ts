import { create } from "zustand";
import type { FolderMapResult } from "../../shared/architecture-map";

const MAX_CACHED_RESULTS = 24;

interface FolderMapStore {
  /** Folders being mapped now. Kept here so leaving Memory doesn't lose sight of one. */
  running: Record<string, true>;
  problems: Record<string, Extract<FolderMapResult, { ok: false }>>;
  /** What the last one came to, until the next. */
  made: Record<string, Extract<FolderMapResult, { ok: true }>["made"]>;
  map: (workdeskId: string, folder: string) => Promise<void>;
  /** Drops cached outcome for a removed folder and invalidates in-flight updates. */
  forget: (folder: string) => void;
  /** Drops idle outcomes outside `keep` and trims to bounded size. */
  prune: (keep?: ReadonlySet<string>) => void;
}

const without = <V,>(all: Record<string, V>, key: string): Record<string, V> => Object.fromEntries(Object.entries(all).filter(([k]) => k !== key));

function capRecord<V>(all: Record<string, V>, max: number, keep?: ReadonlySet<string>): Record<string, V> {
  const entries = Object.entries(all).filter(([k]) => !keep || keep.has(k));
  return Object.fromEntries(entries.length > max ? entries.slice(-max) : entries);
}

export const useFolderMapStore = create<FolderMapStore>((set, get) => {
  // Active-only tokens: deleted on finish or forget so removed folders retain zero metadata
  // and a stale reply can never clear a newer run's `running` flag.
  const activeTokens = new Map<string, symbol>();
  return {
    running: {},
    problems: {},
    made: {},
    map: async (workdeskId, folder) => {
      if (get().running[folder]) return;
      const token = Symbol();
      activeTokens.set(folder, token);
      set((s) => ({ running: { ...s.running, [folder]: true }, problems: without(s.problems, folder), made: without(s.made, folder) }));
      let result: FolderMapResult;
      try {
        result = (await window.feynest.curator.mapFolder?.(workdeskId, folder)) ?? { ok: false, reason: "failed" };
      } catch (error) {
        result = { ok: false, reason: "failed", error: error instanceof Error ? error.message : String(error) };
      }
      if (activeTokens.get(folder) !== token) return;
      activeTokens.delete(folder);
      set((s) => ({
        running: without(s.running, folder),
        ...(result.ok
          ? { made: capRecord({ ...without(s.made, folder), [folder]: result.made }, MAX_CACHED_RESULTS) }
          : { problems: capRecord({ ...without(s.problems, folder), [folder]: result }, MAX_CACHED_RESULTS) }),
      }));
    },
    forget: (folder) => {
      activeTokens.delete(folder);
      set((s) => ({
        running: without(s.running, folder),
        problems: without(s.problems, folder),
        made: without(s.made, folder),
      }));
    },
    prune: (keep) => {
      set((s) => {
        const problems = capRecord(s.problems, MAX_CACHED_RESULTS, keep);
        const made = capRecord(s.made, MAX_CACHED_RESULTS, keep);
        return { problems, made };
      });
    },
  };
});
