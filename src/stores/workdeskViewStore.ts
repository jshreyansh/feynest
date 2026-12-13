import { create } from "zustand";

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
  projection: BrowserProjection | null;
  setProjection: (projection: BrowserProjection | null) => void;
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
  projection: null,
  setProjection: (projection) => set({ projection }),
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
  // Opening a node puts its tab back in the strip.
  setOpenNode: (openNode) => {
    const hidden = get().hiddenTabs;
    if (openNode && hidden.includes(tabKey(openNode))) {
      const hiddenTabs = hidden.filter((k) => k !== tabKey(openNode));
      saveHidden(hiddenTabs);
      set({ openNode, hiddenTabs });
      return;
    }
    set({ openNode });
  },
  forgetTab: (node) => {
    const { openNode } = get();
    if (openNode && tabKey(openNode) === tabKey(node)) set({ openNode: null });
  },
  setMode: (mode) => {
    saveMode(mode);
    set({ mode, openNode: null });
  },
  showGrid: (node) => {
    saveMode("grid");
    set({ mode: "grid" });
    get().setOpenNode(node);
  },
}));
