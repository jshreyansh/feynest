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

interface ReadThroughStore {
  byFolder: Record<string, ReadThrough>;
  show: (folder: string, open: boolean) => void;
  read: (folder: string) => Promise<void>;
  /** Asks whether what's written still fits the folder. */
  recheck: (folder: string) => Promise<void>;
}

/** A folder's read-through of its changes, shared by the pane's heading and the pane. */
export const useReadThroughStore = create<ReadThroughStore>((set, get) => {
  const patch = (folder: string, change: Partial<ReadThrough>) =>
    set((s) => ({ byFolder: { ...s.byFolder, [folder]: { ...(s.byFolder[folder] ?? NONE), ...change } } }));
  return {
    byFolder: {},
    show: (folder, open) => {
      patch(folder, { open });
      const now = get().byFolder[folder];
      if (open && !now.walk && !now.reading) void get().read(folder);
    },
    read: async (folder) => {
      if (get().byFolder[folder]?.reading) return;
      patch(folder, { reading: true, problem: null });
      try {
        const result = await window.feynest.project.readThrough(folder);
        patch(folder, result.ok ? { walk: result.walk, stale: false } : { problem: result });
      } catch (error) {
        patch(folder, { problem: { ok: false, reason: "failed", error: error instanceof Error ? error.message : String(error) } });
      } finally {
        patch(folder, { reading: false });
      }
      // It may have been edited while it was being read.
      await get().recheck(folder);
    },
    recheck: async (folder) => {
      const walk = get().byFolder[folder]?.walk;
      if (!walk) return;
      const current = await window.feynest.project.readThroughCurrent(folder, walk.key).catch(() => null);
      if (current !== null && get().byFolder[folder]?.walk === walk) patch(folder, { stale: !current });
    },
  };
});
