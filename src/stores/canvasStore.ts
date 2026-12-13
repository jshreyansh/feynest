import { prefersReducedMotion, TRACK_EASING, trackDuration } from "../utils/motion";
import { create } from "zustand";
import type { Viewport } from "../types";
import { useWorkspaceStore } from "./workspaceStore";

export type FocusLevel = "terminal" | "starred" | "worktree";

/**
 * "Focus view" — a swipeable, one-node-at-a-time camera mode, distinct from
 * FocusLevel above (which is about canvas zoom/detail level, not this).
 * Purely a camera overlay: never persisted, never mutates any node's
 * x/y/w/h. `currentKey` is `${kind}:${id}` (matches ConnectionEndpoint's
 * shape) or null while active but not yet resolved to a starting node —
 * XyFlowCanvas.tsx (the component with the live node list) is what
 * actually resolves it, since that data comes from React Flow's own hooks,
 * not something a zustand store can read outside a component.
 */
export interface FocusModeState {
  active: boolean;
  currentKey: string | null;
}
/**
 * The code-navigation surface (Files / Diff / Git / Memory).
 *
 * Named for the right panel because that is where it used to open. It opens
 * at the LEFT edge now, beside Sessions and History, and the right edge holds
 * only the creation dock. The state keeps its old name so the two dozen call
 * sites that read `rightPanel*` did not all have to move at once; what changed
 * is where the panel paints and that it cannot be open at the same time as
 * the sessions panel.
 *
 * "preview" used to be a fallback tab that took over when the user
 * clicked a file. That tab is gone — file previews/edits happen in
 * the FileEditor drawer (Monaco) that slides over the canvas,
 * driven by `fileEditorPath` below.
 */
export type RightPanelTab = "files" | "diff" | "git" | "memory";
export interface CanvasViewportAdapter {
  setViewport: (viewport: Viewport, options?: { duration?: number }) => void;
  getViewport: () => Viewport;
}

// Default right-panel width when the user hasn't customised it.
// Previously a hard-coded 240 px that was used directly everywhere. It
// still exists as `RIGHT_PANEL_WIDTH` (aliased below) for a handful of
// external/legacy imports, but UI code should read the dynamic
// `rightPanelWidth` from the store so drag-resize works.
export const DEFAULT_RIGHT_PANEL_WIDTH = 360;
export const RIGHT_PANEL_WIDTH = DEFAULT_RIGHT_PANEL_WIDTH;
/** Gap between the window edge and the floating chrome. */
export const CHROME_INSET = 12;
/** Gap between a rail and the panel beside it. */
export const CHROME_GAP = 8;
/**
 * The left rail — the always-present strip of add-a-node buttons plus the
 * Folders and Settings controls. Every consumer of "left chrome width" goes
 * through `getLeftPanelInset`.
 */
export const LEFT_RAIL_WIDTH = 52;
// PinDrawer slides out from the LeftPanel's right edge. When open,
// every consumer of "left chrome width" (canvas tile placement, screen↔
// canvas conversions, layered drawers) treats it as part of the left
// inset so terminals reflow instead of getting occluded.
export const PIN_DRAWER_WIDTH = 320;

interface CanvasStore {
  viewport: Viewport;
  isAnimating: boolean;
  focusLevel: FocusLevel;
  rightPanelCollapsed: boolean;
  rightPanelActiveTab: RightPanelTab;
  rightPanelWidth: number;
  /**
   * File path currently open in the full-canvas Monaco drawer.
   * `null` means the drawer is closed. Persisted only in-memory —
   * closing the app drops the "last open file" state.
   */
  fileEditorPath: string | null;
  /**
   * Two-level drawer: level-1 (false) covers the right panel + half
   * the canvas so terminals stay partially visible; level-2 (true)
   * covers the entire canvas area (still leaves the left panel).
   */
  fileEditorExpanded: boolean;
  // Sessions and the File Editor share the canvas-gap area between
  // the left and right side panels; at most one is visible at a time.
  sessionsOverlayOpen: boolean;
  sessionsOverlayExpanded: boolean;
  registerViewportAdapter: (adapter: CanvasViewportAdapter | null) => void;
  restoreViewport: (viewport: Viewport) => void;
  setViewport: (viewport: Partial<Viewport>) => void;
  syncViewportFromRenderer: (viewport: Viewport) => void;
  commitViewportFromRenderer: (viewport: Viewport) => void;
  resetViewport: () => void;
  setFocusLevel: (level: FocusLevel) => void;
  cycleFocusLevel: () => void;
  focusMode: FocusModeState;
  enterFocusMode: () => void;
  exitFocusMode: () => void;
  setFocusModeCurrentKey: (key: string | null) => void;
  setRightPanelCollapsed: (collapsed: boolean) => void;
  setRightPanelActiveTab: (tab: RightPanelTab) => void;
  setRightPanelWidth: (width: number) => void;
  openFileEditor: (filePath: string) => void;
  closeFileEditor: () => void;
  toggleFileEditorExpanded: () => void;
  setFileEditorExpanded: (expanded: boolean) => void;
  openSessionsOverlay: () => void;
  closeSessionsOverlay: () => void;
  toggleSessionsOverlay: () => void;
  toggleSessionsOverlayExpanded: () => void;
  setSessionsOverlayExpanded: (expanded: boolean) => void;
  animateTo: (
    x: number,
    y: number,
    scale?: number,
    opts?: { duration?: number; easing?: (t: number) => number },
  ) => void;
}

