import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useCanvasPageStore } from "../stores/canvasPageStore";
import { showsInGrid, useWorkdeskViewStore, type OpenNode } from "../stores/workdeskViewStore";
import { useWaitingHere } from "../attention/waiting";
import { useMemoryPendingCount } from "../components/MemoryView";
import { openFolderTool, parseFolderToolId, workdeskArtifactsTool, workdeskMemoryTool } from "../actions/folderTools";
import { openAllTasks, openUsage } from "../actions/openSession";
import { ArtifactsIcon, LeavingDeskIcon, ManagerChatIcon, MemoryIcon, NavigatorIcon, RAIL_ICON_SIZE, SettingsIcon, TasksIcon, UsageIcon } from "./railIcons";
import { CHROME_INSET, LEFT_RAIL_WIDTH } from "../stores/canvasStore";
import { useAccountsStore } from "../stores/accountsStore";
import { TITLE_STRIP_CSS } from "./titleStripHeight";
import { useSettingsModalStore } from "../stores/settingsModalStore";
import { useChatDockStore } from "../stores/chatDockStore";
import { useNeedsYouCount } from "./LiveSessions";
import { ViewControls } from "./ViewControls";
import { formatShortcut, useShortcutStore } from "../stores/shortcutStore";
import { useT } from "../i18n/useT";
import { useEffect, useMemo, useRef, useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { parseDockPinId, useDockStore, type DockId } from "../stores/dockStore";
import { useProjectStore } from "../stores/projectStore";
import { useUpdaterStore } from "../stores/updaterStore";
import { UpdateModal } from "../components/UpdateModal";
import { UpdateStatusButton } from "./UpdateStatusButton";
import { AllNodesIcon } from "./NodeTray";
import { DOCK_ENTRIES, DockIcon, createFromDock, dockEntry, startWorker, useDockAvailability, workerFolders, type DockEntry, type WorkerFolder } from "./dockEntries";
import { ContextMenu } from "../components/ContextMenu";
import { PickerPopover } from "../agents/AgentPicker";
import { useAgentsWaitingIds, useBrowserAsksHere } from "../attention/waiting";
import { useWaitingAgents } from "../board/canvasRequests";
import { PebbleIcon } from "../icons/pebbles/PebbleIcon";
import { useBrowserCardStore } from "../stores/browserCardStore";
import { AgentCard, ArtifactsCard, BrowsersCard, MemoryCard, NotesCard, TasksCard, TerminalsCard, UsageCard, railOf, type RailFoot } from "./RailList";
import { openByIcon, openNotPinned } from "./railModel";
import "./nav-list.css";
import { AgentLaunchOptions, shouldShowLaunchOptions } from "../agents/AgentLaunchOptions";
import { addCloudTerminal } from "../actions/dockActions";
import { CLOUD_LABEL } from "./chat/CloudSessionBar";
import { HandoffDialogsHost } from "./chat/HandoffDialogsHost";
import { useHandoffStore } from "../stores/handoffStore";
import { useNotificationStore } from "../stores/notificationStore";
import { getTranslations } from "../i18n/useT";
import { selectEnabledProfiles, useHarnessProfilesStore } from "../stores/harnessProfilesStore";
import { useCustomAgentsStore } from "../stores/customAgentsStore";
import { isProfileHarnessId, type HarnessProfile } from "../../shared/harness-profiles";
import type { CustomAgentRecord } from "../../shared/custom-agents";

/**
 * The left rail — everywhere you can look, plus Settings.
 *
 * Both edges used to mix verbs. The left rail held the two panel surfaces and
 * then every "add this to the canvas" button; the right rail held the Hub and
 * the four code surfaces, whose panel opened on that side. So "open Git" and
 * "start a Claude terminal" sat on opposite edges from their own siblings, and
 * the two panels could cover both margins at once.
 *
 * They are split by verb now. Everything that opens a view of work you already
 * have lives here — the Hub, the chat, Sessions, Files, Diff, Git, Memory — and
 * everything that creates something lives on the right rail. One panel opens
 * beside this rail, never two, because the surfaces that fill it are all
 * reached from the same column.
 */

const isMac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);

const buttonCls =
  "tc-rail-btn relative inline-flex h-[34px] w-[34px] shrink-0 items-center justify-center transition-[background-color,transform] duration-quick active:scale-[0.94] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] motion-reduce:transition-none";

