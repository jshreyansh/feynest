import { useEffect, useMemo, useRef, useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { PebbleIcon } from "../icons/pebbles/PebbleIcon";
import { customAgentDockId, profileDockId, useDockStore, type DockId } from "../stores/dockStore";
import { selectEnabledProfiles, useHarnessProfilesStore } from "../stores/harnessProfilesStore";
import { useCustomAgentsStore } from "../stores/customAgentsStore";
import { useProjectStore } from "../stores/projectStore";
import { useNotificationStore } from "../stores/notificationStore";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { useT } from "../i18n/useT";
import { addCloudTerminal, addTerminal } from "../actions/dockActions";
import { CLOUD_LABEL } from "./chat/CloudSessionBar";
import { AgentLaunchOptions, shouldShowLaunchOptions } from "../agents/AgentLaunchOptions";
import { arrowKeys } from "../agents/AgentPicker";
import { buildCommands, SECTION_LABEL_KEYS, SECTION_ORDER, type PaletteCommand } from "../components/CommandPalette/commandRegistry";
import { AGENT_ICON } from "./agentIcons";
import {
  DOCK_ENTRIES,
  DockIcon,
  createFromDock,
  filterDockEntries,
  startWorker,
  useDockAvailability,
  workerFolders,
  type DockEntry,
  type WorkerFolder,
} from "./dockEntries";
import { isProfileHarnessId, type HarnessProfile } from "../../shared/harness-profiles";
import type { CustomAgentRecord } from "../../shared/custom-agents";
import {
  commandMatchCount,
  commandRows,
  isTileIndex,
  matchRange,
  moveSelection,
  type MenuKey,
  type MenuLayout,
  type NodeMenuTab,
  type RowGroup,
} from "./nodeMenuModel";

/**
 * The All Nodes menu: every kind of node, big, in the middle of the screen,
 * the way macOS shows its app tray, and since T-82 every command too. Its
 * title is the search: typing filters the tiles and lists the matching
 * terminals and commands under them, like Spotlight; the Commands tab is
 * what was the ⌘P palette, and ⌘P opens this menu. Clicking a tile adds it
 * to the canvas; the pin on each keeps it in the left bar's dock. The menu
 * is the only place to pin or unpin, so the dock can't be rearranged by
 * accident.
 */

/**
 * Feynest's own mark for "all nodes": nine small tiles in the dock's palette.
 * Drawn here rather than borrowed, since the obvious reference (macOS's app
 * grid) is someone else's icon.
 */
export function AllNodesIcon({ size = 30 }: { size?: number }) {
  return <PebbleIcon name="allnodes" size={Math.round(size * 0.8)} />;
}

function PinIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 2.5h4l-.6 4 2 2H4.6l2-2z" />
      <path d="M8 8.5v5" />
    </svg>
  );
}

function CommandGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden="true">
      <path d="M5 3.5a1.5 1.5 0 1 0-1.5 1.5H12.5A1.5 1.5 0 1 0 11 3.5v9a1.5 1.5 0 1 0 1.5-1.5h-9A1.5 1.5 0 1 0 5 12.5z" />
    </svg>
  );
}

function FolderGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z" />
    </svg>
  );
}

function detectIsMac(): boolean {
  if (window.feynest?.app.platform) return window.feynest.app.platform === "darwin";
  return /Mac|iPhone|iPad/.test(window.navigator.userAgent);
}

/** A terminal row's icon: its agent's, as on the canvas. */
function RowIcon({ command }: { command: PaletteCommand }) {
  if (command.section === "terminal") {
    const id = command.id.slice("terminal:".length);
    const type = useProjectStore
      .getState()
      .projects.flatMap((p) => p.worktrees.flatMap((w) => w.terminals))
      .find((term) => term.id === id)?.type;
    const icon = type ? (AGENT_ICON as Partial<Record<string, string>>)[type] : undefined;
    if (icon) return <img src={icon} alt="" className="h-[20px] w-[20px] rounded-[5px] object-contain" draggable={false} />;
  }
  return command.section === "project" ? <FolderGlyph /> : <CommandGlyph />;
}

