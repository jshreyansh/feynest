import { openFolderPlace } from "../../actions/folderTools";
import { isUsageOpen, openListedLiveChat, toggleUsage } from "../../actions/openSession";
import { toggleWorkdeskMode } from "../../workdesk/workdeskModeSwitch";
import { useChatDockStore } from "../../stores/chatDockStore";
import { agentsWaitingIds, waitingItems } from "../../attention/waitingCount";
import { useTaskStore } from "../../tasks/taskStore";
import { openTask } from "../../tasks/taskActions";
import { openCanvasRequest, useCanvasRequestStore } from "../../board/canvasRequests";
import { useSecretAskStore } from "../../stores/secretAskStore";
import { useTerminalRuntimeStore } from "../../terminal/terminalRuntimeStore";
import { chatAsks, useManagerChatStore } from "../../stores/managerChatStore";
import { allBrowserAsks, useBrowserDrivingStore } from "../../browser/browserDriving";
import { showBrowserTile } from "../../browser/BrowserAsk";
import { useBrowserCardStore } from "../../stores/browserCardStore";
import { useNotificationStore } from "../../stores/notificationStore";
/**
 * Command palette action registry.
 *
 * The single file API. Add a new capability by appending one entry — do
 * NOT edit the palette UI to surface it. Each entry is a `PaletteCommand`:
 * a stable id, a section, a title (and optional subtitle/keywords), an
 * optional shortcut hint chip, and a `perform` thunk. Dynamic sources
 * (open terminals, projects, waypoints) walk live store state at call
 * time so the palette always reflects the current scene.
 *
 * Why a single file: the palette is the discovery surface for *future*
 * features. If adding "wire feature X to the palette" requires editing
 * components/CommandPalette internals, the surface stops compounding.
 * Every entry is local to this module; the UI is generic.
 */

import { promptAndAddProjectToScene } from "../../canvas/sceneCommands";
import {
  fitAllProjects,
  setZoomToHundred,
} from "../../canvas/zoomActions";
import { addBrowser, visibleCanvasCenter, addTask, addNote } from "../../actions/dockActions";
import {
  stashTerminalInScene,
  toggleTerminalStarredInScene,
} from "../../actions/terminalSceneActions";
import {
  saveWaypointToActiveProject,
  recallWaypointFromActiveProject,
  getActiveWaypointProjectId,
  WAYPOINT_SLOTS,
} from "../../actions/spatialWaypointActions";
import { panToTerminal } from "../../utils/panToTerminal";
import { panToWorktree } from "../../utils/panToWorktree";
import { useCanvasStore } from "../../stores/canvasStore";
import { usePreferencesStore } from "../../stores/preferencesStore";
import { useOnboardingStore } from "../../stores/onboardingStore";
import { useProjectStore } from "../../stores/projectStore";
import { useSearchStore } from "../../stores/searchStore";
import { useSettingsModalStore } from "../../stores/settingsModalStore";
import { useSnapshotHistoryStore } from "../../stores/snapshotHistoryStore";
import { useThemeStore } from "../../stores/themeStore";
import { useHubStore } from "../../stores/hubStore";
import { useCanvasRegistryStore } from "../../stores/canvasRegistryStore";
import { useCanvasManagerStore } from "../../stores/canvasManagerStore";
import { useAgentProfilePromptStore } from "../../stores/agentProfilePromptStore";
import { useIdentityManagerStore } from "../../stores/identityManagerStore";
import { resetWebGL } from "../../terminal/webglContextPool";
import { refreshRegisteredTerminalViewports } from "../../terminal/terminalRegistry";
import {
  formatShortcut,
  useShortcutStore,
} from "../../stores/shortcutStore";
import type { useT } from "../../i18n/useT";

export type CommandSection =
  | "action"
  | "canvas"
  | "terminal"
  | "project"
  | "waypoint";

export interface PaletteCommand {
  id: string;
  section: CommandSection;
  title: string;
  subtitle?: string;
  /** Right-aligned shortcut hint chip (e.g. "⌘O"). Optional. */
  hint?: string;
  /** Extra terms folded into the fuzzy match. Synonyms, abbreviations. */
  keywords?: string[];
  perform: () => void;
}

export interface CommandContext {
  t: ReturnType<typeof useT>;
  isMac: boolean;
}

