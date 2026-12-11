import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useCanvasPageStore } from "../stores/canvasPageStore";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { useWaitingHere } from "../attention/waiting";
import { useMemoryPendingCount } from "../components/MemoryView";
import { openFolderTool, parseFolderToolId, workdeskMemoryTool } from "../actions/folderTools";
import { openAllTasks } from "../actions/openSession";
import { ManagerChatIcon, MemoryIcon, NavigatorIcon, TasksIcon } from "./railIcons";
import { CHROME_INSET, LEFT_RAIL_WIDTH } from "../stores/canvasStore";
import { TITLE_STRIP_CSS } from "./titleStripHeight";
import { useSettingsModalStore } from "../stores/settingsModalStore";
import { useHubStore } from "../stores/hubStore";
import { useChatDockStore } from "../stores/chatDockStore";
import { useNeedsYouCount } from "./LiveSessions";
import { useWaitingElsewhere } from "../attention/waiting";
import { ViewControls } from "./ViewControls";
import { formatShortcut, useShortcutStore } from "../stores/shortcutStore";
import { useT } from "../i18n/useT";
import feynestMark from "../assets/feynest-mark.png";
import { useEffect, useRef, useState } from "react";
import { parseDockPinId, useDockStore, type DockId } from "../stores/dockStore";
import { useProjectStore } from "../stores/projectStore";
import { useUpdaterStore } from "../stores/updaterStore";
import { UpdateModal } from "../components/UpdateModal";
import { UpdateStatusButton } from "./UpdateStatusButton";
import { AllNodesIcon } from "./NodeTray";
import { DOCK_ENTRIES, DockIcon, createFromDock, dockEntry, startWorker, useDockAvailability, workerFolders, type DockEntry, type WorkerFolder } from "./dockEntries";
import { ContextMenu } from "../components/ContextMenu";
import { AgentOption, PickerHeading, PickerPopover } from "../agents/AgentPicker";
import { selectEnabledProfiles, useHarnessProfilesStore } from "../stores/harnessProfilesStore";
import { useCustomAgentsStore } from "../stores/customAgentsStore";
import { isProfileHarnessId, type HarnessProfile, type ModelConnectionView } from "../../shared/harness-profiles";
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
  "tc-rail-btn relative inline-flex h-10 w-10 shrink-0 items-center justify-center transition-[background-color,transform] duration-quick active:scale-[0.94] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] motion-reduce:transition-none";

/**
 * The app's own mark, for the one button that opens the whole app.
 *
 * It used to be three stacked bars — a generic "activity feed" glyph that sat
 * one slot above Sessions, whose mark is also a bordered rectangle with lines
 * in it. At 17px the two were very hard to tell apart.
 *
 * Drawn as a mask filled with `currentColor` rather than as an <img>, so it
 * behaves like the stroke glyphs beneath it: muted at rest, lifting on hover
 * and again when the Hub is open, all from `.tc-rail-btn`'s colour rules. The
 * full app icon — the mark on its own white tile — was the obvious thing to
 * use and the wrong one: a filled tile outweighed every line glyph in the
 * column and lit up like a button that was always on.
 */
function HubIcon() {
  return (
    <span
      aria-hidden="true"
      className="inline-block h-[18px] w-[18px]"
      style={{
        backgroundColor: "currentColor",
        maskImage: `url(${feynestMark})`,
        WebkitMaskImage: `url(${feynestMark})`,
        maskSize: "contain",
        WebkitMaskSize: "contain",
        maskRepeat: "no-repeat",
        WebkitMaskRepeat: "no-repeat",
        maskPosition: "center",
        WebkitMaskPosition: "center",
      }}
    />
  );
}

function FolderRowGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z" />
    </svg>
  );
}

function defaultWorkerFolder(folders: WorkerFolder[]): WorkerFolder | undefined {
  const { focusedProjectId, focusedWorktreeId } = useProjectStore.getState();
  return folders.find((f) => f.projectId === focusedProjectId && f.worktreeId === focusedWorktreeId) ?? folders[0];
}

function folderKey(folder: WorkerFolder): string {
  return `${folder.projectId}:${folder.worktreeId}`;
}