function Highlighted({ text, query }: { text: string; query: string }) {
  const range = matchRange(text, query);
  if (!range) return <>{text}</>;
  return (
    <>
      {text.slice(0, range[0])}
      <mark className="bg-transparent font-semibold text-[var(--text-primary)] underline decoration-[color-mix(in_srgb,var(--accent)_55%,transparent)] underline-offset-[3px]">
        {text.slice(range[0], range[1])}
      </mark>
      {text.slice(range[1])}
    </>
  );
}

function Keys({ hint }: { hint: string }) {
  return (
    <span className="inline-flex shrink-0 gap-[3px]">
      {hint.split(" ").filter(Boolean).map((key, i) => (
        <kbd key={i} className="tc-kbd">
          {key}
        </kbd>
      ))}
    </span>
  );
}

function TilePinButton({
  dockId,
  label,
}: {
  dockId: DockId;
  label: string;
}) {
  const t = useT();
  const pinned = useDockStore((s) => s.pinned.includes(dockId));
  const togglePin = useDockStore((s) => s.togglePin);
  const pinLabel = pinned ? t.dock_unpin(label) : t.dock_pin(label);
  return (
    <button
      type="button"
      className={`absolute right-1.5 top-1.5 inline-flex h-[22px] w-[22px] items-center justify-center rounded-full transition-all duration-quick focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] ${
        pinned ? "opacity-100" : "opacity-55 group-hover/tile:opacity-100 hover:text-[var(--text-primary)]"
      }`}
      style={
        pinned
          ? { background: "var(--accent)", color: "var(--accent-foreground)" }
          : { background: "color-mix(in srgb, var(--bg) 78%, transparent)", color: "var(--text-muted)", boxShadow: "inset 0 0 0 1px color-mix(in srgb, var(--border) 70%, transparent)" }
      }
      aria-pressed={pinned}
      aria-label={pinLabel}
      title={pinLabel}
      onClick={(e) => {
        e.stopPropagation();
        togglePin(dockId);
      }}
    >
      <PinIcon />
    </button>
  );
}

interface TrayLaunchTarget {
  entry: DockEntry;
  label: string;
  folders: WorkerFolder[];
  profiles: HarnessProfile[];
  pinnedProfile?: HarnessProfile;
  customAgent?: CustomAgentRecord;
}

function TrayTile({
  entry,
  selected,
  onHover,
  onCreated,
  onPickLaunch,
  buttonRef,
}: {
  entry: DockEntry;
  selected: boolean;
  onHover: () => void;
  onCreated: () => void;
  onPickLaunch: (entry: DockEntry, label: string, missingReason: string | null, missing: boolean) => void;
  buttonRef: (el: HTMLButtonElement | null) => void;
}) {
  const t = useT();
  const { missing, title } = useDockAvailability(entry);
  const label = entry.label(t);
  return (
    <div className="group/tile relative h-full">
      <button
        ref={buttonRef}
        type="button"
        tabIndex={-1}
        data-selected={selected || undefined}
        data-on={selected ? "" : undefined}
        className={`tc-rail-btn flex h-full w-full flex-col items-center justify-start gap-2 px-1.5 pb-2 pt-3 text-[var(--text-primary)]${missing ? " opacity-45" : ""}`}
        style={selected ? { boxShadow: "inset 0 0 0 1px color-mix(in srgb, var(--accent) 45%, transparent)" } : undefined}
        aria-disabled={missing || undefined}
        title={title ?? label}
        onMouseMove={onHover}
        onClick={() => {
          if (entry.group === "agents" || entry.id === "shell") {
            onPickLaunch(entry, label, title, missing);
            return;
          }
          if (createFromDock(entry, title, missing)) onCreated();
        }}
      >
        <DockIcon art={entry.art} scale={1.75} />
        <span className="line-clamp-2 w-full text-center text-[12px] leading-[1.25]">{label}</span>
      </button>
      <TilePinButton dockId={entry.id} label={label} />
    </div>
  );
}

