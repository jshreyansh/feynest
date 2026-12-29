import { Search, LayoutGrid, List, FileText, X, Star } from "lucide-react";
import { WorkdeskNavigation } from "./WorkdeskNavigation";
import { navigationWidths, overviewInventory, overviewPlainText, overviewType, overviewTypes, queryOverview, type OverviewType, type OverviewState, type OverviewSort, type OverviewCard } from "./overviewModel";
import "./workdeskNavigation.css";
import "./overviewDesign.css";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useT } from "../i18n/useT";
import { folderToolTitle } from "../components/FolderToolView";
import { parseFolderToolId } from "../actions/folderTools";
import { useArtifactsStore } from "../stores/artifactsStore";
import { useProjectStore } from "../stores/projectStore";
import { CanvasEmptyState } from "../components/CanvasEmptyState";
import { JobCount } from "../toolbar/chat/JobBar";
import { FolderBar } from "./FolderBar";
import { Dropdown, StatusChip } from "../components/ui/parts";
import { useTelemetryById } from "../terminal/terminalTelemetry";
import { useAgentActivityStore } from "../stores/agentActivityStore";
import { useBrowserCardStore } from "../stores/browserCardStore";
import { useBrowserTabState } from "../stores/browserTabStateStore";
import { browserCanvasColor } from "../../shared/browser-canvas-theme";
import { useIdentityStore } from "../stores/identityStore";
import { useNotes } from "../board/notes";
import { useBoardStore } from "../stores/boardStore";
import { removeFileTile } from "../files/fileTileActions";
import { useTasks } from "../tasks/taskStore";
import { openTask } from "../tasks/taskActions";
import { COLUMN_COLOR } from "../tasks/taskWords";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useLeftChromeInset, useLeftChromeShift } from "../stores/chromeLayout";
import { useManagerChatStore } from "../stores/managerChatStore";
import { tabKey, useWorkdeskViewStore, type OpenNode } from "../stores/workdeskViewStore";
import { closeTerminalInScene } from "../actions/terminalSceneActions";
import { useWaitingAgents, wantsTo } from "../board/canvasRequests";
import { useCanvasRequestsByTask } from "../attention/waiting";
import { removeBrowserCardFromScene } from "../actions/sceneCardActions";
import { useBrowserDrivingStore } from "../browser/browserDriving";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { CHROME_INSET } from "../stores/canvasStore";
import { TITLE_STRIP_CSS } from "../toolbar/titleStripHeight";
import { agentIcon } from "../toolbar/agentIcons";
import { useCustomAgentsStore } from "../stores/customAgentsStore";
import { findAgentAdapter } from "../../shared/agent-adapters";
import { readTerminalTail } from "../terminal/terminalRegistry";
import type { ChatTranscript } from "../../shared/chat-transcript";
import { cleanTailLines } from "./terminalTail";
import { useBrowserSnapshots } from "./browserSnapshots";
import {
  MAX_OVERVIEW_PREVIEWS,
  MAX_PARKED_TABS,
  OverviewPreviewCache,
  reconcileParkedTabs,
  recordParkedTab,
} from "./workdeskRetention";
import { WorkdeskTab as NodeTab } from "./WorkdeskTab";
import { TabIcon } from "./TabIcon";
import { GridArea, OVERVIEW, useSteadyOrder, type GridBox } from "./panels/GridArea";
import { grid, useGridMotion } from "./panels/gridMotion";
import { keepLeaves, panelsOf } from "./panels/panelTree";
import { FileCardView, useFileTiles } from "./FileCards";
import { useFileInfo } from "../files/useFileInfo";
import { formatFileSize } from "../../shared/file-tiles";
import { BrowserTabIcon, BrowserTabSound } from "./BrowserTabIcon";
import {
  buildWorkdeskSections,
  minutesSince,
  type BrowserCard,
  type NoteCard,
  type TaskCard,
  type TerminalCard,
  type WorkdeskCard,
  type TabCard,
} from "./workdeskModel";
import { TERMINAL_ID_PATTERN } from "../toolbar/sessionReaderModel";
import { terminalName } from "../actions/terminalLookup";

/**
 * The workdesk view (T7), to the right of the docked chat: a strip of tabs,
 * each a node full size, and before them the overview, every node on the
 * canvas as a card, in agents, browsers by profile, and terminals and notes.
 * Cards show live status and the last lines worth reading; a card opens its
 * node in a tab.
 */

type Dict = ReturnType<typeof useT>;

const TAIL_ROWS = 40;
const TAIL_LINES = 6;
const TAIL_REFRESH_MS = 1500;
function ShellIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M7 10l3 2-3 2M12 14h4" />
    </svg>
  );
}

function NoteIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M9 4h6l-1 6 3 3H7l3-3zM12 13v7" />
    </svg>
  );
}

/** The same status chip the Sessions list uses; idle is plain text. */
function StatusLabel({ card, now, t }: { card: TerminalCard; now: number; t: Dict }) {
  if (card.state === "active") return <StatusChip tone="live">{t.workdesk_state_running(minutesSince(card.since, now))}</StatusChip>;
  if (card.state === "attention") {
    const error = card.attentionReason === "error";
    return <StatusChip tone={error ? "error" : "ask"}>{error ? t.workdesk_state_error : t.workdesk_state_needs_you}</StatusChip>;
  }
  if (card.state === "done") return <StatusChip>{t.workdesk_state_done}</StatusChip>;
  return <span className="text-[var(--text-secondary)]">{t.workdesk_state_idle}</span>;
}

const NO_CHATS: Record<string, ChatTranscript> = {};

