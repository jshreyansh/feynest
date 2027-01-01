import { activateCardInScene, activateTerminalInScene, clearSceneFocusAndSelection } from "../actions/sceneSelectionActions";
import { afterClosingFileEditor, openFileInView, openPastSession } from "../actions/openSession";
import { toggleTerminalMinimizeInScene } from "../actions/terminalSceneActions";
import { useBrowserCardStore } from "../stores/browserCardStore";
import { useChatDockStore } from "../stores/chatDockStore";
import { useFileTileStore } from "../stores/fileTileStore";
import { findTerminalById, useProjectStore } from "../stores/projectStore";
import { useRecordPlaceStore } from "../stores/recordPlaceStore";
import { currentGridNode, useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { useCanvasPageStore } from "../stores/canvasPageStore";
import { useCanvasStore } from "../stores/canvasStore";
import { useSessionStore } from "../stores/sessionStore";
import { openTask, showTaskOnCanvas } from "../tasks/taskActions";
import { useTaskStore } from "../tasks/taskStore";
import { goToNote } from "../board/notes";
import { flyToBounds, panToTerminal } from "../utils/panToTerminal";
import { canvasFocusedNode } from "./canvasFocus";

export type FullScreenNodeTarget =
  | { kind: "terminal"; id: string; projectId?: string; worktreeId?: string }
  | { kind: "browser"; id: string }
  | { kind: "file"; path: string }
  | { kind: "task"; id: string }
  | { kind: "note"; id: string };

/**
 * Open any canvas node directly full-screen in Grid mode.
 * Used by node header expand buttons, zoomed-out far labels, and double-click
 * gestures so every node type behaves identically.
 */
export function openNodeFullScreen(target: FullScreenNodeTarget): void {
  const dock = useChatDockStore.getState();
  if (dock.open && dock.placement === "full") dock.setPlacement("dock");

  const page = useCanvasPageStore.getState();
  if (page.page) page.close();
  if (useCanvasStore.getState().fileEditorPath) {
    useCanvasStore.getState().closeFileEditor();
  }

  const view = useWorkdeskViewStore.getState();
  switch (target.kind) {
    case "terminal": {
      const found =
        target.projectId && target.worktreeId
          ? (() => {
              const hit = findTerminalById(useProjectStore.getState().projects, target.id);
              return hit ?? { projectId: target.projectId, worktreeId: target.worktreeId, terminal: null };
            })()
          : findTerminalById(useProjectStore.getState().projects, target.id);
      if (found) {
        if (found.terminal?.minimized) {
          toggleTerminalMinimizeInScene(found.projectId, found.worktreeId, target.id);
        }
        activateTerminalInScene(found.projectId, found.worktreeId, target.id, { focusInput: false });
      }
      view.showGrid({ kind: "terminal", id: target.id });
      return;
    }
    case "browser": {
      activateCardInScene(`browser:${target.id}`);
      view.showGrid({ kind: "browser", id: target.id });
      return;
    }
    case "file": {
      view.setMode("grid");
      view.openFile(target.path);
      return;
    }
    case "task": {
      view.setMode("grid");
      openTask(target.id);
      return;
    }
    case "note": {
      view.showGrid({ kind: "note", id: target.id });
      return;
    }
  }
}

/**
 * Switching between the canvas and the grid keeps you on the same node:
 * the node you're on in the canvas opens as the grid's tab, and the tab
 * open in the grid is the node you're on back in the canvas. With nothing
 * chosen in the canvas the grid opens on the overview; from the overview
 * the canvas opens with nothing chosen.
 */

/** The grid, on the node you're on in the canvas; with none, the overview. */
export function showGridOnFocusedNode(): void {
  // What's open in the pane comes along as the grid's tab: All tasks, a
  // finished chat, or a file.
  const page = useCanvasPageStore.getState();
  const view = useWorkdeskViewStore.getState();
  if (page.page === "tasks") {
    page.close();
    view.setMode("grid");
    view.openTasks();
    return;
  }
  if (page.page === "usage") {
    page.close();
    view.setMode("grid");
    view.openUsage();
    return;
  }
  if (page.page === "tool" && page.toolId) {
    const toolId = page.toolId;
    page.close();
    view.setMode("grid");
    view.openTool(toolId);
    return;
  }
  const sessionFile = page.page === "session" ? useSessionStore.getState().replayTimeline?.filePath : undefined;
  if (sessionFile) {
    page.close();
    view.setMode("grid");
    view.openSession(sessionFile);
    return;
  }
  const filePath = useCanvasStore.getState().fileEditorPath;
  if (filePath) {
    afterClosingFileEditor(() => {
      view.setMode("grid");
      view.openFile(filePath);
    });
    return;
  }
  if (page.page === "note" && page.noteId) {
    const id = page.noteId;
    page.close();
    view.showGrid({ kind: "note", id });
    return;
  }
  const focused = canvasFocusedNode();
  if (focused?.kind === "task") {
    view.setMode("grid");
    openTask(focused.id);
    return;
  }
  view.showGrid(focused);
}

/** The canvas, on the node you're on in the grid (its open tab, or a panel): focused, or selected, and in view. */
export async function showOpenNodeOnCanvas(): Promise<void> {
  const view = useWorkdeskViewStore.getState();
  const node = currentGridNode(view);
  if (!node) {
    view.setMode("canvas");
    clearSceneFocusAndSelection();
    return;
  }
  switch (node.kind) {
    // A past session or a file: the canvas, with it in the reader or the editor.
    case "session":
      view.setMode("canvas");
      openPastSession(node.id);
      return;
    case "file": {
      const existingTile = Object.values(useFileTileStore.getState().tiles).find((t) => t.path === node.id);
      if (existingTile) {
        view.setMode("canvas");
        useCanvasStore.getState().closeFileEditor();
        flyToBounds(existingTile.x, existingTile.y, existingTile.w, existingTile.h);
        return;
      }
      view.setMode("canvas");
      openFileInView(node.id);
      return;
    }
    // A folder's changes, history or memory: the pane.
    case "tool":
      view.setMode("canvas");
      useCanvasPageStore.getState().openTool(node.id);
      return;
    // All the tasks: if the active task has a tile on the canvas, fly to it;
    // otherwise open the tasks page beside the canvas.
    case "tasks": {
      const openTaskId = useTaskStore.getState().openTask;
      if (openTaskId && openTaskId in useRecordPlaceStore.getState().places) {
        showTaskOnCanvas(openTaskId);
        return;
      }
      view.setMode("canvas");
      useCanvasPageStore.getState().open("tasks");
      return;
    }
    case "usage":
      view.setMode("canvas");
      useCanvasPageStore.getState().open("usage");
      return;
    case "terminal":
      view.setMode("canvas");
      // Focuses and selects it too.
      panToTerminal(node.id);
      return;
    case "browser": {
      view.setMode("canvas");
      activateCardInScene(`browser:${node.id}`);
      const data = useBrowserCardStore.getState().cards[node.id];
      if (data) flyToBounds(data.x, data.y, data.w, data.h);
      return;
    }
    case "note":
      view.setMode("canvas");
      goToNote(node.id);
      return;
  }
}

/** The view button, its shortcut and the command palette. */
export function toggleWorkdeskMode(): void {
  if (useWorkdeskViewStore.getState().mode === "grid") void showOpenNodeOnCanvas();
  else showGridOnFocusedNode();
}