/** An agent's tile on the rail: 26px, its logo about 20 inside. */
const RAIL_TILE = 26;

/**
 * The second step of Start another: choose where and how the new agent runs.
 */
function RailLaunchPopover({
  anchor,
  label,
  entry,
  folders,
  profiles,
  pinnedProfile,
  customAgent,
  onClose,
}: {
  anchor: HTMLElement;
  label: string;
  entry: DockEntry;
  folders: WorkerFolder[];
  profiles: HarnessProfile[];
  pinnedProfile?: HarnessProfile;
  customAgent?: CustomAgentRecord;
  onClose: (refocus: boolean) => void;
}) {
  const [pickingFolder, setPickingFolder] = useState(false);

  return (
    <PickerPopover
      anchor={anchor}
      label={label}
      width={308}
      beside
      sideAnchor={railOf(anchor)}
      role="menu"
      onClose={onClose}
      onEscape={() => {
        if (pickingFolder) {
          setPickingFolder(false);
          return true;
        }
        return false;
      }}
    >
        <div className="tc-ap-subhead px-1.5">
          {customAgent?.iconUrl ? (
            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] bg-white/92 p-0.5">
              <img src={customAgent.iconUrl} alt="" className="h-4 w-4 object-contain" draggable={false} />
            </span>
          ) : !customAgent ? (
            <DockIcon art={entry.art} scale={0.72} />
          ) : null}
          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
            {label}
          </span>
        </div>
      <AgentLaunchOptions
        label={label}
        entry={entry}
        folders={folders}
        profiles={profiles}
        pinnedProfile={pinnedProfile}
        customAgent={customAgent}
        pickingFolder={pickingFolder}
        onPickingFolderChange={setPickingFolder}
        onLaunch={(folder, profile, accountId) => {
          onClose(false);
          startWorker(entry, folder, profile ?? pinnedProfile, customAgent, accountId);
        }}
        onLaunchCloud={(folder, provider, input, accountId) => {
          onClose(false);
          void addCloudTerminal(provider, folder, { input, accountId }).then((id) => {
            if (!id) return;
            useNotificationStore.getState().notify("info", getTranslations().worker_started(CLOUD_LABEL[provider], folder.label));
            const view = useWorkdeskViewStore.getState();
            if (view.mode === "grid") view.setOpenNode({ kind: "terminal", id });
          });
        }}
      />
    </PickerPopover>
  );
}

const FIRST_AGENT = DOCK_ENTRIES.find((e) => e.group === "agents") ?? DOCK_ENTRIES[0];

/** What a rail icon stands for: a built-in node, an agent with a profile, or an agent you added. Null when it's gone or switched off. */
function useRailPin(id: DockId): { entry: DockEntry; name: string; profile?: HarnessProfile; customAgent?: CustomAgentRecord } | null {
  const t = useT();
  const pin = parseDockPinId(id);
  const profile = useHarnessProfilesStore((s) => (pin?.kind === "profile" ? s.profiles.find((p) => p.id === pin.profileId && p.enabled) : undefined));
  const customAgent = useCustomAgentsStore((s) => (pin?.kind === "custom" ? s.agents.find((a) => a.id === pin.agentId && a.enabled) : undefined));
  if (pin?.kind === "builtin") {
    const entry = dockEntry(pin.id);
    return { entry, name: entry.label(t) };
  }
  if (profile) return { entry: DOCK_ENTRIES.find((e) => e.terminalType === profile.harnessId) ?? FIRST_AGENT, name: profile.label, profile };
  if (customAgent) return { entry: FIRST_AGENT, name: customAgent.name, customAgent };
  return null;
}

/**
 * One icon of the dock. Hovering says its name. A click lists open instances
 * first, with a separate Start another step for launch choices. A
 * right-click (or two-finger tap) lists what's open. An agent whose CLI isn't
 * installed stays visible but dimmed, and a click says why: aria-disabled
 * rather than disabled, so the reason shows on hover.
 */
function RailPin({ id, pinned, open, count, waiting }: { id: DockId; /** False: here only while something of it is open. */ pinned: boolean; /** Its open chats or terminals. */ open: readonly string[]; /** How many are open, browsers included. */ count: number; /** One of them waits for you. */ waiting: boolean }) {
  const pin = useRailPin(id);
  return pin && <RailPinButton id={id} pin={pin} pinned={pinned} open={open} count={count} waiting={waiting} />;
}