function lastReply(transcript: ChatTranscript | undefined): string[] {
  if (!transcript) return [];
  for (const message of [...transcript.messages].reverse()) {
    if (message.role !== "assistant") continue;
    const part = [...message.parts].reverse().find(p => p.type === "text" && p.text.trim());
    if (part?.type === "text") {
      const named = part.text.replace(TERMINAL_ID_PATTERN, (match, id: string) => terminalName(id) ?? match);
      return cleanTailLines(named.split("\n"), TAIL_LINES);
    }
  }
  return [];
}

/** An open node's contents: only its own card changing draws it again, not the grid around it. */
const WorkdeskTab = memo(function WorkdeskTab({ card, onClose }: { card: TabCard; onClose: (card: TabCard) => void }) {
  const close = useCallback(() => onClose(card), [card, onClose]);
  return <NodeTab card={card} onClose={close} />;
});

/**
 * Unmount-on-hide host for `useBrowserSnapshots`: when the user leaves Overview
 * or switches workdesk, unmounting this child immediately releases retained PNG
 * snapshot strings and stops capture timers without altering `browserSnapshots.ts`.
 */
function OverviewSnapshotsHost({
  browserIds,
  onSnapshots,
}: {
  browserIds: readonly string[];
  onSnapshots: (next: Record<string, string>) => void;
}) {
  const raw = useBrowserSnapshots(browserIds, true, 3000);
  useEffect(() => {
    onSnapshots(raw);
  }, [raw, onSnapshots]);
  return null;
}

/** The key a card is pulled out by; a task opens inside the board, so it has none. */
function dragKeyOf(card: OverviewCard): string | undefined {
  return card.kind === "task" ? undefined : card.kind === "file" ? `file:${card.path}` : `${card.kind}:${card.id}`;
}

