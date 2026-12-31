import { parseFolderToolId, WORKDESK_MEMORY_PREFIX } from "./actions/folderTools";
import { terminalName } from "./actions/terminalLookup";
import { noteById } from "./board/noteStore";
import { getTranslations } from "./i18n/useT";
import { useBoardStore } from "./stores/boardStore";
import { useBrowserCardStore } from "./stores/browserCardStore";
import { useCanvasPageStore } from "./stores/canvasPageStore";
import { useCanvasRegistryStore } from "./stores/canvasRegistryStore";
import { useCanvasStore } from "./stores/canvasStore";
import { useChatDockStore } from "./stores/chatDockStore";
import { useLocaleStore } from "./stores/localeStore";
import { usePaneStore } from "./stores/paneStore";
import { useProjectStore } from "./stores/projectStore";
import { useSessionStore } from "./stores/sessionStore";
import { currentGridNode, useWorkdeskViewStore } from "./stores/workdeskViewStore";
import { useWorkspaceStore } from "./stores/workspaceStore";
import {
  formatWindowTitle,
  getWorkspaceBaseName,
  pathBaseName,
  urlHostLabel,
} from "./titleModel";

export { formatWindowTitle, getWorkspaceBaseName };

function folderToolLabel(toolId: string | null): string | null {
  if (!toolId) return null;
  const tool = parseFolderToolId(toolId);
  if (!tool) return null;
  const t = getTranslations();
  if (tool.kind === "activity") return t.mem_title;
  if (tool.kind === "memory" && tool.path.startsWith(WORKDESK_MEMORY_PREFIX)) return t.mem_title;
  if (tool.kind === "artifacts" && tool.path.startsWith(WORKDESK_MEMORY_PREFIX)) return t.art.title;
  const folder = tool.path.split(/[\\/]/).filter(Boolean).pop() ?? tool.path;
  const what =
    tool.kind === "files"
      ? t.nav_files
      : tool.kind === "changes"
        ? t.nav_changes
        : tool.kind === "history"
          ? t.nav_history
          : tool.kind === "artifacts"
            ? t.art.title
            : t.nav_memory;
  return `${what} · ${folder}`;
}

function resolveCurrentViewAndDetail(managerTerminalId: string | null): {
  viewLabel: string;
  detailLabel: string | null;
} {
  const t = getTranslations();
  const chatDock = useChatDockStore.getState();
  if (chatDock.open && chatDock.placement === "full") {
    return { viewLabel: t.project_chat_title, detailLabel: null };
  }

  const workdeskView = useWorkdeskViewStore.getState();
  if (workdeskView.mode === "grid") {
    const node = currentGridNode(workdeskView);
    if (!node) return { viewLabel: t.nav_view_grid, detailLabel: null };
    let detailLabel: string | null = null;
    if (node.kind === "tasks") {
      detailLabel = t.tb.navTasks;
    } else if (node.kind === "usage") {
      detailLabel = t.usage_title;
    } else if (node.kind === "tool") {
      detailLabel = folderToolLabel(node.id);
    } else if (node.kind === "file") {
      detailLabel = pathBaseName(node.id);
    } else if (node.kind === "note") {
      detailLabel = noteById(node.id)?.title ?? t.tb.noteLabel;
    } else if (node.kind === "session") {
      const tab = workdeskView.sessionTabs.find((s) => s.id === node.id);
      detailLabel = tab?.title?.trim() || pathBaseName(node.id) || t.nav_page_session;
    } else if (node.kind === "terminal") {
      detailLabel = node.id === managerTerminalId ? t.project_chat_title : terminalName(node.id);
    } else if (node.kind === "browser") {
      const card = useBrowserCardStore.getState().cards[node.id];
      detailLabel = card?.title?.trim() || urlHostLabel(card?.url);
    }
    return { viewLabel: t.nav_view_grid, detailLabel };
  }

  const paneAside = usePaneStore.getState().aside;
  if (paneAside) {
    return { viewLabel: t.nav_view_canvas, detailLabel: null };
  }

  const canvasPage = useCanvasPageStore.getState();
  if (canvasPage.page) {
    let detailLabel: string | null = null;
    if (canvasPage.page === "tasks") {
      detailLabel = t.tb.navTasks;
    } else if (canvasPage.page === "usage") {
      detailLabel = t.usage_title;
    } else if (canvasPage.page === "note") {
      detailLabel = (canvasPage.noteId ? noteById(canvasPage.noteId)?.title : null) ?? t.tb.noteLabel;
    } else if (canvasPage.page === "tool") {
      detailLabel = folderToolLabel(canvasPage.toolId);
    } else if (canvasPage.page === "session") {
      const session = useSessionStore.getState();
      if (session.liveChatTerminalId) {
        detailLabel = terminalName(session.liveChatTerminalId) ?? t.nav_page_session;
      } else {
        const prompt = session.replayTimeline?.events.find((e) => e.type === "user_prompt")?.textPreview;
        detailLabel = prompt?.trim() || t.nav_page_session;
      }
    }
    return { viewLabel: t.nav_view_canvas, detailLabel };
  }

  const fileEditorPath = useCanvasStore.getState().fileEditorPath;
  if (fileEditorPath) {
    return { viewLabel: t.nav_view_canvas, detailLabel: pathBaseName(fileEditorPath) };
  }

  return { viewLabel: t.nav_view_canvas, detailLabel: null };
}

