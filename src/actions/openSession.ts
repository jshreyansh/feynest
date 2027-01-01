import { useCanvasStore } from "../stores/canvasStore";
import { useSessionStore } from "../stores/sessionStore";
import { useChatDockStore } from "../stores/chatDockStore";
import { showsInGrid, useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { useCanvasPageStore } from "../stores/canvasPageStore";
import { usePaneStore } from "../stores/paneStore";
import { panToTerminal } from "../utils/panToTerminal";
import { terminalHoldingSession } from "./sessionResume";
import { findTerminal } from "./terminalLookup";
import { flyToChatTile } from "./chatTileFocus";
import { glowNode } from "../utils/motion";

/**
 * Opening a session from history, search or the session list. In the
 * workdesk view's grid it opens as a tab of its own, so several can be
 * read and continued side by side; on the canvas, in the pane beside the
 * panels, never in the manager's place.
 */
export function openPastSession(filePath: string): void {
  const view = useWorkdeskViewStore.getState();
  if (view.mode === "grid") {
    view.openSession(filePath);
    return;
  }
  void useSessionStore.getState().loadReplay(filePath);
  useCanvasPageStore.getState().open("session");
}

/** A file from Files, Memory or search: a tab in the grid, the editor drawer on the canvas. */
export function openFileInView(filePath: string): void {
  const view = useWorkdeskViewStore.getState();
  if (view.mode === "grid") {
    view.openFile(filePath);
    return;
  }
  const canvasPage = useCanvasPageStore.getState();
  const returnToolId =
    canvasPage.page === "tool" && canvasPage.toolId?.startsWith("files:")
      ? canvasPage.toolId
      : null;
  canvasPage.yieldToFile(returnToolId);
  useCanvasStore.getState().openFileEditor(filePath);
}

/**
 * A live chat picked in the list beside the manager's chat. That panel is
 * the manager's alone: on the canvas the chat's tile is flown to and
 * focused; in the grid it opens as its tab.
 */
export function openListedLiveChat(terminalId: string): void {
  // Full screen is the chat alone: going to something else docks it again.
  const dock = useChatDockStore.getState();
  if (dock.open && dock.placement === "full") dock.setPlacement("dock");
  const view = useWorkdeskViewStore.getState();
  if (view.mode === "grid") {
    view.setOpenNode({ kind: "terminal", id: terminalId });
    return;
  }
  if (findTerminal(terminalId)?.terminal.chatMode) flyToChatTile(terminalId);
  else panToTerminal(terminalId);
  // Once there, it glows for a moment, so your eye lands on it.
  glowNode(`terminal:${terminalId}`, 380);
}

/**
 * A finished session picked in the list: read, never in the manager's
 * place. A tile already holding it is flown to; in the grid it opens as a
 * tab; on the canvas, in the pane beside the manager's chat, where its
 * Continue picks it up as a chat of its own. Nothing starts by clicking.
 */
export function openListedPastSession(entry: { filePath: string; sessionId: string }): void {
  const holding = terminalHoldingSession(entry.sessionId);
  if (holding) {
    openListedLiveChat(holding);
    return;
  }
  const view = useWorkdeskViewStore.getState();
  if (view.mode === "grid") {
    view.openSession(entry.filePath);
    return;
  }
  void useSessionStore.getState().loadReplay(entry.filePath);
  useCanvasPageStore.getState().open("session");
}

export const REQUEST_CLOSE_FILE_EDITOR_EVENT = "feynest:request-close-file-editor";

export interface CloseFileEditorEventDetail {
  handled?: Promise<boolean>;
}

/**
 * Closes the canvas file editor through the mounted drawer's normal close path
 * (preserving its unsaved-changes confirmation), falling back to closing the
 * store state directly when the drawer is not mounted. Resolves `false` if the
 * user chose to keep editing unsaved changes.
 */
export function requestCloseFileEditor(): Promise<boolean> {
  if (!useCanvasStore.getState().fileEditorPath) return Promise.resolve(true);
  if (typeof window !== "undefined") {
    const detail: CloseFileEditorEventDetail = {};
    const event = new CustomEvent<CloseFileEditorEventDetail>(REQUEST_CLOSE_FILE_EDITOR_EVENT, {
      cancelable: true,
      detail,
    });
    window.dispatchEvent(event);
    if (detail.handled) return detail.handled;
    if (event.defaultPrevented) return Promise.resolve(!useCanvasStore.getState().fileEditorPath);
  }
  useCanvasStore.getState().closeFileEditor();
  return Promise.resolve(true);
}

/**
 * Runs `next` synchronously when no canvas file editor is open (or no mounted
 * drawer intercepts); otherwise awaits the drawer's single dirty-checked close
 * and proceeds only if the file actually closed.
 */
export function afterClosingFileEditor(next: () => void): void {
  if (!useCanvasStore.getState().fileEditorPath) {
    next();
    return;
  }
  useCanvasPageStore.getState().clearReturnTool();
  if (typeof window !== "undefined") {
    const detail: CloseFileEditorEventDetail = {};
    const event = new CustomEvent<CloseFileEditorEventDetail>(REQUEST_CLOSE_FILE_EDITOR_EVENT, {
      cancelable: true,
      detail,
    });
    window.dispatchEvent(event);
    if (detail.handled) {
      void detail.handled.then((closed) => {
        if (closed) next();
      });
      return;
    }
    if (event.defaultPrevented) {
      if (!useCanvasStore.getState().fileEditorPath) next();
      return;
    }
  }
  useCanvasStore.getState().closeFileEditor();
  next();
}

/** All the tasks: a tab in the grid, a page beside the panels on the canvas. */
export function openAllTasks(): void {
  const view = useWorkdeskViewStore.getState();
  if (view.mode === "grid") {
    view.openTasks();
    return;
  }
  afterClosingFileEditor(() => {
    useCanvasStore.getState().closeSessionsOverlay();
    usePaneStore.getState().setAside(false);
    useCanvasPageStore.getState().open("tasks");
  });
}

/** Whether Usage is currently shown (its grid tab, or its canvas pane). */
export function isUsageOpen(): boolean {
  const view = useWorkdeskViewStore.getState();
  if (view.mode === "grid") return showsInGrid(view, (n) => n.kind === "usage");
  return useCanvasPageStore.getState().page === "usage";
}

/** Usage & connected sign-ins: a tab in the grid, a page beside the panels on the canvas. */
export function openUsage(): void {
  const dock = useChatDockStore.getState();
  if (dock.open && dock.placement === "full") dock.setPlacement("dock");
  const view = useWorkdeskViewStore.getState();
  if (view.mode === "grid") {
    view.openUsage();
    return;
  }
  afterClosingFileEditor(() => {
    useCanvasStore.getState().closeSessionsOverlay();
    usePaneStore.getState().setAside(false);
    useCanvasPageStore.getState().open("usage");
  });
}

/** Toggle Usage: opens it when hidden, puts it away when currently shown. */
export function toggleUsage(): void {
  const view = useWorkdeskViewStore.getState();
  if (view.mode === "grid") {
    if (view.openNode?.kind === "usage") {
      view.setOpenNode(null);
    } else if (isUsageOpen()) {
      // In a panel of its own: put away, its place goes too.
      view.closeUsage();
    } else {
      openUsage();
    }
    return;
  }
  if (useCanvasPageStore.getState().page === "usage") {
    useCanvasPageStore.getState().close();
  } else {
    openUsage();
  }
}