function RailPinButton({ id, pin: { entry, name, profile, customAgent }, pinned, open, count, waiting }: { id: DockId; pin: NonNullable<ReturnType<typeof useRailPin>>; pinned: boolean; open: readonly string[]; count: number; waiting: boolean }) {
  const t = useT();
  const cli = useDockAvailability(entry);
  // An agent you added brings its own command, so no built-in CLI stands for it.
  const missing = !customAgent && cli.missing;
  const reason = customAgent ? null : cli.title;
  const allProfiles = useHarnessProfilesStore((s) => s.profiles);
  const togglePin = useDockStore((s) => s.togglePin);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [showing, setShowing] = useState<{ kind: "list" } | { kind: "start"; folders: WorkerFolder[] } | null>(null);
  const isAgent = entry.group === "agents";
  const profiles = isAgent && !profile && !customAgent && isProfileHarnessId(entry.terminalType) ? selectEnabledProfiles(allProfiles, entry.terminalType) : [];
  const hint = customAgent
    ? `${name} · ${customAgent.protocol === "acp" ? "ACP Chat" : "Terminal CLI"}`
    : missing
      ? (reason ?? name)
      : profile?.defaultModel
        ? `${name} (${profile.defaultModel})`
        : isAgent
          ? t.dock_start_worker(name)
          : t.dock_add(name);

  /** Start another is a separate step after the open list. */
  const start = () => {
    const folders = isAgent && !missing ? workerFolders() : [];
    if (folders.length > 0 && shouldShowLaunchOptions({ folders, profiles, pinnedProfile: profile, customAgent, harnessId: entry.terminalType })) {
      setShowing({ kind: "start", folders });
      return;
    }
    createFromDock(entry, reason, missing, profile, customAgent);
  };
  const onClose = (refocus: boolean) => {
    setShowing(null);
    if (refocus) buttonRef.current?.focus();
  };
  const card = buttonRef.current && { anchor: buttonRef.current, onClose };
  const foot = (label: string): RailFoot => ({ start: { label, run: () => start() }, pin: { pinned, toggle: () => togglePin(id) } });

  return (
    <>
      <button
        ref={buttonRef}
        className={`${buttonCls}${missing ? " opacity-40" : ""}`}
        data-open={showing ? "" : undefined}
        aria-disabled={missing || undefined}
        aria-haspopup="menu"
        aria-expanded={showing ? true : undefined}
        onClick={() => {
          if (showing) setShowing(null);
          else if (count > 0) setShowing({ kind: "list" });
          else start();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setShowing(showing?.kind === "list" ? null : { kind: "list" });
        }}
        title={showing ? undefined : hint}
        aria-label={[hint, count > 0 && t.rl.open(count), waiting && t.nav_needs_you_word].filter(Boolean).join(" · ")}
      >
        {(count > 0 || waiting) && <span aria-hidden="true" className={waiting ? "tc-rail-waiting" : "tc-rail-open"} />}
        <RailPinFace entry={entry} profile={profile} customAgent={customAgent} />

      </button>
      {showing?.kind === "start" && buttonRef.current && (
        <RailLaunchPopover anchor={buttonRef.current} label={name} entry={entry} folders={showing.folders} profiles={profiles} pinnedProfile={profile} customAgent={customAgent} onClose={onClose} />
      )}
      {showing?.kind === "list" && card && (
        isAgent ? <AgentCard {...card} name={name} ids={open} foot={foot(count > 0 ? t.rl.startAnother : t.rl.startOne)} />
        : entry.id === "shell" ? <TerminalsCard {...card} foot={foot(t.rl.newTerminal)} />
        : entry.id === "browser" ? <BrowsersCard {...card} foot={foot(t.rl.newBrowser)} />
        : entry.id === "note" ? <NotesCard {...card} foot={foot(t.rl.newNote)} />
        : <TasksCard {...card} foot={foot(t.rl.newTask)} />
      )}
    </>
  );
}