function ProfileTrayTile({
  profile,
  parentEntry,
  selected,
  onHover,
  onPickLaunch,
  buttonRef,
}: {
  profile: HarnessProfile;
  parentEntry: DockEntry;
  selected: boolean;
  onHover: () => void;
  onPickLaunch: (entry: DockEntry, profile: HarnessProfile, missingReason: string | null, missing: boolean) => void;
  buttonRef: (el: HTMLButtonElement | null) => void;
}) {
  const { missing, title } = useDockAvailability(parentEntry);
  return (
    <div className="group/tile relative h-full">
      <button
        ref={buttonRef}
        type="button"
        tabIndex={-1}
        data-selected={selected || undefined}
        data-on={selected ? "" : undefined}
        className={`tc-rail-btn flex h-full w-full flex-col items-center justify-start gap-2 px-1.5 pb-2 pt-3 text-[var(--text-primary)]${missing ? " opacity-45" : ""}`}
        style={selected ? { boxShadow: "inset 0 0 0 1px color-mix(in srgb, var(--accent) 45%, transparent)" } : undefined}
        aria-disabled={missing || undefined}
        title={title ?? (profile.defaultModel ? `${profile.label} (${profile.defaultModel})` : profile.label)}
        onMouseMove={onHover}
        onClick={() => onPickLaunch(parentEntry, profile, title, missing)}
      >
        <span className="relative inline-flex">
          <DockIcon art={parentEntry.art} scale={1.75} />
          <span
            aria-hidden="true"
            className="absolute -bottom-0.5 -right-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full border border-[var(--bg)] text-[9px] font-bold"
            style={{ background: "var(--accent)", color: "var(--accent-foreground)" }}
          >
            <SlidersHorizontal size={9} strokeWidth={2.5} />
          </span>
        </span>
        <span className="line-clamp-2 w-full text-center text-[12px] leading-[1.25]">{profile.label}</span>
      </button>
      <TilePinButton dockId={profileDockId(profile.id)} label={profile.label} />
    </div>
  );
}

function CustomAgentTrayTile({
  agent,
  fallbackEntry,
  selected,
  onHover,
  onPickLaunch,
  buttonRef,
}: {
  agent: CustomAgentRecord;
  fallbackEntry: DockEntry;
  selected: boolean;
  onHover: () => void;
  onPickLaunch: (entry: DockEntry, agent: CustomAgentRecord) => void;
  buttonRef: (el: HTMLButtonElement | null) => void;
}) {
  const hint = agent.protocol === "acp" ? "ACP Chat" : "Terminal CLI";
  return (
    <div className="group/tile relative h-full">
      <button
        ref={buttonRef}
        type="button"
        tabIndex={-1}
        data-selected={selected || undefined}
        data-on={selected ? "" : undefined}
        className="tc-rail-btn flex h-full w-full flex-col items-center justify-start gap-2 px-1.5 pb-2 pt-3 text-[var(--text-primary)]"
        style={selected ? { boxShadow: "inset 0 0 0 1px color-mix(in srgb, var(--accent) 45%, transparent)" } : undefined}
        title={`${agent.name} · ${hint}`}
        onMouseMove={onHover}
        onClick={() => onPickLaunch(fallbackEntry, agent)}
      >
        <span className="tc-icon-shell" style={{ width: 52.5, height: 52.5 }}>
          {agent.iconUrl ? (
            <img
              src={agent.iconUrl}
              alt=""
              className="h-8 w-8 rounded-[7px] bg-white/90 object-contain p-1"
              draggable={false}
            />
          ) : (
            <span className="text-[18px] font-semibold text-[var(--text-secondary)]">
              {(agent.name.trim()[0] ?? "?").toUpperCase()}
            </span>
          )}
        </span>
        <span className="line-clamp-2 w-full text-center text-[12px] leading-[1.25]">{agent.name}</span>
      </button>
      <TilePinButton dockId={customAgentDockId(agent.id)} label={agent.name} />
    </div>
  );
}

