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
  const generations = new Map<string, number>();
  const bump = (folder: string) => {
    const next = (generations.get(folder) ?? 0) + 1;
    generations.set(folder, next);
    return next;
  };
  return {
    running: {},
    problems: {},
    made: {},
    map: async (workdeskId, folder) => {
      if (get().running[folder]) return;
      const gen = bump(folder);
      set((s) => ({ running: { ...s.running, [folder]: true }, problems: without(s.problems, folder), made: without(s.made, folder) }));
      let result: FolderMapResult;
      try {
        result = (await window.feynest.curator.mapFolder?.(workdeskId, folder)) ?? { ok: false, reason: "failed" };
      } catch (error) {
        result = { ok: false, reason: "failed", error: error instanceof Error ? error.message : String(error) };
      }
      set((s) => {
        const running = without(s.running, folder);
        if (generations.get(folder) !== gen) return { running };
        return {
          running,
          ...(result.ok
            ? { made: capRecord({ ...without(s.made, folder), [folder]: result.made }, MAX_CACHED_RESULTS) }
            : { problems: capRecord({ ...without(s.problems, folder), [folder]: result }, MAX_CACHED_RESULTS) }),
        };
      });
    },
    forget: (folder) => {
      bump(folder);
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