function RailPinFace({ entry, profile, customAgent }: { entry: DockEntry; profile?: HarnessProfile; customAgent?: CustomAgentRecord }) {
  if (customAgent) {
    return (
      <span className="tc-icon-shell" style={{ width: RAIL_TILE, height: RAIL_TILE }}>
        {customAgent.iconUrl ? (
          <img src={customAgent.iconUrl} alt="" className="h-5 w-5 rounded-[5px] bg-white/90 object-contain p-[2px]" draggable={false} />
        ) : (
          <span className="text-[11px] font-semibold text-[var(--text-secondary)]">{(customAgent.name.trim()[0] ?? "?").toUpperCase()}</span>
        )}
      </span>
    );
  }
  if (entry.art.pebble) return <PebbleIcon name={entry.art.pebble} size={RAIL_ICON_SIZE} />;
  const tile = <DockIcon art={entry.art} scale={RAIL_TILE / 30} />;
  if (!profile) return tile;
  return (
    <span className="relative inline-flex">
      {tile}
      <span
        aria-hidden="true"
        className="absolute -bottom-0.5 -right-0.5 inline-flex h-3 w-3 items-center justify-center rounded-full border border-[var(--bg)] text-[7px] font-bold"
        style={{ background: "var(--accent)", color: "var(--accent-foreground)" }}
      >
        <SlidersHorizontal size={7} strokeWidth={2.75} />
      </span>
    </span>
  );
}

/** What's open on the workdesk, by icon, kept the same while nothing opens or closes. */
function useOpenByIcon(): { open: ReadonlyMap<DockId, readonly string[]>; browsers: number } {
  const projects = useProjectStore((s) => s.projects);
  const managerId = useCanvasRegistryStore((s) => (s.canvases.find((c) => c.id === s.activeCanvasId) ?? s.canvases[0])?.workspaceManagerTerminalId ?? null);
  const browsers = useBrowserCardStore((s) => Object.keys(s.cards).length);
  const open = useMemo(() => openByIcon(projects.flatMap((p) => p.worktrees.flatMap((w) => w.terminals)), managerId), [projects, managerId]);
  return { open, browsers };
}

/** The dock's icons: the ones you keep, then any that are open but not kept. */
function RailPins() {
  const pinned = useDockStore((s) => s.pinned);
  const { open, browsers } = useOpenByIcon();
  const atTerminals = useAgentsWaitingIds();
  const onCanvas = useWaitingAgents();
  const browserAsks = useBrowserAsksHere();
  const pin = (id: DockId, kept: boolean) => {
    const ids = open.get(id) ?? NONE_OPEN;
    const browser = id === "browser";
    return (
      <RailPin
        key={id}
        id={id}
        pinned={kept}
        open={ids}
        count={browser ? browsers : ids.length}
        waiting={browser ? browserAsks.length > 0 : ids.some((x) => onCanvas.has(x) || atTerminals.includes(x))}
      />
    );
  };
  return (
    <>
      {pinned.map((id) => pin(id, true))}
      {openNotPinned(open, pinned, browsers).map((id) => pin(id, false))}
    </>
  );
}

const NONE_OPEN: readonly string[] = [];

/** A rail button's "needs you" or "recording" dot. */
function RailDot() {
  return <span aria-hidden="true" className="tc-rail-waiting" />;
}

interface Destination {
  key: "tasks" | "memory" | "artifacts" | "usage";
  label: string;
  Icon: (props: { notify?: number }) => React.ReactElement;
  notify: number;
  active: boolean;
  dot: boolean;
  open: () => void;
  List: (props: { anchor: HTMLElement; onClose: (refocus: boolean) => void }) => React.ReactElement;
}