const DEFAULT_VIEWPORT: Viewport = { x: 0, y: 0, scale: 1 };

/**
 * A viewport with a NaN or infinite value is refused at every way into the
 * store, and reported with the caller's stack (SHR-111).
 *
 * One got in on 26 Sep: the zoom became NaN, and since the terminal mouse
 * patch divides by it, every mouse move over an agent was sent as a
 * `NaN;NaN` mouse report the agent typed out as text, and clicks stopped
 * working. clampScale passes NaN through, so nothing downstream catches it.
 * The last good viewport stays; the error names where the bad one came
 * from, which is the part still unknown.
 */
export function isFiniteViewport(viewport: Partial<Viewport>): boolean {
  return (["x", "y", "scale"] as const).every(
    (key) => viewport[key] === undefined || Number.isFinite(viewport[key]),
  );
}

function refuseNonFiniteViewport(source: string, viewport: Partial<Viewport>): boolean {
  if (isFiniteViewport(viewport)) return false;
  console.error(
    `[canvas] refused a non-finite viewport from ${source}: ${JSON.stringify({
      x: String(viewport.x),
      y: String(viewport.y),
      scale: String(viewport.scale),
    })}`,
    new Error("non-finite viewport").stack,
  );
  return true;
}

let animationId = 0;
let activeViewportAdapter: CanvasViewportAdapter | null = null;
let animationResetTimer: ReturnType<typeof setTimeout> | null = null;

function markDirty() {
  useWorkspaceStore.getState().markDirty();
}

function clearAnimationResetTimer() {
  if (animationResetTimer) {
    clearTimeout(animationResetTimer);
    animationResetTimer = null;
  }
}

function viewportEquals(a: Viewport, b: Viewport) {
  return (
    Math.abs(a.x - b.x) < 0.001 &&
    Math.abs(a.y - b.y) < 0.001 &&
    Math.abs(a.scale - b.scale) < 0.0001
  );
}

/**
 * The Hub hinges on the same edge as the panels and paints above them, so an
 * open Hub would simply hide whichever panel was just opened. Imported lazily
 * inside the call rather than at module scope: hubStore is tiny and has no
 * imports of its own today, and keeping the reference inside the function
 * means adding one later cannot turn this into an evaluation cycle.
 */
function closeHubForPanel() {
  void import("./hubStore").then(({ useHubStore }) => {
    useHubStore.getState().closeHub();
  });
}