function shortcutHint(
  key: keyof ReturnType<typeof useShortcutStore.getState>["shortcuts"],
  isMac: boolean,
): string | undefined {
  const value = useShortcutStore.getState().shortcuts[key];
  if (!value) return undefined;
  return formatShortcut(value, isMac);
}

function findFocusedTerminal():
  | { projectId: string; worktreeId: string; terminalId: string }
  | null {
  const { projects } = useProjectStore.getState();
  for (const p of projects) {
    for (const w of p.worktrees) {
      for (const t of w.terminals) {
        if (t.focused) {
          return {
            projectId: p.id,
            worktreeId: w.id,
            terminalId: t.id,
          };
        }
      }
    }
  }
  return null;
}

function jumpToNextNeedsMe(t: ReturnType<typeof useT>): void {
  const registry = useCanvasRegistryStore.getState();
  const active = registry.activeCanvasId;
  const projects = useProjectStore.getState().projects;
  const terminals = projects.flatMap((p) => p.worktrees.flatMap((w) => w.terminals));
  const runtimeTerminals = useTerminalRuntimeStore.getState().terminals;
  const telemetry = new Map(
    Object.entries(runtimeTerminals).map(([id, entry]) => [id, entry.telemetry]),
  );
  const chatsWaiting = new Set(Object.keys(chatAsks(useManagerChatStore.getState().transcripts)));
  const agents = agentsWaitingIds(terminals, telemetry, chatsWaiting, new Set(useSecretAskStore.getState().asks.map((a) => a.terminalId)));
  const cards = useBrowserCardStore.getState().cards;
  const browserAsks = allBrowserAsks(useBrowserDrivingStore.getState().byCard).filter(
    (ask) => Boolean(cards[ask.cardId]),
  );
  const byWorkdesk = waitingItems({
    workdesks: registry.canvases.map((c) => c.id),
    active,
    tasks: Object.values(useTaskStore.getState().tasks),
    requests: useCanvasRequestStore.getState().requests,
    agents,
    browserAsks,
  });

  const activeList = byWorkdesk.get(active) ?? [];
  const next =
    activeList[0] ??
    [...byWorkdesk.values()].flat().sort((a, b) => a.since - b.since)[0] ??
    null;

  if (!next) {
    useNotificationStore.getState().notify("info", t["palette.cmd.next_needs_me_none"]);
    return;
  }

  if (next.workdesk !== active) {
    registry.switchCanvas(next.workdesk);
  }
  if (next.kind === "task") {
    openTask(next.task.id);
  } else if (next.kind === "request") {
    openCanvasRequest(next.request.id);
  } else if (next.kind === "agent") {
    openListedLiveChat(next.terminalId);
  } else if (next.kind === "browser") {
    showBrowserTile(next.ask.cardId);
  }
}

