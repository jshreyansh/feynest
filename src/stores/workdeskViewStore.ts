import { create } from "zustand";
import { leavesOf, onlyMain, panelsOf, readTree, renameLeaf, withoutLeaf, type PanelTree } from "../workdesk/panels/panelTree";

/**
 * How the workdesk is shown (T7): as the canvas, or as the workdesk view's
 * grid of every node. The choice is remembered on this machine.
 */
export type WorkdeskMode = "canvas" | "grid";

const MODE_KEY = "feynest.workdeskView.mode.v1";

export function loadWorkdeskMode(): WorkdeskMode {
  try {
    return localStorage.getItem(MODE_KEY) === "grid" ? "grid" : "canvas";
  } catch {
    return "canvas";
  }
}

function saveMode(mode: WorkdeskMode): void {
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {
    // Not kept for next time; the view still switches.
  }
}

const HIDDEN_KEY = "feynest.workdeskView.hiddenTabs.v1";

function loadHidden(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
}

function saveHidden(keys: string[]): void {
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(keys));
  } catch {
    // Not kept for next time; the strip still hides it now.
  }
}

/** A tab's key in the strip: `terminal:<id>`. */
export function tabKey(node: OpenNode): string {
  return `${node.kind}:${node.id}`;
}

/** A node opened full size in the workdesk view's tabs. */
export interface OpenNode {
  /** `session`: a past session read in a tab, by its file path; `file`: a file, by its path. */
  kind: "terminal" | "browser" | "note" | "session" | "file" | "tasks" | "usage" | "tool";
  id: string;
}

/** The node a tab's key names. */
export function nodeOfKey(key: string): OpenNode {
  const colon = key.indexOf(":");
  return { kind: key.slice(0, colon) as OpenNode["kind"], id: key.slice(colon + 1) };
}

const PANELS_KEY = "feynest.workdeskView.panels.v1";

function storedPanels(): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(PANELS_KEY) ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Each workdesk keeps its own layout (T-111). */
function savePanels(workdesk: string | null, panels: PanelTree): void {
  if (!workdesk) return;
  try {
    const all = storedPanels();
    if (panelsOf(panels).length) all[workdesk] = panels;
    else delete all[workdesk];
    localStorage.setItem(PANELS_KEY, JSON.stringify(all));
  } catch {
    // Not kept for next time; the layout still holds now.
  }
}

/** A past session open in a tab; its title once the session is read. */
export interface SessionTab {
  id: string;
  title: string | null;
  agent: string | null;
}

/**
 * A browser tile laid over the workdesk view's tab, at full scale: where on
 * screen (CSS px). The tile stays in its layer, since moving a webview
 * reloads its page; it is only laid out over the tab while it shows.
 */
export interface BrowserProjection {
  cardId: string;
  rect: { x: number; y: number; w: number; h: number };
  /** How it meets the panel it's laid under: see fitToPanel. */
  fit?: PanelFit;
}

/**
 * Where a projected browser touches its panel's edges, and the curve it takes
 * at a panel corner it sits in. The tile is laid under the panel, not inside
 * it, so the panel's rounded corner can't clip it: without this its square
 * corner shows past the curve, and its own border doubles the panel's.
 */
export interface PanelFit {
  /** Edges flush with the panel's inside: no border of its own there. */
  edges: { top: boolean; right: boolean; bottom: boolean; left: boolean };
  /** Corner radii, px: top-left, top-right, bottom-right, bottom-left. */
  radii: [number, number, number, number];
}

type Box = { left: number; top: number; right: number; bottom: number };

/** How a hole meets the inside of its panel (the panel's box less its border), with the panel's inner corner radius. */
export function fitToPanel(hole: Box, inner: Box, radius: number, slack = 1.5): PanelFit {
  const near = (a: number, b: number) => Math.abs(a - b) <= slack;
  const edges = {
    top: near(hole.top, inner.top),
    right: near(hole.right, inner.right),
    bottom: near(hole.bottom, inner.bottom),
    left: near(hole.left, inner.left),
  };
  const r = Math.max(0, radius);
  return {
    edges,
    radii: [
      edges.top && edges.left ? r : 0,
      edges.top && edges.right ? r : 0,
      edges.bottom && edges.right ? r : 0,
      edges.bottom && edges.left ? r : 0,
    ],
  };
}