export const useCanvasStore = create<CanvasStore>((set, get) => ({
  viewport: { ...DEFAULT_VIEWPORT },
  isAnimating: false,
  focusLevel: "terminal" as FocusLevel,
  focusMode: { active: false, currentKey: null },
  rightPanelCollapsed: true,
  rightPanelActiveTab: "files" as RightPanelTab,
  rightPanelWidth: DEFAULT_RIGHT_PANEL_WIDTH,
  fileEditorPath: null,
  fileEditorExpanded: true,
  sessionsOverlayOpen: false,
  sessionsOverlayExpanded: true,

  registerViewportAdapter: (adapter) => {
    activeViewportAdapter = adapter;
    clearAnimationResetTimer();

    if (!adapter) {
      set({ isAnimating: false });
      return;
    }

    adapter.setViewport(get().viewport);
  },

  restoreViewport: (viewport) => {
    if (refuseNonFiniteViewport("restoreViewport", viewport)) return;
    clearAnimationResetTimer();
    set({ viewport, isAnimating: false });
    activeViewportAdapter?.setViewport(viewport);
  },

  setFocusLevel: (level) => set({ focusLevel: level }),
  cycleFocusLevel: () => {
    const order: FocusLevel[] = ["terminal", "starred", "worktree"];
    const current = get().focusLevel;
    const next = order[(order.indexOf(current) + 1) % order.length];
    set({ focusLevel: next });
  },

  enterFocusMode: () => set({ focusMode: { active: true, currentKey: null } }),
  exitFocusMode: () => set({ focusMode: { active: false, currentKey: null } }),
  setFocusModeCurrentKey: (key) =>
    set((state) => ({ focusMode: { ...state.focusMode, currentKey: key } })),
  setRightPanelCollapsed: (collapsed) => {
    set({ rightPanelCollapsed: collapsed });
    if (!collapsed) closeHubForPanel();
    markDirty();
  },
  setRightPanelActiveTab: (tab) => {
    set({ rightPanelActiveTab: tab });
    markDirty();
  },
  setRightPanelWidth: (width) => {
    set({ rightPanelWidth: width });
    markDirty();
  },
  // File editor, Usage, and Sessions replay all share the canvas-gap
  // area between the left and right panels. At most one is visible
  // at a time — opening one evicts the others so they never fight
  // for the same pixels.
  openFileEditor: (filePath) =>
    set({
      fileEditorPath: filePath,
      fileEditorExpanded: true,
      sessionsOverlayOpen: false,
      sessionsOverlayExpanded: false,
    }),
  closeFileEditor: () =>
    set({ fileEditorPath: null, fileEditorExpanded: false }),
  toggleFileEditorExpanded: () =>
    set((state) => ({ fileEditorExpanded: !state.fileEditorExpanded })),
  setFileEditorExpanded: (expanded) => set({ fileEditorExpanded: expanded }),
  openSessionsOverlay: () =>
    set({
      sessionsOverlayOpen: true,
      sessionsOverlayExpanded: true,
      fileEditorPath: null,
      fileEditorExpanded: false,
    }),
  closeSessionsOverlay: () =>
    set({ sessionsOverlayOpen: false, sessionsOverlayExpanded: false }),
  toggleSessionsOverlay: () =>
    set((state) => {
      const nextOpen = !state.sessionsOverlayOpen;
      if (!nextOpen) {
        return { sessionsOverlayOpen: false, sessionsOverlayExpanded: false };
      }
      return {
        sessionsOverlayOpen: true,
        sessionsOverlayExpanded: true,
        fileEditorPath: null,
        fileEditorExpanded: false,
      };
    }),
  toggleSessionsOverlayExpanded: () =>
    set((state) => ({
      sessionsOverlayExpanded: !state.sessionsOverlayExpanded,
    })),
  setSessionsOverlayExpanded: (expanded) =>
    set({ sessionsOverlayExpanded: expanded }),

  setViewport: (partial) => {
    if (refuseNonFiniteViewport("setViewport", partial)) return;
    const nextViewport = { ...get().viewport, ...partial };
    if (viewportEquals(nextViewport, get().viewport)) {
      return;
    }

    set({ viewport: nextViewport });
    activeViewportAdapter?.setViewport(nextViewport);
    markDirty();
  },

  syncViewportFromRenderer: (viewport) => {
    if (refuseNonFiniteViewport("syncViewportFromRenderer", viewport)) {
      // The canvas renderer already holds the bad value; put the last good
      // one back so what is drawn and what the mouse maths uses agree.
      activeViewportAdapter?.setViewport(get().viewport);
      return;
    }
    if (viewportEquals(viewport, get().viewport)) {
      return;
    }

    set({ viewport });
  },

  commitViewportFromRenderer: (viewport) => {
    clearAnimationResetTimer();
    if (refuseNonFiniteViewport("commitViewportFromRenderer", viewport)) {
      set({ isAnimating: false });
      activeViewportAdapter?.setViewport(get().viewport);
      return;
    }
    if (viewportEquals(viewport, get().viewport)) {
      set({ isAnimating: false });
      markDirty();
      return;
    }

    set({ viewport, isAnimating: false });
    markDirty();
  },

  resetViewport: () => {
    const nextViewport = { ...DEFAULT_VIEWPORT };
    clearAnimationResetTimer();
    set({ viewport: nextViewport, isAnimating: false });
    activeViewportAdapter?.setViewport(nextViewport);
    markDirty();
  },

  animateTo: (targetX, targetY, targetScale, opts) => {
    if (
      refuseNonFiniteViewport("animateTo", {
        x: targetX,
        y: targetY,
        scale: targetScale,
      })
    ) {
      return;
    }
    const { viewport } = get();
    const startX = viewport.x;
    const startY = viewport.y;
    const startScale = viewport.scale;
    const endScale = targetScale ?? startScale;

    if (
      Math.abs(startX - targetX) < 1 &&
      Math.abs(startY - targetY) < 1 &&
      Math.abs(startScale - endScale) < 0.001
    ) {
      return;
    }

    // With Reduce Motion the canvas jumps; whatever it flew to glows instead.
    if (prefersReducedMotion() && !opts?.duration) {
      const next = { x: targetX, y: targetY, scale: endScale };
      set({ viewport: next });
      activeViewportAdapter?.setViewport(next);
      return;
    }

    clearAnimationResetTimer();
    const startTime = performance.now();
    const myId = ++animationId;

    set({ isAnimating: true });

    // Even slow-in/slow-out, longer for longer flights (see utils/motion).
    const distance = Math.hypot(targetX - startX, targetY - startY) + Math.abs(Math.log(endScale / startScale)) * 400;
    const duration = opts?.duration ?? trackDuration(distance);
    const easing = opts?.easing ?? TRACK_EASING;

    const tick = (now: number) => {
      if (myId !== animationId) return; // superseded by a newer animation

      const elapsed = now - startTime;
      const progress = Math.min(1, elapsed / duration);
      const t = easing(progress);

      const nextViewport = {
        x: startX + (targetX - startX) * t,
        y: startY + (targetY - startY) * t,
        scale: startScale + (endScale - startScale) * t,
      };

      set({ viewport: nextViewport });
      activeViewportAdapter?.setViewport(nextViewport);

      if (progress < 1) {
        requestAnimationFrame(tick);
      } else {
        set({ isAnimating: false });
      }
    };

    requestAnimationFrame(tick);
    markDirty();
  },
}));