let shown: string | null = null;

export function updateWindowTitle() {
  const { workspacePath, dirty } = useWorkspaceStore.getState();
  const { canvases, activeCanvasId } = useCanvasRegistryStore.getState();
  const activeCanvas = canvases.find((c) => c.id === activeCanvasId) ?? null;
  const { viewLabel, detailLabel } = resolveCurrentViewAndDetail(
    activeCanvas?.workspaceManagerTerminalId ?? null,
  );
  const title = formatWindowTitle({
    workdeskName: activeCanvas?.name,
    workspacePath,
    dirty,
    viewLabel,
    detailLabel,
  });
  // Asked on every relevant store change; skip IPC when unchanged.
  if (title === shown) return;
  shown = title;
  void window.feynest?.workspace.setTitle(title);
}

/**
 * Keeps the native window title synced with the active workdesk and view
 * without firing on high-frequency canvas viewport pans.
 */
export function subscribeWindowTitle(): () => void {
  const unsubs = [
    useWorkspaceStore.subscribe((state, prev) => {
      if (state.workspacePath !== prev.workspacePath || state.dirty !== prev.dirty) {
        updateWindowTitle();
      }
    }),
    useCanvasRegistryStore.subscribe((state, prev) => {
      if (state.activeCanvasId !== prev.activeCanvasId || state.canvases !== prev.canvases) {
        updateWindowTitle();
      }
    }),
    useWorkdeskViewStore.subscribe((state, prev) => {
      if (
        state.mode !== prev.mode ||
        state.openNode !== prev.openNode ||
        state.focusedPanel !== prev.focusedPanel ||
        state.sessionTabs !== prev.sessionTabs
      ) {
        updateWindowTitle();
      }
    }),
    useCanvasPageStore.subscribe((state, prev) => {
      if (
        state.page !== prev.page ||
        state.toolId !== prev.toolId ||
        state.noteId !== prev.noteId
      ) {
        updateWindowTitle();
      }
    }),
    useChatDockStore.subscribe((state, prev) => {
      if (state.open !== prev.open || state.placement !== prev.placement) {
        updateWindowTitle();
      }
    }),
    usePaneStore.subscribe((state, prev) => {
      if (state.aside !== prev.aside) updateWindowTitle();
    }),
    useCanvasStore.subscribe((state, prev) => {
      if (state.fileEditorPath !== prev.fileEditorPath) updateWindowTitle();
    }),
    useLocaleStore.subscribe((state, prev) => {
      if (state.locale !== prev.locale || state.loadedDictionaries !== prev.loadedDictionaries) {
        updateWindowTitle();
      }
    }),
    useProjectStore.subscribe((state, prev) => {
      if (state.projects === prev.projects) return;
      const view = useWorkdeskViewStore.getState();
      const node = view.mode === "grid" ? currentGridNode(view) : null;
      if (node?.kind === "terminal" || useCanvasPageStore.getState().page === "session") {
        updateWindowTitle();
      }
    }),
    useBrowserCardStore.subscribe((state, prev) => {
      if (state.cards === prev.cards) return;
      const view = useWorkdeskViewStore.getState();
      const node = view.mode === "grid" ? currentGridNode(view) : null;
      if (node?.kind === "browser") updateWindowTitle();
    }),
    useBoardStore.subscribe((state, prev) => {
      if (state.elements === prev.elements) return;
      const view = useWorkdeskViewStore.getState();
      const node = view.mode === "grid" ? currentGridNode(view) : null;
      if (node?.kind === "note" || useCanvasPageStore.getState().page === "note") {
        updateWindowTitle();
      }
    }),
    useSessionStore.subscribe((state, prev) => {
      if (
        state.replayTimeline === prev.replayTimeline &&
        state.liveChatTerminalId === prev.liveChatTerminalId
      ) {
        return;
      }
      if (useCanvasPageStore.getState().page === "session") updateWindowTitle();
    }),
  ];

  updateWindowTitle();
  return () => {
    for (const off of unsubs) off();
  };
}