/** A page of the workdesk: a click shows it or puts it away, a right-click lists what's in it now. */
function DestinationButton({ to: { label, Icon, notify, active, dot, List }, tab, onClick }: { to: Destination; /** One of the tabs, with the sliding highlight behind them. */ tab: boolean; onClick: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [listed, setListed] = useState(false);
  return (
    <>
      <button
        ref={ref}
        type="button"
        className={`${buttonCls} ${tab ? "tc-rail-tab " : ""}text-[var(--text-muted)]`}
        data-lit={active ? "" : undefined}
        data-open={listed && !active ? "" : undefined}
        title={listed ? undefined : label}
        aria-label={label}
        aria-pressed={active}
        onClick={() => {
          setListed(false);
          onClick();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setListed((v) => !v);
        }}
      >
        <Icon notify={notify} />
        {!active && dot && <span aria-hidden="true" className="tc-rail-waiting" />}
      </button>
      {listed && ref.current && (
        <List anchor={ref.current} onClose={(refocus) => {
          setListed(false);
          if (refocus) ref.current?.focus();
        }} />
      )}
    </>
  );
}

/** A rail button's height plus the gap below it: the step between tabs. */
const RAIL_TAB_STEP = 36;

/**
 * The highlight under the page showing, the one of Tasks, Memory and Activity
 * that's open (T-29). One for the group, sliding to the tab you pick; it fades
 * out when the page closes, and one that has just appeared takes its place at
 * once and only fades in.
 */
function RailTabHighlight({ index }: { index: number | null }) {
  const last = useRef<number | null>(index);
  const shown = useRef(index !== null);
  if (index !== null) last.current = index;
  const appearing = index !== null && !shown.current;
  useEffect(() => {
    shown.current = index !== null;
  });
  if (last.current === null) return null;
  return (
    <span
      aria-hidden="true"
      className="tc-rail-tab-sel"
      data-gone={index === null ? "" : undefined}
      data-appearing={appearing ? "" : undefined}
      style={{ top: last.current * RAIL_TAB_STEP }}
    />
  );
}

export function LeftRail() {
  const t = useT();
  const workdeskId = useCanvasRegistryStore(s => s.activeCanvasId);
  const page = useCanvasPageStore(s => s.page);
  const toolId = useCanvasPageStore(s => s.toolId);
  const mode = useWorkdeskViewStore(s => s.mode);
  const node = useWorkdeskViewStore(s => s.openNode);
  const panels = useWorkdeskViewStore(s => s.panels);
  const tasksWaiting = useWaitingHere();
  const memoryWaiting = useMemoryPendingCount(workdeskId);
  const usageShortcut = useShortcutStore((s) => s.shortcuts.toggleUsageOverlay);
  const accounts = useAccountsStore((s) => s.accounts);
  const usageDot = accounts.some((a) => a.status === "rate_limited" || a.status === "expired" || a.status === "near_limit");
  // Pages: one shows at a time; clicking the one showing puts it away.
  // A panel of the grid shows a page as much as its open tab does (T-111).
  const inGrid = (kind: OpenNode["kind"]) => showsInGrid({ openNode: node, panels }, (n) => n.kind === kind);
  const isMemoryTool = (id: string) => {
    const kind = parseFolderToolId(id)?.kind;
    return kind === "memory" || kind === "activity";
  };
  const isMemory = mode === "grid"
    ? showsInGrid({ openNode: node, panels }, (n) => n.kind === "tool" && isMemoryTool(n.id))
    : page === "tool" && !!toolId && isMemoryTool(toolId);
  const isArtifactsTool = (id: string) => parseFolderToolId(id)?.kind === "artifacts";
  const isArtifacts = mode === "grid"
    ? showsInGrid({ openNode: node, panels }, (n) => n.kind === "tool" && isArtifactsTool(n.id))
    : page === "tool" && !!toolId && isArtifactsTool(toolId);
  const putAway = () => {
    if (mode === "grid") useWorkdeskViewStore.getState().setOpenNode(null);
    else useCanvasPageStore.getState().close();
  };
  const destinations: Destination[] = [
    {
      key: "tasks",
      label: t.tb.navTasks,
      Icon: TasksIcon,
      notify: tasksWaiting,
      active: mode === "grid" ? inGrid("tasks") : page === "tasks",
      dot: tasksWaiting > 0,
      open: openAllTasks,
      List: TasksCard,
    },
    {
      key: "artifacts",
      label: t.nav_strip_artifacts_all,
      Icon: ArtifactsIcon,
      notify: 0,
      active: isArtifacts,
      dot: false,
      open: () => {
        if (workdeskId) openFolderTool(workdeskArtifactsTool(workdeskId));
      },
      List: ArtifactsCard,
    },
  ];
  // Background / system surfaces sit at the foot alongside Usage and Settings.
  const memory: Destination = {
    key: "memory",
    label: t.mem_title,
    Icon: MemoryIcon,
    notify: memoryWaiting,
    active: isMemory,
    dot: memoryWaiting > 0,
    open: () => {
      if (workdeskId) openFolderTool(workdeskMemoryTool(workdeskId));
    },
    List: MemoryCard,
  };
  const usage: Destination = {
    key: "usage",
    label: `${t.usage_title} & Accounts (${formatShortcut(usageShortcut, isMac)})`,
    Icon: UsageIcon,
    notify: usageDot ? 1 : 0,
    active: mode === "grid" ? inGrid("usage") : page === "usage",
    dot: usageDot,
    open: openUsage,
    List: UsageCard,
  };
  // In a panel of its own, it's pointed out there rather than put away.
  const pick = ({ key, active, open }: Destination) => () => {
    if (active && !(mode === "grid" && node?.kind !== (key === "memory" || key === "artifacts" ? "tool" : key))) putAway();
    else open();
  };
  const chatOpen = useChatDockStore((s) => s.open);
  const chatFace = useChatDockStore((s) => s.face);
  const setChatOpen = useChatDockStore((s) => s.setOpen);
  const showChatFace = useChatDockStore((s) => s.showFace);
  const pillHidden = useChatDockStore((s) => s.pillHidden);
  const setPillHidden = useChatDockStore((s) => s.setPillHidden);
  const [chatCtxMenu, setChatCtxMenu] = useState<{ x: number; y: number } | null>(null);
  // The navigator first, then the manager's chat, which carries the
  // "something needs you" dot.
  const conversationOpen = chatOpen;
  const navShown = useChatDockStore((s) => s.listShown || s.listOverlay);
  const fullScreen = useChatDockStore((s) => s.open && s.placement === "full");
  const chatShortcut = useShortcutStore((s) => s.shortcuts.toggleManagerChat);
  const chatLabel = t.rail_chat(formatShortcut(chatShortcut, isMac));
  const needsYou = useNeedsYouCount();

  const openSettings = useSettingsModalStore((s) => s.openSettings);
  const leavingDeskOpen = useHandoffStore((s) => s.leavingDeskOpen);
  const openLeavingDesk = useHandoffStore((s) => s.openLeavingDesk);
  const trayOpen = useDockStore((s) => s.trayOpen);
  const toggleTray = useDockStore((s) => s.toggleTray);
  const updateStatus = useUpdaterStore((s) => s.status);
  const [showUpdate, setShowUpdate] = useState(false);
  const tabShowing = destinations.findIndex((d) => d.active);

  return (
    <>
    <div
      // Floats over the canvas rather than being welded to the window edge.
      // A welded rail cannot start below the title strip without leaving a
      // corner nothing paints — which on a transparent window is the desktop.
      className="tc-float fixed z-[var(--z-chrome)] flex flex-col items-center py-2"
      data-rail=""
      // Icon-only buttons: their names show on hover (hoverLabel.ts).
      data-pb-tips="right"
      // Full screen is the manager's chat alone: the rail steps aside (a short
      // fade and a few pixels left) and comes back when the chat docks.
      aria-hidden={fullScreen || undefined}
      style={{
        left: CHROME_INSET,
        top: `calc(${TITLE_STRIP_CSS} + ${CHROME_INSET}px)`,
        bottom: CHROME_INSET,
        width: LEFT_RAIL_WIDTH,
        opacity: fullScreen ? 0 : 1,
        transform: fullScreen ? "translateX(-8px)" : "none",
        pointerEvents: fullScreen ? "none" : undefined,
        transition: fullScreen
          ? "opacity 150ms cubic-bezier(0.3, 0, 0.8, 0.15), transform 150ms cubic-bezier(0.3, 0, 0.8, 0.15)"
          : "opacity 240ms cubic-bezier(0.05, 0.7, 0.1, 1), transform 240ms cubic-bezier(0.05, 0.7, 0.1, 1)",
      }}
    >
      {/* This workdesk (T-29). First the two switches, each showing or hiding
          its panel beside the rail: the icon fills in while it's open. Then
          the tabs, one page at a time: the one showing sits on a highlight
          that slides to the next you pick, and clicking it again puts it
          away. Always in view, however short the window. */}
      <div
        className="relative flex shrink-0 flex-col items-center pb-2 after:absolute after:inset-x-3 after:bottom-0 after:h-px after:bg-[color-mix(in_srgb,var(--border)_70%,transparent)]"
        data-tour="outputs"
      >
        <div className="flex flex-col items-center gap-0.5">
          {/* The navigator: chats, folders and files. Folded into the rail on
              a narrow window, where this opens it over the rest. */}
          <button
            className={`${buttonCls} text-[var(--text-muted)]`}
            data-nav-toggle=""
            data-tour="nav"
            data-lit={navShown ? "" : undefined}
            title={t.rail_navigator}
            aria-label={t.rail_navigator}
            aria-pressed={navShown}
            onClick={() => useChatDockStore.getState().toggleList()}
          >
            <NavigatorIcon />
          </button>
          {/* The workdesk manager's chat. Right-click toggles the floating canvas bar. */}
          <button
            className={`${buttonCls} text-[var(--text-muted)]`}
            data-lit={conversationOpen ? "" : undefined}
            title={
              needsYou > 0
                ? `${chatLabel} · ${t.chat_sessions_needs_you(needsYou)}`
                : pillHidden
                  ? `${chatLabel} · Floating bar minimized`
                  : chatLabel
            }
            aria-label={needsYou > 0 ? `${chatLabel} · ${t.chat_sessions_needs_you(needsYou)}` : chatLabel}
            aria-pressed={conversationOpen}
            onClick={() => {
              if (conversationOpen) setChatOpen(false);
              else showChatFace(chatFace);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              setChatCtxMenu({ x: e.clientX, y: e.clientY });
            }}
          >
            <ManagerChatIcon notify={needsYou} />
            {!conversationOpen && needsYou > 0 && <RailDot />}
          </button>
          {chatCtxMenu && (
            <ContextMenu
              x={chatCtxMenu.x}
              y={chatCtxMenu.y}
              onClose={() => setChatCtxMenu(null)}
              items={[
                {
                  label: pillHidden ? "Expand floating bar" : "Minimize floating bar",
                  onClick: () => setPillHidden(!pillHidden),
                },
              ]}
            />
          )}
        </div>
        {/* Switches above, tabs below: a gap says they're two kinds. */}
        <div className="relative mt-2.5 flex flex-col items-center gap-0.5">
          <RailTabHighlight index={tabShowing < 0 ? null : tabShowing} />
          {destinations.map((to) => <DestinationButton key={to.key} to={to} tab onClick={pick(to)} />)}
        </div>
      </div>

      {/* The dock: what you add to the canvas, the only part that scrolls when
          the window is short. All Nodes leads; what you pin from it follows. */}
      <div className="tc-rail-scroll flex min-h-0 w-full flex-1 flex-col items-center gap-0.5 overflow-y-auto py-2">
        <button
          className={buttonCls}
          data-open={trayOpen ? "" : undefined}
          data-tour="allnodes"
          onClick={toggleTray}
          title={t.dock_all_nodes}
          aria-label={t.dock_all_nodes}
          aria-pressed={trayOpen}
          aria-haspopup="dialog"
        >
          <AllNodesIcon size={RAIL_ICON_SIZE / 0.8} />
        </button>
        <RailPins />
      </div>

      {/* The foot, always in view: Canvas or Grid, then the app itself:
          Usage, Leaving desk, an update when there is one, and Settings in
          the corner. Zoom, Fit and Focus sit with the board's
          tools at the bottom right. */}
      <div className="relative flex shrink-0 flex-col items-center gap-0.5 pt-2 before:absolute before:inset-x-3 before:top-0 before:h-px before:bg-[color-mix(in_srgb,var(--border)_70%,transparent)]">
        <div data-tour="view" className="flex flex-col items-center">
          <ViewControls />
        </div>
        <div data-tour="hub" className="flex flex-col items-center gap-0.5">
          <DestinationButton to={memory} tab={false} onClick={pick(memory)} />
          <DestinationButton to={usage} tab={false} onClick={pick(usage)} />
          {/* Global Hub button hidden from the Left Rail for now (approved 27 Dec 2026). */}
          <button
            className={`${buttonCls} text-[var(--text-muted)]`}
            data-open={leavingDeskOpen ? "" : undefined}
            onClick={() => openLeavingDesk()}
            title={t.handoff_leaving_desk}
            aria-label={t.handoff_leaving_desk}
            aria-haspopup="dialog"
          >
            <LeavingDeskIcon />
          </button>
          {/* Update, and only when there is one. */}
          {updateStatus !== "idle" && (
            <UpdateStatusButton status={updateStatus} t={t} onClick={() => setShowUpdate(true)} />
          )}

          <button
            className={`${buttonCls} text-[var(--text-muted)]`}
            onClick={() => openSettings()}
            title={t.rail_settings}
            aria-label={t.rail_settings}
          >
            <SettingsIcon />
          </button>
        </div>
      </div>
    </div>
    {/* Outside the rail: its backdrop blur would trap a fixed modal inside it. */}
    {showUpdate && <UpdateModal onClose={() => setShowUpdate(false)} />}
    <HandoffDialogsHost />
    </>
  );
}
