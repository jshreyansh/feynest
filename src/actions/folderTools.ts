import { useMemoryFocus } from "../components/memory/memoryFocus";
import { requestCloseFileEditor } from "./openSession";
import { useCanvasPageStore } from "../stores/canvasPageStore";
import { useCanvasStore } from "../stores/canvasStore";
import { usePaneStore } from "../stores/paneStore";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { useProjectStore } from "../stores/projectStore";

/**
 * A folder's own views that you read: its changes (one file's diff
 * opened first, or all of them), its git history, its memory and its
 * artifacts (docs/architecture/artifacts.md). On the
 * canvas they open in the pane; in the grid, as a tab.
 */
export type FolderToolKind = "files" | "changes" | "history" | "memory" | "activity" | "artifacts";

export interface FolderTool {
  kind: FolderToolKind;
  /** The folder (or worktree) path. */
  path: string;
  /** For changes: the file (relative to the folder) to open first. */
  focus?: string;
}

const KINDS: readonly FolderToolKind[] = ["files", "changes", "history", "memory", "activity", "artifacts"];

export function folderToolId(tool: FolderTool): string {
  return `${tool.kind}:${tool.path}${tool.focus ? `#${tool.focus}` : ""}`;
}

export function parseFolderToolId(id: string): FolderTool | null {
  const colon = id.indexOf(":");
  if (colon < 0) return null;
  const kind = id.slice(0, colon) as FolderToolKind;
  if (!KINDS.includes(kind)) return null;
  const rest = id.slice(colon + 1);
  const hash = kind === "changes" ? rest.indexOf("#") : -1;
  const path = hash < 0 ? rest : rest.slice(0, hash);
  if (!path) return null;
  return hash < 0 ? { kind, path } : { kind, path, focus: rest.slice(hash + 1) };
}

/** The workdesk's own memory (about you, its handover, what waits for review) opens as a memory tool on this path. */
export const WORKDESK_MEMORY_PREFIX = "workdesk:";

export function workdeskMemoryTool(workdeskId: string): FolderTool {
  return { kind: "memory", path: `${WORKDESK_MEMORY_PREFIX}${workdeskId}` };
}

/** The workdesk's Activity (what happened, by recorded task) opens as a tool on the same path. */
export function workdeskActivityTool(workdeskId: string): FolderTool {
  return { kind: "activity", path: `${WORKDESK_MEMORY_PREFIX}${workdeskId}` };
}

/** The workdesk's artifacts, every folder's and those not in one, open as an artifacts tool on the same path. */
export function workdeskArtifactsTool(workdeskId: string): FolderTool {
  return { kind: "artifacts", path: `${WORKDESK_MEMORY_PREFIX}${workdeskId}` };
}

export function openFolderTool(tool: FolderTool): void {
  if (tool.kind === "activity") {
    useMemoryFocus.getState().showHistory();
    tool = { ...tool, kind: "memory" };
  }
  const id = folderToolId(tool);
  const view = useWorkdeskViewStore.getState();
  if (view.mode === "grid") {
    view.openTool(id);
    return;
  }
  useCanvasPageStore.getState().clearReturnTool();
  requestCloseFileEditor();
  useCanvasStore.getState().closeSessionsOverlay();
  usePaneStore.getState().setAside(false);
  useCanvasPageStore.getState().openTool(id);
}

/**
 * The folder you're working in: the focused terminal's, else the last one a
 * panel was opened on, else the workdesk's first folder.
 */
export function currentFolderPath(): string | null {
  const { projects, panelWorktreeId } = useProjectStore.getState();
  for (const p of projects) for (const w of p.worktrees) if (w.terminals.some((t) => t.focused)) return w.path;
  for (const p of projects) for (const w of p.worktrees) if (w.id === panelWorktreeId) return w.path;
  const first = projects[0];
  return (first?.worktrees.find((w) => w.isPrimary) ?? first?.worktrees[0])?.path ?? first?.path ?? null;
}

/** A folder's Files pane (or tab in Grid). */
export function revealFolderFiles(path: string | null = currentFolderPath()): void {
  if (!path) return;
  openFolderTool({ kind: "files", path });
}

/**
 * Where the old Files / Diff / Git / Memory panel's entry points (the command
 * palette, search, a tile's folder label) open in the pane (a tab in Grid).
 */
export function openFolderPlace(place: "files" | "diff" | "git" | "memory", path: string | null = currentFolderPath()): void {
  if (!path) return;
  if (place === "files") return revealFolderFiles(path);
  openFolderTool({ kind: place === "diff" ? "changes" : place === "git" ? "history" : "memory", path });
}