/**
 * Clean Folder × Profile launch popover for left-rail agents.
 * - When profiles exist: pick Folder at top (pre-selected to active folder), then Default or any Profile underneath.
 * - When only folders need choosing (0 profiles, or a pinned Profile/Custom CLI): direct 1-click folder list.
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
  const connections = useHarnessProfilesStore((s) => s.connections);
  const connectionById = new Map<string, ModelConnectionView>(connections.map((c) => [c.id, c]));
  const activeFolder = defaultWorkerFolder(folders) ?? folders[0];
  const [selectedFolderKey, setSelectedFolderKey] = useState<string>(() => (activeFolder ? folderKey(activeFolder) : ""));
  const [pickingFolder, setPickingFolder] = useState(false);

  const selectedFolder = folders.find((f) => folderKey(f) === selectedFolderKey) ?? activeFolder;
  const activeKey = activeFolder ? folderKey(activeFolder) : "";
  const showProfileChooser = !pinnedProfile && !customAgent && profiles.length > 0;

  const launch = (folder: WorkerFolder, profile?: HarnessProfile) => {
    onClose(false);
    startWorker(entry, folder, profile ?? pinnedProfile, customAgent);
  };

  return (
    <PickerPopover
      anchor={anchor}
      label={label}
      width={304}
      beside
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
      {showProfileChooser && selectedFolder ? (
        <>
          {folders.length > 1 ? (
            <>
              <PickerHeading>Folder</PickerHeading>
              <button
                type="button"
                role="menuitem"
                data-pick=""
                aria-expanded={pickingFolder}
                className="tc-ap-fold"
                onClick={() => setPickingFolder((v) => !v)}
              >
                <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M6 4l4 4-4 4" />
                </svg>
                <FolderRowGlyph />
                <span className="min-w-0 flex-1 truncate font-medium text-[var(--text-primary)]">{selectedFolder.label}</span>
                <span className="text-[11px] text-[var(--text-muted)]">{pickingFolder ? "Done" : "Change"}</span>
              </button>
              {pickingFolder && (
                <div className="tc-ap-list my-1 flex flex-col gap-0.5 rounded-[9px] bg-[color-mix(in_srgb,var(--text-primary)_3.5%,transparent)] p-1">
                  {folders.map((folder) => {
                    const key = folderKey(folder);
                    const isSelected = key === folderKey(selectedFolder);
                    const isActive = key === activeKey;
                    return (
                      <button
                        key={key}
                        type="button"
                        role="menuitem"
                        data-pick=""
                        className={`tc-ap-row min-h-[34px] py-1 ${isSelected ? "bg-[var(--surface-hover)]" : ""}`}
                        onClick={() => {
                          setSelectedFolderKey(key);
                          setPickingFolder(false);
                        }}
                      >
                        <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center text-[var(--text-muted)]">
                          <FolderRowGlyph />
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[12.5px]">{folder.label}</span>
                        {isSelected ? (
                          <span className="shrink-0 text-[11px] font-medium text-[var(--accent)]">Selected</span>
                        ) : isActive ? (
                          <span className="shrink-0 text-[10.5px] text-[var(--text-muted)]">Active</span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              )}
              <div className="tc-ap-rule" />
            </>
          ) : (
            <PickerHeading>
              {label} · {selectedFolder.label}
            </PickerHeading>
          )}
          <AgentOption
            first
            role="menuitem"
            type={entry.terminalType ?? entry.id}
            name={`${label} (Default)`}
            detail={`Start in ${selectedFolder.label}`}
            onPick={() => launch(selectedFolder)}
          />
          <div className="tc-ap-rule" />
          <PickerHeading>Profiles</PickerHeading>
          <div className="tc-ap-list">
            {profiles.map((profile) => {
              const connection = profile.connectionId ? connectionById.get(profile.connectionId) : undefined;
              const detailParts = [
                connection?.name,
                profile.defaultModel ?? connection?.defaultModel,
                profile.homeDir ? "Isolated account" : undefined,
              ].filter(Boolean);
              return (
                <AgentOption
                  key={profile.id}
                  role="menuitem"
                  type={profile.harnessId}
                  name={profile.label}
                  detail={detailParts.length > 0 ? detailParts.join(" · ") : `Start in ${selectedFolder.label}`}
                  onPick={() => launch(selectedFolder, profile)}
                />
              );
            })}
          </div>
        </>
      ) : (
        <>
          <PickerHeading>Start {label} in</PickerHeading>
          <div className="tc-ap-list">
            {folders.map((folder, index) => {
              const key = folderKey(folder);
              const isActive = key === activeKey;
              return (
                <button
                  key={key}
                  type="button"
                  role="menuitem"
                  data-pick=""
                  data-first={index === 0 ? "" : undefined}
                  className="tc-ap-row min-h-[36px]"
                  onClick={() => launch(folder)}
                >
                  <span className="tc-ap-mark text-[var(--text-secondary)]">
                    <FolderRowGlyph />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[13px]">{folder.label}</span>
                  {isActive && (
                    <span className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--text-primary)_8%,transparent)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-muted)]">
                      Active
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </>
      )}
    </PickerPopover>
  );
}

/**
 * One pinned built-in node in the dock. An agent whose CLI isn't installed stays
 * visible but dimmed, and a click says why. It is aria-disabled rather than
 * disabled so the hover tooltip still shows the reason.
 */