function TaskIcon() { return <List size={14} aria-hidden="true" />; }
function CardIcon({ card }: { card: OverviewCard }) {
  const customAgents = useCustomAgentsStore((s) => s.agents);
  const customAgent =
    card.kind === "terminal" && card.launch.customAgentId
      ? customAgents.find((a) => a.id === card.launch.customAgentId)
      : undefined;
  const icon = card.kind === "terminal" && card.isAgent ? agentIcon(card.type) : null;
  return <span className="tc-overview-icon">{icon ? <img src={icon} alt="" draggable={false} />
    : customAgent?.iconUrl ? <img src={customAgent.iconUrl} alt="" draggable={false} className="rounded-[3px] bg-white/90 object-contain p-[1px]" />
    : customAgent ? <span className="inline-flex h-4 w-4 items-center justify-center rounded-[3px] border border-[var(--border)] bg-[var(--surface)] text-[9.5px] font-semibold text-[var(--text-secondary)]">{(customAgent.name.trim()[0] ?? "A").toUpperCase()}</span>
    : card.kind === "browser" ? <BrowserTabIcon cardId={card.id} favicon={card.favicon} />
    : card.kind === "task" ? <TaskIcon /> : card.kind === "note" ? <NoteIcon />
    : card.kind === "file" ? <FileText size={14} /> : <ShellIcon />}</span>;
}
function openOverviewCard(card: OverviewCard) {
  const view = useWorkdeskViewStore.getState();
  if (card.kind === "task") openTask(card.id);
  else if (card.kind === "file") view.openFile(card.path);
  else view.setOpenNode({ kind: card.kind, id: card.id });
}
function cardName(card: OverviewCard) { return card.kind === "terminal" ? card.label : card.kind === "task" ? `T-${card.n} ${card.title}` : card.title; }
function CardStatus({ card, now, t }: { card: OverviewCard; now: number; t: Dict }) {
  return card.kind === "terminal" ? (card.chatMode ? <span className="inline-flex items-center gap-1.5"><JobCount terminalId={card.id} /><StatusLabel card={card} now={now} t={t} /></span> : <StatusLabel card={card} now={now} t={t} />)
    : card.kind === "task" ? <StatusChip tone={card.column === "needs" ? "ask" : card.column === "working" ? "live" : undefined}>{t.tb.columns[card.column]}</StatusChip>
    : card.kind === "browser" ? <BrowserTabSound cardId={card.id} /> : null;
}
function TerminalCardView({ card, lines, now, t, onClose }: { card: TerminalCard; lines: string[]; now: number; t: Dict; onClose: () => void }) {
  const customAgents = useCustomAgentsStore((s) => s.agents);
  const customAgent = card.launch.customAgentId
    ? customAgents.find((a) => a.id === card.launch.customAgentId)
    : undefined;
  const activity = overviewPlainText(lines.join("\n"));
  const product = card.isAgent
    ? customAgent
      ? (customAgent.protocol === "acp" ? "ACP Chat" : "Custom CLI")
      : (findAgentAdapter(card.type)?.displayName ?? card.type)
    : t.overview_kind.terminals;
  // An agent still named after its product says what it is instead of its name twice.
  const typeLabel = product === card.label ? (card.isAgent ? t.overview_kind.agents : t.overview_kind.terminals) : product;
  return <div className="tc-overview-card-wrap" data-closable="" data-drag-key={dragKeyOf(card)}>
    <button type="button" className="tc-overview-card tc-overview-agent" data-attention={card.state === "attention" || undefined} onClick={() => openOverviewCard(card)}>
      <span className="tc-overview-card-top"><CardIcon card={card} /><span>{typeLabel}</span>{card.starred && <Star size={11} fill="currentColor" strokeWidth={1.8} className="tc-overview-star" aria-label={t.nav_starred} />}{card.isManager && <span className="tc-overview-card-role">{t.workdesk_manager_badge}</span>}</span>
      <span className="tc-overview-card-name">{card.label}</span>
      <span className="tc-overview-card-body">{activity || (card.chatMode ? t.workdesk_in_chat : card.jobSource ? t.jobBar.outputGone : t.workdesk_no_output)}</span>
      <span className="tc-overview-card-foot"><span className="truncate">{card.subtitle !== card.label ? card.subtitle : ""}</span><CardStatus card={card} now={now} t={t} /></span>
    </button>
    <button type="button" className="tc-overview-card-close" data-overview-close="" aria-label={t.workdesk_close_title(card.label)} title={t.close} onClick={(e) => { e.stopPropagation(); onClose(); }}>
      <X size={13} strokeWidth={1.8} aria-hidden="true" />
    </button>
  </div>;
}
function BrowserCardView({ card, picture, profile, t, onClose }: { card: BrowserCard; picture: string | undefined; profile: string; t: Dict; onClose: () => void }) {
  const canvasBg = browserCanvasColor(useBrowserTabState(card.id).canvasScheme);
  return <div className="tc-overview-card-wrap" data-closable="" data-drag-key={dragKeyOf(card)}>
    <button type="button" className="tc-overview-card tc-overview-browser" onClick={() => openOverviewCard(card)}>
      <span className="tc-overview-card-top"><CardIcon card={card} /><span className="truncate">{profile}</span><BrowserTabSound cardId={card.id} /></span>
      <span className="tc-overview-card-name">{card.title}</span>
      {picture ? <span className="tc-overview-browser-picture" style={{ backgroundColor: canvasBg }}><img src={picture} alt="" draggable={false} style={{ backgroundColor: canvasBg }} /></span>
        : <span className="tc-overview-browser-host">{card.host || t.workdesk_section_browsers}</span>}
      <span className="tc-overview-card-foot"><span className="truncate">{card.host ? card.url.replace(/^https?:\/\//, "") : card.url}</span></span>
    </button>
    <button type="button" className="tc-overview-card-close" data-overview-close="" aria-label={t.browser_menu_close} title={t.browser_menu_close} onClick={(e) => { e.stopPropagation(); onClose(); }}>
      <X size={13} strokeWidth={1.8} aria-hidden="true" />
    </button>
  </div>;
}
function TaskCardView({ card, t }: { card: TaskCard; t: Dict }) {
  return <button type="button" className="tc-overview-card" data-attention={card.column === "needs" || undefined} onClick={() => openTask(card.id)}>
    <span className="tc-overview-card-top"><TaskIcon /><span>{`T-${card.n}`}</span><span className="ml-auto"><CardStatus card={card} now={0} t={t} /></span></span>
    <span className="tc-overview-card-name">{card.title}</span>
    <span className="tc-overview-card-body">{card.note}</span>
    {card.progress && <span className="tc-overview-card-foot"><span className="tc-overview-progress" aria-hidden="true"><span style={{ width: `${card.percent}%`, background: COLUMN_COLOR[card.column] }} /></span><span>{card.progress}</span></span>}
  </button>;
}
function NoteCardView({ card, t, onClose }: { card: NoteCard; t: Dict; onClose: () => void }) {
  // A note's first line is its name; the body shows what follows it.
  const rest = overviewPlainText(card.body.startsWith(card.title) ? card.body.slice(card.title.length) : card.body);
  return <div className="tc-overview-card-wrap" data-closable="" data-drag-key={dragKeyOf(card)}>
    <button type="button" className="tc-overview-card tc-overview-note" onClick={() => openOverviewCard(card)}>
      <span className="tc-overview-card-top"><NoteIcon /><span>{t.overview_kind.notes}</span></span>
      <span className="tc-overview-card-name">{card.title}</span>
      {(rest || card.title !== t.overview_empty_note) && <span className="tc-overview-card-body">{rest || t.overview_empty_note}</span>}
    </button>
    <button type="button" className="tc-overview-card-close" data-overview-close="" aria-label={t.workdesk_close_title(card.title)} title={t.close} onClick={(e) => { e.stopPropagation(); onClose(); }}>
      <X size={13} strokeWidth={1.8} aria-hidden="true" />
    </button>
  </div>;
}
/** The folder a file sits in, with the home folder shortened. */
function fileFolder(path: string) {
  return path.slice(0, path.lastIndexOf("/")).replace(/^\/Users\/[^/]+(?=\/|$)/, "~") || "/";
}
/** What a file is and how big, read the same way its card reads it. */
function FileRowDetails({ path, t }: { path: string; t: Dict }) {
  const { info } = useFileInfo(path);
  const ext = path.includes(".") ? path.slice(path.lastIndexOf(".") + 1).toUpperCase() : "";
  const text = info && !info.ok ? t.file_tile_missing_title : [ext || t.overview_kind.files, info?.ok ? formatFileSize(info.size) : ""].filter(Boolean).join(" · ");
  return <td className="tc-overview-table-details" title={path}><span>{text}</span></td>;
}
/** A native table keeps headers and cells aligned and announces column relationships. */
function OverviewRow({ card, lines, now, t, typeLabel, profile, onClose }: { card: OverviewCard; lines: string[]; now: number; t: Dict; typeLabel: string; profile?: string; onClose?: () => void }) {
  const name = cardName(card);
  const context = card.kind === "terminal" ? card.subtitle : card.kind === "browser" ? profile : card.kind === "file" ? fileFolder(card.path) : "";
  const details = card.kind === "terminal" ? overviewPlainText(lines.join("\n")) : card.kind === "browser" ? card.url : card.kind === "task" ? [card.progress, card.note].filter(Boolean).join(" — ") : card.kind === "note" ? overviewPlainText(card.body.startsWith(card.title) ? card.body.slice(card.title.length) : card.body) : "";
  return <tr data-drag-key={dragKeyOf(card)} data-attention={(card.kind === "terminal" && card.state === "attention") || (card.kind === "task" && card.column === "needs") || undefined}>
    <th scope="row"><button type="button" className="tc-overview-open" onClick={() => openOverviewCard(card)} title={name}><CardIcon card={card} /><span className="truncate">{name}</span>{card.kind === "terminal" && card.starred && <Star size={11} fill="currentColor" strokeWidth={1.8} className="tc-overview-star" aria-label={t.nav_starred} />}</button></th>
    <td className="tc-overview-table-type">{typeLabel}</td>
    <td className="tc-overview-table-context" title={context}><span>{context || "—"}</span></td>
    {card.kind === "file" ? <FileRowDetails path={card.path} t={t} />
      : <td className="tc-overview-table-details" title={details}><span>{details || "—"}</span></td>}
    <td className="tc-overview-table-status"><CardStatus card={card} now={now} t={t} /></td>
    <td className="tc-overview-table-actions">
      {onClose && (
        <button type="button" className="tc-overview-row-close" data-overview-close="" aria-label={t.workdesk_close_title(name)} title={t.close} onClick={(e) => { e.stopPropagation(); onClose(); }}>
          <X size={13} strokeWidth={1.8} aria-hidden="true" />
        </button>
      )}
    </td>
  </tr>;
}

export function WorkdeskView() {
  const t = useT();
  const orientation = useWorkdeskViewStore(s => s.tabOrientation);
  const pinned = useWorkdeskViewStore(s => s.tabsPinned);
  const [pane, setPane] = useState<HTMLElement | null>(null);
  const [widths, setWidths] = useState(() => navigationWidths(800, pinned));
  const searchInput = useRef<HTMLInputElement>(null);
  const resultsRegion = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [type, setType] = useState<OverviewType>("all");
  const [starredOnly, setStarredOnly] = useState(false);
  const [state, setState] = useState<OverviewState>("all");
  const [sort, setSort] = useState<OverviewSort>("attention");
  const [list, setList] = useState(false);
  useLayoutEffect(() => {
    if (!pane) return;
    // The pane changes size every frame while it's dragged; the rail seldom does.
    const measure = () => setWidths((was) => {
      const next = navigationWidths(pane.getBoundingClientRect().width || 800, pinned);
      return next.expanded === was.expanded && next.allocated === was.allocated ? was : next;
    });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [pane, pinned]);
  const mode = useWorkdeskViewStore((s) => s.mode);
  const openNode = useWorkdeskViewStore((s) => s.openNode);
  const setOpenNode = useWorkdeskViewStore((s) => s.setOpenNode);
  const panels = useWorkdeskViewStore((s) => s.panels);
  const loadPanels = useWorkdeskViewStore((s) => s.loadPanels);
  const noteTabs = useWorkdeskViewStore((s) => s.noteTabs);
  const phases = useGridMotion((s) => s.phases);
  // Put back as tabs: what was typed in them is kept until they're closed (T-111).
  const [parked, setParked] = useState<readonly string[]>([]);
  const hiddenTabs = useWorkdeskViewStore((s) => s.hiddenTabs);
  const [closing, setClosing] = useState<WorkdeskCard | null>(null);
  const sessionTabs = useWorkdeskViewStore((s) => s.sessionTabs);
  const fileTabs = useWorkdeskViewStore((s) => s.fileTabs);
  const toolTabs = useWorkdeskViewStore((s) => s.toolTabs);
  const tasksTab = useWorkdeskViewStore((s) => s.tasksTab);
  const usageTab = useWorkdeskViewStore((s) => s.usageTab);
  const projects = useProjectStore((s) => s.projects);
  const telemetry = useTelemetryById();
  const activityMirror = useAgentActivityStore((s) => s.mirror);
  const browserCards = useBrowserCardStore((s) => s.cards);
  const identities = useIdentityStore((s) => s.identities);
  const tasks = useTasks();
  const notes = useNotes();
  const canvases = useCanvasRegistryStore((s) => s.canvases);
  const activeCanvasId = useCanvasRegistryStore((s) => s.activeCanvasId);
  const leftInset = useLeftChromeInset();
  const leftShift = useLeftChromeShift();
  const [tails, setTails] = useState<Record<string, string[]>>({});
  const fileTiles = useFileTiles();
  const [now, setNow] = useState(() => Date.now());
  const waiting = useWaitingAgents();
  const failedKey = useManagerChatStore((s) => Object.entries(s.transcripts).flatMap(([id, chat]) => (chat.failure || chat.problem ? [id] : [])).sort().join("\n"));
  const failed = useMemo(() => new Set(failedKey ? failedKey.split("\n") : []), [failedKey]);
  // Tasks whose agent asked to change a drawing while on them.
  const { byTask } = useCanvasRequestsByTask(tasks);
  const drawingAsks = useMemo(
    () => new Map([...byTask].map(([id, [r]]) => [id, `${t.canvas_ask_wants[wantsTo(r)](r.name)} ${r.titles.length === 1 ? `"${r.titles[0]}"` : t.canvas_ask_several(r.titles.length)}`])),
    [byTask, t],
  );

  const managerTerminalId = (canvases.find((c) => c.id === activeCanvasId) ?? canvases[0])?.workspaceManagerTerminalId ?? null;
  const sections = useMemo(() => {
    const identityNames: Record<string, string> = {};
    for (const [id, identity] of Object.entries(identities)) identityNames[id] = identity.name;
    return buildWorkdeskSections({
      activity: activityMirror?.byId,
      projects,
      telemetry,
      browsers: Object.values(browserCards),
      identityNames,
      tasks,
      drawingAsks,
      notes,
      managerTerminalId,
      waiting,
      failed,
    });
  }, [activityMirror, projects, telemetry, browserCards, identities, tasks, drawingAsks, notes, managerTerminalId, waiting, failed]);

  // The cards' last lines, read from each terminal's screen while the grid shows.
  const terminalIds = useMemo(
    () => [...sections.agents, ...sections.terminals].map((c) => c.id),
    [sections],
  );
  const allCards = useMemo<WorkdeskCard[]>(
    () => [...sections.agents, ...sections.terminals, ...sections.browserGroups.flatMap((g) => g.cards), ...sections.notes],
    [sections],
  );
  // An artifact opened in a tab goes by its title, not "artifact.json".
  const artifactList = useArtifactsStore((s) => (activeCanvasId ? s.byWorkdesk[activeCanvasId] : undefined));
  const artifactTitles = useMemo(() => new Map((artifactList ?? []).map((a) => [a.manifestPath, a.manifest.title])), [artifactList]);
  // Past sessions and files opened here, each in a tab after the nodes.
  const extraCards = useMemo<TabCard[]>(
    () => [
      ...(tasksTab ? [{ kind: "tasks", id: "all", title: t.tb.navTasks } as TabCard] : []),
      ...(usageTab ? [{ kind: "usage", id: "all", title: t.usage_title } as TabCard] : []),
      ...sessionTabs.map((s): TabCard => ({ kind: "session", id: s.id, title: s.title ?? t.reader_loading, agent: s.agent })),
      ...fileTabs.map((p): TabCard => ({ kind: "file", id: p, title: artifactTitles.get(p) ?? p.split("/").pop() ?? p })),
      ...toolTabs.map((id): TabCard => ({ kind: "tool", id, title: folderToolTitle(parseFolderToolId(id), t) })),
    ],
    [sessionTabs, fileTabs, toolTabs, tasksTab, usageTab, t, artifactTitles],
  );
  const cardOf = useMemo(() => new Map([...allCards, ...extraCards].map((c) => [tabKey(c), c])), [allCards, extraCards]);
  // The layout, without panels whose node is gone or hasn't loaded yet.
  useLayoutEffect(() => {
    if (activeCanvasId) loadPanels(activeCanvasId);
  }, [activeCanvasId, loadPanels]);
  const tree = useMemo(() => keepLeaves(panels, (key) => cardOf.has(key)), [panels, cardOf]);
  const openCard: TabCard | null = (openNode && !panelsOf(tree).includes(tabKey(openNode)) && cardOf.get(tabKey(openNode))) || null;
  // The cards' last lines of a chat, followed only while the cards show.
  const overviewShown = mode === "grid" && !openCard;
  const transcripts = useManagerChatStore((s) => (overviewShown ? s.transcripts : NO_CHATS));
  // A node closed while its tab was open, or was the last one: back to the
  // overview. One just added may not be listed yet, so only a node that was
  // seen counts as closed.
  const seenOpen = useRef<string | null>(null);
  useEffect(() => {
    if (openCard) seenOpen.current = tabKey(openCard);
    else if (openNode && seenOpen.current === tabKey(openNode) && !cardOf.has(tabKey(openNode))) useWorkdeskViewStore.getState().forgetTab(openNode);
  }, [openNode, openCard, cardOf]);
  const rawBrowserIds = sections.browserGroups.flatMap((g) => g.cards.map((c) => c.id));
  const browserIdsKey = rawBrowserIds.join("|");
  const browserIds = useMemo(
    () => (browserIdsKey ? browserIdsKey.split("|") : []),
    [browserIdsKey],
  );
  const browserIdSet = useMemo(() => new Set(browserIds), [browserIds]);
  const workdeskKey = activeCanvasId ?? "default";
  const previewCacheRef = useRef<OverviewPreviewCache | null>(null);
  if (!previewCacheRef.current) {
    previewCacheRef.current = new OverviewPreviewCache({ maxEntries: MAX_OVERVIEW_PREVIEWS });
  }
  const [snapshots, setSnapshots] = useState<Record<string, string>>({});
  const handleSnapshots = useCallback(
    (incoming: Record<string, string>) => {
      const next = previewCacheRef.current!.sync(incoming, browserIdSet, workdeskKey);
      setSnapshots((prev) => {
        const prevKeys = Object.keys(prev);
        const nextKeys = Object.keys(next);
        if (prevKeys.length === nextKeys.length && nextKeys.every((k) => prev[k] === next[k])) {
          return prev;
        }
        return next;
      });
    },
    [browserIdSet, workdeskKey],
  );

  // Release retained Overview preview PNGs whenever Overview hides or the workdesk changes.
  useEffect(() => {
    if (!overviewShown || browserIds.length === 0) {
      previewCacheRef.current?.clearAll();
      setSnapshots((prev) => (Object.keys(prev).length === 0 ? prev : {}));
    }
  }, [overviewShown, workdeskKey, browserIds.length]);

  // Clear parked tabs & terminal tail caches when leaving Grid or switching workdesks.
  useEffect(() => {
    if (mode !== "grid") {
      setParked((prev) => (prev.length === 0 ? prev : []));
      setTails((prev) => (Object.keys(prev).length === 0 ? prev : {}));
      previewCacheRef.current?.clearAll();
      setSnapshots((prev) => (Object.keys(prev).length === 0 ? prev : {}));
    }
  }, [mode]);

  useEffect(() => {
    setParked((prev) => (prev.length === 0 ? prev : []));
    setTails((prev) => (Object.keys(prev).length === 0 ? prev : {}));
    previewCacheRef.current?.clearAll();
    setSnapshots((prev) => (Object.keys(prev).length === 0 ? prev : {}));
  }, [workdeskKey]);

  useEffect(() => () => {
    previewCacheRef.current?.clearAll();
  }, []);

  // A background job's tile has no terminal of its own: its card shows the job's latest output.
  const jobTiles = useMemo(
    () => [...sections.agents, ...sections.terminals].flatMap((c) => (c.jobSource ? [{ id: c.id, ...c.jobSource }] : [])),
    [sections],
  );
  useEffect(() => {
    if (mode !== "grid" || openCard) return;
    let live = true;
    let inFlight = false;
    const tailsEqual = (prev: Record<string, string[]>, next: Record<string, string[]>): boolean => {
      const prevKeys = Object.keys(prev);
      const nextKeys = Object.keys(next);
      if (prevKeys.length !== nextKeys.length) return false;
      for (const k of nextKeys) {
        const a = prev[k];
        const b = next[k];
        if (!a || a.length !== b.length) return false;
        for (let i = 0; i < b.length; i += 1) {
          if (a[i] !== b[i]) return false;
        }
      }
      return true;
    };
    const read = () => {
      if (inFlight || (typeof document !== "undefined" && document.hidden)) return;
      inFlight = true;
      const next: Record<string, string[]> = {};
      for (const id of terminalIds) {
        const rows = readTerminalTail(id, TAIL_ROWS);
        if (rows) next[id] = cleanTailLines(rows, TAIL_LINES);
      }
      void Promise.all(
        jobTiles.map(async (tile) => {
          const out = await window.feynest.chat.jobOutput(tile.terminalId, tile.jobId).catch(() => null);
          if (out) next[tile.id] = cleanTailLines(out.split("\n").slice(-40), TAIL_LINES);
        }),
      )
        .then(() => {
          if (!live) return;
          setTails((prev) => (tailsEqual(prev, next) ? prev : next));
        })
        .finally(() => {
          inFlight = false;
        });
    };
    setNow(Date.now());
    read();
    const timer = window.setInterval(read, TAIL_REFRESH_MS);
    // Relative "Nm" durations only change by minute; refresh `now` every 30s
    // instead of forcing a full overview re-render every 1.5s when idle.
    const clockTimer = window.setInterval(() => {
      if (live && !(typeof document !== "undefined" && document.hidden)) {
        setNow(Date.now());
      }
    }, 30_000);
    return () => {
      live = false;
      window.clearInterval(timer);
      window.clearInterval(clockTimer);
    };
  }, [mode, terminalIds, jobTiles, openCard]);

  const inventory = useMemo(() => overviewInventory(sections, fileTiles), [sections, fileTiles]);
  const result = useMemo(() => queryOverview(inventory, query, type, state, sort, starredOnly), [inventory, query, type, state, sort, starredOnly]);
  const typeLabels: Record<OverviewType, string> = { all: t.nav_all, agents: t.workdesk_section_agents, browsers: t.workdesk_section_browsers, tasks: t.tb.navTasks, notes: t.workdesk_section_notes, files: t.workdesk_section_files, terminals: t.workdesk_section_terminals };
  // The strip: every terminal and browser, and a note while it's open or was
  // put back from a panel. In the tabs' own order, which doesn't follow
  // state: a tab stays put. What's out in a panel has no tab (T-111).
  const out = useMemo(() => panelsOf(tree), [tree]);
  const tabCards: TabCard[] = [
    ...sections.tabs.filter((c) => c === openCard || !hiddenTabs.includes(tabKey(c))),
    ...sections.notes.filter((c) => c === openCard || noteTabs.includes(c.id)),
    ...extraCards,
  ].filter((c) => !out.includes(tabKey(c)) && phases[tabKey(c)] !== "carried");
  /** Closing a tab moves to the one beside it, as a browser does. */
  const nextAfter = (card: TabCard): OpenNode | null => {
    if (card !== openCard) return openNode;
    const at = tabCards.indexOf(card);
    const next = tabCards[at + 1] ?? tabCards[at - 1];
    return next ? { kind: next.kind, id: next.id } : null;
  };
  /** Only ask before closing when work is actively running or waiting on you (Chrome-style). */
  const needsCloseConfirmation = (card: WorkdeskCard): boolean => {
    if (card.kind === "terminal") {
      if (card.isManager) return true;
      const chatRunning = Boolean(useManagerChatStore.getState().transcripts[card.id]?.running);
      const activeTurn = card.state === "active";
      const awaitingInput = card.attentionReason === "awaiting_input" || waiting.has(card.id);
      return chatRunning || activeTurn || awaitingInput;
    }
    if (card.kind === "browser") {
      const driving = useBrowserDrivingStore.getState().byCard[card.id];
      return Boolean(driving?.driver) || (driving?.asks?.length ?? 0) > 0;
    }
    return false;
  };
  const performClose = async (card: WorkdeskCard) => {
    const next = nextAfter(card);
    if (card.kind === "terminal") {
      if (!(await closeTerminalInScene(card.projectId, card.worktreeId, card.id))) return;
    } else if (card.kind === "browser") {
      removeBrowserCardFromScene(card.id);
    } else if (card.kind === "note") {
      const board = useBoardStore.getState();
      board.checkpoint();
      board.remove([card.id]);
    }
    useWorkdeskViewStore.getState().forgetTab(card);
    setOpenNode(next);
  };
  const closeTab = (card: TabCard) => {
    // A session or file tab just closes; reading or editing it is all it was.
    if (card.kind === "session" || card.kind === "file" || card.kind === "tasks" || card.kind === "usage" || card.kind === "tool") {
      const next = nextAfter(card);
      if (card.kind === "session") useWorkdeskViewStore.getState().closeSession(card.id);
      else if (card.kind === "tasks") useWorkdeskViewStore.getState().closeTasks();
      else if (card.kind === "usage") useWorkdeskViewStore.getState().closeUsage();
      else if (card.kind === "tool") useWorkdeskViewStore.getState().closeTool(card.id);
      else useWorkdeskViewStore.getState().closeFile(card.id);
      setOpenNode(next);
      return;
    }
    if (card.kind === "note") {
      const next = nextAfter(card);
      useWorkdeskViewStore.getState().forgetTab(card);
      setOpenNode(next);
      return;
    }
    if (needsCloseConfirmation(card)) {
      setClosing(card);
      return;
    }
    void performClose(card);
  };
  const closeNow = useRef(closeTab);
  closeNow.current = closeTab;
  const closeCard = useCallback((card: TabCard) => closeNow.current(card), []);
  const confirmClose = async () => {
    const card = closing;
    setClosing(null);
    if (!card) return;
    await performClose(card);
  };
  const closeOverviewCard = (card: OverviewCard) => {
    if (card.kind === "terminal" || card.kind === "browser" || card.kind === "note") {
      if (needsCloseConfirmation(card)) {
        setClosing(card);
      } else {
        void performClose(card);
      }
    } else if (card.kind === "file") {
      removeFileTile(card.id);
    }
  };

  const linesOf = (card: TerminalCard) => (card.chatMode ? lastReply(transcripts[card.id]) : (tails[card.id] ?? []));
  const empty = sections.counts.all === 0 && fileTiles.length === 0;
  const nextTab = (key: string): OpenNode | null => {
    const card = cardOf.get(key);
    return card ? nextAfter(card) : null;
  };
  // Chats, files and past sessions hold what you've typed or where you'd got to,
  // bounded to an LRU of MAX_PARKED_TABS so old DOM/canvas trees are reclaimed.
  const onParked = (key: string) => {
    const card = cardOf.get(key);
    const keeps = card?.kind === "file" || card?.kind === "session" || (card?.kind === "terminal" && card.chatMode);
    if (keeps) setParked((was) => recordParkedTab(was, key, MAX_PARKED_TABS));
  };
  const openKey = openCard ? tabKey(openCard) : OVERVIEW;
  useEffect(() => {
    if (parked.length === 0) return;
    const valid = new Set(cardOf.keys());
    const active = new Set([openKey, ...out]);
    const next = reconcileParkedTabs(parked, valid, active, MAX_PARKED_TABS);
    if (next.length !== parked.length || next.some((k, i) => parked[i] !== k)) {
      setParked(next);
    }
  }, [parked, cardOf, openKey, out]);
  const shownKeys = useSteadyOrder(mode !== "grid" ? [] : [...new Set([openKey, ...out, ...Object.keys(phases), ...parked])].filter((key) => key === OVERVIEW || cardOf.has(key)));
  if (mode !== "grid") return null;

  const overview = (
      <div className="tc-overview-scroll">
        <header className="tc-overview-header">
          <div className="tc-overview-heading-row">
            <div className="tc-overview-heading"><h1>{t.nav_overview}</h1><span className="tc-overview-total">{inventory.length}</span></div>
            <FolderBar inline />
            <label className="tc-overview-search">
              <Search size={15} aria-hidden="true" />
              <input ref={searchInput} type="search" onKeyDown={e => { if (e.key === "ArrowDown") { const first = resultsRegion.current?.querySelector<HTMLButtonElement>("button"); if (first) { e.preventDefault(); first.focus(); } } }} aria-label={t.nav_search} placeholder={t.nav_search} value={query} onChange={e => setQuery(e.target.value)} />
            </label>
          </div>
          <div className="tc-overview-toolbar">
            <div className="tc-overview-facets" role="group" aria-label={t.nav_type_filter}>
              {overviewTypes.map(key => <button key={key} type="button" aria-pressed={type === key} onClick={() => setType(key)}>{typeLabels[key]}<span>{result.counts[key]}</span></button>)}
            </div>
            <button
              type="button"
              className="tc-overview-starred-filter"
              aria-pressed={starredOnly}
              onClick={() => setStarredOnly(v => !v)}
            >
              <Star size={12} fill={starredOnly ? "currentColor" : "none"} strokeWidth={1.8} aria-hidden="true" />
              {t.nav_starred}
              <span>{result.starredCount}</span>
            </button>
            <div className="tc-overview-options">
              <label><span>{t.nav_state}</span><Dropdown label={t.nav_state} value={state} onChange={(value) => setState(value as OverviewState)} options={[{ value: "all", label: t.nav_all_states }, { value: "attention", label: t.workdesk_state_needs_you }, { value: "running", label: t.nav_running }, { value: "done", label: t.workdesk_state_done }, { value: "idle", label: t.workdesk_state_idle }]} /></label>
              <label><span>{t.nav_sort}</span><Dropdown label={t.nav_sort} value={sort} onChange={(value) => setSort(value as OverviewSort)} options={[{ value: "attention", label: t.nav_attention }, { value: "name", label: t.nav_name }, { value: "type", label: t.nav_type }]} /></label>
              <div className="tc-overview-view-controls" role="group" aria-label={t.workdesk_view_as}>
                <button type="button" aria-label={t.nav_grid} title={t.nav_grid} aria-pressed={!list} onClick={() => setList(false)}><LayoutGrid size={15} /></button>
                <button type="button" aria-label={t.nav_list} title={t.nav_list} aria-pressed={list} onClick={() => setList(true)}><List size={15} /></button>
              </div>
            </div>
          </div>
        </header>
        {empty && projects.length === 0 && <div className="relative min-h-[420px]"><CanvasEmptyState /></div>}
        {empty && projects.length > 0 && <div className="py-16 text-center text-[13px] text-[var(--text-secondary)]">{t.workdesk_empty}</div>}
        <div role="status" className="sr-only">{t.nav_results(result.visible.length)}</div>
        {!empty && result.visible.length === 0 && <div className="py-12 text-center text-[13px] text-[var(--text-secondary)]">
          <p>{t.nav_no_results}</p><button type="button" className="tc-nav-control mx-auto mt-3" onClick={() => { setQuery(""); setType("all"); setStarredOnly(false); setState("all"); }}>{t.nav_clear}</button>
        </div>}
        <div ref={resultsRegion} className="tc-overview-results"
          // A card dragged out becomes a panel, as a tab does (T-111).
          onPointerDown={e => {
            const target = e.target as Element;
            const card = target.closest<HTMLElement>("[data-drag-key]");
            if (card && !target.closest("[data-overview-close]")) grid()?.press(e.nativeEvent, card.dataset.dragKey!, card);
          }}
          onKeyDown={e => {
          if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
          const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button.tc-overview-card, button.tc-overview-open")];
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          if (index < 0) return;
          e.preventDefault();
          if (e.key === "ArrowUp" && index === 0) { searchInput.current?.focus(); return; }
          const next = e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1 : Math.max(0, Math.min(buttons.length - 1, index + (["ArrowLeft", "ArrowUp"].includes(e.key) ? -1 : 1)));
          buttons[next]?.focus();
        }}>
          {list ? <div className="tc-overview-table-wrap"><table className="tc-overview-table" aria-label={t.nav_overview}>
            <colgroup><col className="tc-overview-col-name" /><col className="tc-overview-col-type" /><col className="tc-overview-col-context" /><col /><col className="tc-overview-col-status" /><col className="tc-overview-col-actions" /></colgroup>
            <thead><tr><th scope="col">{t.nav_name}</th><th scope="col" className="tc-overview-table-type">{t.nav_type}</th><th scope="col" className="tc-overview-table-context">{t.overview_context}</th><th scope="col" className="tc-overview-table-details">{t.overview_details}</th><th scope="col">{t.nav_state}</th><th scope="col" className="sr-only">{t.close}</th></tr></thead>
            <tbody>{result.visible.map(card => <OverviewRow key={`${card.kind}:${card.id}`} card={card} lines={card.kind === "terminal" ? linesOf(card) : []} now={now} t={t} typeLabel={t.overview_kind[overviewType(card) as Exclude<OverviewType, "all">]} profile={card.kind === "browser" ? identities[card.identityId]?.name : undefined} onClose={card.kind === "task" ? undefined : () => closeOverviewCard(card)} />)}</tbody>
          </table></div> : <div className="tc-overview-grid">
            {result.visible.map(card => card.kind === "terminal" ? <TerminalCardView key={`${card.kind}:${card.id}`} card={card} lines={linesOf(card)} now={now} t={t} onClose={() => closeOverviewCard(card)} />
              : card.kind === "browser" ? <BrowserCardView key={`${card.kind}:${card.id}`} card={card} picture={snapshots[card.id]} profile={identities[card.identityId]?.name ?? t.workdesk_section_browsers} t={t} onClose={() => closeOverviewCard(card)} />
              : card.kind === "task" ? <TaskCardView key={`${card.kind}:${card.id}`} card={card} t={t} />
              : card.kind === "note" ? <NoteCardView key={`${card.kind}:${card.id}`} card={card} t={t} onClose={() => closeOverviewCard(card)} />
              : <FileCardView key={`${card.kind}:${card.id}`} tile={fileTiles.find(tile => tile.id === card.id)!} />)}
          </div>}

        </div>
      </div>
  );
  const boxes = shownKeys.map((key): GridBox => {
    const card = cardOf.get(key);
    if (!card) return { key, name: t.nav_overview, icon: null, content: overview };
    return { key, name: card.kind === "terminal" ? card.label : card.title, icon: <TabIcon card={card} />, content: <WorkdeskTab card={card} onClose={closeCard} /> };
  });

  return (
    <GridArea
      tree={tree}
      open={openKey}
      boxes={boxes}
      inset={{ left: orientation === "vertical" ? widths.allocated : 0, top: orientation === "horizontal" ? 48 : 0 }}
      vertical={orientation === "vertical"}
      // Beside whatever is open on the left (the chat, a panel, the Hub), never under it.
      left={leftInset}
      shift={leftShift}
      nextTab={nextTab}
      onParked={onParked}
      onMain={setPane}
      label={t.workdesk_view_grid}
      nav={
        <WorkdeskNavigation
          cards={tabCards}
          active={openCard}
          close={closeTab}
          width={widths.expanded}
          reserved={widths.allocated}
          panelCount={out.length}
          onGather={() => out.forEach((key) => grid()?.minimise(key))}
        />
      }
      onKeyDown={(e) => {
        // Esc leaves a tab for the overview, unless it's meant for a terminal, the note or a panel.
        if (e.key !== "Escape" || !openCard) return;
        const target = e.target as HTMLElement;
        if (target.closest(".tc-xterm-host, [data-wd-box][data-role=panel]") || target.tagName === "TEXTAREA") return;
        setOpenNode(null);
      }}
    >
      {overviewShown && browserIds.length > 0 && (
        <OverviewSnapshotsHost
          key={workdeskKey}
          browserIds={browserIds}
          onSnapshots={handleSnapshots}
        />
      )}
      <ConfirmDialog
        open={closing !== null}
        title={closing ? t.workdesk_close_title(closing.title) : ""}
        body={
          closing?.kind === "browser"
            ? t.workdesk_close_browser_body
            : closing?.kind === "note"
              ? t.workdesk_close_note_body
            : closing?.kind === "terminal" && closing.isAgent
              ? t.workdesk_close_agent_body
              : t.workdesk_close_terminal_body
        }
        confirmLabel={t.close}
        confirmTone="danger"
        onCancel={() => setClosing(null)}
        onConfirm={confirmClose}
      />
    </GridArea>
  );
}
