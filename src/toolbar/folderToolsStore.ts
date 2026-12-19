import { create } from "zustand";

export type FolderToolsLayout = "strip" | "rows";
const STORAGE_KEY = "feynest.nav.folderToolsLayout.v1";

export function loadFolderToolsLayout(): FolderToolsLayout {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) === "rows" ? "rows" : "strip";
  } catch {
    return "strip";
  }
}

export function saveFolderToolsLayout(layout: FolderToolsLayout): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, layout);
  } catch {
    // Storage full or blocked: the choice still holds for this session.
  }
}

/** One preference for every folder, kept on this machine like folder pins. */
export const useFolderToolsStore = create<{
  layout: FolderToolsLayout;
  setLayout: (layout: FolderToolsLayout) => void;
}>((set) => ({
  layout: loadFolderToolsLayout(),
  setLayout: (layout) => {
    saveFolderToolsLayout(layout);
    set({ layout });
  },
}));