function DockRailButton({ entry }: { entry: DockEntry }) {
  const t = useT();
  const { missing, title } = useDockAvailability(entry);
  const allProfiles = useHarnessProfilesStore((s) => s.profiles);
  const togglePin = useDockStore((s) => s.togglePin);
  const label = title ? `${entry.label(t)} ${missing ? "" : title}`.trim() : entry.label(t);
  const isAgent = entry.group === "agents";
  const harnessProfiles =
    isAgent && isProfileHarnessId(entry.terminalType)
      ? selectEnabledProfiles(allProfiles, entry.terminalType)
      : [];
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [pickerFolders, setPickerFolders] = useState<WorkerFolder[] | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const hint = missing ? (title ?? label) : isAgent ? t.dock_start_worker(entry.label(t)) : t.dock_add(label);
  return (
    <>
      <button
        ref={buttonRef}
        className={`${buttonCls}${missing ? " opacity-40" : ""}`}
        aria-disabled={missing || undefined}
        aria-haspopup={isAgent ? "menu" : undefined}
        aria-expanded={pickerFolders ? true : undefined}
        onClick={() => {
          if (pickerFolders) {
            setPickerFolders(null);
            return;
          }
          const folders = isAgent && !missing ? workerFolders() : [];
          if (folders.length > 1 || (folders.length >= 1 && harnessProfiles.length > 0)) {
            setPickerFolders(folders);
            return;
          }
          createFromDock(entry, title, missing);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setCtxMenu({ x: e.clientX, y: e.clientY });
        }}
        title={hint}
        aria-label={hint}
      >
        <DockIcon art={entry.art} />
      </button>
      {pickerFolders && buttonRef.current && (
        <RailLaunchPopover
          anchor={buttonRef.current}
          label={entry.label(t)}
          entry={entry}
          folders={pickerFolders}
          profiles={harnessProfiles}
          onClose={(refocus) => {
            setPickerFolders(null);
            if (refocus) buttonRef.current?.focus();
          }}
        />
      )}
      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          onClose={() => setCtxMenu(null)}
          items={[{ label: t.dock_unpin(entry.label(t)), onClick: () => togglePin(entry.id) }]}
        />
      )}
    </>
  );
}

