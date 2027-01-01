import { create } from "zustand";
import type { ChangeWalkthrough, WalkthroughResult } from "../../shared/change-walkthrough";

export interface ReadThrough {
  /** Shown in place of the file list. */
  open: boolean;
  reading: boolean;
  walk: ChangeWalkthrough | null;
  /** The folder changed since it was written. */
  stale: boolean;
  problem: Extract<WalkthroughResult, { ok: false }> | null;
}

const NONE: ReadThrough = { open: false, reading: false, walk: null, stale: false, problem: null };
const MAX_CACHED_FOLDERS = 24;

interface ReadThroughStore {
  byFolder: Record<string, ReadThrough>;
  show: (folder: string, open: boolean) => void;
  read: (folder: string) => Promise<void>;
  /** Asks whether what's written still fits the folder. */
  recheck: (folder: string) => Promise<void>;
  /** Drops cached state for a removed folder and invalidates any in-flight read. */
  forget: (folder: string) => void;
  /** Drops closed/idle folders outside `keep` and trims closed cache to a bounded LRU size. */
  prune: (keep?: ReadonlySet<string>) => void;
}

function trimClosed(byFolder: Record<string, ReadThrough>, keep?: ReadonlySet<string>): Record<string, ReadThrough> {
  const entries = Object.entries(byFolder);
  const next: Record<string, ReadThrough> = {};
  const closedKeys: string[] = [];
  for (const [folder, entry] of entries) {
    if (keep && !keep.has(folder) && !entry.open && !entry.reading) continue;
    next[folder] = entry;
    if (!entry.open && !entry.reading) closedKeys.push(folder);
  }
  const excess = closedKeys.length - MAX_CACHED_FOLDERS;
  if (excess > 0) {
    for (const old of closedKeys.slice(0, excess)) delete next[old];
  }
  return next;
}

/** A folder's read-through of its changes, shared by the pane's heading and the pane. */
export const useReadThroughStore = create<ReadThroughStore>((set, get) => {
  const generations = new Map<string, number>();
  const bump = (folder: string) => {
    const next = (generations.get(folder) ?? 0) + 1;
    generations.set(folder, next);
    return next;
  };
  const patch = (folder: string, change: Partial<ReadThrough>) =>
    set((s) => {
      const updated = { ...(s.byFolder[folder] ?? NONE), ...change };
      // Re-insert at tail so closed eviction behaves as LRU.
      const rest: Record<string, ReadThrough> = {};
      for (const [k, v] of Object.entries(s.byFolder)) if (k !== folder) rest[k] = v;
      rest[folder] = updated;
      return { byFolder: trimClosed(rest) };
    });
  return {
    byFolder: {},
    show: (folder, open) => {
      patch(folder, { open });
      const now = get().byFolder[folder];
      if (open && !now.walk && !now.reading) void get().read(folder);
    },
    read: async (folder) => {
      if (get().byFolder[folder]?.reading) return;
      const gen = bump(folder);
      patch(folder, { reading: true, problem: null });
      try {
        const result = await window.feynest.project.readThrough(folder);
        if (generations.get(folder) !== gen) return;
        patch(folder, result.ok ? { walk: result.walk, stale: false } : { problem: result });
      } catch (error) {
        if (generations.get(folder) !== gen) return;
        patch(folder, { problem: { ok: false, reason: "failed", error: error instanceof Error ? error.message : String(error) } });
      } finally {
        if (generations.get(folder) === gen) patch(folder, { reading: false });
      }
      if (generations.get(folder) !== gen) return;
      // It may have been edited while it was being read.
      await get().recheck(folder);
    },
    recheck: async (folder) => {
      const walk = get().byFolder[folder]?.walk;
      if (!walk) return;
      const gen = generations.get(folder) ?? 0;
      const current = await window.feynest.project.readThroughCurrent(folder, walk.key).catch(() => null);
      if (current !== null && (generations.get(folder) ?? 0) === gen && get().byFolder[folder]?.walk === walk) patch(folder, { stale: !current });
    },
    forget: (folder) => {
      bump(folder);
      set((s) => {
        if (!(folder in s.byFolder)) return s;
        const next = { ...s.byFolder };
        delete next[folder];
        return { byFolder: next };
      });
    },
    prune: (keep) => {
      set((s) => {
        const next = trimClosed(s.byFolder, keep);
        for (const folder of Object.keys(s.byFolder)) {
          if (!(folder in next)) bump(folder);
        }
        return { byFolder: next };
      });
    },
  };
});
