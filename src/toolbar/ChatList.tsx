import { File, History, LayoutList, Play } from "lucide-react";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { useFolderToolsStore } from "./folderToolsStore";
import { isPlainTitle } from "../components/sessionPanelModel";
import { agentNames, agentsIn } from "../tasks/agentNames";
import { FolderAddMenu } from "./FolderAddMenu";
import { FilesContent } from "../components/RightPanel/FilesContent";
import { openFileInView } from "../actions/openSession";
import { useWorktreeDiff } from "../hooks/useWorktreeDiff";
import { openFolderTool, folderToolId, parseFolderToolId, type FolderToolKind } from "../actions/folderTools";
import {
  allocateWorktreePort,
  normalizeFolderKey,
  scriptSupportsPreviewPort,
  type FolderScript,
} from "../../shared/folder-config";
import { useFolderConfigStore } from "../stores/folderConfigStore";
import {
  mergeWorktreeWithConfirm,
  openWorktreePreviewBrowser,
  removeWorktreeWithLifecycle,
  resolveDefaultAgentLaunch,
  runFolderScript,
} from "../actions/folderLifecycle";
import { dockEntry, startWorker } from "./dockEntries";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { findAgentAdapter, isAgentTerminalType } from "../../shared/agent-adapters";
import { useCustomAgentsStore } from "../stores/customAgentsStore";
import { shouldRefreshHistorySection } from "../components/historySectionModel";
import { loadHiddenSessions, persistHiddenSessions } from "../components/SessionsPanel";
import { ContextMenu } from "../components/ContextMenu";
import { confirmAsync } from "../components/ui/confirmAsync";
import { useEditorItems } from "../editors/useEditorItems";
import { createTerminalInScene, closeTerminalInScene, toggleTerminalStarredInScene } from "../actions/terminalSceneActions";
import { useChatHandoffStore } from "../actions/chatHandoff";
import { useComposerStore } from "../stores/composerStore";
import {
  loadPinnedFolders,
  orderFoldersByPin,
  savePinnedFolders,
  togglePinnedFolder,
} from "./folderPinModel";
import { useT } from "../i18n/useT";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useArtifactCount } from "../stores/artifactsStore";
import { ArtifactGlyph } from "../artifacts/ArtifactFrame";
import { useChatDockStore } from "../stores/chatDockStore";
import { useProjectStore } from "../stores/projectStore";
import { agentIcon } from "./agentIcons";
import { chatTitle, stamp, type ChatHistoryEntry } from "./chatHistoryModel";
import { groupContentMatches, searchFiles, type ContentFileGroup, type FileSearchFolder, type FileSearchHit } from "./fileSearchModel";
import { useFileRevealStore } from "../stores/fileRevealStore";
import { useWorktreeFilesStore } from "../stores/worktreeFilesStore";
import { buildChatList, folderDot, liveDot, liveStatus, loadChatOpened, saveChatOpened, matchRanges, partitionStarredLive, searchChats, type ChatListFolder, type ChatListSource, type ChatSearchHit } from "./chatListModel";
import { WorkdeskMenu } from "./WorkdeskMenu";
import { useCanvasStore } from "../stores/canvasStore";
import { useNotificationStore } from "../stores/notificationStore";
import { panToTerminal } from "../utils/panToTerminal";
import { addProjectFromDirectoryPath, promptAndAddProjectToScene } from "../canvas/sceneCommands";
import { recentFolders } from "../components/canvasEmptyModel";
import type { ProjectData, WorktreeData } from "../types";
import { diffTotals, type DiffTotals } from "./chat/chatPlaceModel";
import { useLiveTree } from "./LiveSessions";
import { useSessionStore } from "../stores/sessionStore";
import { openListedLiveChat, openListedPastSession } from "../actions/openSession";
import { useCanvasPageStore } from "../stores/canvasPageStore";
import { treeTerminals } from "./liveSessionsModel";
import { useNotes, openNote } from "../board/notes";
import { focusCanvasNode } from "../board/canvasGuide";
import { searchCanvasNotes, type CanvasNoteSearchHit } from "../../shared/canvas-guide";
import { NavNotes } from "./NavNotes";
import { foldedFolderLiveCount, partitionQuietWorktrees } from "./worktreeQuietModel";

import { useManagerChatStore } from "../stores/managerChatStore";
import { useAskStore, useOpenAsksOnStart } from "../stores/askStore";
import { useCanvasRequestStore } from "../board/canvasRequests";
import { useTaskStore } from "../tasks/taskStore";
import { chatTree, dockAsks, frontAsk, openAsksOf, type DockAsk } from "./chat/dockModel";
import { belongsTo } from "./chat/taskTrayModel";
import { currentTries, isLive } from "../../shared/task";
import { turnSeed, workingWord } from "./chat/workingModel";
import { approvalTitle, approvalSubject } from "./chat/ChatThread";
import { wantsTo } from "../board/canvasRequests";
import { currentGridNode, useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { canSettleChat, isChatSettled, loadSettledChats, reconcileSettledChats, saveSettledChats, settleChat } from "./chatSettleModel";
import { useNow } from "../tasks/useNow";

function rowAskText(ask: DockAsk, t: Dict): string {
  if (ask.kind === "task") return ask.requests[0]?.text || t.nav_needs_you_word;
  if (ask.kind === "canvas") return [t.dock.wantsChange[wantsTo(ask.request)], ask.request.titles[0]].filter(Boolean).join(" · ");
  if (ask.ask.kind === "question") return ask.ask.question.questions[0]?.question || t.nav_needs_you_word;
  return [approvalTitle(t, ask.ask.approval.toolName), approvalSubject(ask.ask.approval.input)].filter(Boolean).join(": ");
}

/**
 * The navigator: the manager, Tasks, then every chat on the workdesk by
 * folder. Its own panel beside the rail; a row opens on the canvas or in the
 * grid, and the list stays, so the manager chat is one click away.
 */

const PAGE_SIZE = 100;

type Dict = ReturnType<typeof useT>;

function pastTitle(entry: ChatHistoryEntry, t: Dict): string {
  const title = chatTitle(entry.firstPrompt);
  if (title.kind === "manager") return t.chat_history_manager_session;
  if (title.kind === "pasted") return t.chat_history_pasted;
  if (title.kind === "untitled") return t.chat_history_untitled;
  return title.text;
}

/** Finished sessions in this workdesk's folders, from the main process's session index. */
function usePastSessions(dirs: string[]): ChatHistoryEntry[] {
  const [entries, setEntries] = useState<ChatHistoryEntry[]>([]);
  const [version, setVersion] = useState(0);
  const [hidden, setHidden] = useState<Set<string>>(() => loadHiddenSessions());
  const key = dirs.join("|");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const api = window.feynest?.search?.listSessionsPage;
    if (!api || dirs.length === 0) {
      setEntries([]);
      return;
    }
    let cancelled = false;
    void api(dirs, { limit: PAGE_SIZE, offset: 0 })
      .then((page) => {
        if (!cancelled) setEntries(page.entries as ChatHistoryEntry[]);
      })
      .catch(() => {
        // An unreadable index is an empty list, not a broken panel.
        if (!cancelled) setEntries([]);
      });
    return () => {
      cancelled = true;
    };
  }, [key, version]); // eslint-disable-line react-hooks/exhaustive-deps

  // New activity in one of these folders refreshes the list.
  useEffect(() => {
    if (!window.feynest?.sessions?.onHistoryChanged) return;
    const off = window.feynest.sessions.onHistoryChanged((payload) => {
      if (!shouldRefreshHistorySection(dirs, payload.projectDirs)) return;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setVersion((v) => v + 1), 150);
    });
    return () => {
      off();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  // A session hidden from the reader's menu leaves the list too.
  useEffect(() => {
    const reload = () => setHidden(loadHiddenSessions());
    window.addEventListener("feynest:history-hidden", reload);
    return () => window.removeEventListener("feynest:history-hidden", reload);
  }, []);

  return useMemo(() => entries.filter((e) => !hidden.has(e.sessionId)), [entries, hidden]);
}

function Dot({ kind }: { kind: "run" | "need" | "ended" | "done" | "unread" }) {
  if (kind === "ended") return <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full border border-[var(--text-muted)] opacity-70" />;
  if (kind === "done") {
    return <svg aria-hidden="true" width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="var(--green)" strokeWidth="1.6"><path d="m2 6 2.5 2.5L10 3" /></svg>;
  }
  if (kind === "run") return <span aria-hidden="true" className="h-[9px] w-[9px] shrink-0 animate-spin rounded-full border-[1.5px] border-[var(--green)] border-t-transparent" />;
  return <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: kind === "unread" ? "var(--blue, #93b4e6)" : "var(--amber)" }} />;
}

