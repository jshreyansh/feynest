import {
  activateTerminalInScene,
  selectTerminalInScene,
} from "../actions/sceneSelectionActions";
import { focusTerminalInScene } from "../actions/terminalSceneActions";
import { useProjectStore } from "../stores/projectStore";
import { useCanvasStore } from "../stores/canvasStore";
import {
  getCanvasRightInset,
  getLeftPanelInset,
  clampCenterX,
} from "../canvas/viewportBounds";
import { clampScale } from "../canvas/viewportZoom";
import { CHROME_BOTTOM, chromeTop } from "../canvas/floatingChrome";
import {
  setTrackSidebar,
  recomputeTileDimensions,
} from "../stores/tileDimensionsStore";
import { recordRenderDiagnostic } from "../terminal/renderDiagnostics";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { useCanvasPageStore } from "../stores/canvasPageStore";

interface PanToTerminalOptions {
  immediate?: boolean;
  preserveScale?: boolean;
  duration?: number;
  easing?: (t: number) => number;
}

/** Explicit Show on canvas actions must uncover the canvas before moving it. */
export function showTerminalOnCanvas(terminalId: string, opts?: PanToTerminalOptions): void {
  if (!findTerminal(terminalId)) return;
  useCanvasPageStore.getState().close();
  if (useWorkdeskViewStore.getState().mode !== "canvas") {
    useWorkdeskViewStore.getState().setMode("canvas");
  }
  panToTerminal(terminalId, opts);
}

/** Opens the workdesk in Grid view with this terminal's tab focused. */
export function showTerminalInGrid(terminalId: string): void {
  if (!findTerminal(terminalId)) return;
  useCanvasPageStore.getState().close();
  useWorkdeskViewStore.getState().showGrid({ kind: "terminal", id: terminalId });
}

export interface FlyToBoundsOptions {
  immediate?: boolean;
  preserveScale?: boolean;
  /** Exactly this scale, centred on the bounds (1 is 100%). */
  scale?: number;
  duration?: number;
  easing?: (t: number) => number;
}

/**
 * The actual center-and-zoom-to-fill camera math, extracted from
 * panToTerminal below so anything with world-space bounds (a browser card,
 * a note, not just a terminal) can fly the camera to it — used by focus
 * view. Never touches the bounds themselves, only the viewport.
 */
export function flyToBounds(
  absX: number,
  absY: number,
  absW: number,
  absH: number,
  opts?: FlyToBoundsOptions,
): { scale: number; x: number; y: number } {
  const canvasState = useCanvasStore.getState();
  const {
    rightPanelCollapsed,
    rightPanelWidth,
    viewport,
  } = canvasState;
  const rightOffset = getCanvasRightInset(rightPanelCollapsed, rightPanelWidth);
  const leftOffset = getLeftPanelInset(
    rightPanelCollapsed,
    rightPanelWidth,
  );
  const padding = 40;
  // The band the floating chrome leaves uncovered. `topInset` was a literal 56
  // — the old 44px toolbar plus a margin — which stopped meaning anything when
  // the toolbar became a 28px title strip.
  const viewW = window.innerWidth - leftOffset - rightOffset - padding * 2;
  const viewH = window.innerHeight - chromeTop() - CHROME_BOTTOM - padding * 2;

  const scale = opts?.scale !== undefined
    ? clampScale(opts.scale)
    : opts?.preserveScale
    ? clampScale(viewport.scale)
    : clampScale(Math.min(viewW / absW, viewH / absH) * 0.9);

  const centerX = clampCenterX(absX, absW, scale, leftOffset, rightOffset);
  const centerY =
    -(absY + absH / 2) * scale +
    (chromeTop() + window.innerHeight - CHROME_BOTTOM) / 2;

  if (opts?.immediate) {
    useCanvasStore.getState().setViewport({ x: centerX, y: centerY, scale });
  } else {
    useCanvasStore.getState().animateTo(centerX, centerY, scale, {
      duration: opts?.duration,
      easing: opts?.easing,
    });
  }

  return { scale, x: centerX, y: centerY };
}

function findTerminal(terminalId: string) {
  const { projects } = useProjectStore.getState();
  for (const p of projects) {
    for (const w of p.worktrees) {
      for (const t of w.terminals) {
        if (t.id === terminalId) {
          return { terminal: t, projectId: p.id, worktreeId: w.id };
        }
      }
    }
  }
  return null;
}

function isAlreadyFocused(terminalId: string): boolean {
  const { projects } = useProjectStore.getState();
  for (const p of projects) {
    for (const w of p.worktrees) {
      for (const t of w.terminals) {
        if (t.focused) return t.id === terminalId;
      }
    }
  }
  return false;
}

/**
 * Animate the canvas viewport to center on the given terminal.
 */
export function panToTerminal(
  terminalId: string,
  opts?: PanToTerminalOptions,
): void {
  setTrackSidebar(true);
  recomputeTileDimensions();

  const found = findTerminal(terminalId);
  if (!found) {
    recordRenderDiagnostic({
      kind: "pan_to_terminal_missing",
      terminalId,
    });
    console.warn(`[panToTerminal] terminal ${terminalId} not found`);
    return;
  }

  const { terminal, projectId, worktreeId } = found;
  const absX = terminal.x;
  const absY = terminal.y;
  const absW = terminal.width;
  const absH = terminal.height;
  const shouldFocusTerminal = !isAlreadyFocused(terminalId);

  const target = flyToBounds(absX, absY, absW, absH, opts);

  recordRenderDiagnostic({
    kind: "pan_to_terminal",
    terminalId,
    data: {
      immediate: opts?.immediate ?? false,
      preserve_scale: opts?.preserveScale ?? false,
      project_id: projectId,
      should_focus_terminal: shouldFocusTerminal,
      target_viewport: target,
      terminal_rect: {
        height: absH,
        width: absW,
        x: absX,
        y: absY,
      },
      worktree_id: worktreeId,
    },
  });

  if (shouldFocusTerminal) {
    focusTerminalInScene(terminalId);
    activateTerminalInScene(projectId, worktreeId, terminalId);
  } else {
    selectTerminalInScene(projectId, worktreeId, terminalId);
  }
}