function actionCommands(ctx: CommandContext): PaletteCommand[] {
  const { t, isMac } = ctx;
  const settings = useSettingsModalStore.getState();
  const canvas = useCanvasStore.getState();
  const prefs = usePreferencesStore.getState();
  const hub = useHubStore.getState();
  const focusedTerminal = findFocusedTerminal();

  const list: PaletteCommand[] = [
    {
      id: "toggle-hub",
      section: "action",
      title: hub.open
        ? t["palette.cmd.toggle_hub.open_title"]
        : t["palette.cmd.toggle_hub.closed_title"],
      subtitle: hub.open
        ? t["palette.cmd.toggle_hub.open_subtitle"]
        : t["palette.cmd.toggle_hub.closed_subtitle"],
      keywords: ["hub", "dashboard", "summary", "feed", "overview"],
      hint: shortcutHint("toggleHub", isMac),
      perform: () => useHubStore.getState().toggleHub(),
    },
    {
      id: "toggle-manager-chat",
      section: "action",
      title: t.shortcut_toggle_manager_chat,
      keywords: ["manager", "workdesk", "chat", "dock"],
      hint: shortcutHint("toggleManagerChat", isMac),
      perform: () => useChatDockStore.getState().toggle(),
    },
    {
      id: "toggle-workdesk-view",
      section: "action",
      title: t.shortcut_toggle_workdesk_view,
      keywords: ["grid", "canvas", "workdesk", "view", "cards", "tabs"],
      hint: shortcutHint("toggleWorkdeskView", isMac),
      perform: () => toggleWorkdeskMode(),
    },
    {
      id: "next-needs-me",
      section: "action",
      title: t["palette.cmd.next_needs_me"],
      subtitle: t["palette.cmd.next_needs_me_subtitle"],
      keywords: ["needs me", "waiting", "attention", "ask", "approval", "inbox", "jump"],
      hint: shortcutHint("nextNeedsMe", isMac),
      perform: () => jumpToNextNeedsMe(t),
    },
    {
      id: "open-settings",
      section: "action",
      title: t.search_action_open_settings,
      keywords: ["preferences", "config", "options"],
      perform: () => settings.openSettings(),
    },
    {
      id: "open-shortcuts",
      section: "action",
      title: t.search_action_open_shortcuts,
      keywords: ["keybindings", "hotkeys", "bindings"],
      perform: () => settings.openSettings("shortcuts"),
    },
    {
      id: "report-problem",
      section: "action",
      title: t["palette.cmd.report_problem"],
      subtitle: t["palette.cmd.report_problem_subtitle"],
      keywords: ["bug", "report", "problem", "issue", "feedback", "crash", "diagnostics"],
      perform: () => {
        window.dispatchEvent(new CustomEvent("feynest:open-bug-report"));
      },
    },
    {
      id: "add-project",
      section: "action",
      title: t.canvas_empty_action,
      keywords: ["open", "new", "folder", "directory", "import"],
      hint: shortcutHint("addProject", isMac),
      perform: () => {
        void promptAndAddProjectToScene(ctx.t, { notifyAdded: true });
      },
    },
    {
      id: "take-workspace-tour",
      section: "action",
      title: "Take 9-stop workspace tour",
      subtitle: "Interactive walkthrough of Feynest's rail, canvas tools, wiring, and Grid",
      keywords: ["onboarding", "tour", "guide", "help", "spotlight", "wire", "learn"],
      perform: () => useOnboardingStore.getState().startTour(0),
    },
    {
      id: "watch-walkthrough-video",
      section: "action",
      title: "Watch 60s walkthrough video",
      subtitle: "Streamed overview of Feynest's core workflow",
      keywords: ["onboarding", "video", "walkthrough", "demo", "help", "learn"],
      perform: () => useOnboardingStore.getState().openWalkthrough(),
    },
    {
      id: "reopen-onboarding-setup",
      section: "action",
      title: "Run first-time setup assistant",
      subtitle: "Detect installed agents, sign in, or create Feynest Starter",
      keywords: ["onboarding", "setup", "starter", "agents", "install", "acp"],
      perform: () => useOnboardingStore.getState().openModalReplay(),
    },
    {
      id: "toggle-theme",
      section: "action",
      title: t["palette.cmd.toggle_theme"],
      keywords: ["dark", "light", "appearance", "color"],
      perform: () => useThemeStore.getState().toggleTheme(),
    },
    {
      id: "fit-all",
      section: "action",
      title: t["palette.cmd.fit_all"],
      keywords: ["zoom", "view", "overview"],
      hint: isMac ? "⌘ 0" : "Ctrl 0",
      perform: () => fitAllProjects(),
    },
    {
      id: "zoom-100",
      section: "action",
      title: t["palette.cmd.zoom_100"],
      keywords: ["actual size", "reset zoom"],
      hint: isMac ? "⌘ 1" : "Ctrl 1",
      perform: () => setZoomToHundred(),
    },
    {
      id: "toggle-right-panel",
      section: "action",
      title: canvas.rightPanelCollapsed
        ? t["palette.cmd.show_right_panel"]
        : t["palette.cmd.hide_right_panel"],
      keywords: ["sidebar", "files", "git", "diff", "memory"],
      hint: shortcutHint("toggleRightPanel", isMac),
      perform: () =>
        useCanvasStore
          .getState()
          .setRightPanelCollapsed(
            !useCanvasStore.getState().rightPanelCollapsed,
          ),
    },
    {
      id: "show-files-tab",
      section: "action",
      title: t.search_action_tab_files,
      keywords: ["explorer", "tree"],
      perform: () => {
        openFolderPlace("files");
      },
    },
    {
      id: "show-git-tab",
      section: "action",
      title: t.search_action_tab_git,
      keywords: ["source control", "branches", "commits"],
      perform: () => {
        openFolderPlace("git");
      },
    },
    {
      id: "show-diff-tab",
      section: "action",
      title: t.search_action_tab_diff,
      keywords: ["changes", "patch"],
      perform: () => {
        openFolderPlace("diff");
      },
    },
    {
      id: "show-memory-tab",
      section: "action",
      title: t.search_action_tab_memory,
      keywords: ["context", "claude.md"],
      perform: () => {
        openFolderPlace("memory");
      },
    },
    {
      id: "toggle-sessions-overlay",
      section: "action",
      title: useChatDockStore.getState().listShown || useChatDockStore.getState().listOverlay
        ? t["palette.cmd.close_sessions"]
        : t["palette.cmd.open_sessions"],
      keywords: ["history", "replay"],
      hint: shortcutHint("toggleSessionsOverlay", isMac),
      perform: () => useChatDockStore.getState().toggleList(),
    },
    {
      id: "open-snapshot-history",
      section: "action",
      title: t["palette.cmd.snapshot_history"],
      subtitle: t["palette.cmd.snapshot_history_subtitle"],
      keywords: [
        "time travel",
        "undo",
        "restore",
        "rollback",
        "checkpoint",
        "version",
      ],
      hint: shortcutHint("toggleSnapshotHistory", isMac),
      perform: () => useSnapshotHistoryStore.getState().openHistory(),
    },
    {
      id: "open-snapshot-diff",
      section: "action",
      title: t["palette.cmd.snapshot_diff"],
      subtitle: t["palette.cmd.snapshot_diff_subtitle"],
      keywords: [
        "compare",
        "changed",
        "delta",
        "what changed",
        "history",
        "snapshot",
      ],
      perform: () =>
        useSnapshotHistoryStore.getState().openHistoryInDiffMode(),
    },
    {
      id: "toggle-usage-overlay",
      section: "action",
      title: isUsageOpen()
        ? t["palette.cmd.close_usage"]
        : t["palette.cmd.open_usage"],
      keywords: ["cost", "tokens", "consumption", "accounts", "sign-in"],
      hint: shortcutHint("toggleUsageOverlay", isMac),
      perform: () => toggleUsage(),
    },
    {
      id: "toggle-global-search",
      section: "action",
      title: prefs.globalSearchEnabled
        ? t["palette.cmd.disable_global_search"]
        : t["palette.cmd.enable_global_search"],
      keywords: ["full text", "find", "ripgrep"],
      perform: () => {
        const next = !usePreferencesStore.getState().globalSearchEnabled;
        usePreferencesStore.getState().setGlobalSearchEnabled(next);
        if (next) {
          useSearchStore.getState().openSearch();
        }
      },
    },
    {
      id: "toggle-composer",
      section: "action",
      title: prefs.composerEnabled
        ? t["palette.cmd.disable_composer"]
        : t["palette.cmd.enable_composer"],
      keywords: ["prompt bar", "input"],
      perform: () =>
        usePreferencesStore
          .getState()
          .setComposerEnabled(
            !usePreferencesStore.getState().composerEnabled,
          ),
    },
    {
      id: "toggle-completion-glow",
      section: "action",
      title: prefs.completionGlowEnabled
        ? t["palette.cmd.disable_completion_glow"]
        : t["palette.cmd.enable_completion_glow"],
      keywords: ["highlight", "agent done"],
      perform: () =>
        usePreferencesStore
          .getState()
          .setCompletionGlowEnabled(
            !usePreferencesStore.getState().completionGlowEnabled,
          ),
    },
    {
      id: "toggle-activity-heatmap",
      section: "action",
      title: t["palette.cmd.toggle_activity_heatmap"],
      subtitle: prefs.activityHeatmapEnabled
        ? t["palette.cmd.activity_heatmap_subtitle_on"]
        : t["palette.cmd.activity_heatmap_subtitle_off"],
      keywords: ["sparkline", "ambient", "indicator", "busy", "idle", "output"],
      hint: shortcutHint("toggleActivityHeatmap", isMac),
      perform: () =>
        usePreferencesStore
          .getState()
          .setActivityHeatmapEnabled(
            !usePreferencesStore.getState().activityHeatmapEnabled,
          ),
    },
    {
      id: "toggle-pet",
      section: "action",
      title: prefs.petEnabled
        ? t["palette.cmd.disable_pet"]
        : t["palette.cmd.enable_pet"],
      keywords: ["companion", "fun"],
      perform: () =>
        usePreferencesStore
          .getState()
          .setPetEnabled(!usePreferencesStore.getState().petEnabled),
    },
  ];

  list.push({
    id: "open-browser-card",
    section: "action",
    title: t["palette.cmd.add_browser"],
    keywords: ["web", "open browser", "internet"],
    perform: () => {
      // Placed in the visible canvas, like the rail does it. Called bare, this
      // fell through to a fallback that used window dimensions as world
      // coordinates — so a card from the palette landed wherever the viewport
      // happened to make that mean.
      addBrowser();
    },
  });

  list.push({
    id: "add-task",
    section: "action",
    title: t.dock_add_task,
    keywords: ["todo", "task", "plan", "checklist"],
    perform: () => {
      addTask();
    },
  });

  list.push({
    id: "add-note",
    section: "action",
    title: t.dock_add_note,
    keywords: ["pin", "sticky", "memo"],
    perform: () => {
      addNote();
    },
  });

  if (prefs.terminalRenderer === "webgl") {
    list.push({
      id: "refresh-terminal-rendering",
      section: "action",
      title: t["palette.cmd.refresh_terminal_rendering"],
      keywords: ["redraw", "atlas", "glyph", "webgl"],
      perform: () => {
        resetWebGL(undefined, "manual_refresh_terminal_rendering");
        refreshRegisteredTerminalViewports();
      },
    });
  }

  if (focusedTerminal) {
    list.push(
      {
        id: "star-focused-terminal",
        section: "action",
        title: t["palette.cmd.star_focused"],
        keywords: ["pin", "favorite", "bookmark"],
        hint: shortcutHint("toggleStarFocused", isMac),
        perform: () =>
          toggleTerminalStarredInScene(
            focusedTerminal.projectId,
            focusedTerminal.worktreeId,
            focusedTerminal.terminalId,
          ),
      },
      {
        id: "stash-focused-terminal",
        section: "action",
        title: t["palette.cmd.stash_focused"],
        keywords: ["minimize", "hide", "tuck"],
        perform: () =>
          stashTerminalInScene(
            focusedTerminal.projectId,
            focusedTerminal.worktreeId,
            focusedTerminal.terminalId,
          ),
      },
    );
  }

  return list;
}

