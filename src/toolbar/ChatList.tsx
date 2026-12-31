import { openFileInView } from "../actions/openSession";
import { openFolderTool } from "../actions/folderTools";
import { allocateWorktreePort, normalizeFolderKey, scriptSupportsPreviewPort } from "../../shared/folder-config";
import { useFolderConfigStore } from "../stores/folderConfigStore";
import {
  mergeWorktreeWithConfirm,
  openWorktreePreviewBrowser,
  removeWorktreeWithLifecycle,
  resolveDefaultAgentLaunch,
  runFolderScript,
} from "../actions/folderLifecycle";
import { dockEntry, startWorker } from "./dockEntries";
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { findAgentAdapter, isAgentTerminalType } from "../../shared/agent-adapters";
import { usePastSessions } from "./usePastSessions";
import { loadHiddenSessions, persistHiddenSessions } from "../components/SessionsPanel";
import { ContextMenu } from "../components/ContextMenu";
import { useEditorItems } from "../editors/useEditorItems";
import { createTerminalInScene, closeTerminalInScene, toggleTerminalStarredInScene } from "../actions/terminalSceneActions";
import { useChatHandoffStore } from "../actions/chatHandoff";
import { useComposerStore } from "../stores/composerStore";
import { loadPinnedFolders, orderFoldersByPin, subscribePinnedFolders } from "./folderPinModel";
import { useT } from "../i18n/useT";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useChatDockStore } from "../stores/chatDockStore";
import { useProjectStore } from "../stores/projectStore";
import { agentIcon } from "./agentIcons";
import { chatTitle, duration, stamp, type ChatHistoryEntry } from "./chatHistoryModel";
import { groupContentMatches, searchFiles, type ContentFileGroup, type FileSearchFolder, type FileSearchHit } from "./fileSearchModel";
import { useFileRevealStore } from "../stores/fileRevealStore";
import { useWorktreeFilesStore } from "../stores/worktreeFilesStore";
import { useCloudHydration } from "../stores/cloudExecutionStore";
import { buildChatList, chatOpenedKey, liveDot, loadChatOpened, saveChatOpened, matchRanges, searchChats, threadAge, type ChatListFolder, type ChatListSource, type ChatSearchHit } from "./chatListModel";
import { WorkdeskMenu } from "./WorkdeskMenu";
import { useCanvasStore } from "../stores/canvasStore";
import { useNotificationStore } from "../stores/notificationStore";
import { addProjectFromDirectoryPath, promptAndAddProjectToScene } from "../canvas/sceneCommands";
import { recentFolders } from "../components/canvasEmptyModel";
import { useLiveTree } from "./LiveSessions";
import { useSessionStore } from "../stores/sessionStore";
import { openListedLiveChat, openListedPastSession } from "../actions/openSession";
import { useCanvasPageStore } from "../stores/canvasPageStore";
import { treeTerminals } from "./liveSessionsModel";
import { useNotes, openNote } from "../board/notes";
import { focusCanvasNode } from "../board/canvasGuide";
import { searchCanvasNotes, type CanvasNoteSearchHit } from "../../shared/canvas-guide";
import { AgentMark, ChatRow, chatMark, useChatRowInfo, useTerminalNames } from "./chatRows";
import type { CanvasTerminalItem } from "../components/sessionPanelModel";
import { FolderGlyph, NavFolder } from "./NavFolder";
import { foldKey, isListOpen, loadFolds, orderChats, saveFolds, type NavList } from "./navListModel";
import { NavRow, RowAction, StatusMark } from "./NavParts";
import { NavNotes } from "./NavNotes";
import { NavRemoteHosts } from "../remote/NavRemoteHosts";