export type TabOrientation = "horizontal" | "vertical";
const NAVIGATION_KEY = "feynest.workdeskView.navigation.v1";
export function loadNavigation(): { tabOrientation: TabOrientation; tabsPinned: boolean } {
  try {
    const value = JSON.parse(localStorage.getItem(NAVIGATION_KEY) ?? "null");
    return { tabOrientation: value?.tabOrientation === "vertical" ? "vertical" : "horizontal", tabsPinned: value?.tabsPinned === true };
  } catch {
    return { tabOrientation: "horizontal", tabsPinned: false };
  }
}

interface WorkdeskViewStore {
  mode: WorkdeskMode;
  tabOrientation: TabOrientation;
  tabsPinned: boolean;
  setNavigation: (orientation: TabOrientation, pinned?: boolean) => void;
  /** Browsers laid over their tab or panel, by card: several can show at once (T-111). */
  projections: Record<string, BrowserProjection>;
  setProjection: (cardId: string, projection: BrowserProjection | null) => void;
  /** The main pane and the panels pulled out of it (T-111). */
  panels: PanelTree;
  /** Whose layout `panels` is. */
  panelsFor: string | null;
  /** Brings back a workdesk's own layout, with the files, sessions and pages that were in it. */
  loadPanels: (workdesk: string) => void;
  setPanels: (panels: PanelTree) => void;
  /** The panel you're on, by tab key; null while it's the main pane. */
  focusedPanel: string | null;
  focusPanel: (key: string | null) => void;
  /** Something asked to be opened that already shows in a panel: that panel glows. */
  reveal: { key: string; n: number } | null;
  /** Notes put back from a panel: in the strip until closed, as other tabs are. */
  noteTabs: string[];
  /** The tab showing; null for the overview, every node in its section. */
  openNode: OpenNode | null;
  setOpenNode: (node: OpenNode | null) => void;
  /** A tab that's gone (its node closed): no longer showing. */
  forgetTab: (node: OpenNode) => void;
  setMode: (mode: WorkdeskMode) => void;
  /**
   * The grid, open on this node's tab (the node you were on in the canvas),
   * or on the overview with none. workdeskModeSwitch.ts picks the node.
   */
  showGrid: (node: OpenNode | null) => void;
  /**
   * Nodes closed from the tab strip: still in the grid, and back in the
   * strip once opened again.
   */
  hiddenTabs: string[];
  hideTab: (node: OpenNode) => void;
  /** Its tab is back in the strip, without opening it. */
  unhideTab: (node: OpenNode) => void;
  /** Past sessions opened from history, each in its own tab, newest last. */
  sessionTabs: SessionTab[];
  openSession: (filePath: string) => void;
  closeSession: (filePath: string) => void;
  nameSession: (filePath: string, title: string, agent: string | null) => void;
  /** A session continued (in chat or its terminal): its tab becomes the live agent's. */
  sessionWentLive: (filePath: string, terminalId: string) => void;
  /** Files opened from Files, Memory or search, each in its own tab. */
  fileTabs: string[];
  /** A folder's changes, history or memory, each in its own tab (by tool id). */
  toolTabs: string[];
  openTool: (toolId: string) => void;
  closeTool: (toolId: string) => void;
  /** All the tasks, as a tab of its own. */
  tasksTab: boolean;
  openTasks: () => void;
  closeTasks: () => void;
  /** Usage & connected sign-ins, as a tab of its own. */
  usageTab: boolean;
  openUsage: () => void;
  closeUsage: () => void;
  openFile: (filePath: string) => void;
  closeFile: (filePath: string) => void;
}