function canvasCommands(ctx: CommandContext): PaletteCommand[] {
  const { isMac } = ctx;
  const { canvases, activeCanvasId } = useCanvasRegistryStore.getState();
  const list: PaletteCommand[] = [];

  list.push({
    id: "canvas:new",
    section: "canvas",
    title: ctx.t["canvas.command.new"],
    keywords: ["canvas", "workdesk", "workspace", "create", "add", "new"],
    // No hint: the chord shown here opened the canvas list, not a new canvas.
    perform: () => {
      useCanvasManagerStore.getState().openNewCanvas();
    },
  });

  list.push({
    id: "canvas:manage",
    section: "canvas",
    title: ctx.t["canvas.command.manage"],
    keywords: ["canvas", "workdesk", "workspace", "rename", "delete", "manage"],
    hint: shortcutHint("openCanvasManager", isMac),
    perform: () => {
      useCanvasManagerStore.getState().openManager();
    },
  });

  list.push({
    id: "identity:manage",
    section: "canvas",
    title: ctx.t["identity.command.manage"],
    keywords: [
      "browser",
      "profile",
      "chrome",
      "import",
      "identity",
      "login",
      "session",
      "cookie",
      "account",
      "manage",
    ],
    perform: () => {
      useIdentityManagerStore.getState().openManager();
    },
  });

  // The per-canvas question normally arrives when an agent first needs a
  // browser here. This is the way to answer it — or change the answer —
  // without waiting to be asked.
  list.push({
    id: "identity:canvas-default",
    section: "canvas",
    title: ctx.t["agentProfile.command.setCanvasDefault"],
    keywords: [
      "agent",
      "browser",
      "profile",
      "canvas",
      "default",
      "permission",
    ],
    perform: () => {
      useAgentProfilePromptStore.getState().requestCanvasDefault();
    },
  });

  if (canvases.length > 1) {
    list.push(
      {
        id: "canvas:next",
        section: "canvas",
        title: ctx.t["canvas.command.next"],
        keywords: ["canvas", "workdesk", "workspace", "switch", "next"],
        hint: shortcutHint("nextCanvas", isMac),
        perform: () => useCanvasRegistryStore.getState().cycleCanvas(1),
      },
      {
        id: "canvas:prev",
        section: "canvas",
        title: ctx.t["canvas.command.prev"],
        keywords: ["canvas", "workdesk", "workspace", "switch", "previous"],
        hint: shortcutHint("prevCanvas", isMac),
        perform: () => useCanvasRegistryStore.getState().cycleCanvas(-1),
      },
    );
  }

  for (const canvas of canvases) {
    if (canvas.id === activeCanvasId) continue;
    list.push({
      id: `canvas:switch:${canvas.id}`,
      section: "canvas",
      title: ctx.t["canvas.command.switchTo"](canvas.name),
      subtitle: ctx.t["canvas.command.switchSubtitle"](
        canvas.scene.projects.length,
      ),
      keywords: ["canvas", "switch", canvas.name],
      perform: () =>
        useCanvasRegistryStore.getState().switchCanvas(canvas.id),
    });
  }

  return list;
}