export function NodeTray() {
  const t = useT();
  const open = useDockStore((s) => s.trayOpen);
  const request = useDockStore((s) => s.trayRequest);
  const close = useDockStore((s) => s.closeTray);
  const recent = useDockStore((s) => s.recentCommands);
  const noteCommandRun = useDockStore((s) => s.noteCommandRun);
  const allProfiles = useHarnessProfilesStore((s) => s.profiles);
  const allCustomAgents = useCustomAgentsStore((s) => s.agents);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<NodeMenuTab>("all");
  const [selected, setSelected] = useState(0);
  const [launchTarget, setLaunchTarget] = useState<TrayLaunchTarget | null>(null);
  const [pickingFolder, setPickingFolder] = useState(false);
  const backdropRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const launchPanelRef = useRef<HTMLDivElement>(null);
  const tileRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const composingRef = useRef(false);
  const prevFocusRef = useRef<Element | null>(null);
  const isMac = useMemo(detectIsMac, []);

  useEffect(() => {
    if (open) {
      prevFocusRef.current = document.activeElement;
      setQuery(request.query ?? "");
      setTab(request.tab ?? "all");
      setSelected(0);
      setLaunchTarget(null);
      setPickingFolder(false);
      requestAnimationFrame(() => inputRef.current?.focus());
    } else if (prevFocusRef.current instanceof HTMLElement && prevFocusRef.current.isConnected) {
      // Back to whatever had focus, a terminal say, unless a command moved it.
      if (document.activeElement === document.body || document.activeElement === null) prevFocusRef.current.focus();
      prevFocusRef.current = null;
    }
  }, [open, request]);

  useEffect(() => {
    if (!launchTarget) return;
    requestAnimationFrame(() => {
      const first =
        launchPanelRef.current?.querySelector<HTMLElement>("[data-first]") ??
        launchPanelRef.current?.querySelector<HTMLElement>("[data-pick]");
      first?.focus();
    });
  }, [launchTarget]);

  // Built as the menu opens, so terminals and toggles say what's true now.
  const commands = useMemo(() => (open ? buildCommands({ t, isMac }) : []), [open, t, isMac]);
  const matchingTiles = useMemo(() => filterDockEntries(DOCK_ENTRIES, query, t), [query, t]);
  const qLower = query.trim().toLowerCase();
  const matchingProfiles = useMemo(
    () =>
      allProfiles.filter(
        (p) =>
          p.enabled &&
          (!qLower ||
            p.label.toLowerCase().includes(qLower) ||
            p.harnessId.toLowerCase().includes(qLower) ||
            (p.defaultModel?.toLowerCase().includes(qLower) ?? false)),
      ),
    [allProfiles, qLower],
  );
  const matchingCustomAgents = useMemo(
    () =>
      allCustomAgents.filter(
        (a) =>
          a.enabled &&
          (!qLower ||
            a.name.toLowerCase().includes(qLower) ||
            a.id.toLowerCase().includes(qLower) ||
            a.command.toLowerCase().includes(qLower)),
      ),
    [allCustomAgents, qLower],
  );
  const showAgents = tab === "all" || tab === "agents";
  const agents = showAgents ? matchingTiles.filter((e) => e.group === "agents") : [];
  const visibleProfiles = showAgents ? matchingProfiles : [];
  const visibleCustomAgents = showAgents ? matchingCustomAgents : [];
  const tools = tab === "all" || tab === "tools" ? matchingTiles.filter((e) => e.group === "tools") : [];
  const groups = useMemo<RowGroup[]>(() => commandRows(tab, query, commands, recent, SECTION_ORDER), [tab, query, commands, recent]);
  const rows = useMemo(() => groups.flatMap((g) => g.commands), [groups]);
  const tileLabels = [
    ...agents.map((e) => e.label(t)),
    ...visibleProfiles.map((p) => p.label),
    ...visibleCustomAgents.map((a) => a.name),
    ...tools.map((e) => e.label(t)),
  ];
  const layout: MenuLayout = {
    grids: [agents.length, visibleProfiles.length, visibleCustomAgents.length, tools.length],
    rows: rows.length,
  };
  const total = tileLabels.length + rows.length;
  const current = Math.min(selected, Math.max(total - 1, 0));

  useEffect(() => setSelected(0), [query, tab]);
  useEffect(() => {
    listRef.current?.querySelector("[data-selected='true']")?.scrollIntoView({ block: "nearest" });
  }, [current, total]);

  if (!open) return null;

  const searching = query.trim() !== "";
  const commandCount = commandMatchCount(commands, query);
  const dynamicAgentCount = matchingProfiles.length + matchingCustomAgents.length;
  // Every match, not only the few the All tab lists: the Commands tab has the rest.
  const counts: Record<NodeMenuTab, number> = {
    all: matchingTiles.length + dynamicAgentCount + commandCount,
    agents: matchingTiles.filter((e) => e.group === "agents").length + dynamicAgentCount,
    tools: matchingTiles.filter((e) => e.group === "tools").length,
    commands: commandCount,
  };
  const chips: Array<[NodeMenuTab, string]> = [
    ["all", t.dock_tray_all],
    ["agents", t.dock_tray_agents],
    ["tools", t.dock_tray_tools],
    ["commands", t.dock_tray_commands],
  ];

  const runCommand = (command: PaletteCommand) => {
    // Out of the way first: a command may open a dialog that wants focus.
    close();
    noteCommandRun(command.id);
    try {
      command.perform();
    } catch (err) {
      console.error("[NodeTray] command failed:", err);
    }
  };
  const runSelected = () => {
    if (isTileIndex(layout, current)) tileRefs.current[current]?.click();
    else if (rows[current - tileLabels.length]) runCommand(rows[current - tileLabels.length]);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (composingRef.current || e.nativeEvent.isComposing) return;
    if (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowRight") {
      // ← → belong to the field's text unless a tile is selected.
      if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !isTileIndex(layout, current)) return;
      if (e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      setSelected(moveSelection(layout, current, e.key as MenuKey));
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      runSelected();
    }
  };

  const selectedTileLabel = isTileIndex(layout, current) ? tileLabels[current] : null;
  const selectedRow = selectedTileLabel ? null : rows[current - tileLabels.length];
  const enterLabel = selectedTileLabel
    ? searching
      ? t.dock_tray_add_named(selectedTileLabel)
      : t.dock_tray_add
    : selectedRow?.section === "terminal" || selectedRow?.section === "project"
      ? t.dock_tray_go
      : t["palette.footer_run"];

  const groupLabel = (group: RowGroup): string | null => {
    if (group.id === "recent") return t.dock_tray_recent;
    if (group.id === "terminals") return t["palette.section.terminal"];
    if (group.id === "commands") return tab === "commands" ? null : t.dock_tray_commands;
    return t[SECTION_LABEL_KEYS[group.id]];
  };

  let rowIndex = tileLabels.length;
  const profilesOffset = agents.length;
  const customAgentsOffset = profilesOffset + visibleProfiles.length;
  const toolsOffset = customAgentsOffset + visibleCustomAgents.length;
  const fallbackAgentEntry = DOCK_ENTRIES.find((e) => e.group === "agents") ?? DOCK_ENTRIES[0];
  const pickEntryLaunch = (
    entry: DockEntry,
    label: string,
    missingReason: string | null,
    missing: boolean,
    pinnedProfile?: HarnessProfile,
    customAgent?: CustomAgentRecord,
  ) => {
    if (missing) {
      useNotificationStore.getState().notify("warn", missingReason ?? "This agent isn't installed");
      return;
    }
    const folders = workerFolders();
    const harnessProfiles =
      !pinnedProfile && !customAgent && entry.group === "agents" && isProfileHarnessId(entry.terminalType)
        ? selectEnabledProfiles(allProfiles, entry.terminalType)
        : [];
    if (
      shouldShowLaunchOptions({
        folders,
        profiles: harnessProfiles,
        pinnedProfile,
        customAgent,
        harnessId: entry.terminalType,
      })
    ) {
      setPickingFolder(false);
      setLaunchTarget({
        entry,
        label,
        folders,
        profiles: harnessProfiles,
        pinnedProfile,
        customAgent,
      });
      return;
    }
    if (createFromDock(entry, missingReason, missing, pinnedProfile, customAgent)) close();
  };

  const confirmTrayLaunch = (folder: WorkerFolder, chosenProfile?: HarnessProfile, accountId?: string) => {
    if (!launchTarget) return;
    const { entry, pinnedProfile, customAgent } = launchTarget;
    close();
    if (!customAgent && entry.id === "shell") {
      const id = addTerminal("shell", folder);
      if (!id) return;
      const view = useWorkdeskViewStore.getState();
      if (view.mode === "grid") view.setOpenNode({ kind: "terminal", id });
      return;
    }
    startWorker(entry, folder, chosenProfile ?? pinnedProfile, customAgent, accountId);
  };

  const tileGrid = (entries: DockEntry[], offset: number, label: string) =>
    entries.length > 0 && (
      <section className="flex flex-col gap-1.5" aria-label={label}>
        <h3 className="tc-eyebrow">{label}</h3>
        <div className="grid grid-cols-6 gap-1">
          {entries.map((entry, i) => (
            <TrayTile
              key={entry.id}
              entry={entry}
              selected={offset + i === current}
              onHover={() => setSelected(offset + i)}
              onCreated={close}
              onPickLaunch={(e, lbl, reason, missing) => pickEntryLaunch(e, lbl, reason, missing)}
              buttonRef={(el) => {
                tileRefs.current[offset + i] = el;
              }}
            />
          ))}
        </div>
      </section>
    );

  return (
    <div
      ref={backdropRef}
      className="fixed inset-0 z-[var(--z-modal)] flex items-center justify-center"
      style={{ backgroundColor: "var(--scrim)" }}
      onMouseDown={(e) => {
        if (e.target === backdropRef.current) close();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          if (launchTarget) {
            if (pickingFolder) {
              setPickingFolder(false);
              return;
            }
            setLaunchTarget(null);
            requestAnimationFrame(() => inputRef.current?.focus());
            return;
          }
          close();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={launchTarget ? launchTarget.label : t.dock_tray_title}
        data-node-menu=""
        className="tc-float tc-enter-fade-up mx-4 flex max-h-[min(760px,calc(100vh-40px))] min-h-[min(460px,calc(100vh-48px))] w-full max-w-[720px] flex-col gap-3.5 px-6 pb-4 pt-5"
      >
        {launchTarget ? (
          <div
            ref={launchPanelRef}
            role="menu"
            data-tray-launch=""
            className="flex min-h-0 flex-1 flex-col gap-3"
            onKeyDown={arrowKeys}
          >
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                className="tc-rail-btn inline-flex h-8 items-center gap-1.5 px-2 text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                onClick={() => {
                  setPickingFolder(false);
                  setLaunchTarget(null);
                  requestAnimationFrame(() => inputRef.current?.focus());
                }}
              >
                <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M10 3L5 8l5 5" />
                </svg>
                Back
              </button>
              <div className="h-4 w-px bg-[var(--border)]" />
              {!launchTarget.customAgent && <DockIcon art={launchTarget.entry.art} scale={0.95} />}
              <span className="truncate text-[16px] font-semibold text-[var(--text-primary)]">
                {launchTarget.label}
              </span>
              <span className="ml-auto" />
              <kbd className="tc-kbd">esc</kbd>
            </div>
            <div className="h-px shrink-0 bg-[var(--border)] opacity-70" />
            <div className="tc-ap -mx-2 flex min-h-0 flex-1 flex-col overflow-y-auto px-2 py-1">
              <div className="mx-auto w-full max-w-[460px]">
                <AgentLaunchOptions
                  label={launchTarget.label}
                  entry={launchTarget.entry}
                  folders={launchTarget.folders}
                  profiles={launchTarget.profiles}
                  pinnedProfile={launchTarget.pinnedProfile}
                  customAgent={launchTarget.customAgent}
                  pickingFolder={pickingFolder}
                  onPickingFolderChange={setPickingFolder}
                  onLaunch={confirmTrayLaunch}
                  onLaunchCloud={(folder, provider, input, accountId) => {
                    close();
                    void addCloudTerminal(provider, folder, { input, accountId }).then((id) => {
                      if (!id) return;
                      useNotificationStore.getState().notify("info", t.worker_started(CLOUD_LABEL[provider], folder.label));
                      const view = useWorkdeskViewStore.getState();
                      if (view.mode === "grid") view.setOpenNode({ kind: "terminal", id });
                    });
                  }}
                />
              </div>
            </div>
            <div className="h-px shrink-0 bg-[var(--border)] opacity-70" />
            <div className="flex shrink-0 items-center gap-3.5 text-[12px] text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1.5">
                <kbd className="tc-kbd">↵</kbd>
                Start
              </span>
              <span className="inline-flex items-center gap-1.5">
                <kbd className="tc-kbd">↑</kbd>
                <kbd className="tc-kbd">↓</kbd>
                {t.dock_tray_move}
              </span>
              <span className="flex-1" />
              <span>Choose folder &amp; profile</span>
            </div>
          </div>
        ) : (
        <>
        <div className="flex items-center gap-3">
          <AllNodesIcon size={30} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            placeholder={tab === "commands" ? t.dock_tray_search_commands : t.dock_tray_search_all}
            aria-label={t.dock_tray_search}
            autoComplete="off"
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-[24px] font-medium text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)]"
          />
          <kbd className="tc-kbd">esc</kbd>
        </div>

        <div className="flex gap-1.5" role="tablist">
          {chips.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[13px] transition-colors duration-quick"
              style={
                tab === id
                  ? { background: "color-mix(in srgb, var(--accent) 18%, transparent)", color: "var(--text-primary)" }
                  : { background: "color-mix(in srgb, var(--text-primary) 6%, transparent)", color: "var(--text-secondary)" }
              }
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setTab(id);
                inputRef.current?.focus();
              }}
            >
              {label}
              {searching && <span className="text-[11px] text-[var(--text-muted)]">{counts[id]}</span>}
            </button>
          ))}
        </div>

        <div className="h-px shrink-0 bg-[var(--border)] opacity-70" />

        <div ref={listRef} className="-mx-2 flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-2 pb-2">
          {total === 0 && (
            <div className="py-6 text-center text-[13px] text-[var(--text-muted)]">
              {tab === "commands" ? t["palette.empty_no_match"] : t.dock_tray_empty}
            </div>
          )}
          {tileGrid(agents, 0, t.dock_tray_agents)}
          {visibleProfiles.length > 0 && (
            <section className="flex flex-col gap-1.5" aria-label="Profiles">
              <h3 className="tc-eyebrow">Profiles</h3>
              <div className="grid grid-cols-6 gap-1">
                {visibleProfiles.map((profile, i) => {
                  const parentEntry =
                    DOCK_ENTRIES.find((e) => e.terminalType === profile.harnessId) ?? fallbackAgentEntry;
                  return (
                    <ProfileTrayTile
                      key={profile.id}
                      profile={profile}
                      parentEntry={parentEntry}
                      selected={profilesOffset + i === current}
                      onHover={() => setSelected(profilesOffset + i)}
                      onPickLaunch={(entry, prof, reason, missing) =>
                        pickEntryLaunch(entry, prof.label, reason, missing, prof)
                      }
                      buttonRef={(el) => {
                        tileRefs.current[profilesOffset + i] = el;
                      }}
                    />
                  );
                })}
              </div>
            </section>
          )}
          {visibleCustomAgents.length > 0 && (
            <section className="flex flex-col gap-1.5" aria-label="ACP & Custom CLIs">
              <h3 className="tc-eyebrow">ACP &amp; Custom CLIs</h3>
              <div className="grid grid-cols-6 gap-1">
                {visibleCustomAgents.map((agent, i) => (
                  <CustomAgentTrayTile
                    key={agent.id}
                    agent={agent}
                    fallbackEntry={fallbackAgentEntry}
                    selected={customAgentsOffset + i === current}
                    onHover={() => setSelected(customAgentsOffset + i)}
                    onPickLaunch={(entry, custom) =>
                      pickEntryLaunch(entry, custom.name, null, false, undefined, custom)
                    }
                    buttonRef={(el) => {
                      tileRefs.current[customAgentsOffset + i] = el;
                    }}
                  />
                ))}
              </div>
            </section>
          )}
          {tileGrid(tools, toolsOffset, t.dock_tray_tools)}
          {groups.map((group) => {
            const label = groupLabel(group);
            return (
              <section key={group.id} className="flex flex-col gap-1.5" aria-label={label ?? t.dock_tray_commands}>
                {label && <h3 className="tc-eyebrow">{label}</h3>}
                <div className="flex flex-col">
                  {group.commands.map((command) => {
                    const index = rowIndex++;
                    const isSelected = index === current;
                    return (
                      <button
                        key={command.id}
                        type="button"
                        tabIndex={-1}
                        data-selected={isSelected}
                        data-command={command.id}
                        className="flex min-h-[36px] w-full items-center gap-2.5 rounded-[9px] px-2.5 py-[7px] text-left"
                        style={isSelected ? { background: "color-mix(in srgb, var(--text-primary) 8%, transparent)" } : undefined}
                        onMouseMove={() => setSelected(index)}
                        onClick={() => runCommand(command)}
                      >
                        <span className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center text-[var(--text-muted)]">
                          <RowIcon command={command} />
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-[14px] text-[color-mix(in_srgb,var(--text-primary)_88%,transparent)]">
                            <Highlighted text={command.title} query={query} />
                          </span>
                          {command.subtitle && <span className="mt-px truncate text-[12px] text-[var(--text-muted)]">{command.subtitle}</span>}
                        </span>
                        {command.hint && <Keys hint={command.hint} />}
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>

        <div className="h-px shrink-0 bg-[var(--border)] opacity-70" />
        <div className="flex shrink-0 items-center gap-3.5 text-[12px] text-[var(--text-muted)]">
          {total > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <kbd className="tc-kbd">↵</kbd>
              {enterLabel}
            </span>
          )}
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-flex gap-[3px]">
              <kbd className="tc-kbd">↑</kbd>
              <kbd className="tc-kbd">↓</kbd>
              {tileLabels.length > 0 && <kbd className="tc-kbd">←</kbd>}
              {tileLabels.length > 0 && <kbd className="tc-kbd">→</kbd>}
            </span>
            {t.dock_tray_move}
          </span>
          <span className="flex-1" />
          <span className="truncate">
            {searching
              ? t["palette.match_count"](counts[tab])
              : tab === "commands"
                ? t.dock_tray_command_count(commands.length)
                : t.dock_tray_hint}
          </span>
        </div>
        </>
        )}
      </div>
    </div>
  );
}
