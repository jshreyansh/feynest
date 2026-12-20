import { create } from "zustand";

/**
 * What's in the pane over the canvas, beside the panels on the left, never
 * inside the manager's chat: the workdesk's tasks, a note, a finished session
 * to read, or one of a folder's views (its changes, history or memory, by tool
 * id). In the grid the same things are tabs.
 */
export type CanvasPage = "tasks" | "usage" | "note" | "session" | "tool";

interface CanvasPageStore {
  page: CanvasPage | null;
  /** For "tool": which folder view (see actions/folderTools). */
  toolId: string | null;
  /** For "note": which sticky. */
  noteId: string | null;
  /** Folder tool (e.g. Files) that yielded the pane to a file opened from it. */
  returnToolId: string | null;
  open: (page: "tasks" | "usage" | "session") => void;
  openTool: (toolId: string) => void;
  openNote: (noteId: string) => void;
  /** Hide the page so a file can take the pane, optionally remembering where to return. */
  yieldToFile: (returnToolId?: string | null) => void;
  clearReturnTool: () => void;
  close: () => void;
}

export const useCanvasPageStore = create<CanvasPageStore>((set) => ({
  page: null,
  toolId: null,
  noteId: null,
  returnToolId: null,
  open: (page) => set({ page, toolId: null, noteId: null, returnToolId: null }),
  openTool: (toolId) => set({ page: "tool", toolId, noteId: null, returnToolId: null }),
  openNote: (noteId) => set({ page: "note", noteId, toolId: null, returnToolId: null }),
  yieldToFile: (returnToolId = null) => set({ page: null, toolId: null, noteId: null, returnToolId }),
  clearReturnTool: () => set((s) => (s.returnToolId ? { returnToolId: null } : s)),
  close: () => set({ page: null, toolId: null, noteId: null, returnToolId: null }),
}));