function terminalCommands(): PaletteCommand[] {
  const { projects } = useProjectStore.getState();
  const list: PaletteCommand[] = [];
  for (const p of projects) {
    for (const w of p.worktrees) {
      for (const term of w.terminals) {
        if (term.stashed) continue;
        const label = term.customTitle || term.title || term.type;
        list.push({
          id: `terminal:${term.id}`,
          section: "terminal",
          title: label,
          subtitle: w.name ? `${p.name} · ${w.name}` : p.name,
          keywords: [term.type, p.name, w.name],
          perform: () => {
            panToTerminal(term.id);
          },
        });
      }
    }
  }
  return list;
}

function projectCommands(): PaletteCommand[] {
  const { projects } = useProjectStore.getState();
  return projects.map((p) => {
    const primary = p.worktrees.find((w) => w.isPrimary) ?? p.worktrees[0];
    return {
      id: `project:${p.id}`,
      section: "project",
      title: p.name,
      subtitle: p.path,
      keywords: ["project", "switch", "go to"],
      perform: () => {
        if (primary) {
          panToWorktree(p.id, primary.id);
        }
      },
    } satisfies PaletteCommand;
  });
}

function waypointCommands(ctx: CommandContext): PaletteCommand[] {
  const { t } = ctx;
  const projectId = getActiveWaypointProjectId();
  if (!projectId) return [];

  const project = useProjectStore
    .getState()
    .projects.find((p) => p.id === projectId);
  if (!project) return [];

  const list: PaletteCommand[] = [];
  for (const slot of WAYPOINT_SLOTS) {
    const waypoint = project.waypoints?.[slot];
    if (waypoint) {
      list.push({
        id: `waypoint:jump:${slot}`,
        section: "waypoint",
        title: t["palette.cmd.jump_waypoint"](slot),
        subtitle: project.name,
        hint: `⌥ ${slot}`,
        keywords: ["wp", "viewport", "go to", "fly"],
        perform: () => {
          recallWaypointFromActiveProject(slot);
        },
      });
    }
    list.push({
      id: `waypoint:save:${slot}`,
      section: "waypoint",
      title: t["palette.cmd.save_waypoint"](slot),
      subtitle: project.name,
      hint: `⇧⌘ ${slot}`,
      keywords: ["wp", "viewport", "bookmark"],
      perform: () => {
        saveWaypointToActiveProject(slot);
      },
    });
  }
  return list;
}

export function buildCommands(ctx: CommandContext): PaletteCommand[] {
  return [
    ...actionCommands(ctx),
    ...canvasCommands(ctx),
    ...terminalCommands(),
    ...projectCommands(),
    ...waypointCommands(ctx),
  ];
}

export const SECTION_ORDER: CommandSection[] = [
  "action",
  "canvas",
  "terminal",
  "project",
  "waypoint",
];

export const SECTION_LABEL_KEYS: Record<
  CommandSection,
  | "palette.section.action"
  | "palette.section.canvas"
  | "palette.section.terminal"
  | "palette.section.project"
  | "palette.section.waypoint"
> = {
  action: "palette.section.action",
  canvas: "palette.section.canvas",
  terminal: "palette.section.terminal",
  project: "palette.section.project",
  waypoint: "palette.section.waypoint",
};

export const SECTION_GLYPH: Record<CommandSection, string> = {
  action: "A",
  canvas: "C",
  terminal: "T",
  project: "P",
  waypoint: "W",
};