/** A Named Harness Profile pinned directly to the left rail. */
function PinnedProfileRailButton({ dockId, profile }: { dockId: DockId; profile: HarnessProfile }) {
  const t = useT();
  const togglePin = useDockStore((s) => s.togglePin);
  const parentEntry = DOCK_ENTRIES.find((e) => e.terminalType === profile.harnessId) ?? DOCK_ENTRIES[0];
  const { missing, title } = useDockAvailability(parentEntry);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [pickerFolders, setPickerFolders] = useState<WorkerFolder[] | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const hint = missing
    ? (title ?? profile.label)
    : profile.defaultModel
      ? `${profile.label} (${profile.defaultModel})`
      : t.dock_start_worker(profile.label);

  return (
    <>
      <button
        ref={buttonRef}
        className={`${buttonCls}${missing ? " opacity-40" : ""}`}
        aria-disabled={missing || undefined}
        aria-haspopup="menu"
        aria-expanded={pickerFolders ? true : undefined}
        onClick={() => {
          if (pickerFolders) {
            setPickerFolders(null);
            return;
          }
          const folders = !missing ? workerFolders() : [];
          if (folders.length > 1) {
            setPickerFolders(folders);
            return;
          }
          createFromDock(parentEntry, title, missing, profile);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setCtxMenu({ x: e.clientX, y: e.clientY });
        }}
        title={hint}
        aria-label={hint}
      >
        <span className="relative inline-flex">
          <DockIcon art={parentEntry.art} />
          <span
            aria-hidden="true"
            className="absolute -bottom-0.5 -right-0.5 inline-flex h-3 w-3 items-center justify-center rounded-full border border-[var(--bg)] text-[7px] font-bold"
            style={{ background: "var(--accent)", color: "var(--accent-foreground)" }}
          >
            ✦
          </span>
        </span>
      </button>
      {pickerFolders && buttonRef.current && (
        <RailLaunchPopover
          anchor={buttonRef.current}
          label={profile.label}
          entry={parentEntry}
          folders={pickerFolders}
          profiles={[]}
          pinnedProfile={profile}
          onClose={(refocus) => {
            setPickerFolders(null);
            if (refocus) buttonRef.current?.focus();
          }}
        />
      )}
      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          onClose={() => setCtxMenu(null)}
          items={[{ label: t.dock_unpin(profile.label), onClick: () => togglePin(dockId) }]}
        />
      )}
    </>
  );
}

/** A Custom CLI or ACP Registry agent pinned directly to the left rail. */
function PinnedCustomAgentRailButton({ dockId, agent }: { dockId: DockId; agent: CustomAgentRecord }) {
  const t = useT();
  const togglePin = useDockStore((s) => s.togglePin);
  const fallbackEntry = DOCK_ENTRIES.find((e) => e.group === "agents") ?? DOCK_ENTRIES[0];
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [pickerFolders, setPickerFolders] = useState<WorkerFolder[] | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const protocolLabel = agent.protocol === "acp" ? "ACP Chat" : "Terminal CLI";
  const hint = `${agent.name} · ${protocolLabel}`;

  return (
    <>
      <button
        ref={buttonRef}
        className={buttonCls}
        aria-haspopup="menu"
        aria-expanded={pickerFolders ? true : undefined}
        onClick={() => {
          if (pickerFolders) {
            setPickerFolders(null);
            return;
          }
          const folders = workerFolders();
          if (folders.length > 1) {
            setPickerFolders(folders);
            return;
          }
          createFromDock(fallbackEntry, null, false, undefined, agent);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setCtxMenu({ x: e.clientX, y: e.clientY });
        }}
        title={hint}
        aria-label={hint}
      >
        <span className="tc-icon-shell" style={{ width: 30, height: 30 }}>
          {agent.iconUrl ? (
            <img
              src={agent.iconUrl}
              alt=""
              className="h-[22px] w-[22px] rounded-[5px] bg-white/90 object-contain p-[2px]"
              draggable={false}
            />
          ) : (
            <span className="text-[12px] font-semibold text-[var(--text-secondary)]">
              {(agent.name.trim()[0] ?? "?").toUpperCase()}
            </span>
          )}
        </span>
      </button>
      {pickerFolders && buttonRef.current && (
        <RailLaunchPopover
          anchor={buttonRef.current}
          label={agent.name}
          entry={fallbackEntry}
          folders={pickerFolders}
          profiles={[]}
          customAgent={agent}
          onClose={(refocus) => {
            setPickerFolders(null);
            if (refocus) buttonRef.current?.focus();
          }}
        />
      )}
      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          onClose={() => setCtxMenu(null)}
          items={[{ label: t.dock_unpin(agent.name), onClick: () => togglePin(dockId) }]}
        />
      )}
    </>
  );
}

/** A rail button's "needs you" or "recording" dot. */
function RailDot({ color }: { color: string }) {
  return <span aria-hidden="true" className="absolute right-[9px] top-[9px] h-1.5 w-1.5 rounded-full" style={{ background: color }} />;
}