export function ChatList() {
  const t = useT();
  const projects = useProjectStore((s) => s.projects);
  const workdeskId = useCanvasRegistryStore((s) => s.activeCanvasId ?? s.canvases[0]?.id ?? "");
  const [opened, setOpened] = useState(loadChatOpened);
  const now = useNow();
  const [settledState, setSettledState] = useState(() => ({ workdesk: workdeskId, entries: loadSettledChats(workdeskId) }));
  const settled = useMemo(() => settledState.workdesk === workdeskId ? settledState.entries : loadSettledChats(workdeskId), [settledState, workdeskId]);
  const openedKey = (id: string) => JSON.stringify([workdeskId, id]);
  const markOpened = (id: string) => setOpened((prev) => {
    const next = { ...prev, [openedKey(id)]: Date.now() };
    saveChatOpened(next);
    return next;
  });
  // Subscribe once for the whole navigator, using the same ask rules as the dock.
  useOpenAsksOnStart();
  const transcripts = useManagerChatStore((s) => s.transcripts);
  const earlyAsks = useManagerChatStore((s) => s.earlyAsks);
  const readingAsks = useAskStore((s) => s.reading);
  const canvasRequests = useCanvasRequestStore((s) => s.requests);
  const tasks = useTaskStore((s) => s.tasks);
  const rowDetails = useMemo(() => {
    const terminals = projects.flatMap((p) => p.worktrees.flatMap((w) => w.terminals));
    const allTasks = Object.values(tasks);
    return new Map(terminals.map((terminal) => {
      const tree = chatTree(terminal.id, terminals);
      const related = allTasks.filter((task) => belongsTo(task, { chat: terminal.id, workers: tree }));
      const ask = frontAsk(dockAsks({ chat: terminal.id, tree, tasks: related,
        asksOf: (id) => openAsksOf(id, transcripts[id], earlyAsks[id]), canvas: canvasRequests }), readingAsks[terminal.id]);
      const owned = allTasks.flatMap((task) => currentTries(task).filter((attempt) => attempt.terminal === terminal.id).map((attempt) => ({ task, attempt })))
        .sort((a, b) => Number(isLive(b.attempt.state)) - Number(isLive(a.attempt.state)) || b.attempt.at.localeCompare(a.attempt.at))[0];
      const part = owned?.task.parts.find((part) => part.id === owned.attempt.part);
      return [terminal.id, { ask, task: owned?.task, part }];
    }));
  }, [projects, tasks, transcripts, earlyAsks, readingAsks, canvasRequests]);
  const names = useMemo(() => agentNames(agentsIn(projects)), [projects]);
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
  // Folders opened or closed by hand; the rest follow `defaultOpen`.
  const [openState, setOpenState] = useState<Record<string, boolean>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  // One folder's files or changes unfolded at a time.
  const [section, setSection] = useState<{ key: string; kind: FolderSection } | null>(null);
  // Pinned folders stay at the top of the Navigator list.
  const [pinnedFolders, setPinnedFolders] = useState<string[]>(() => loadPinnedFolders());
  // Context menus for folders and chat rows.
  const [folderMenu, setFolderMenu] = useState<{ x: number; y: number; projectId: string } | null>(null);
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
  const past = usePastSessions(dirs);
  const gitFolders = useGitFolders(projects.map((p) => p.path));

  const customAgents = useCustomAgentsStore((s) => s.agents);
  const { types, customAgentIds, terminalLocations } = useMemo(() => {
    const typeMap = new Map<string, string>();
    const customMap = new Map<string, string>();
    const locMap = new Map<string, { projectId: string; worktreeId: string }>();
    for (const p of projects) {
      for (const w of p.worktrees) {
        for (const term of w.terminals) {
          typeMap.set(term.id, term.type);
          if (term.customAgentId) customMap.set(term.id, term.customAgentId);
          locMap.set(term.id, { projectId: p.id, worktreeId: w.id });
        }
      }
    }
    return { types: typeMap, customAgentIds: customMap, terminalLocations: locMap };
  }, [projects]);
  const hidden = useMemo(() => {
    const set = new Set<string>();
    if (managerId) set.add(managerId);
    for (const [id, type] of types) if (!isAgentTerminalType(type)) set.add(id);
    return set;
  }, [types, managerId]);
  const renderAgentMark = (type: string, terminalId?: string, label?: string) => {
    const builtIn = agentIcon(type);
    if (builtIn) return <img src={builtIn} alt="" className="h-4 w-4 object-contain" />;
    const customId = terminalId ? customAgentIds.get(terminalId) : undefined;
    const custom = customId ? customAgents.find((a) => a.id === customId) : undefined;
    if (custom?.iconUrl) {
      return <img src={custom.iconUrl} alt="" className="h-4 w-4 rounded-[3px] bg-white/90 object-contain p-[1px]" />;
    }
    const ch = (custom?.name ?? label ?? type ?? "A").trim()[0]?.toUpperCase() ?? "A";
    return (
      <span className="inline-flex h-4 w-4 items-center justify-center rounded-[3px] border border-[var(--border)] bg-[var(--surface)] text-[9.5px] font-semibold text-[var(--text-secondary)]">
        {ch}
      </span>
    );
  };
  const live = useMemo(() => treeTerminals(tree), [tree]);
  useEffect(() => {
    setSettledState((prev) => {
      const before = prev.workdesk === workdeskId ? prev.entries : loadSettledChats(workdeskId);
      const next = reconcileSettledChats(before, live, now);
      if (prev.workdesk === workdeskId && JSON.stringify(before) === JSON.stringify(next)) return prev;
      saveSettledChats(workdeskId, next);
      return { workdesk: workdeskId, entries: next };
    });
  }, [live, now, workdeskId]);
  const settleLive = (id: string) => {
    const chat = live.find((item) => item.terminalId === id);
    if (!chat || !canSettleChat(chat)) return;
    setSettledState((prev) => {
      const before = prev.workdesk === workdeskId ? prev.entries : loadSettledChats(workdeskId);
      const next = settleChat(before, id, Date.now());
      saveSettledChats(workdeskId, next);
      return { workdesk: workdeskId, entries: next };
    });
  };
  const folders = useMemo(
    () => orderFoldersByPin(buildChatList(sources, live, past, { hidden, keepEmpty: true }), pinnedFolders),
    [sources, live, past, hidden, pinnedFolders],
  );
  const togglePinFolder = (folderPath: string) => {
    setPinnedFolders((prev) => {
      const next = togglePinnedFolder(prev, folderPath);
      savePinnedFolders(next);
      return next;
    });
  };
  const removeFolder = async (projectId: string) => {
    const project = useProjectStore.getState().projects.find((p) => p.id === projectId);
    if (!project) return;
    const terminals = project.worktrees.reduce((n, w) => n + w.terminals.length, 0);
    const ok = await confirmAsync({
      title: t.folder_remove_title(project.name),
      body:
        terminals > 0
          ? t.panel_project_remove_confirm_with_terminals(project.name, terminals)
          : t.panel_project_remove_confirm(project.name),
      confirmLabel: t.folder_remove_action,
      confirmTone: "danger",
      focusCancel: true,
    });
    if (!ok) return;
    useProjectStore.getState().removeProject(project.id);
    useNotificationStore.getState().notify("info", t.panel_project_removed(project.name));
  };
  const hidePastSession = (sessionId: string) => {
    const next = loadHiddenSessions();
    next.add(sessionId);
    persistHiddenSessions(next);
    window.dispatchEvent(new CustomEvent("feynest:history-hidden"));
  };
  const folderMenuProject = folderMenu ? projects.find((p) => p.id === folderMenu.projectId) ?? null : null;
  const folderConfigs = useFolderConfigStore((s) => s.configs);
  const loadFolderConfig = useFolderConfigStore((s) => s.load);
  const openFolderSettings = useFolderConfigStore((s) => s.openModal);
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

  const folderMenuConfig = folderMenuProject
    ? folderConfigs[normalizeFolderKey(folderMenuProject.path)]
    : undefined;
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
  // The folder you're in opens by itself: the one whose chat is open, or
  // any with something live; a lone folder is always open.
  const openChatId = focusedId;
  const defaultOpen = (folder: ChatListFolder) =>
    projects.length === 1 || folder.live.some((i) => i.terminalId === openChatId) || folder.live.some((i) => i.state === "attention" || i.state === "active");
  useEffect(() => {
    if (!navRequest) return;
    const project = projects.find((p) => p.path === navRequest.path || p.worktrees.some((w) => w.path === navRequest.path));
    useChatDockStore.getState().requestNavSection(null);
    if (!project) return;
    setSection({ key: project.id, kind: navRequest.kind });
    setOpenState(Object.fromEntries(projects.map((p) => [p.id, p.id === project.id])));
  }, [navRequest, projects]);
  const isOpen = (folder: ChatListFolder) => openState[folder.key] ?? defaultOpen(folder);

  return (
    <nav aria-label={t.chat_list_label} className="relative flex h-full min-h-0 flex-col">
      <div className="flex h-[52px] shrink-0 items-center gap-1 pl-2.5 pr-2">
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
                {managerType && renderAgentMark(managerType, managerId ?? undefined, managerLine)}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-[13px] font-semibold text-[var(--text-primary)]">{t.project_chat_title}</span>
                <span className="truncate text-[11.5px] text-[var(--text-muted)]">{managerLine}</span>
              </span>
              {managerState === "attention" ? <Dot kind="need" /> : managerState === "active" ? <Dot kind="run" /> : null}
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
          const open = isOpen(folder);
          const settledLive = folder.live.filter((item) => isChatSettled(item, settled));
          const visibleLive = folder.live.filter((item) => !isChatSettled(item, settled));
          const settledCount = settledLive.length + folder.past.length;
          const settledOpen = expanded.has(`${workdeskId}:${folder.key}`);
          const shownPast = settledOpen ? folder.past : [];
          const git = project ? gitFolders[project.path] : undefined;
          const primary = project?.worktrees.find((w) => w.isPrimary) ?? project?.worktrees[0];
          const dot = folderDot(folder.live);
          const isPinnedFolder = pinnedFolders.includes(folder.path);
          return (
            <section key={folder.key} aria-label={folder.name} className="mt-0.5">
              <div
                className={`group relative ${section?.key === folder.key ? "tc-nav-sticky" : ""}`}
                onContextMenu={
                  project
                    ? (e) => {
                        e.preventDefault();
                        setFolderMenu({ x: e.clientX, y: e.clientY, projectId: project.id });
                      }
                    : undefined
                }
              >
              <button
                type="button"
                // While its files or changes are unfolded, its name stays on top as you scroll.
                className={`tc-sq-ctl flex h-8 w-full items-center gap-2 px-2 text-left hover:bg-[color-mix(in_srgb,var(--surface-hover)_60%,transparent)] ${project ? "pr-14" : ""}`}
                aria-expanded={open}
                title={folder.path}
                onClick={() => {
                  if (open && section?.key === folder.key) setSection(null);
                  setOpenState((s) => ({ ...s, [folder.key]: !open }));
                }}
              >
                <svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 text-[var(--text-muted)] transition-transform duration-quick ${open ? "" : "-rotate-90"}`} aria-hidden="true">
                  <path d="M4 6l4 4 4-4" />
                </svg>
                <FolderGlyph git={git === true} label={git ? t.nav_git_folder : undefined} />
                <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-[var(--text-primary)]">{folder.name}</span>
                {isPinnedFolder && (
                  <span className="shrink-0 text-[var(--text-muted)] transition-opacity duration-quick group-hover:opacity-0" title="Pinned folder">
                    <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M6 2.5h4l-.6 4 2 2H4.6l2-2z" />
                      <path d="M8 8.5v5" />
                    </svg>
                  </span>
                )}
                {git && primary?.name && <span className="tc-mono max-w-[36%] shrink truncate text-[11px] text-[var(--text-muted)] transition-opacity duration-quick group-hover:opacity-0">{primary.name}</span>}
                {(() => {
                  const liveCount = foldedFolderLiveCount(open, folder.live.length);
                  if (liveCount !== null) {
                    return (
                      <span className="inline-flex shrink-0 items-center gap-1 text-[11px] tabular-nums text-[var(--text-muted)]">
                        {dot && <Dot kind={dot} />}
                        <span>{liveCount}</span>
                      </span>
                    );
                  }
                  return dot ? <Dot kind={dot} /> : null;
                })()}
              </button>
              {/* Start something in this folder: a chat, a terminal, a worktree. */}
              {project && <FolderAddMenu project={project} git={git === true} buttonClassName="right-7" />}
              {project && (
                <button
                  type="button"
                  className={`tc-sq-sm absolute right-1 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center text-[var(--text-muted)] transition-opacity duration-quick hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:opacity-100 ${folderMenu?.projectId === project.id ? "bg-[var(--surface-hover)] opacity-100" : "opacity-0 group-hover:opacity-100"}`}
                  aria-haspopup="menu"
                  aria-expanded={folderMenu?.projectId === project.id}
                  title={t.folder_menu(project.name)}
                  aria-label={t.folder_menu(project.name)}
                  onClick={(e) => {
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    setFolderMenu({ x: rect.left, y: rect.bottom + 4, projectId: project.id });
                  }}
                >
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                    <circle cx="3.5" cy="8" r="1.2" />
                    <circle cx="8" cy="8" r="1.2" />
                    <circle cx="12.5" cy="8" r="1.2" />
                  </svg>
                </button>
              )}
              </div>
              {open && (
                <div className="mb-1 ml-[15px] flex flex-col gap-px border-l border-[var(--border)] pl-2">
                  {project && (
                    <FolderTools
                      project={project}
                      git={git === true}
                      open={open}
                      types={types}
                      section={section?.key === folder.key ? section.kind : null}
                      onSection={(kind) => {
                        setSection(kind ? { key: folder.key, kind } : null);
                        // Unfolding one folder's files or changes folds the others to one line.
                        if (kind) setOpenState(Object.fromEntries(folders.map((f) => [f.key, f.key === folder.key])));
                      }}
                    />
                  )}
                  {(visibleLive.length > 0 || settledCount > 0) && <div className="tc-eyebrow px-2 pb-0.5 pt-2">{t.nav_chats}</div>}
                  {(() => {
                    const { starred, rest } = partitionStarredLive(visibleLive);
                    const renderLiveRow = (item: (typeof folder.live)[number], compact = false) => {
                      const type = types.get(item.terminalId) ?? "";
                      const state = liveStatus(item, opened[openedKey(item.terminalId)]);
                      const detail = rowDetails.get(item.terminalId);
                      const transcript = transcripts[item.terminalId];
                      const word = workingWord(transcript ? turnSeed(transcript) : item.turnStartedAt ?? item.terminalId, t.chat_working_words);
                      const taskText = detail?.task ? `T-${detail.task.n} · ${detail.part?.text ?? detail.task.title} · ${item.worktreeName}` : "";
                      const doneText = detail?.task?.report?.summary || detail?.task?.title;
                      const secondLine = item.state === "attention" && detail?.ask
                        ? <span className="truncate text-[var(--amber)]">{rowAskText(detail.ask, t)}</span>
                        : item.state === "active"
                          ? <><span className="tc-working-shimmer shrink-0">{word}</span><span className="truncate">{[item.currentTool, taskText].filter(Boolean).join(" · ")}</span></>
                          : item.state === "done" && doneText
                            ? <><span className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--green)_12%,transparent)] px-1.5 text-[10.5px] font-semibold text-[var(--green)]">{t.nav_row_done}</span><span className="truncate">{doneText}</span></>
                            : null;
                      const loc = terminalLocations.get(item.terminalId);
                      const starMark = item.starred ? (
                        <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="1.8" className="shrink-0 text-[var(--amber)]" aria-hidden="true">
                          <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                        </svg>
                      ) : null;
                      const trailing = <span className={`inline-flex shrink-0 items-center gap-1.5 ${!compact && canSettleChat(item) ? "group-hover:invisible group-focus-within:invisible" : ""}`}>{starMark}<span className="text-[11px] text-[var(--text-muted)]">{item.activityAt ? stamp(item.activityAt) : ""}</span></span>;
                      return (
                        <div key={item.terminalId} className="group relative">
                          <NavRow
                            small
                            dim={compact}
                            icon={compact ? renderAgentMark(type, item.terminalId, item.title) : state ? <Dot kind={state} /> : <span className="h-1.5 w-1.5 rounded-full border border-[var(--text-muted)] opacity-40" />}
                            secondLine={!compact && secondLine ? <><span className="inline-flex h-[11px] w-[11px] shrink-0 items-center justify-center [&>*]:!h-[11px] [&>*]:!w-[11px]">{renderAgentMark(type, item.terminalId, item.title)}</span>{secondLine}</> : undefined}
                            label={isPlainTitle(item.title, type) ? (names.get(item.terminalId) ?? item.title) : item.title}
                            title={item.locationLabel}
                            selected={focusedId === item.terminalId}
                            trailing={trailing}
                            onClick={() => openLive(item.terminalId)}
                            onContextMenu={
                              loc
                                ? (e) => {
                                    e.preventDefault();
                                    setChatMenu({
                                      kind: "live",
                                      x: e.clientX,
                                      y: e.clientY,
                                      terminalId: item.terminalId,
                                      title: isPlainTitle(item.title, type) ? (names.get(item.terminalId) ?? item.title) : item.title,
                                      projectId: loc.projectId,
                                      worktreeId: loc.worktreeId,
                                      starred: item.starred === true,
                                    });
                                  }
                                : undefined
                            }
                          />
                        {!compact && canSettleChat(item) && (
                          <button type="button" title={t.nav_row_settle} aria-label={t.nav_row_settle_chat(item.title)}
                            onClick={() => settleLive(item.terminalId)}
                            className="tc-sq-sm absolute right-1 top-1 inline-flex h-5 items-center bg-[var(--surface)] px-1.5 text-[11px] text-[var(--text-muted)] opacity-0 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100">
                            {t.nav_row_settle}
                          </button>
                        )}
                        </div>
                      );
                    };
                    return (
                      <>
                        {starred.map((item) => renderLiveRow(item))}
                        {starred.length > 0 && (rest.length > 0 || settledCount > 0) && (
                          <div role="separator" className="my-1 border-t border-[var(--border)]" />
                        )}
                        {rest.map((item) => renderLiveRow(item))}
                        {settledCount > 0 && (
                          <button type="button" aria-expanded={settledOpen}
                            className="tc-sq-ctl flex h-7 w-full items-center gap-1.5 px-2 text-left text-[12px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-secondary)]"
                            onClick={() => setExpanded((prev) => {
                              const next = new Set(prev);
                              const key = `${workdeskId}:${folder.key}`;
                              if (next.has(key)) next.delete(key); else next.add(key);
                              return next;
                            })}>
                            <Chevron open={settledOpen} />{t.nav_row_settled(settledCount)}
                          </button>
                        )}
                        {settledOpen && settledLive.map((item) => renderLiveRow(item, true))}
                      </>
                    );
                  })()}
                  {shownPast.map((entry) => (
                    <NavRow
                      key={entry.sessionId}
                      small
                      dim
                      icon={<Dot kind={liveStatus({ state: "done", activityAt: entry.lastActivityAt }, opened[openedKey(`past:${entry.sessionId}`)]) ?? "done"} />}
                      label={pastTitle(entry, t)}
                      trailing={<span className="shrink-0 text-[11px] text-[var(--text-muted)]">{stamp(entry.lastActivityAt)}</span>}
                      selected={readingSession === entry.sessionId}
                      onClick={() => openPast(entry)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setChatMenu({ kind: "past", x: e.clientX, y: e.clientY, entry });
                      }}
                    />
                  ))}
                  {project && git && (
                    <Worktrees
                      project={project}
                      onOpenMenu={(e, worktree) => {
                        setWorktreeMenu({
                          x: e.x,
                          y: e.y,
                          projectId: project.id,
                          worktreeId: worktree.id,
                        });
                      }}
                    />
                  )}
                </div>
              )}
            </section>
          );
        })}
        <NavNotes />
          </>
        )}
      </div>
      {folderMenu &&
        folderMenuProject &&
        createPortal(
          <ContextMenu
            x={folderMenu.x}
            y={folderMenu.y}
            onClose={() => setFolderMenu(null)}
            items={[
              {
                label: pinnedFolders.includes(folderMenuProject.path) ? "Unpin folder" : "Pin folder to top",
                onClick: () => togglePinFolder(folderMenuProject.path),
              },
              {
                label: "Folder settings…",
                onClick: () =>
                  openFolderSettings({
                    folderPath: folderMenuProject.path,
                    projectName: folderMenuProject.name,
                    isGit: gitFolders[folderMenuProject.path] === true,
                  }),
              },
              ...(folderMenuConfig && folderMenuConfig.scripts.filter((s) => !s.runOnWorktreeArchive).length > 0
                ? [
                    { type: "separator" as const },
                    { type: "label" as const, label: "Actions" },
                    ...folderMenuConfig.scripts
                      .filter((s) => !s.runOnWorktreeArchive)
                      .slice(0, 4)
                      .map((script) => ({
                        label: `▶ ${script.name}`,
                        onClick: () => {
                          const worktree =
                            folderMenuProject.worktrees.find((w) => w.isPrimary) ??
                            folderMenuProject.worktrees[0];
                          if (worktree) {
                            void runFolderScript({ project: folderMenuProject, worktree, script });
                          }
                        },
                      })),
                  ]
                : []),
              { type: "separator" as const },
              {
                label: t.panel_new_terminal,
                onClick: () => {
                  const worktree = folderMenuProject.worktrees.find((w) => w.isPrimary) ?? folderMenuProject.worktrees[0];
                  if (worktree) {
                    createTerminalInScene({ projectId: folderMenuProject.id, worktreeId: worktree.id, type: "shell" });
                  }
                },
              },
              { type: "separator" as const },
              ...editorItems({ path: folderMenuProject.path }),
              {
                label: "Copy path",
                onClick: () => {
                  void navigator.clipboard?.writeText(folderMenuProject.path);
                  useNotificationStore.getState().notify("info", `Copied ${folderMenuProject.path}`);
                },
              },
              { type: "separator" as const },
              {
                label: t.folder_remove,
                danger: true,
                onClick: () => void removeFolder(folderMenuProject.id),
              },
            ]}
          />,
          document.body,
        )}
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
                    ...(live.some((item) => item.terminalId === chatMenu.terminalId && canSettleChat(item) && !isChatSettled(item, settled)) ? [{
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
            {state === "need" ? <NeedsBadge text={t.nav_needs_you_word} /> : state === "run" ? <Dot kind="run" /> : null}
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

/** A folder; one git tracks wears </> inside it. */
function FolderGlyph({ git, label }: { git: boolean; label?: string }) {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke={git ? "var(--green)" : "var(--text-muted)"} strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round" className="shrink-0" style={{ opacity: git ? 0.85 : 1 }} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <path d="M2 4.5A1.5 1.5 0 013.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0114 6v5.5a1.5 1.5 0 01-1.5 1.5h-9A1.5 1.5 0 012 11.5z" />
      {git && <path d="M6.6 7.4L5.2 8.8l1.4 1.4M9.4 7.4l1.4 1.4-1.4 1.4" strokeWidth="1.3" />}
    </svg>
  );
}

function NeedsBadge({ text }: { text: string }) {
  return (
    <span className="shrink-0 rounded-full px-1.5 text-[10.5px] font-medium leading-[18px]" style={{ background: "color-mix(in srgb, var(--amber) 16%, transparent)", color: "var(--amber)" }}>
      {text}
    </span>
  );
}

/** One row, one destination: an icon, a label and at most one value on the right. */
/** A folder's artifacts: opens the Artifacts page on this folder, with how many it keeps. */
function ArtifactsRow({ path, selected }: { path: string; selected: boolean }) {
  const t = useT();
  const workdeskId = useCanvasRegistryStore((s) => s.activeCanvasId);
  const n = useArtifactCount(workdeskId, path);
  return (
    <NavRow
      small
      icon={<ArtifactGlyph size={14} />}
      label={t.art.navRow}
      selected={selected}
      onClick={() => openFolderTool({ kind: "artifacts", path })}
      trailing={<span className="text-[11px] text-[var(--text-muted)]" data-artifacts-count="">{n}</span>}
    />
  );
}

function MemoryGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 2.5c-2 0-3 1.2-3 2.5-1.3.3-2 1.3-2 2.5 0 1.3.8 2.2 2 2.5 0 1.5 1.2 3 3 3s3-1.5 3-3c1.2-.3 2-1.2 2-2.5 0-1.2-.7-2.2-2-2.5 0-1.3-1-2.5-3-2.5z" />
      <path d="M8 2.5v11" />
    </svg>
  );
}

function NavRow({
  icon,
  label,
  selected,
  dim,
  small,
  trailing,
  title,
  onClick,
  onContextMenu,
  pick = true,
  expanded,
  secondLine,
}: {
  icon: React.ReactNode;
  label: string;
  selected: boolean;
  dim?: boolean;
  small?: boolean;
  trailing?: React.ReactNode;
  title?: string;
  onClick: () => void;
  onContextMenu?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  /** Opens something (closes the navigator when it's over the rest); false for a row that unfolds. */
  pick?: boolean;
  /** For a row that unfolds: whether it is. */
  expanded?: boolean;
  secondLine?: React.ReactNode;
}) {
  return (
    <button
      type="button"
      data-nav-pick={pick ? "" : undefined}
      aria-expanded={expanded}
      aria-current={selected || undefined}
      title={title}
      onClick={onClick}
      onContextMenu={onContextMenu}
      className={`tc-sq-ctl flex ${secondLine ? "min-h-[44px] py-1.5" : small ? "h-7" : "h-8"} w-full items-center gap-2.5 px-2 text-left transition-colors duration-instant ${
        selected ? "bg-[var(--surface-hover)]" : "hover:bg-[color-mix(in_srgb,var(--surface-hover)_60%,transparent)]"
      }`}
    >
      <span className={`flex h-4 w-4 shrink-0 items-center justify-center text-[var(--text-muted)] ${secondLine ? "self-start" : ""}`}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className={`min-w-0 flex-1 truncate ${small ? "text-[12.5px]" : "text-[13px]"} ${dim ? "text-[var(--text-muted)]" : selected || !small || secondLine ? "text-[var(--text-primary)]" : "text-[var(--text-secondary)]"}`}>{label}</span>
          {trailing}
        </span>
        {secondLine && <span className="mt-0.5 flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-[11.5px] text-[var(--text-muted)]">{secondLine}</span>}
      </span>
    </button>
  );
}

/** Which of a folder's own lists is unfolded in the navigator. */
type FolderSection = "files" | "changes" | "actions";

function Chevron({ open }: { open: boolean }) {
  return (
    <svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`shrink-0 text-[var(--text-muted)] transition-transform duration-quick ${open ? "" : "-rotate-90"}`}>
      <path d="M4 6l4 4 4-4" />
    </svg>
  );
}

/** A folder's changed files, under its Changes: one opens its diff in the pane (a tab in the grid). */
function ChangedFiles({ path, openTool }: { path: string; openTool: string | null }) {
  const t = useT();
  const { fileDiffs, loading } = useWorktreeDiff(path);
  const note = (text: string) => <div className="py-1 pl-9 pr-2 text-[12px] text-[var(--text-muted)]">{text}</div>;
  if (fileDiffs.length === 0) return note(loading ? t.loading : t.nav_no_changes);
  return (
    <div className="flex flex-col gap-px pl-3">
      {fileDiffs.map((fd) => {
        const name = fd.file.name;
        const tool = { kind: "changes" as const, path, focus: name };
        return (
          <NavRow
            key={name}
            small
            icon={
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 1.75h5l3 3v9.5H4z" />
              </svg>
            }
            label={name.split("/").pop() ?? name}
            title={name}
            selected={openTool === folderToolId(tool)}
            onClick={() => openFolderTool(tool)}
            trailing={
              <span className="tc-mono shrink-0 text-[11px]">
                <span style={{ color: "var(--green)" }}>+{fd.file.additions}</span> <span style={{ color: "var(--red)" }}>−{fd.file.deletions}</span>
              </span>
            }
          />
        );
      })}
      <NavRow
        small
        dim
        icon={<span aria-hidden="true" className="h-1 w-1 rounded-full bg-current" />}
        label={t.nav_all_changes}
        selected={openTool === folderToolId({ kind: "changes", path })}
        onClick={() => openFolderTool({ kind: "changes", path })}
      />
    </div>
  );
}

/** A folder's own places: Files and Changes (unfolding here), History, Tasks, Memory, Terminal; or a way to start git. */
function FolderTools({
  project,
  git,
  open,
  types,
  section,
  onSection,
}: {
  project: ProjectData;
  git: boolean;
  open: boolean;
  types: ReadonlyMap<string, string>;
  /** Which of its own lists is unfolded in the navigator. */
  section: FolderSection | null;
  onSection: (section: FolderSection | null) => void;
}) {
  const t = useT();
  const primary = project.worktrees.find((w) => w.isPrimary) ?? project.worktrees[0];
  const path = primary?.path ?? null;
  const totals = useFolderChanges(git && open ? path : null);
  const shells = project.worktrees.flatMap((w) => w.terminals).filter((term) => !term.stashed && !isAgentTerminalType(types.get(term.id) ?? term.type));
  const [settingUp, setSettingUp] = useState(false);
  // As tall as its files, up to what the list has room for.
  const [filesHeight, setFilesHeight] = useState(132);
  const toolOpen = useCanvasPageStore((s) => (s.page === "tool" ? s.toolId : null));
  const mode = useWorkdeskViewStore((s) => s.mode);
  const gridNode = useWorkdeskViewStore((s) => s.openNode);
  const activeTool = mode === "grid" ? (gridNode?.kind === "tool" ? gridNode.id : null) : toolOpen;
  const parsedTool = activeTool ? parseFolderToolId(activeTool) : null;
  const isOpenTool = (kind: FolderToolKind) => !!path && parsedTool?.kind === kind && parsedTool.path === path;
  const folderConfig = useFolderConfigStore((s) => s.getCached(project.path));
  const openFolderSettings = useFolderConfigStore((s) => s.openModal);
  const runnableScripts: FolderScript[] = (folderConfig?.scripts ?? []).filter(
    (s) => !s.runOnWorktreeArchive,
  );
  const layout = useFolderToolsStore((s) => s.layout);
  const setLayout = useFolderToolsStore((s) => s.setLayout);
  const workdeskId = useCanvasRegistryStore((s) => s.activeCanvasId);
  const artifactCount = useArtifactCount(workdeskId, path);
  const filesContent = path ? (
    <div className="tc-nav-tree my-0.5 flex min-h-0 flex-col overflow-hidden" style={{ height: `min(${filesHeight}px, 420px, 52vh)` }}>
      <FilesContent worktreePath={path} onFileClick={openFileInView} active onContentHeight={setFilesHeight} />
    </div>
  ) : null;
  const actionsContent = primary ? (
    <div className="flex flex-col gap-px pl-3">
      {runnableScripts.map((script) => (
        <div key={script.id} className="group relative flex items-center">
          <button
            type="button"
            title={script.command}
            onClick={() => void runFolderScript({ project, worktree: primary, script })}
            className="tc-sq-ctl flex h-7 w-full items-center gap-2 px-2 pr-8 text-left transition-colors duration-instant hover:bg-[color-mix(in_srgb,var(--surface-hover)_60%,transparent)]"
          >
            <span className="text-[10px] text-[var(--green)]" aria-hidden="true">▶</span>
            <span className="min-w-0 shrink-0 text-[12px] font-medium text-[var(--text-primary)]">
              {script.name}
            </span>
            <span className="tc-mono min-w-0 flex-1 truncate text-[10.5px] text-[var(--text-muted)]">
              {script.command}
            </span>
          </button>
          {scriptSupportsPreviewPort(script) && (
            <button
              type="button"
              title={`Open preview in Browser tile`}
              aria-label={`Open ${script.name} preview in Browser tile`}
              onClick={(e) => {
                e.stopPropagation();
                openWorktreePreviewBrowser({
                  project,
                  worktree: primary,
                  urlTemplate: script.openBrowserUrl,
                });
              }}
              className="tc-sq-sm absolute right-1 top-1/2 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center text-[var(--text-muted)] opacity-0 transition-opacity hover:bg-[var(--surface-hover)] hover:text-[var(--amber)] group-hover:opacity-100 focus-visible:opacity-100"
            >
              <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                <circle cx="8" cy="8" r="5.5" />
                <path d="M2.5 8h11M8 2.5c1.8 1.6 1.8 9.4 0 11M8 2.5c-1.8 1.6-1.8 9.4 0 11" />
              </svg>
            </button>
          )}
        </div>
      ))}
      <button
        type="button"
        onClick={() =>
          openFolderSettings({
            folderPath: project.path,
            projectName: project.name,
            isGit: git,
            tab: "scripts",
          })
        }
        className="tc-sq-ctl flex h-6 w-full items-center px-2 text-left text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
      >
        {t.nav_strip_configure_actions}
      </button>
    </div>
  ) : null;
  const changeCount = totals && (totals.additions > 0 || totals.deletions > 0) ? (
    <span className="tc-mono max-w-20 overflow-hidden whitespace-nowrap text-[10px]">
      <span style={{ color: "var(--green)" }}>+{totals.additions}</span>{" "}
      <span style={{ color: "var(--red)" }}>−{totals.deletions}</span>
    </span>
  ) : null;
  const tools = [
    { key: "files", label: t.nav_files, icon: <File size={13} />, inline: true, enabled: !!path },
    { key: "changes", label: t.nav_changes, icon: <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true"><path d="M5 2.5v6M2 5.5h6M8.5 12.5h5" /></svg>, inline: true, enabled: git && !!path, count: changeCount },
    { key: "actions", label: t.nav_strip_actions, icon: <Play size={13} />, inline: true, enabled: !!primary, count: runnableScripts.length || null },
    { key: "history", label: t.nav_history, icon: <History size={13} />, inline: false, enabled: git && !!path },
    { key: "memory", label: t.nav_memory, icon: <MemoryGlyph />, inline: false, enabled: !!path },
    { key: "artifacts", label: t.art.navRow, icon: <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 1.5 14.5 8 8 14.5 1.5 8z" /></svg>, inline: false, enabled: !!path, count: artifactCount || null },
  ] as const;
  const activeDrawer = section === "changes" && !git ? null : section;
  return (
    <>
      {layout === "strip" ? (
        <>
          <div className="flex items-center gap-0.5 overflow-x-auto py-1 pl-2 pr-1" role="group" aria-label={t.nav_strip_tools}>
            {tools.map((tool) => {
              const selected = tool.inline ? section === tool.key : isOpenTool(tool.key as FolderToolKind);
              return (
                <button
                  key={tool.key}
                  type="button"
                  data-nav-pick={tool.inline ? undefined : ""}
                  disabled={!tool.enabled}
                  title={tool.inline ? t.nav_strip_inline(tool.label) : t.nav_strip_pane(tool.label)}
                  aria-label={tool.label}
                  aria-expanded={tool.inline ? section === tool.key : undefined}
                  aria-pressed={tool.inline ? undefined : selected}
                  onClick={() => {
                    if (tool.inline) onSection(section === tool.key ? null : tool.key as FolderSection);
                    else if (path) {
                      onSection(null);
                      openFolderTool({ kind: tool.key as FolderToolKind, path });
                    }
                  }}
                  className={`tc-sq-sm flex h-[26px] min-w-0 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-[11px] transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-30 ${selected ? "bg-[var(--surface-hover)] text-[var(--text-primary)]" : "text-[var(--text-muted)]"}`}
                  style={tool.key === "artifacts" ? { color: "var(--amber)" } : undefined}
                >
                  {tool.icon}
                  {"count" in tool && tool.count}
                </button>
              );
            })}
          </div>
          {activeDrawer && path && (
            <div className="my-1 ml-2 mr-1 border-l border-[var(--border)] py-1 pl-2" data-folder-tool-drawer={activeDrawer}>
              <div className="px-1.5 pb-1 text-[10.5px] font-semibold uppercase tracking-[.08em] text-[var(--text-muted)]">
                {tools.find((tool) => tool.key === activeDrawer)?.label}
              </div>
              {activeDrawer === "files" && filesContent}
              {activeDrawer === "changes" && <ChangedFiles path={path} openTool={activeTool} />}
              {activeDrawer === "actions" && actionsContent}
            </div>
          )}
        </>
      ) : (
        <>
          <NavRow
            small
            pick={false}
            expanded={section === "files"}
            icon={
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 1.75h5l3 3v9.5H4z" />
                <path d="M9 1.75v3h3" />
              </svg>
            }
            label={t.nav_files}
            selected={section === "files"}
            onClick={() => onSection(section === "files" ? null : "files")}
            trailing={<Chevron open={section === "files"} />}
          />
          {/* The folder's files, right here: picking one opens it in the pane (a tab in the grid). */}
          {section === "files" && path && filesContent}
          {git && (
            <NavRow
              small
              pick={false}
              expanded={section === "changes"}
              icon={
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
                  <path d="M5 2.5v6M2 5.5h6M8.5 12.5h5" />
                </svg>
              }
              label={t.nav_changes}
              selected={section === "changes"}
              onClick={() => onSection(section === "changes" ? null : "changes")}
              trailing={
                totals && (totals.additions > 0 || totals.deletions > 0) ? (
                  <span className="tc-mono shrink-0 text-[11px]">
                    <span style={{ color: "var(--green)" }}>+{totals.additions}</span> <span style={{ color: "var(--red)" }}>−{totals.deletions}</span>
                  </span>
                ) : (
                  <Chevron open={section === "changes"} />
                )
              }
            />
          )}
          {git && section === "changes" && path && <ChangedFiles path={path} openTool={activeTool} />}
          {git && path && (
            <NavRow
              small
              icon={
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
                  <circle cx="8" cy="8" r="5.5" />
                  <path d="M8 5v3.2l2 1.3" />
                </svg>
              }
              label={t.nav_history}
              selected={isOpenTool("history")}
              onClick={() => openFolderTool({ kind: "history", path })}
            />
          )}
          {path && (
            <NavRow
              small
              icon={<MemoryGlyph />}
              label={t.nav_memory}
              selected={isOpenTool("memory")}
              onClick={() => openFolderTool({ kind: "memory", path })}
            />
          )}
          {path && <ArtifactsRow path={path} selected={isOpenTool("artifacts")} />}
          {runnableScripts.length > 0 && primary && (
            <>
              <NavRow
                small
                pick={false}
                expanded={section === "actions"}
                icon={
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M5 3.5l7 4.5-7 4.5z" />
                  </svg>
                }
                label={t.nav_strip_actions}
                selected={section === "actions"}
                onClick={() => onSection(section === "actions" ? null : "actions")}
                trailing={
                  <span className="flex items-center gap-1.5">
                    <span className="text-[11px] text-[var(--text-muted)]">{runnableScripts.length}</span>
                    <Chevron open={section === "actions"} />
                  </span>
                }
              />
              {section === "actions" && actionsContent}
            </>
          )}
        </>
      )}
      <button
        type="button"
        title={t.nav_strip_layout}
        onClick={() => setLayout(layout === "strip" ? "rows" : "strip")}
        className="tc-sq-sm mx-2 my-0.5 flex h-5 items-center gap-1.5 px-1 text-[10px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
      >
        <LayoutList size={11} aria-hidden="true" />
        {layout === "strip" ? t.nav_strip_show_rows : t.nav_strip_show_strip}
      </button>
      {shells.length > 0 && (
        <NavRow
          small
          icon={
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="2" y="3" width="12" height="10" rx="2" />
              <path d="M5 6.5l2 1.5-2 1.5M8.5 10h2.5" />
            </svg>
          }
          label={t.nav_terminal}
          selected={false}
          onClick={() => panToTerminal(shells[0].id)}
          trailing={shells.length > 1 ? <span className="shrink-0 text-[11px] text-[var(--text-muted)]">{shells.length}</span> : undefined}
        />
      )}
      {!git && (
        <NavRow
          small
          dim
          icon={
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
              <path d="M6.6 5.4L4 8l2.6 2.6M9.4 5.4L12 8l-2.6 2.6" />
            </svg>
          }
          label={t.nav_not_git}
          title={t.nav_git_setup_hint}
          selected={false}
          onClick={() => {
            if (settingUp || !primary) return;
            setSettingUp(true);
            void window.feynest.git
              .init(primary.path)
              .then(() => window.dispatchEvent(new CustomEvent("feynest:git-changed", { detail: { path: project.path } })))
              .catch((error: unknown) => useNotificationStore.getState().notify("warn", error instanceof Error ? error.message : String(error)))
              .finally(() => setSettingUp(false));
          }}
          trailing={<span className="shrink-0 text-[11.5px] text-[var(--text-secondary)]">{settingUp ? "…" : t.nav_git_setup}</span>}
        />
      )}
    </>
  );
}

/** A git folder's other worktrees with full lifecycle actions (start chat, run action, preview, diff, merge, remove). */
function Worktrees({
  project,
  onOpenMenu,
}: {
  project: ProjectData;
  onOpenMenu: (pos: { x: number; y: number }, worktree: WorktreeData) => void;
}) {
  const t = useT();
  const folderConfig = useFolderConfigStore((s) => s.getCached(project.path));
  const others = useMemo(() => project.worktrees.filter((w) => !w.isPrimary), [project.worktrees]);
  const [idleOpen, setIdleOpen] = useState(false);
  const [changedPaths, setChangedPaths] = useState<Set<string>>(() => new Set());
  const pathKey = others.map((w) => w.path).join("\n");

  useEffect(() => {
    const diffApi = window.feynest?.project?.diff;
    const paths = pathKey ? pathKey.split("\n") : [];
    if (!diffApi || paths.length === 0) {
      setChangedPaths(new Set());
      return;
    }
    let live = true;
    const readAll = () => {
      void Promise.all(
        paths.map(async (p) => {
          try {
            const r = await diffApi(p);
            return [p, r.files.length > 0] as const;
          } catch {
            return [p, false] as const;
          }
        }),
      ).then((pairs) => {
        if (!live) return;
        setChangedPaths(new Set(pairs.filter(([, changed]) => changed).map(([p]) => p)));
      });
    };
    readAll();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = window.feynest?.fs?.onDirChanged?.((changed) => {
      if (!paths.some((p) => changed.startsWith(p))) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(readAll, 800);
    });
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      off?.();
    };
  }, [pathKey]);

  const { active, idle } = useMemo(
    () => partitionQuietWorktrees(others, changedPaths),
    [others, changedPaths],
  );

  if (others.length === 0) return null;

  const renderWorktreeRow = (w: WorktreeData) => {
    const port = allocateWorktreePort(project.path, w.path, false);
    return (
      <div
        key={w.id}
        className="group relative"
        onContextMenu={(e) => {
          e.preventDefault();
          onOpenMenu({ x: e.clientX, y: e.clientY }, w);
        }}
      >
        <NavRow
          small
          icon={
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
              <circle cx="5" cy="3.5" r="1.5" />
              <circle cx="5" cy="12.5" r="1.5" />
              <circle cx="11" cy="5.5" r="1.5" />
              <path d="M5 5v6M11 7c0 2.5-6 2-6 4" />
            </svg>
          }
          label={w.name}
          title={`${w.path} (FEYNEST_PORT=${port})`}
          selected={false}
          onClick={() => openFolderTool({ kind: "changes", path: w.path })}
          trailing={
            <span className="flex shrink-0 items-center gap-1 pr-0 transition-opacity duration-quick group-hover:opacity-0">
              {w.terminals.length > 0 && (
                <span className="text-[11px] text-[var(--text-muted)]">{w.terminals.length}</span>
              )}
            </span>
          }
        />
        <button
          type="button"
          title={`Start chat in ${w.name}`}
          aria-label={`Start chat in ${w.name}`}
          onClick={(e) => {
            e.stopPropagation();
            const def = resolveDefaultAgentLaunch(folderConfig?.defaultAgent ?? null);
            const where = {
              projectId: project.id,
              worktreeId: w.id,
              label: `${project.name} · ${w.name}`,
            };
            if (def) startWorker(def.entry, where, def.profile, def.customAgent);
            else startWorker(dockEntry("claude"), where);
          }}
          className="tc-sq-sm absolute right-7 top-1/2 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center text-[var(--text-muted)] opacity-0 transition-opacity duration-quick hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] group-hover:opacity-100 focus-visible:opacity-100"
        >
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <path d="M8 3v10M3 8h10" />
          </svg>
        </button>
        <button
          type="button"
          title={`Worktree actions for ${w.name}`}
          aria-label={`Worktree actions for ${w.name}`}
          onClick={(e) => {
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            onOpenMenu({ x: rect.left, y: rect.bottom + 4 }, w);
          }}
          className="tc-sq-sm absolute right-1 top-1/2 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center text-[var(--text-muted)] opacity-0 transition-opacity duration-quick hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] group-hover:opacity-100 focus-visible:opacity-100"
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <circle cx="3.5" cy="8" r="1.2" />
            <circle cx="8" cy="8" r="1.2" />
            <circle cx="12.5" cy="8" r="1.2" />
          </svg>
        </button>
      </div>
    );
  };

  return (
    <>
      <div className="tc-eyebrow px-2 pb-0.5 pt-2">{t.nav_worktrees}</div>
      {active.map(renderWorktreeRow)}
      {idle.length > 0 && (
        <>
          <button
            type="button"
            aria-expanded={idleOpen}
            onClick={() => setIdleOpen((v) => !v)}
            className="tc-sq-ctl flex h-7 w-full items-center gap-1.5 px-2 text-left text-[12px] text-[var(--text-muted)] transition-colors duration-instant hover:bg-[color-mix(in_srgb,var(--surface-hover)_60%,transparent)] hover:text-[var(--text-secondary)]"
          >
            <Chevron open={idleOpen} />
            <span className="min-w-0 flex-1 truncate">{t.nav_idle_worktrees(idle.length)}</span>
          </button>
          {idleOpen && idle.map(renderWorktreeRow)}
        </>
      )}
    </>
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

/** What a git folder has changed, read when it's open. */
function useFolderChanges(path: string | null): DiffTotals | null {
  const [totals, setTotals] = useState<DiffTotals | null>(null);
  useEffect(() => {
    if (!path || !window.feynest?.project?.diff) {
      setTotals(null);
      return;
    }
    let live = true;
    const read = () =>
      window.feynest.project
        .diff(path)
        .then((r) => live && setTotals(diffTotals(r.files)))
        .catch(() => live && setTotals(null));
    void read();
    // Again when something in the folder changes, a moment after.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = window.feynest.fs?.onDirChanged?.((changed) => {
      if (!changed.startsWith(path)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void read(), 800);
    });
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      off?.();
    };
  }, [path]);
  return totals;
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