import { useOpenAsksOnStart } from "../stores/askStore";
import { currentGridNode, useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { canSettleChat, isChatSettled, loadSettledChats, reconcileSettledChats, saveSettledChats, settleChat, unsettleChat } from "./chatSettleModel";
import { useNow } from "../tasks/useNow";

/**
 * The navigator: the manager, Tasks, then every chat on the workdesk by
 * folder. Its own panel beside the rail; a row opens on the canvas or in the
 * grid, and the list stays, so the manager chat is one click away.
 */

type Dict = ReturnType<typeof useT>;

function pastTitle(entry: ChatHistoryEntry, t: Dict): string {
  const title = chatTitle(entry.firstPrompt);
  if (title.kind === "manager") return t.chat_history_manager_session;
  if (title.kind === "pasted") return t.chat_history_pasted;
  if (title.kind === "untitled") return t.chat_history_untitled;
  return title.text;
}

const FOLDER_OPEN_STORAGE_PREFIX = "feynest-nav-folder-open:v1:";

function loadFolderOpenOverrides(workdeskId: string): Record<string, boolean> {
  if (!workdeskId) return {};
  try {
    const raw = localStorage.getItem(`${FOLDER_OPEN_STORAGE_PREFIX}${workdeskId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const out: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === "boolean") out[k] = v;
      }
      return out;
    }
  } catch {}
  return {};
}

function saveFolderOpenOverrides(workdeskId: string, overrides: Record<string, boolean>): void {
  if (!workdeskId) return;
  try {
    localStorage.setItem(`${FOLDER_OPEN_STORAGE_PREFIX}${workdeskId}`, JSON.stringify(overrides));
  } catch {}
}

export function ChatList() {
  useCloudHydration();
  const t = useT();
  const projects = useProjectStore((s) => s.projects);
  const workdeskId = useCanvasRegistryStore((s) => s.activeCanvasId ?? s.canvases[0]?.id ?? "");
  const [opened, setOpened] = useState(loadChatOpened);
  const now = useNow();
  const [settledState, setSettledState] = useState(() => ({ workdesk: workdeskId, entries: loadSettledChats(workdeskId) }));
  const restoredRef = useRef<Set<string>>(new Set());
  const settled = useMemo(() => settledState.workdesk === workdeskId ? settledState.entries : loadSettledChats(workdeskId), [settledState, workdeskId]);
  const openedKey = (id: string) => chatOpenedKey(workdeskId, id);
  const markOpened = (id: string) => setOpened((prev) => {
    const next = { ...prev, [openedKey(id)]: Date.now() };
    saveChatOpened(next);
    return next;
  });
  // Subscribe once for the whole navigator, using the same ask rules as the dock.
  useOpenAsksOnStart();
  const rowInfo = useChatRowInfo();
  const managerId = useCanvasRegistryStore(
    (s) => (s.canvases.find((c) => c.id === s.activeCanvasId) ?? s.canvases[0])?.workspaceManagerTerminalId ?? null,
  );
  const workdeskName = useCanvasRegistryStore((s) => s.canvases.find((c) => c.id === s.activeCanvasId)?.name ?? "");
  const face = useChatDockStore((s) => s.face);
  // Lit while the manager's chat is open on its own face, not just remembered.
  const managerLit = useChatDockStore((s) => s.open) && (face === "chat" || face === "roster");
  // Cards waiting in Needs you, by the rule every number uses (attention/waitingCount.ts).
  const { tree } = useLiveTree();
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  // Manual expand/collapse overrides persisted per workdesk; untouched folders
  // follow `defaultOpen` (only the active Manager's folder opens by default).
  const [openStateByDesk, setOpenStateByDesk] = useState<{ workdesk: string; overrides: Record<string, boolean> }>(() => ({
    workdesk: workdeskId,
    overrides: loadFolderOpenOverrides(workdeskId),
  }));
  const openState = useMemo(
    () => (openStateByDesk.workdesk === workdeskId ? openStateByDesk.overrides : loadFolderOpenOverrides(workdeskId)),
    [openStateByDesk, workdeskId],
  );
  const setOpenState = (updater: Record<string, boolean> | ((prev: Record<string, boolean>) => Record<string, boolean>)) => {
    setOpenStateByDesk((prev) => {
      const base = prev.workdesk === workdeskId ? prev.overrides : loadFolderOpenOverrides(workdeskId);
      const next = typeof updater === "function" ? updater(base) : updater;
      saveFolderOpenOverrides(workdeskId, next);
      return { workdesk: workdeskId, overrides: next };
    });
  };
  // Each folder's own lists: chats, terminals, worktrees and what's archived.
  const [foldState, setFoldState] = useState(() => ({ workdesk: workdeskId, folds: loadFolds(workdeskId) }));
  const folds = useMemo(() => (foldState.workdesk === workdeskId ? foldState.folds : loadFolds(workdeskId)), [foldState, workdeskId]);
  const toggleList = (folder: string, list: NavList) =>
    setFoldState((prev) => {
      const base = prev.workdesk === workdeskId ? prev.folds : loadFolds(workdeskId);
      const next = { ...base, [foldKey(folder, list)]: !isListOpen(base, folder, list) };
      saveFolds(workdeskId, next);
      return { workdesk: workdeskId, folds: next };
    });
  // The folder whose actions are unfolded, from its More menu.
  const [actionsIn, setActionsIn] = useState<string | null>(null);
  // Pinned folders stay at the top of the Navigator list (synced with Folder Settings).
  const [pinnedFolders, setPinnedFolders] = useState<string[]>(() => loadPinnedFolders());
  useEffect(() => subscribePinnedFolders(setPinnedFolders), []);
  // Context menu for chat rows.
  const [chatMenu, setChatMenu] = useState<
    | { kind: "live"; x: number; y: number; terminalId: string; title: string; projectId: string; worktreeId: string; starred?: boolean }
    | { kind: "past"; x: number; y: number; entry: ChatHistoryEntry }
    | null
  >(null);
  const editorItems = useEditorItems();
  // Asked for from elsewhere (the palette, a tile's folder label): unfold it here.
  const navRequest = useChatDockStore((s) => s.navRequest);

  const sources: ChatListSource[] = useMemo(
    () => projects.map((p) => ({ id: p.id, name: p.name, path: p.path, worktreePaths: p.worktrees.map((w) => w.path) })),
    [projects],
  );
  const dirs = useMemo(() => [...new Set(sources.flatMap((s) => [s.path, ...s.worktreePaths]))], [sources]);
  const { entries: past, remaining: remainingPast, loadingMore: loadingMorePast, loadMore: loadMorePast } = usePastSessions(dirs);
  const gitFolders = useGitFolders(projects.map((p) => p.path));

  const { types, folderOf } = useMemo(() => {
    const typeOf = new Map<string, string>();
    const projectOf = new Map<string, string>();
    for (const p of projects) {
      for (const w of p.worktrees) {
        for (const term of w.terminals) {
          typeOf.set(term.id, term.type);
          projectOf.set(term.id, p.id);
        }
      }
    }
    return { types: typeOf, folderOf: projectOf };
  }, [projects]);
  const hidden = useMemo(() => {
    const set = new Set<string>();
    if (managerId) set.add(managerId);
    for (const [id, type] of types) if (!isAgentTerminalType(type)) set.add(id);
    return set;
  }, [types, managerId]);
  const live = useMemo(() => treeTerminals(tree), [tree]);
  const shells = useMemo(() => live.filter((item) => types.has(item.terminalId) && !isAgentTerminalType(types.get(item.terminalId) ?? "")), [live, types]);
  const shellNames = useTerminalNames(shells);
  useEffect(() => {
    setSettledState((prev) => {
      const before = prev.workdesk === workdeskId ? prev.entries : loadSettledChats(workdeskId);
      const next = reconcileSettledChats(before, live, now, undefined, restoredRef.current);
      if (prev.workdesk === workdeskId && JSON.stringify(before) === JSON.stringify(next)) return prev;
      saveSettledChats(workdeskId, next);
      return { workdesk: workdeskId, entries: next };
    });
  }, [live, now, workdeskId]);
  const settleLive = (id: string) => {
    const chat = live.find((item) => item.terminalId === id);
    if (!chat || !canSettleChat(chat)) return;
    restoredRef.current.delete(id);
    setSettledState((prev) => {
      const before = prev.workdesk === workdeskId ? prev.entries : loadSettledChats(workdeskId);
      const next = settleChat(before, id, Date.now());
      saveSettledChats(workdeskId, next);
      return { workdesk: workdeskId, entries: next };
    });
  };
  const unsettleLive = (id: string) => {
    restoredRef.current.add(id);
    setSettledState((prev) => {
      const before = prev.workdesk === workdeskId ? prev.entries : loadSettledChats(workdeskId);
      const next = unsettleChat(before, id);
      saveSettledChats(workdeskId, next);
      return { workdesk: workdeskId, entries: next };
    });
  };
  const folders = useMemo(
    () => orderFoldersByPin(buildChatList(sources, live, past, { hidden, keepEmpty: true }), pinnedFolders),
    [sources, live, past, hidden, pinnedFolders],
  );
  const hidePastSession = (sessionId: string) => {
    const next = loadHiddenSessions();
    next.add(sessionId);
    persistHiddenSessions(next);
    window.dispatchEvent(new CustomEvent("feynest:history-hidden"));
  };
  const folderConfigs = useFolderConfigStore((s) => s.configs);
  const loadFolderConfig = useFolderConfigStore((s) => s.load);
  const [worktreeMenu, setWorktreeMenu] = useState<{
    x: number;
    y: number;
    projectId: string;
    worktreeId: string;
  } | null>(null);

  useEffect(() => {
    for (const p of projects) {
      void loadFolderConfig(p.path);
    }
  }, [projects, loadFolderConfig]);

  const worktreeMenuProject = worktreeMenu
    ? projects.find((p) => p.id === worktreeMenu.projectId) ?? null
    : null;
  const worktreeMenuItem =
    worktreeMenu && worktreeMenuProject
      ? worktreeMenuProject.worktrees.find((w) => w.id === worktreeMenu.worktreeId) ?? null
      : null;
  const worktreeMenuConfig = worktreeMenuProject
    ? folderConfigs[normalizeFolderKey(worktreeMenuProject.path)]
    : undefined;
  const canvasNotes = useNotes();
  // Searching swaps the folders for one flat list of matching chats.
  const q = query.trim();
  const hits = useMemo(() => searchChats(sources, live, past, { query: q, hidden, pastTitle: (e) => pastTitle(e, t) }), [sources, live, past, q, hidden, t]);
  const noteHits = useMemo(() => searchCanvasNotes(canvasNotes, q), [canvasNotes, q]);
  // Files too: every folder's, listed while the search is open.
  const searchRoots = useMemo(() => searchRootsOf(projects), [projects]);
  const fileFolders = useSearchFileFolders(searching, searchRoots);
  const fileHits = useMemo(() => searchFiles(fileFolders.folders, q), [fileFolders.folders, q]);
  // Inside files only when asked, for the text as it was when asked.
  const [insideFor, setInsideFor] = useState<string | null>(null);
  const inside = useInsideFileSearch(searching && insideFor !== null && insideFor === q ? q : null, searchRoots);
  const searchInside = () => {
    if (q && searchRoots.length > 0) setInsideFor(q);
  };

  const managerType = managerId ? types.get(managerId) : undefined;
  const managerCustomId = useProjectStore((s) => {
    if (!managerId) return undefined;
    for (const p of s.projects) for (const w of p.worktrees) for (const term of w.terminals) if (term.id === managerId) return term.customAgentId;
    return undefined;
  });
  const managerState = managerId ? live.find((i) => i.terminalId === managerId)?.state : undefined;
  const managerLine = !managerId
    ? t.nav_manager_none
    : managerState === "attention"
      ? t.nav_needs_you_word
      : managerState === "active"
        ? t.chat_working
        : (findAgentAdapter(managerType ?? "")?.displayName ?? managerType ?? "");

  // The panel is the manager's: other chats open on the canvas or as grid tabs.
  const openLive = (terminalId: string) => { markOpened(terminalId); openListedLiveChat(terminalId); };
  const openPast = (entry: ChatHistoryEntry) => { markOpened(`past:${entry.sessionId}`); openListedPastSession({ filePath: entry.filePath, sessionId: entry.sessionId }); };
  const openHit = (hit: ChatSearchHit) => (hit.kind === "live" ? openLive(hit.item.terminalId) : openPast(hit.entry));
  const page = useCanvasPageStore((s) => s.page);
  const readingSession = useSessionStore((s) => (page === "session" ? (s.replayTimeline?.sessionId ?? null) : null));
  const focusedId = useMemo(() => {
    for (const p of projects) for (const w of p.worktrees) for (const term of w.terminals) if (term.focused) return term.id;
    return null;
  }, [projects]);
  const viewMode = useWorkdeskViewStore((s) => s.mode);
  const gridChat = useWorkdeskViewStore((s) => {
    const node = currentGridNode(s);
    return node?.kind === "terminal" ? node.id : null;
  });
  const readingLiveId = viewMode === "grid" ? gridChat : page === null ? focusedId : null;
  const focusedActivity = live.find((item) => item.terminalId === readingLiveId)?.activityAt;
  useEffect(() => {
    if (readingLiveId) markOpened(readingLiveId);
  }, [readingLiveId, focusedActivity, workdeskId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (readingSession) markOpened(`past:${readingSession}`);
  }, [readingSession, workdeskId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Design System v1.0 locked rule: auto-expand ONLY the active Manager's
  // folder by default (if the Manager's folder cannot be resolved, do not
  // auto-expand any folder). Collapsed folders still show status/attention dots.
  const managerFolderId = managerId ? (folderOf.get(managerId) ?? null) : null;
  const defaultOpen = (folder: ChatListFolder) => Boolean(managerFolderId && folder.key === managerFolderId);
  useEffect(() => {
    if (!navRequest) return;
    const project = projects.find((p) => p.path === navRequest.path || p.worktrees.some((w) => w.path === navRequest.path));
    useChatDockStore.getState().requestNavSection(null);
    if (!project) return;
    setActionsIn(null);
    setOpenState((prev) => ({ ...prev, [project.id]: true }));
    openFolderTool({ kind: navRequest.kind, path: navRequest.path });
  }, [navRequest, projects]);
  const isOpen = (folder: ChatListFolder) => openState[folder.key] ?? defaultOpen(folder);

  return (
    <nav aria-label={t.chat_list_label} className="relative flex h-full min-h-0 flex-col">
      <div className="flex h-[var(--pane-header-height)] shrink-0 items-center gap-1 pl-2.5 pr-2">
        <WorkdeskMenu name={workdeskName} />
        <span className="flex-1" />
        <button
          type="button"
          className={`tc-sq-ctl inline-flex h-8 w-8 shrink-0 items-center justify-center hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] ${searching ? "bg-[var(--surface-hover)] text-[var(--text-primary)]" : "text-[var(--text-muted)]"}`}
          onClick={() => {
            setSearching((v) => !v);
            if (searching) setQuery("");
          }}
          title={t.chat_list_search}
          aria-label={t.chat_list_search}
          aria-pressed={searching}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" />
            <path d="M13.5 13.5l-3.2-3.2" />
          </svg>
        </button>
        <button
          type="button"
          className="tc-sq-ctl inline-flex h-8 w-8 shrink-0 items-center justify-center text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          onClick={() => useChatDockStore.getState().toggleList()}
          title={t.chat_list_fold}
          aria-label={t.chat_list_fold}
        >
          <SidebarGlyph />
        </button>
      </div>
      {searching && (
        <div className="shrink-0 px-2.5 pb-2">
          <label className="tc-sq-ctl flex h-8 items-center gap-2 px-2.5 text-[var(--text-muted)]" style={{ boxShadow: "inset 0 0 0 1px var(--border-hover)" }}>
            <span className="sr-only">{t.chat_list_search}</span>
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Escape") {
                  setQuery("");
                  setSearching(false);
                } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  // ⌘↵ always looks inside files; ↵ opens the first match, or looks inside when there is none.
                  if (e.metaKey || e.ctrlKey || (!hits[0] && !fileHits.hits[0])) searchInside();
                  else if (hits[0]) openHit(hits[0]);
                  else if (fileHits.hits[0]) openFileInView(fileHits.hits[0].absPath);
                }
              }}
              placeholder={t.chat_list_search}
              className="min-w-0 flex-1 bg-transparent text-[12.5px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
            />
            {query && (
              <button
                type="button"
                className="-mr-1 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                onClick={() => setQuery("")}
                title={t.chat_list_search_clear}
                aria-label={t.chat_list_search_clear}
              >
                <svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                  <path d="M4 4l8 8M12 4l-8 8" />
                </svg>
              </button>
            )}
          </label>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
        {q ? (
          <SearchResults
            hits={hits}
            noteHits={noteHits}
            files={fileHits}
            partialFolders={fileFolders.partial}
            inside={searchRoots.length > 0 ? inside : null}
            onSearchInside={searchInside}
            query={q}
            types={types}
            isSelected={(hit) => (hit.kind === "live" ? focusedId === hit.item.terminalId : readingSession === hit.entry.sessionId)}
            onOpen={openHit}
          />
        ) : (
          <>
            <button
              type="button"
              aria-current={managerLit || undefined}
              data-nav-pick=""
              onClick={() => useChatDockStore.getState().showFace(managerId ? "chat" : "roster")}
              className={`tc-sq-ctl flex h-11 w-full items-center gap-2.5 px-2 text-left ${managerLit ? "bg-[var(--surface-hover)]" : "hover:bg-[color-mix(in_srgb,var(--surface-hover)_60%,transparent)]"}`}
            >
              <span className="tc-sq-sm flex h-6 w-6 shrink-0 items-center justify-center" style={{ background: managerType ? "color-mix(in srgb, var(--text-primary) 6%, transparent)" : undefined, boxShadow: managerType ? undefined : "inset 0 0 0 1.5px color-mix(in srgb, var(--text-primary) 18%, transparent)" }}>
                {managerType && <AgentMark type={managerType} customAgentId={managerCustomId} label={managerLine} />}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-[13px] font-semibold text-[var(--text-primary)]">{t.project_chat_title}</span>
                <span className="truncate text-[11.5px] text-[var(--text-muted)]">{managerLine}</span>
              </span>
              {managerState === "attention" ? <StatusMark mark="need" /> : managerState === "active" ? <StatusMark mark="run" /> : null}
            </button>

        <div className="flex items-center pb-1 pl-2 pr-1 pt-4">
          <span className="tc-eyebrow flex-1">{t.nav_folders}</span>
          <button
            type="button"
            className="tc-sq-sm inline-flex h-6 w-6 items-center justify-center text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            onClick={() => void promptAndAddProjectToScene(t)}
            title={t.nav_add_folder}
            aria-label={t.nav_add_folder}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
              <path d="M8 3v10M3 8h10" />
            </svg>
          </button>
        </div>

        {projects.length === 0 && <EmptyFolders />}

        {folders.map((folder) => {
          const project = projects.find((p) => p.id === folder.key) ?? null;
          const archivedLive = folder.live.filter((item) => isChatSettled(item, settled));
          const markOf = (item: CanvasTerminalItem) => chatMark(item, opened[openedKey(item.terminalId)]);
          const chats = orderChats(folder.live.filter((item) => !isChatSettled(item, settled)), markOf);
          const chatRow = (item: CanvasTerminalItem, archived = false) => {
            const info = rowInfo(item);
            return (
              <ChatRow
                key={item.terminalId}
                item={item}
                info={info}
                mark={archived ? null : markOf(item)}
                now={now}
                archived={archived}
                selected={focusedId === item.terminalId}
                onClick={() => openLive(item.terminalId)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setChatMenu({
                    kind: "live",
                    x: e.clientX,
                    y: e.clientY,
                    terminalId: item.terminalId,
                    title: info.name,
                    projectId: item.projectId,
                    worktreeId: item.worktreeId,
                    starred: item.starred === true,
                  });
                }}
                actions={
                  archived
                    ? <RowAction label={t.nav_row_unsettle_chat(info.name)} onClick={() => unsettleLive(item.terminalId)}>{t.nav_row_unsettle}</RowAction>
                    : canSettleChat(item)
                      ? <RowAction label={t.nav_row_settle_chat(info.name)} onClick={() => settleLive(item.terminalId)}>{t.nav_row_settle}</RowAction>
                      : undefined
                }
              />
            );
          };
          return (
            <NavFolder
              key={folder.key}
              name={folder.name}
              path={folder.path}
              project={project}
              git={!!project && gitFolders[project.path] === true}
              pinned={pinnedFolders.includes(folder.path)}
              open={isOpen(folder)}
              onToggle={() => {
                const open = isOpen(folder);
                if (open && actionsIn === folder.key) setActionsIn(null);
                setOpenState((s) => ({ ...s, [folder.key]: !open }));
              }}
              isListOpen={(list) => isListOpen(folds, folder.key, list)}
              onToggleList={(list) => toggleList(folder.key, list)}
              chats={chats.map((item) => chatRow(item))}
              chatMarks={chats.map(markOf)}
              archivedCount={archivedLive.length + folder.past.length}
              archived={() => (
                <>
                  {archivedLive.map((item) => chatRow(item, true))}
                  {folder.past.map((entry) => (
                    <PastRow
                      key={entry.sessionId}
                      entry={entry}
                      name={pastTitle(entry, t)}
                      now={now}
                      selected={readingSession === entry.sessionId}
                      onClick={() => openPast(entry)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setChatMenu({ kind: "past", x: e.clientX, y: e.clientY, entry });
                      }}
                    />
                  ))}
                  {remainingPast > 0 && (
                    <button
                      type="button"
                      disabled={loadingMorePast}
                      onClick={loadMorePast}
                      className="tc-nl-foot px-2 text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-50"
                    >
                      {loadingMorePast ? "…" : t.nav_settled_load_more(remainingPast)}
                    </button>
                  )}
                </>
              )}
              terminals={shells.filter((item) => item.projectId === folder.key)}
              terminalNames={shellNames}
              selectedTerminal={focusedId}
              actionsOpen={actionsIn === folder.key}
              onActions={(open) => setActionsIn(open ? folder.key : null)}
              onWorktreeMenu={(at, worktree) => {
                if (project) setWorktreeMenu({ ...at, projectId: project.id, worktreeId: worktree.id });
              }}
            />
          );
        })}
        <NavNotes />
        <NavRemoteHosts />
          </>
        )}
      </div>
      {worktreeMenu &&
        worktreeMenuProject &&
        worktreeMenuItem &&
        createPortal(
          <ContextMenu
            x={worktreeMenu.x}
            y={worktreeMenu.y}
            onClose={() => setWorktreeMenu(null)}
            items={[
              {
                label: `Start chat in ${worktreeMenuItem.name}`,
                onClick: () => {
                  const def = resolveDefaultAgentLaunch(worktreeMenuConfig?.defaultAgent ?? null);
                  const where = {
                    projectId: worktreeMenuProject.id,
                    worktreeId: worktreeMenuItem.id,
                    label: `${worktreeMenuProject.name} · ${worktreeMenuItem.name}`,
                  };
                  if (def) {
                    startWorker(def.entry, where, def.profile, def.customAgent);
                  } else {
                    startWorker(dockEntry("claude"), where);
                  }
                },
              },
              {
                label: "Open Terminal here",
                onClick: () => {
                  createTerminalInScene({
                    projectId: worktreeMenuProject.id,
                    worktreeId: worktreeMenuItem.id,
                    type: "shell",
                  });
                },
              },
              ...(worktreeMenuConfig &&
              worktreeMenuConfig.scripts.filter((s) => !s.runOnWorktreeArchive).length > 0
                ? [
                    { type: "separator" as const },
                    { type: "label" as const, label: "Run action here" },
                    ...worktreeMenuConfig.scripts
                      .filter((s) => !s.runOnWorktreeArchive)
                      .slice(0, 4)
                      .map((script) => ({
                        label: `▶ ${script.name}`,
                        onClick: () =>
                          void runFolderScript({
                            project: worktreeMenuProject,
                            worktree: worktreeMenuItem,
                            script,
                          }),
                      })),
                  ]
                : []),
              { type: "separator" as const },
              ...(() => {
                const previewScript = worktreeMenuConfig?.scripts.find((s) =>
                  scriptSupportsPreviewPort(s),
                );
                if (!previewScript) return [];
                const previewPort = allocateWorktreePort(
                  worktreeMenuProject.path,
                  worktreeMenuItem.path,
                  Boolean(worktreeMenuItem.isPrimary),
                );
                return [
                  {
                    label: `Open Preview (:${previewPort}) in Browser`,
                    onClick: () => {
                      openWorktreePreviewBrowser({
                        project: worktreeMenuProject,
                        worktree: worktreeMenuItem,
                        urlTemplate: previewScript.openBrowserUrl,
                      });
                    },
                  },
                ];
              })(),
              {
                label: "View Diff",
                onClick: () => openFolderTool({ kind: "changes", path: worktreeMenuItem.path }),
              },
              {
                label: "Merge into primary branch…",
                onClick: () =>
                  void mergeWorktreeWithConfirm({
                    project: worktreeMenuProject,
                    worktree: worktreeMenuItem,
                  }),
              },
              { type: "separator" as const },
              ...editorItems({ path: worktreeMenuItem.path }),
              {
                label: "Copy worktree path",
                onClick: () => {
                  void navigator.clipboard?.writeText(worktreeMenuItem.path);
                  useNotificationStore.getState().notify("info", `Copied ${worktreeMenuItem.path}`);
                },
              },
              { type: "separator" as const },
              {
                label: "Remove worktree…",
                danger: true,
                onClick: () =>
                  void removeWorktreeWithLifecycle({
                    project: worktreeMenuProject,
                    worktree: worktreeMenuItem,
                  }),
              },
            ]}
          />,
          document.body,
        )}
      {chatMenu &&
        createPortal(
          <ContextMenu
            x={chatMenu.x}
            y={chatMenu.y}
            onClose={() => setChatMenu(null)}
            items={
              chatMenu.kind === "live"
                ? [
                    ...(live.some((item) => item.terminalId === chatMenu.terminalId && isChatSettled(item, settled)) ? [{
                      label: t.nav_row_unsettle,
                      onClick: () => unsettleLive(chatMenu.terminalId),
                    }] : live.some((item) => item.terminalId === chatMenu.terminalId && canSettleChat(item) && !isChatSettled(item, settled)) ? [{
                      label: t.nav_row_settle,
                      onClick: () => settleLive(chatMenu.terminalId),
                    }] : []),
                    {
                      label: chatMenu.starred ? t.terminal_unstar : t.terminal_star,
                      onClick: () => {
                        toggleTerminalStarredInScene(chatMenu.projectId, chatMenu.worktreeId, chatMenu.terminalId);
                      },
                    },
                    {
                      label: "Continue in…",
                      onClick: () => {
                        useChatHandoffStore.getState().open(chatMenu.terminalId, "manual");
                      },
                    },
                    {
                      label: "Rename chat",
                      onClick: () => {
                        openLive(chatMenu.terminalId);
                        useComposerStore.getState().enterRenameTerminalTitleMode(chatMenu.terminalId, chatMenu.title);
                      },
                    },
                    { type: "separator" as const },
                    {
                      label: "Close chat",
                      danger: true,
                      onClick: () => {
                        void closeTerminalInScene(chatMenu.projectId, chatMenu.worktreeId, chatMenu.terminalId);
                      },
                    },
                  ]
                : [
                    {
                      label: "Open session",
                      onClick: () => openPast(chatMenu.entry),
                    },
                    {
                      label: "Hide from list",
                      onClick: () => hidePastSession(chatMenu.entry.sessionId),
                    },
                  ]
            }
          />,
          document.body,
        )}
    </nav>
  );
}

/** A finished session: archived, so one quiet line. */
function PastRow({ entry, name, now, selected, onClick, onContextMenu }: { entry: ChatHistoryEntry; name: string; now: number; selected: boolean; onClick: () => void; onContextMenu: (e: MouseEvent<HTMLElement>) => void }) {
  const agent = findAgentAdapter(entry.provider)?.displayName ?? entry.provider;
  return (
    <NavRow
      dim
      icon={<AgentMark type={entry.provider} />}
      name={name}
      title={[
        name,
        agent,
        entry.estimatedMessageCount > 0 ? `${entry.estimatedMessageCount} msgs` : "",
        duration(entry.startedAt, entry.lastActivityAt),
        entry.lastActivityAt ? new Date(entry.lastActivityAt).toLocaleString() : "",
      ].filter(Boolean).join(" · ")}
      right={<span>{threadAge(entry.lastActivityAt, now)}</span>}
      selected={selected}
      onClick={onClick}
      onContextMenu={onContextMenu}
    />
  );
}

/** A title with the searched words brought forward. */
function Highlighted({ text, query }: { text: string; query: string }) {
  const parts: React.ReactNode[] = [];
  let at = 0;
  for (const [start, end] of matchRanges(text, query)) {
    if (start > at) parts.push(text.slice(at, start));
    parts.push(
      <mark key={start} className="bg-transparent font-semibold text-[var(--text-primary)]">
        {text.slice(start, end)}
      </mark>,
    );
    at = end;
  }
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}

/**
 * Searching: only the chats that match, in one list, each with its folder,
 * live ones first. A row opens like it does in the list: a live chat on its
 * tile (or its grid tab), a finished one as a page.
 */
function SearchResults({
  hits,
  noteHits,
  files,
  partialFolders,
  inside,
  onSearchInside,
  query,
  types,
  isSelected,
  onOpen,
}: {
  hits: readonly ChatSearchHit[];
  noteHits: readonly CanvasNoteSearchHit[];
  files: { hits: readonly FileSearchHit[]; total: number };
  /** Folders too large to list whole: only their opened folders are searched. */
  partialFolders: readonly string[];
  /** Looking inside files, when the workdesk has folders to look in. */
  inside: InsideSearch | null;
  onSearchInside: () => void;
  query: string;
  types: ReadonlyMap<string, string>;
  isSelected: (hit: ChatSearchHit) => boolean;
  onOpen: (hit: ChatSearchHit) => void;
}) {
  const t = useT();
  const [chatsAll, setChatsAll] = useState(false);
  const openFile = useCanvasStore((s) => s.fileEditorPath);
  const insideBlock = inside && <InsideFiles state={inside} query={query} onRun={onSearchInside} enterRuns={hits.length === 0 && noteHits.length === 0 && files.hits.length === 0} />;
  if (hits.length === 0 && noteHits.length === 0 && files.hits.length === 0) {
    return (
      <div className="flex flex-col gap-px">
        {inside?.kind !== "done" && (
          <div className="flex flex-col items-center gap-1 px-4 pb-4 pt-8 text-center">
            <div className="text-[12.5px] text-[var(--text-secondary)]">{t.chat_list_no_match(query)}</div>
            <div className="text-[11.5px] leading-snug text-[var(--text-muted)]">{t.chat_list_no_match_hint}</div>
            {partialFolders.length > 0 && <div className="text-[11.5px] leading-snug text-[var(--text-muted)]">{t.nav_search_partial(partialFolders.join(", "))}</div>}
          </div>
        )}
        {insideBlock}
      </div>
    );
  }
  // With files to show too, chats stop at a few until asked for all.
  const chatLimit = files.hits.length > 0 && !chatsAll ? 6 : hits.length;
  return (
    <div className="flex flex-col gap-px">
      {noteHits.length > 0 && (
        <>
          <div className="tc-eyebrow px-2 pb-1 pt-1">Notes ({noteHits.length})</div>
          <div role="list" aria-label={`Notes (${noteHits.length})`} className="flex flex-col gap-px">
            {noteHits.map((note) => (
              <div key={note.id} className="group relative">
                <button
                  type="button"
                  role="listitem"
                  data-nav-pick=""
                  title={note.title}
                  onClick={() => openNote(note.id)}
                  className="tc-sq-ctl flex h-8 w-full items-center gap-2.5 px-2 pr-8 text-left transition-colors duration-instant hover:bg-[color-mix(in_srgb,var(--surface-hover)_60%,transparent)]"
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-[var(--text-muted)]" aria-hidden="true">
                    <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
                    <path d="M5 6h6M5 9h4" />
                  </svg>
                  <span className="min-w-0 flex-1 truncate text-[12.5px] text-[var(--text-secondary)]">
                    <Highlighted text={note.title} query={query} />
                  </span>
                </button>
                <button
                  type="button"
                  title="Show on canvas"
                  aria-label={`Show ${note.title} on canvas`}
                  onClick={(e) => {
                    e.stopPropagation();
                    focusCanvasNode({ id: note.id, kind: "note", mode: "canvas", callout: note.title });
                  }}
                  className="tc-sq-sm absolute right-1 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center text-[var(--text-muted)] opacity-0 transition-opacity duration-quick hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] group-hover:opacity-100 focus-visible:opacity-100"
                >
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                    <circle cx="8" cy="8" r="5" />
                    <circle cx="8" cy="8" r="1.4" fill="currentColor" />
                  </svg>
                </button>
              </div>
            ))}
          </div>
        </>
      )}
      {hits.length > 0 && <div className={`tc-eyebrow px-2 pb-1 ${noteHits.length > 0 ? "pt-3" : "pt-1"}`}>{t.nav_search_chats(hits.length)}</div>}
      <div role="list" aria-label={t.nav_search_chats(hits.length)} className="flex flex-col gap-px">
      {hits.slice(0, chatLimit).map((hit) => {
        const selected = isSelected(hit);
        const live = hit.kind === "live";
        const agent = live ? (types.get(hit.item.terminalId) ?? "") : hit.entry.provider;
        const state = live ? liveDot(hit.item.state) : null;
        return (
          <button
            key={live ? hit.item.terminalId : hit.entry.sessionId}
            type="button"
            role="listitem"
            data-nav-pick=""
            aria-current={selected || undefined}
            title={live ? hit.item.locationLabel : hit.title}
            onClick={() => onOpen(hit)}
            className={`tc-sq-ctl flex h-8 w-full items-center gap-2.5 px-2 text-left transition-colors duration-instant ${
              selected ? "bg-[var(--surface-hover)]" : "hover:bg-[color-mix(in_srgb,var(--surface-hover)_60%,transparent)]"
            }`}
          >
            <img src={agentIcon(agent)} alt="" className={`h-4 w-4 shrink-0 object-contain${live ? "" : " opacity-60"}`} />
            <span className={`min-w-0 flex-1 truncate text-[12.5px] ${live ? "text-[var(--text-secondary)]" : "text-[var(--text-muted)]"}`}>
              <Highlighted text={hit.title} query={query} />
            </span>
            {state === "need" ? <NeedsBadge text={t.nav_needs_you_word} /> : state === "run" ? <StatusMark mark="run" /> : null}
            <span className="max-w-[45%] shrink-0 truncate text-[11px] text-[var(--text-muted)]">
              {live ? hit.folder : `${hit.folder} · ${stamp(hit.entry.lastActivityAt)}`}
            </span>
          </button>
        );
      })}
      </div>
      {hits.length > chatLimit && (
        <button type="button" onClick={() => setChatsAll(true)} className="px-2 py-1 text-left text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)]">
          {t.nav_search_more(hits.length - chatLimit)}
        </button>
      )}
      {files.hits.length > 0 && (
        <>
          <div className="tc-eyebrow px-2 pb-1 pt-3">{t.nav_search_files(files.total)}</div>
          <div role="list" aria-label={t.nav_search_files(files.total)} className="flex flex-col gap-px">
            {files.hits.map((file) => {
              const selected = openFile === file.absPath;
              return (
                <button
                  key={file.absPath}
                  type="button"
                  role="listitem"
                  data-nav-pick=""
                  aria-current={selected || undefined}
                  title={file.absPath}
                  onClick={() => openFileInView(file.absPath)}
                  className={`tc-sq-ctl flex h-8 w-full items-center gap-2.5 px-2 text-left transition-colors duration-instant ${
                    selected ? "bg-[var(--surface-hover)]" : "hover:bg-[color-mix(in_srgb,var(--surface-hover)_60%,transparent)]"
                  }`}
                >
                  <FileGlyph />
                  <span className="min-w-0 shrink truncate text-[12.5px] text-[var(--text-secondary)]">
                    <Highlighted text={file.name} query={query} />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--text-muted)]" dir="rtl" style={{ textAlign: "left" }}>
                    <bdi>{file.dir ? `${file.folderLabel}/${file.dir}` : file.folderLabel}</bdi>
                  </span>
                </button>
              );
            })}
          </div>
          {files.total > files.hits.length && <div className="px-2 py-1 text-[11.5px] text-[var(--text-muted)]">{t.nav_search_files_more(files.total - files.hits.length)}</div>}
        </>
      )}
      {partialFolders.length > 0 && <div className="px-2 pt-2 text-[11.5px] leading-snug text-[var(--text-muted)]">{t.nav_search_partial(partialFolders.join(", "))}</div>}
      {insideBlock && <div className="pt-2">{insideBlock}</div>}
    </div>
  );
}

type InsideSearch =
  | { kind: "idle" }
  | { kind: "running" }
  | { kind: "failed" }
  | { kind: "done"; files: Array<ContentFileGroup & { more: number }>; lines: number };

/**
 * "Search inside files": the last row of the results, run only on a click
 * or Enter, then the matching lines grouped by file. A line opens its file
 * at that line.
 */
function InsideFiles({ state, query, onRun, enterRuns }: { state: InsideSearch; query: string; onRun: () => void; enterRuns: boolean }) {
  const t = useT();
  const openAt = (absPath: string, line: number) => {
    useFileRevealStore.getState().reveal(absPath, line);
    openFileInView(absPath);
  };
  if (state.kind === "idle") {
    return (
      <button
        type="button"
        data-nav-pick=""
        onClick={onRun}
        className="tc-sq-ctl flex h-8 w-full items-center gap-2.5 bg-[color-mix(in_srgb,var(--surface-hover)_55%,transparent)] px-2 text-left text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="shrink-0 text-[var(--text-muted)]" aria-hidden="true">
          <circle cx="7" cy="7" r="4.5" />
          <path d="M13.5 13.5l-3.2-3.2" />
        </svg>
        <span className="min-w-0 flex-1 truncate">{t.nav_search_inside}</span>
        <kbd className="shrink-0 rounded border border-[var(--border)] px-1 font-mono text-[10.5px] text-[var(--text-muted)]">{enterRuns ? "↵" : "⌘↵"}</kbd>
      </button>
    );
  }
  if (state.kind === "running") return <div className="px-2 py-1.5 text-[12px] text-[var(--text-muted)]">{t.nav_search_inside_running}</div>;
  if (state.kind === "failed") return <div className="px-2 py-1.5 text-[12px] text-[var(--text-muted)]">{t.nav_search_inside_failed}</div>;
  if (state.files.length === 0) return <div className="px-2 py-1.5 text-[12px] text-[var(--text-muted)]">{t.nav_search_inside_none}</div>;
  return (
    <div className="flex flex-col gap-px">
      <div className="tc-eyebrow px-2 pb-1 pt-1">{t.nav_search_inside_found(state.lines, state.files.length)}</div>
      {state.files.map((file) => (
        <div key={file.absPath} role="group" aria-label={file.name} className="flex flex-col gap-px pb-1">
          <button
            type="button"
            data-nav-pick=""
            title={file.absPath}
            onClick={() => openAt(file.absPath, file.lines[0]?.line ?? 1)}
            className="tc-sq-ctl flex h-7 w-full items-center gap-2.5 px-2 text-left hover:bg-[color-mix(in_srgb,var(--surface-hover)_60%,transparent)]"
          >
            <FileGlyph />
            <span className="min-w-0 shrink truncate text-[12.5px] text-[var(--text-secondary)]">{file.name}</span>
            <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--text-muted)]" dir="rtl" style={{ textAlign: "left" }}>
              <bdi>{file.dir ? `${file.folderLabel}/${file.dir}` : file.folderLabel}</bdi>
            </span>
          </button>
          {file.lines.map((l) => (
            <button
              key={l.line}
              type="button"
              data-nav-pick=""
              aria-label={`${t.nav_search_inside_line(l.line)}: ${l.preview}`}
              onClick={() => openAt(file.absPath, l.line)}
              className="tc-sq-ctl flex h-6 w-full items-center gap-2 pl-8 pr-2 text-left font-mono text-[11.5px] hover:bg-[color-mix(in_srgb,var(--surface-hover)_60%,transparent)]"
            >
              <span className="w-8 shrink-0 text-right tabular-nums text-[var(--text-muted)]">{l.line}</span>
              <span className="min-w-0 flex-1 truncate text-[var(--text-secondary)]">
                <Highlighted text={l.preview} query={query} />
              </span>
            </button>
          ))}
          {file.more > 0 && <div className="pl-[4.5rem] text-[11px] text-[var(--text-muted)]">{t.nav_search_inside_more(file.more)}</div>}
        </div>
      ))}
    </div>
  );
}

function useInsideFileSearch(query: string | null, roots: ReadonlyArray<{ path: string; label: string }>): InsideSearch {
  const [state, setState] = useState<InsideSearch>({ kind: "idle" });
  const key = roots.map((r) => r.path).join("\n");
  useEffect(() => {
    const search = window.feynest?.search;
    if (query === null || !search || roots.length === 0) {
      setState({ kind: "idle" });
      return;
    }
    let cancelled = false;
    setState({ kind: "running" });
    Promise.all(roots.map((r) => search.fileContents(query, r.path)))
      .then((all) => {
        if (!cancelled) setState({ kind: "done", ...groupContentMatches(roots, all.flat()) });
      })
      .catch((err: unknown) => {
        console.error("[navigator] search inside files failed", err);
        if (!cancelled) setState({ kind: "failed" });
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the folders are compared by their paths
  }, [query, key]);
  return state;
}

/** Each folder's main checkout: where the navigator's search looks. */
function searchRootsOf(projects: ReturnType<typeof useProjectStore.getState>["projects"]): Array<{ path: string; label: string }> {
  return projects
    .map((p) => ({ path: (p.worktrees.find((w) => w.isPrimary) ?? p.worktrees[0])?.path ?? p.path, label: p.name }))
    .filter((f) => !!f.path);
}

function FileGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" className="shrink-0 text-[var(--text-muted)]" aria-hidden="true">
      <path d="M4 2.5h5l3 3v8a.5.5 0 01-.5.5h-7.5a.5.5 0 01-.5-.5v-10.5a.5.5 0 01.5-.5z" />
      <path d="M9 2.5v3h3" />
    </svg>
  );
}

/**
 * Every folder's files, for the navigator's search: listed (and kept
 * current) only while the search is open, then let go, as the Files tree
 * does. A folder too large to list whole is searched as far as it's been
 * opened, and named so the person knows.
 */
function useSearchFileFolders(active: boolean, paths: ReadonlyArray<{ path: string; label: string }>) {
  const key = paths.map((f) => f.path).join("\n");
  useEffect(() => {
    if (!active || !key) return;
    const list = key.split("\n");
    const store = useWorktreeFilesStore.getState();
    for (const path of list) store.acquire(path);
    return () => {
      const s = useWorktreeFilesStore.getState();
      for (const path of list) s.release(path);
    };
  }, [active, key]);
  const byWorktree = useWorktreeFilesStore((s) => s.byWorktree);
  return useMemo(() => {
    if (!active) return { folders: [] as FileSearchFolder[], partial: [] as string[] };
    const folders: FileSearchFolder[] = [];
    const partial: string[] = [];
    for (const f of paths) {
      const entry = byWorktree[f.path];
      if (!entry) continue;
      if (entry.mode === "lazy") partial.push(f.label);
      folders.push({ path: f.path, label: f.label, files: entry.paths.filter((p) => !p.endsWith("/")) });
    }
    return { folders, partial };
  }, [active, paths, byWorktree]);
}

function NeedsBadge({ text }: { text: string }) {
  return (
    <span className="shrink-0 rounded-full px-1.5 text-[10.5px] font-medium leading-[18px]" style={{ background: "color-mix(in srgb, var(--amber) 16%, transparent)", color: "var(--amber)" }}>
      {text}
    </span>
  );
}

/** A workdesk with no folders yet: its first step, right here. */
function EmptyFolders() {
  const t = useT();
  const canvases = useCanvasRegistryStore((s) => s.canvases);
  const activeId = useCanvasRegistryStore((s) => s.activeCanvasId);
  const recent = useMemo(() => recentFolders(canvases, activeId), [canvases, activeId]);
  return (
    <div className="tc-sq-card mx-1 mt-1 flex flex-col gap-2.5 px-3 py-3.5" style={{ background: "color-mix(in srgb, var(--text-primary) 3.5%, transparent)", boxShadow: "inset 0 0 0 1px var(--border)" }}>
      <div className="text-[13px] font-semibold text-[var(--text-primary)]">{t.canvas_empty_line_call}</div>
      <div className="text-[12px] leading-snug text-[var(--text-muted)]">{t.nav_empty_body}</div>
      <button
        type="button"
        className="tc-sq-ctl inline-flex h-8 items-center justify-center gap-1.5 text-[13px] font-medium"
        style={{ background: "var(--text-primary)", color: "var(--bg)" }}
        onClick={() => void promptAndAddProjectToScene(t)}
      >
        {t.onboarding_folders_add}
      </button>
      {recent.length > 0 && (
        <>
          <div className="tc-eyebrow pt-1">{t.canvas_empty_recent}</div>
          {recent.map((path) => (
            <button
              key={path}
              type="button"
              className="tc-sq-ctl flex h-7 items-center gap-2 px-1 text-left text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
              title={path}
              onClick={() => void addProjectFromDirectoryPath(path, t)}
            >
              <FolderGlyph git={false} />
              <span className="min-w-0 flex-1 truncate">{path.split(/[\\/]/).filter(Boolean).pop()}</span>
              <span className="shrink-0 text-[11.5px] text-[var(--text-muted)]">{t.nav_add}</span>
            </button>
          ))}
        </>
      )}
    </div>
  );
}

/** Which of these folders git tracks; asked once each, and again when one is set up. */
function useGitFolders(paths: readonly string[]): Record<string, boolean> {
  const [known, setKnown] = useState<Record<string, boolean>>({});
  const key = paths.join("|");
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const again = () => setTick((n) => n + 1);
    window.addEventListener("feynest:git-changed", again);
    return () => window.removeEventListener("feynest:git-changed", again);
  }, []);
  useEffect(() => {
    if (!window.feynest?.git?.isRepo) return;
    let live = true;
    void Promise.all(paths.map(async (p) => [p, await window.feynest.git.isRepo(p).catch(() => false)] as const)).then((pairs) => {
      if (live) setKnown(Object.fromEntries(pairs));
    });
    return () => {
      live = false;
    };
  }, [key, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  return known;
}

/** A window with a sidebar: folds or unfolds the list. */
export function SidebarGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="3" width="12" height="10" rx="2" />
      <path d="M6 3v10" />
    </svg>
  );
}
