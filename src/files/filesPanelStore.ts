import { create } from "zustand";
import { columnPaths } from "./filesPanelModel";

export interface FilesPanelSessionState {
  navigation: { history: string[]; index: number };
  expanded: string[];
  selected: string | null;
  query: string;
  changedOnly: boolean;
}

export function normalizeFilesRoot(root: string): string {
  return root.replace(/\/+$/, "") || "/";
}

export function createInitialFilesPanelState(root: string): FilesPanelSessionState {
  const normalized = normalizeFilesRoot(root);
  return {
    navigation: { history: [normalized], index: 0 },
    expanded: [],
    selected: null,
    query: "",
    changedOnly: false,
  };
}

/**
 * Ensures any persisted navigation state stays anchored within `root`
 * (e.g. if a path became invalid or empty).
 */
export function sanitizeFilesPanelState(root: string, state: FilesPanelSessionState | undefined): FilesPanelSessionState {
  const normalized = normalizeFilesRoot(root);
  if (!state) return createInitialFilesPanelState(normalized);
  const history = state.navigation.history
    .map((p) => columnPaths(normalized, p).at(-1) ?? normalized)
    .filter(Boolean);
  const safeHistory = history.length > 0 ? history : [normalized];
  const safeIndex = Math.max(0, Math.min(state.navigation.index, safeHistory.length - 1));
  return {
    ...state,
    navigation: { history: safeHistory, index: safeIndex },
  };
}

interface FilesPanelStore {
  byRoot: Record<string, FilesPanelSessionState>;
  updateRoot: (root: string, updater: (prev: FilesPanelSessionState) => FilesPanelSessionState) => void;
  resetRoot: (root: string) => void;
  resetAll: () => void;
}

export const useFilesPanelStore = create<FilesPanelStore>((set) => ({
  byRoot: {},
  updateRoot: (root, updater) => {
    const key = normalizeFilesRoot(root);
    set((s) => {
      const prev = sanitizeFilesPanelState(key, s.byRoot[key]);
      const next = sanitizeFilesPanelState(key, updater(prev));
      return { byRoot: { ...s.byRoot, [key]: next } };
    });
  },
  resetRoot: (root) => {
    const key = normalizeFilesRoot(root);
    set((s) => {
      if (!(key in s.byRoot)) return s;
      const { [key]: _gone, ...byRoot } = s.byRoot;
      return { byRoot };
    });
  },
  resetAll: () => set({ byRoot: {} }),
}));