/** A rail button's height plus the gap below it: the step between tabs. */
const RAIL_TAB_STEP = 42;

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
  const tasksWaiting = useWaitingHere();
  const memoryWaiting = useMemoryPendingCount(workdeskId);
  // Pages: one shows at a time; clicking the one showing puts it away.
  const shownToolId = mode === "grid" ? (node?.kind === "tool" ? node.id : null) : (page === "tool" ? toolId : null);
  const shownTool = shownToolId ? parseFolderToolId(shownToolId) : null;
  const isMemory = shownTool?.kind === "memory" || shownTool?.kind === "activity";
  const putAway = () => (mode === "grid" ? useWorkdeskViewStore.getState().setOpenNode(null) : useCanvasPageStore.getState().close());
  const destinations: Array<{ key: "tasks" | "memory"; label: string; Icon: () => React.ReactElement; active: boolean; dot: string | null; open: () => void }> = [
    { key: "tasks", label: t.tb.navTasks, Icon: TasksIcon, active: mode === "grid" ? node?.kind === "tasks" : page === "tasks", dot: tasksWaiting > 0 ? "var(--amber)" : null, open: openAllTasks },
    { key: "memory", label: t.mem_title, Icon: MemoryIcon, active: isMemory, dot: memoryWaiting > 0 ? "var(--amber)" : null, open: () => workdeskId && openFolderTool(workdeskMemoryTool(workdeskId)) },
  ];
  const chatOpen = useChatDockStore((s) => s.open);
  const chatFace = useChatDockStore((s) => s.face);
  const setChatOpen = useChatDockStore((s) => s.setOpen);
  const showChatFace = useChatDockStore((s) => s.showFace);
  // The navigator first, then the manager's chat, which carries the
  // "something needs you" dot.
  const conversationOpen = chatOpen;
  const navShown = useChatDockStore((s) => s.listShown || s.listOverlay);
  const fullScreen = useChatDockStore((s) => s.open && s.placement === "full");
  const chatShortcut = useShortcutStore((s) => s.shortcuts.toggleManagerChat);
  const chatLabel = t.rail_chat(formatShortcut(chatShortcut, isMac));
  const needsYou = useNeedsYouCount();
  const waitingElsewhere = useWaitingElsewhere();


  const openSettings = useSettingsModalStore((s) => s.openSettings);
  const hubOpen = useHubStore((s) => s.open);
  const toggleHub = useHubStore((s) => s.toggleHub);
  const hubShortcut = useShortcutStore((s) => s.shortcuts.toggleHub);
  const hubLabel = t["hub.toolbarLabel"](formatShortcut(hubShortcut, isMac));
  const pinned = useDockStore((s) => s.pinned);
  const allProfiles = useHarnessProfilesStore((s) => s.profiles);
  const allCustomAgents = useCustomAgentsStore((s) => s.agents);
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
      className="tc-float fixed z-50 flex flex-col items-center py-2"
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
      <div className="relative flex shrink-0 flex-col items-center pb-2 after:absolute after:inset-x-3 after:bottom-0 after:h-px after:bg-[color-mix(in_srgb,var(--border)_70%,transparent)]">
        <div className="flex flex-col items-center gap-0.5">
          {/* The navigator: chats, folders and files. Folded into the rail on
              a narrow window, where this opens it over the rest. */}
          <button
            className={`${buttonCls} text-[var(--text-muted)]`}
            data-nav-toggle=""
            data-lit={navShown ? "" : undefined}
            title={t.rail_navigator}
            aria-label={t.rail_navigator}
            aria-pressed={navShown}
            onClick={() => useChatDockStore.getState().toggleList()}
          >
            <NavigatorIcon open={navShown} />
          </button>
          {/* The workdesk manager's chat. */}
          <button
            className={`${buttonCls} text-[var(--text-muted)]`}
            data-lit={conversationOpen ? "" : undefined}
            title={needsYou > 0 ? `${chatLabel} · ${t.chat_sessions_needs_you(needsYou)}` : chatLabel}
            aria-label={needsYou > 0 ? `${chatLabel} · ${t.chat_sessions_needs_you(needsYou)}` : chatLabel}
            aria-pressed={conversationOpen}
            onClick={() => {
              if (conversationOpen) setChatOpen(false);
              else showChatFace(chatFace);
            }}
          >
            <ManagerChatIcon open={conversationOpen} />
            {needsYou > 0 && !conversationOpen && <RailDot color="var(--amber)" />}
          </button>
        </div>
        {/* Switches above, tabs below: a gap says they're two kinds. */}
        <div className="relative mt-2.5 flex flex-col items-center gap-0.5">
          <RailTabHighlight index={tabShowing < 0 ? null : tabShowing} />
          {destinations.map(({ key, label, Icon, active, dot, open }) => (
            // Muted at rest like everything on the rail; lit while showing.
            <button
              key={key}
              type="button"
              className={`${buttonCls} tc-rail-tab text-[var(--text-muted)]`}
              data-lit={active ? "" : undefined}
              title={label}
              aria-label={label}
              aria-pressed={active}
              onClick={active ? putAway : open}
            >
              <Icon />
              {dot && <RailDot color={dot} />}
            </button>
          ))}
        </div>
      </div>

      {/* The dock: what you add to the canvas, the only part that scrolls when
          the window is short. All Nodes leads; what you pin from it follows. */}
      <div className="tc-rail-scroll flex min-h-0 flex-1 flex-col items-center gap-0.5 overflow-y-auto py-2">
        <button
          className={buttonCls}
          data-open={trayOpen ? "" : undefined}
          onClick={toggleTray}
          title={t.dock_all_nodes}
          aria-label={t.dock_all_nodes}
          aria-pressed={trayOpen}
          aria-haspopup="dialog"
        >
          <AllNodesIcon size={30} />
        </button>
        {pinned.map((id) => {
          const parsed = parseDockPinId(id);
          if (!parsed) return null;
          if (parsed.kind === "builtin") {
            return <DockRailButton key={id} entry={dockEntry(parsed.id)} />;
          }
          if (parsed.kind === "profile") {
            const profile = allProfiles.find((p) => p.id === parsed.profileId && p.enabled);
            return profile ? <PinnedProfileRailButton key={id} dockId={id} profile={profile} /> : null;
          }
          const agent = allCustomAgents.find((a) => a.id === parsed.agentId && a.enabled);
          return agent ? <PinnedCustomAgentRailButton key={id} dockId={id} agent={agent} /> : null;
        })}
      </div>

      {/* The foot, always in view: Canvas or Grid, then the app itself:
          the Hub over every workdesk, an update when there is one, and
          Settings in the corner. Zoom, Fit and Focus sit with the board's
          tools at the bottom right. */}
      <div className="relative flex shrink-0 flex-col items-center gap-0.5 pt-2 before:absolute before:inset-x-3 before:top-0 before:h-px before:bg-[color-mix(in_srgb,var(--border)_70%,transparent)]">
        <ViewControls />
        <button
          className={`${buttonCls} text-[var(--text-muted)]`}
          // The Hub's outside-click handler exempts this attribute so a click
          // on its own trigger toggles instead of closing-then-reopening.
          data-hub-trigger="true"
          data-open={hubOpen ? "" : undefined}
          onClick={() => toggleHub()}
          title={waitingElsewhere > 0 ? `${hubLabel} · ${t["hub.needsYouElsewhere"](waitingElsewhere)}` : hubLabel}
          aria-label={waitingElsewhere > 0 ? `${hubLabel} · ${t["hub.needsYouElsewhere"](waitingElsewhere)}` : hubLabel}
          aria-pressed={hubOpen}
        >
          <HubIcon />
          {/* Another workdesk has a task waiting on you; the Hub says which. */}
          {waitingElsewhere > 0 && !hubOpen && <RailDot color="var(--amber)" />}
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
          <svg
            width="19"
            height="19"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="12" cy="12" r="3.1" />
            <path d="M19.4 15a1.6 1.6 0 0 0 .32 1.77l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.6 1.6 0 0 0-1.77-.32 1.6 1.6 0 0 0-1 1.47V21a2 2 0 1 1-4 0v-.1A1.6 1.6 0 0 0 9.1 19.4a1.6 1.6 0 0 0-1.77.32l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.6 1.6 0 0 0 4.8 15a1.6 1.6 0 0 0-1.47-1H3a2 2 0 1 1 0-4h.1A1.6 1.6 0 0 0 4.6 8.9a1.6 1.6 0 0 0-.32-1.77l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.6 1.6 0 0 0 9 4.6a1.6 1.6 0 0 0 1-1.47V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.47 1.6 1.6 0 0 0 1.77-.32l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.6 1.6 0 0 0 19.4 9v.1a1.6 1.6 0 0 0 1.47 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z" />
          </svg>
        </button>
      </div>
    </div>
    {/* Outside the rail: its backdrop blur would trap a fixed modal inside it. */}
    {showUpdate && <UpdateModal onClose={() => setShowUpdate(false)} />}
    </>
  );
}