export const useWorkdeskViewStore = create<WorkdeskViewStore>((set, get) => ({
  mode: loadWorkdeskMode(),
  ...loadNavigation(),
  setNavigation: (tabOrientation, tabsPinned = get().tabsPinned) => {
    try { localStorage.setItem(NAVIGATION_KEY, JSON.stringify({ tabOrientation, tabsPinned })); } catch { /* The current layout remains usable without storage. */ }
    set({ tabOrientation, tabsPinned });
  },
  openNode: null,
  projections: {},
  setProjection: (cardId, projection) =>
    set((s) => {
      if (projection) return { projections: { ...s.projections, [cardId]: projection } };
      if (!(cardId in s.projections)) return s;
      const { [cardId]: _gone, ...projections } = s.projections;
      return { projections };
    }),
  panels: onlyMain,
  panelsFor: null,
  loadPanels: (workdesk) => {
    if (get().panelsFor === workdesk) return;
    const panels = readTree(storedPanels()[workdesk]);
    set((s) => {
      const nodes = panelsOf(panels).map(nodeOfKey);
      const ids = (kind: OpenNode["kind"]) => nodes.filter((n) => n.kind === kind).map((n) => n.id);
      return {
        panels,
        panelsFor: workdesk,
        focusedPanel: null,
        reveal: null,
        // Opened on its way in, and already in a panel there.
        openNode: s.openNode && panelsOf(panels).includes(tabKey(s.openNode)) ? null : s.openNode,
        fileTabs: [...new Set([...s.fileTabs, ...ids("file")])],
        toolTabs: [...new Set([...s.toolTabs, ...ids("tool")])],
        sessionTabs: [...s.sessionTabs, ...ids("session").filter((id) => !s.sessionTabs.some((tab) => tab.id === id)).map((id) => ({ id, title: null, agent: null }))],
        tasksTab: s.tasksTab || ids("tasks").length > 0,
        usageTab: s.usageTab || ids("usage").length > 0,
      };
    });
  },
  setPanels: (panels) => {
    if (panels === get().panels) return;
    savePanels(get().panelsFor, panels);
    set((s) => {
      const out = panelsOf(panels);
      const back = panelsOf(s.panels).filter((key) => !out.includes(key) && key.startsWith("note:")).map((key) => nodeOfKey(key).id);
      return {
        panels,
        focusedPanel: s.focusedPanel && out.includes(s.focusedPanel) ? s.focusedPanel : null,
        noteTabs: [...new Set([...s.noteTabs.filter((id) => !out.includes(`note:${id}`)), ...back])],
      };
    });
  },
  focusedPanel: null,
  focusPanel: (focusedPanel) => {
    if (get().focusedPanel !== focusedPanel) set({ focusedPanel });
  },
  reveal: null,
  noteTabs: [],
  hiddenTabs: loadHidden(),
  sessionTabs: [],
  openSession: (filePath) => {
    const tabs = get().sessionTabs;
    if (!tabs.some((s) => s.id === filePath)) set({ sessionTabs: [...tabs, { id: filePath, title: null, agent: null }] });
    get().setOpenNode({ kind: "session", id: filePath });
  },
  closeSession: (filePath) => {
    get().forgetTab({ kind: "session", id: filePath });
    set((s) => ({ sessionTabs: s.sessionTabs.filter((tab) => tab.id !== filePath) }));
  },
  // Unchanged, it leaves the store alone: a new tabs array re-renders the
  // view, the view renders the reader, and the reader names its tab again.
  nameSession: (filePath, title, agent) =>
    set((s) => {
      const tab = s.sessionTabs.find((t) => t.id === filePath);
      if (!tab || (tab.title === title && tab.agent === agent)) return s;
      return { sessionTabs: s.sessionTabs.map((t) => (t.id === filePath ? { ...t, title, agent } : t)) };
    }),
  fileTabs: [],
  toolTabs: [],
  openTool: (toolId) => {
    const tabs = get().toolTabs;
    if (!tabs.includes(toolId)) set({ toolTabs: [...tabs, toolId] });
    get().setOpenNode({ kind: "tool", id: toolId });
  },
  closeTool: (toolId) => {
    get().forgetTab({ kind: "tool", id: toolId });
    set((s) => ({ toolTabs: s.toolTabs.filter((id) => id !== toolId) }));
  },
  tasksTab: false,
  openTasks: () => {
    set({ tasksTab: true });
    get().setOpenNode({ kind: "tasks", id: "all" });
  },
  closeTasks: () => {
    get().forgetTab({ kind: "tasks", id: "all" });
    set({ tasksTab: false });
  },
  usageTab: false,
  openUsage: () => {
    set({ usageTab: true });
    get().setOpenNode({ kind: "usage", id: "all" });
  },
  closeUsage: () => {
    get().forgetTab({ kind: "usage", id: "all" });
    set({ usageTab: false });
  },
  openFile: (filePath) => {
    const tabs = get().fileTabs;
    if (!tabs.includes(filePath)) set({ fileTabs: [...tabs, filePath] });
    get().setOpenNode({ kind: "file", id: filePath });
  },
  closeFile: (filePath) => {
    get().forgetTab({ kind: "file", id: filePath });
    set((s) => ({ fileTabs: s.fileTabs.filter((p) => p !== filePath) }));
  },
  sessionWentLive: (filePath, terminalId) => {
    // In a panel, the live agent takes the session's place there.
    const panels = renameLeaf(get().panels, tabKey({ kind: "session", id: filePath }), tabKey({ kind: "terminal", id: terminalId }));
    if (!leavesOf(get().panels).includes(tabKey({ kind: "terminal", id: terminalId }))) get().setPanels(panels);
    get().forgetTab({ kind: "session", id: filePath });
    set((s) => ({ sessionTabs: s.sessionTabs.filter((tab) => tab.id !== filePath) }));
    get().setOpenNode({ kind: "terminal", id: terminalId });
  },
  hideTab: (node) => {
    get().forgetTab(node);
    const hiddenTabs = [...new Set([...get().hiddenTabs, tabKey(node)])];
    saveHidden(hiddenTabs);
    set({ hiddenTabs });
  },
  unhideTab: (node) => {
    if (!get().hiddenTabs.includes(tabKey(node))) return;
    const hiddenTabs = get().hiddenTabs.filter((k) => k !== tabKey(node));
    saveHidden(hiddenTabs);
    set({ hiddenTabs });
  },
  // Opening a node puts its tab back in the strip.
  setOpenNode: (openNode) => {
    const hidden = get().hiddenTabs;
    if (openNode && leavesOf(get().panels).includes(tabKey(openNode))) {
      // Already in front of you, in its panel: that's where it stays.
      const key = tabKey(openNode);
      set((s) => ({ focusedPanel: key, reveal: { key, n: (s.reveal?.n ?? 0) + 1 } }));
      return;
    }
    if (openNode && hidden.includes(tabKey(openNode))) {
      const hiddenTabs = hidden.filter((k) => k !== tabKey(openNode));
      saveHidden(hiddenTabs);
      set({ openNode, hiddenTabs, focusedPanel: null });
      return;
    }
    set({ openNode, focusedPanel: null });
  },
  forgetTab: (node) => {
    const { openNode } = get();
    const key = tabKey(node);
    get().setPanels(withoutLeaf(get().panels, key));
    if (openNode && tabKey(openNode) === key) set({ openNode: null });
    if (node.kind === "note" && get().noteTabs.includes(node.id)) set((s) => ({ noteTabs: s.noteTabs.filter((id) => id !== node.id) }));
  },
  setMode: (mode) => {
    saveMode(mode);
    set({ mode, openNode: null, focusedPanel: null });
  },
  showGrid: (node) => {
    saveMode("grid");
    set({ mode: "grid" });
    get().setOpenNode(node);
  },
}));

/** Whether a node is in front of you in the grid: the open tab, or a panel. */
export function showsInGrid(state: Pick<WorkdeskViewStore, "openNode" | "panels">, test: (node: OpenNode) => boolean): boolean {
  return (!!state.openNode && test(state.openNode)) || panelsOf(state.panels).map(nodeOfKey).some(test);
}

/** The node you're on in the grid: the panel last used, else the open tab. */
export function currentGridNode(state: Pick<WorkdeskViewStore, "openNode" | "focusedPanel">): OpenNode | null {
  return state.focusedPanel ? nodeOfKey(state.focusedPanel) : state.openNode;
}
