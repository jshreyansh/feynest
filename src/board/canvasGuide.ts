/**
 * Manager <-> User Canvas Co-Navigation, Pointer Spotlight, Guided Walkthroughs,
 * and Undoable Canvas Organization (T-100).
 *
 * Inspired by:
 * - Hey Clicky: animated directional pointer + floating callout pointing at the target
 * - SwishX Voice Demo: named canvas targets, step-by-step guided walkthroughs with
 *   Prev / Next / Play / Pause / Jump controls while conversing simultaneously.
 */

import { create } from "zustand";
import {
  computeArrangedPositions,
  computeSectionBounds,
  type ArrangeItem,
  type CanvasArrangeLayout,
  type CanvasArrangeScope,
  type CanvasFocusMode,
  type CanvasGuideNodeKind,
  type CanvasGuideRect,
  type CanvasTourStopInput,
} from "../../shared/canvas-guide";
import { openFileInView } from "../actions/openSession";
import { findTerminal } from "../actions/terminalLookup";
import { boardId, useBoardStore } from "../stores/boardStore";
import { useBrowserCardStore } from "../stores/browserCardStore";
import { useCanvasPageStore } from "../stores/canvasPageStore";
import { CHROME_GAP } from "../stores/canvasStore";
import { chatDockOffset, useChatDockStore } from "../stores/chatDockStore";
import { useFileTileStore } from "../stores/fileTileStore";
import { useNotificationStore } from "../stores/notificationStore";
import { useProjectStore } from "../stores/projectStore";
import { useSelectionStore } from "../stores/selectionStore";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { useWorkspaceStore } from "../stores/workspaceStore";
import { agentNames, agentsIn } from "../tasks/agentNames";
import type { BoardElement, BoardSection } from "../types/board";
import { flyToBounds, panToTerminal } from "../utils/panToTerminal";
import { bounds, contentsOf, cssColor, isContainer, translateBoardElements, type BoardColor } from "./boardModel";
import { drawingName } from "./boardRead";
import { wakeBoardLayer } from "./boardActivitySignal";
import { rerouteBroken } from "./boardReroute";
import { boardTargetLookup } from "./boardTargets";
import { openNote } from "./notes";
import { noteTitle } from "./noteStore";

export interface ResolvedCanvasTarget {
  id: string;
  kind: CanvasGuideNodeKind;
  title: string;
  rect: CanvasGuideRect;
  /** Extra locator for terminals / files. */
  projectId?: string;
  worktreeId?: string;
  filePath?: string;
}

export interface CanvasSpotlightState {
  key: string;
  id: string;
  kind: CanvasGuideNodeKind;
  title: string;
  rect: CanvasGuideRect;
  callout: string;
  authorName: string;
  color: string;
  startedAt: number;
  expiresAt: number;
}

export interface ResolvedTourStop {
  id: string;
  kind: CanvasGuideNodeKind;
  mode: CanvasFocusMode;
  title: string;
  note: string;
  callout: string;
}

export interface CanvasTourState {
  id: string;
  title: string;
  authorName: string;
  agent: string;
  color: string;
  stops: ResolvedTourStop[];
  index: number;
  playing: boolean;
  autoAdvanceMs: number;
  /** Incremented whenever Play starts or advances a stop so the UI progress bar restarts cleanly. */
  playTick: number;
}

interface OrgBeforeSnapshot {
  terminals: Array<{ projectId: string; worktreeId: string; terminalId: string; x: number; y: number }>;
  browsers: Array<{ id: string; x: number; y: number }>;
  files: Array<{ id: string; x: number; y: number }>;
  boardElements: BoardElement[];
  createdSectionId?: string;
}

export interface CanvasOrgOp {
  id: string;
  kind: "arrange" | "group";
  title: string;
  authorName: string;
  focusRect: CanvasGuideRect;
  focusId: string | null;
  before: OrgBeforeSnapshot;
  undone: boolean;
}

interface CanvasGuideStore {
  spotlight: CanvasSpotlightState | null;
  tour: CanvasTourState | null;
  orgOps: CanvasOrgOp[];
}

export const useCanvasGuideStore = create<CanvasGuideStore>(() => ({
  spotlight: null,
  tour: null,
  orgOps: [],
}));

const AGENT_COLORS: Record<string, BoardColor> = {
  claude: "clay",
  codex: "violet",
  opencode: "teal",
  antigravity: "blue",
};

const SPOTLIGHT_DURATION_MS = 7_500;
const DEFAULT_TOUR_STEP_MS = 4_000;
const ORG_OPS_KEPT = 30;

let spotlightTimer: number | null = null;
let tourTimer: number | null = null;

function clearSpotlightTimer() {
  if (spotlightTimer !== null) {
    window.clearTimeout(spotlightTimer);
    spotlightTimer = null;
  }
}

function clearTourTimer() {
  if (tourTimer !== null) {
    window.clearTimeout(tourTimer);
    tourTimer = null;
  }
}

function resolveAuthor(terminalId?: string): { name: string; agent: string; color: string } {
  if (terminalId) {
    const found = findTerminal(terminalId);
    if (found) {
      const t = found.terminal;
      const name =
        t.customTitle?.trim() ||
        agentNames(agentsIn(useProjectStore.getState().projects)).get(t.id) ||
        t.title;
      return {
        name,
        agent: t.type,
        color: cssColor(AGENT_COLORS[t.type] ?? "blue"),
      };
    }
  }
  return { name: "Manager", agent: "assistant", color: cssColor("blue") };
}

function isBoxedElement(e: BoardElement): e is Exclude<BoardElement, { type: "arrow" | "pen" }> {
  return e.type !== "arrow" && e.type !== "pen";
}

function elementKind(e: BoardElement): CanvasGuideNodeKind {
  if (e.type === "sticky") return "note";
  if (e.type === "section") return "section";
  return "drawing";
}

function elementTitle(e: BoardElement): string {
  if (e.type === "sticky") return noteTitle(e.text);
  return drawingName(e) || e.type;
}

/**
 * Resolves any live canvas object (note/sticky, section, drawing, terminal/chat,
 * browser card, or file tile) into its current world-space bounds and metadata.
 */
export function resolveCanvasTarget(
  id: string,
  hintKind?: CanvasGuideNodeKind,
): ResolvedCanvasTarget | null {
  const cleanId = id.trim();
  if (!cleanId) return null;

  const tryBoard = (): ResolvedCanvasTarget | null => {
    const el = useBoardStore.getState().elements.find((x) => x.id === cleanId);
    if (!el) return null;
    const rect = bounds(el, boardTargetLookup());
    return {
      id: el.id,
      kind: elementKind(el),
      title: elementTitle(el),
      rect: { x: rect.x, y: rect.y, w: Math.max(40, rect.w), h: Math.max(40, rect.h) },
    };
  };

  const tryTerminal = (): ResolvedCanvasTarget | null => {
    const found = findTerminal(cleanId);
    if (!found) return null;
    const t = found.terminal;
    return {
      id: t.id,
      kind: "terminal",
      title: t.customTitle?.trim() || t.title,
      rect: { x: t.x, y: t.y, w: t.width, h: t.height },
      projectId: found.project.id,
      worktreeId: found.worktree.id,
    };
  };

  const tryBrowser = (): ResolvedCanvasTarget | null => {
    const card = useBrowserCardStore.getState().cards[cleanId];
    if (!card) return null;
    return {
      id: card.id,
      kind: "browser",
      title: card.title || card.url,
      rect: { x: card.x, y: card.y, w: card.w, h: card.h },
    };
  };

  const tryFile = (): ResolvedCanvasTarget | null => {
    const tile = useFileTileStore.getState().tiles[cleanId];
    if (!tile) return null;
    const base = tile.path.split(/[\\/]/).filter(Boolean).pop() ?? tile.path;
    return {
      id: tile.id,
      kind: "file",
      title: base,
      rect: { x: tile.x, y: tile.y, w: tile.w, h: tile.h },
      filePath: tile.path,
    };
  };

  if (hintKind === "terminal") return tryTerminal() ?? tryBoard() ?? tryBrowser() ?? tryFile();
  if (hintKind === "browser") return tryBrowser() ?? tryTerminal() ?? tryBoard() ?? tryFile();
  if (hintKind === "file") return tryFile() ?? tryBoard() ?? tryTerminal() ?? tryBrowser();
  if (hintKind === "note" || hintKind === "section" || hintKind === "drawing") {
    return tryBoard() ?? tryTerminal() ?? tryBrowser() ?? tryFile();
  }
  return tryBoard() ?? tryTerminal() ?? tryBrowser() ?? tryFile();
}

function flyToRectDockAware(rect: CanvasGuideRect): void {
  const chat = useChatDockStore.getState();
  const covered = chat.open && chat.placement === "full";
  if (covered) chat.setPlacement("dock");

  // Keep small items (like 200x180 notes) comfortably framed with surrounding context.
  const w = Math.max(rect.w + 180, 960);
  const h = Math.max(rect.h + 180, 640);
  const fly = () => {
    void flyToBounds(rect.x - (w - rect.w) / 2, rect.y - (h - rect.h) / 2, w, h);
  };
  fly();
  if (!covered) return;

  // Re-center once the docked manager chat finishes sliding into place.
  let room = chatDockOffset(useChatDockStore.getState(), CHROME_GAP);
  const off = useChatDockStore.subscribe((s) => {
    const now = chatDockOffset(s, CHROME_GAP);
    if (now === room) return;
    room = now;
    fly();
  });
  window.setTimeout(off, 800);
}

export function dismissSpotlight(): void {
  clearSpotlightTimer();
  if (useCanvasGuideStore.getState().spotlight !== null) {
    useCanvasGuideStore.setState({ spotlight: null });
  }
}

export function showSpotlight(
  target: ResolvedCanvasTarget,
  opts?: {
    callout?: string;
    requesterTerminalId?: string;
    durationMs?: number;
  },
): void {
  clearSpotlightTimer();
  const author = resolveAuthor(opts?.requesterTerminalId);
  const now = Date.now();
  const durationMs = opts?.durationMs ?? SPOTLIGHT_DURATION_MS;
  const key = boardId("spot");
  const spotlight: CanvasSpotlightState = {
    key,
    id: target.id,
    kind: target.kind,
    title: target.title,
    rect: target.rect,
    callout: opts?.callout?.trim() || target.title,
    authorName: author.name,
    color: author.color,
    startedAt: now,
    expiresAt: now + durationMs,
  };
  useCanvasGuideStore.setState({ spotlight });
  wakeBoardLayer();
  spotlightTimer = window.setTimeout(() => {
    if (useCanvasGuideStore.getState().spotlight?.key === key) {
      useCanvasGuideStore.setState({ spotlight: null });
    }
  }, durationMs);
}

/**
 * Universal "take the user here" action:
 * - `mode: "canvas"`: switches to Canvas (if in Grid), docks full-screen chat,
 *   flies camera smoothly to the target, and highlights it with a Clicky-style
 *   pointer + floating callout bubble.
 * - `mode: "open"`: opens a note as a tab (Grid) or Note page (Canvas), opens a
 *   terminal/browser tab (Grid) or pans to it (Canvas), or opens a file tile.
 */
export function focusCanvasNode(opts: {
  id: string;
  kind?: CanvasGuideNodeKind;
  mode?: CanvasFocusMode;
  callout?: string;
  requesterTerminalId?: string;
  durationMs?: number;
}): { ok: true; id: string; kind: CanvasGuideNodeKind; title: string; mode: CanvasFocusMode } | { ok: false; error: string } {
  const target = resolveCanvasTarget(opts.id, opts.kind);
  if (!target) {
    return {
      ok: false,
      error: `Nothing with id "${opts.id}" exists on this workdesk; call read_canvas or list_nodes to inspect live ids.`,
    };
  }

  const requestedMode: CanvasFocusMode = opts.mode ?? "canvas";
  // When an agent focuses an artifact/file tile while the person is working in
  // Grid mode, keep them in Grid mode and open it as a tab instead of switching
  // modes out from under them. Explicit user "Show on canvas" calls have no
  // requesterTerminalId and still switch to Canvas mode.
  const mode: CanvasFocusMode =
    requestedMode === "canvas" &&
    Boolean(opts.requesterTerminalId) &&
    target.kind === "file" &&
    useWorkdeskViewStore.getState().mode === "grid"
      ? "open"
      : requestedMode;

  if (mode === "open") {
    const view = useWorkdeskViewStore.getState();
    if (target.kind === "note") {
      openNote(target.id);
      return { ok: true, id: target.id, kind: target.kind, title: target.title, mode };
    }
    if (target.kind === "file" && target.filePath) {
      openFileInView(target.filePath);
      return { ok: true, id: target.id, kind: target.kind, title: target.title, mode };
    }
    if (target.kind === "terminal") {
      if (view.mode === "grid") {
        view.setOpenNode({ kind: "terminal", id: target.id });
      } else {
        const chat = useChatDockStore.getState();
        if (chat.open && chat.placement === "full") chat.setPlacement("dock");
        panToTerminal(target.id);
        showSpotlight(target, {
          callout: opts.callout,
          requesterTerminalId: opts.requesterTerminalId,
          durationMs: opts.durationMs,
        });
      }
      return { ok: true, id: target.id, kind: target.kind, title: target.title, mode };
    }
    if (target.kind === "browser") {
      if (view.mode === "grid") {
        view.setOpenNode({ kind: "browser", id: target.id });
      } else {
        flyToRectDockAware(target.rect);
        showSpotlight(target, {
          callout: opts.callout,
          requesterTerminalId: opts.requesterTerminalId,
          durationMs: opts.durationMs,
        });
      }
      return { ok: true, id: target.id, kind: target.kind, title: target.title, mode };
    }
    // Drawings & sections always present on the canvas.
  }

  // Canvas presentation mode
  if (useWorkdeskViewStore.getState().mode === "grid") {
    useWorkdeskViewStore.getState().setMode("canvas");
  }
  useCanvasPageStore.getState().close();
  useSelectionStore.setState({ selectedItems: [] });
  flyToRectDockAware(target.rect);
  showSpotlight(target, {
    callout: opts.callout,
    requesterTerminalId: opts.requesterTerminalId,
    durationMs: opts.durationMs,
  });

  return { ok: true, id: target.id, kind: target.kind, title: target.title, mode: "canvas" };
}

function scheduleTourAdvance(): void {
  clearTourTimer();
  const tour = useCanvasGuideStore.getState().tour;
  if (!tour || !tour.playing) return;
  if (tour.index >= tour.stops.length - 1) {
    useCanvasGuideStore.setState((s) => (s.tour ? { tour: { ...s.tour, playing: false } } : s));
    return;
  }
  tourTimer = window.setTimeout(() => {
    const live = useCanvasGuideStore.getState().tour;
    if (!live || !live.playing) return;
    if (live.index >= live.stops.length - 1) {
      useCanvasGuideStore.setState({ tour: { ...live, playing: false } });
      return;
    }
    jumpCanvasTour(live.index + 1);
  }, tour.autoAdvanceMs);
}

function focusTourStop(tour: CanvasTourState, index: number, requesterTerminalId?: string): void {
  const stop = tour.stops[index];
  if (!stop) return;
  focusCanvasNode({
    id: stop.id,
    kind: stop.kind,
    mode: stop.mode,
    callout: stop.callout || stop.title,
    requesterTerminalId,
    durationMs: Math.max(SPOTLIGHT_DURATION_MS, tour.autoAdvanceMs + 2_000),
  });
}

/**
 * Starts a multi-stop guided walkthrough across the workdesk (SwishX-style),
 * flying the camera + pointer spotlight through each stop with Prev/Next/Play/Pause
 * controls so the user can inspect or ask questions at any step.
 */
export function presentCanvasTour(opts: {
  title?: string;
  stops: readonly CanvasTourStopInput[];
  autoPlay?: boolean;
  stepMs?: number;
  requesterTerminalId?: string;
}):
  | { ok: true; tourId: string; title: string; count: number; skipped: string[] }
  | { ok: false; error: string } {
  const resolved: ResolvedTourStop[] = [];
  const skipped: string[] = [];

  for (const raw of opts.stops) {
    if (!raw || typeof raw.id !== "string" || !raw.id.trim()) continue;
    const target = resolveCanvasTarget(raw.id, raw.kind);
    if (!target) {
      skipped.push(raw.id);
      continue;
    }
    resolved.push({
      id: target.id,
      kind: target.kind,
      mode: raw.mode === "open" ? "open" : "canvas",
      title: raw.title?.trim() || target.title,
      note: raw.note?.trim() || "",
      callout: raw.callout?.trim() || raw.title?.trim() || target.title,
    });
  }

  if (resolved.length === 0) {
    return {
      ok: false,
      error:
        skipped.length > 0
          ? `None of the requested tour stops exist on this workdesk (${skipped.join(", ")}). Call read_canvas or list_nodes first.`
          : "At least one valid stop with a live node id is required.",
    };
  }

  clearTourTimer();
  const author = resolveAuthor(opts.requesterTerminalId);
  const autoAdvanceMs =
    typeof opts.stepMs === "number" && Number.isFinite(opts.stepMs)
      ? Math.max(2_500, Math.min(30_000, Math.round(opts.stepMs)))
      : DEFAULT_TOUR_STEP_MS;
  const tour: CanvasTourState = {
    id: boardId("tour"),
    title: opts.title?.trim() || "Canvas Walkthrough",
    authorName: author.name,
    agent: author.agent,
    color: author.color,
    stops: resolved,
    index: 0,
    playing: opts.autoPlay === true && resolved.length > 1,
    autoAdvanceMs,
    playTick: 1,
  };
  useCanvasGuideStore.setState({ tour });
  wakeBoardLayer();
  focusTourStop(tour, 0, opts.requesterTerminalId);
  if (tour.playing) scheduleTourAdvance();

  return {
    ok: true,
    tourId: tour.id,
    title: tour.title,
    count: resolved.length,
    skipped,
  };
}

export function jumpCanvasTour(index: number): void {
  const tour = useCanvasGuideStore.getState().tour;
  if (!tour) return;
  const nextIndex = Math.max(0, Math.min(tour.stops.length - 1, index));
  const nextTour: CanvasTourState = {
    ...tour,
    index: nextIndex,
    playTick: tour.playTick + 1,
  };
  useCanvasGuideStore.setState({ tour: nextTour });
  focusTourStop(nextTour, nextIndex);
  if (nextTour.playing) scheduleTourAdvance();
}

export function stepCanvasTour(delta: -1 | 1): void {
  const tour = useCanvasGuideStore.getState().tour;
  if (!tour) return;
  jumpCanvasTour(tour.index + delta);
}

export function toggleTourPlay(): void {
  const tour = useCanvasGuideStore.getState().tour;
  if (!tour || tour.stops.length <= 1) return;
  const playing = !tour.playing;
  const index = playing && tour.index >= tour.stops.length - 1 ? 0 : tour.index;
  const nextTour: CanvasTourState = {
    ...tour,
    playing,
    index,
    playTick: tour.playTick + 1,
  };
  useCanvasGuideStore.setState({ tour: nextTour });
  if (playing) {
    if (index !== tour.index) focusTourStop(nextTour, index);
    scheduleTourAdvance();
  } else {
    clearTourTimer();
  }
}

export function dismissCanvasTour(): void {
  clearTourTimer();
  useCanvasGuideStore.setState({ tour: null });
  dismissSpotlight();
}

/** Collects movable items by explicit ids or by scope. */
function collectArrangeTargets(
  ids?: readonly string[],
  scope?: CanvasArrangeScope,
): { targets: ResolvedCanvasTarget[]; missing: string[] } {
  const seen = new Set<string>();
  const targets: ResolvedCanvasTarget[] = [];
  const missing: string[] = [];

  if (ids && ids.length > 0) {
    for (const rawId of ids) {
      if (typeof rawId !== "string" || !rawId.trim() || seen.has(rawId)) continue;
      seen.add(rawId);
      const found = resolveCanvasTarget(rawId);
      if (found) targets.push(found);
      else missing.push(rawId);
    }
    return { targets, missing };
  }

  const effectiveScope: CanvasArrangeScope = scope ?? "all";
  const want = (k: CanvasGuideNodeKind) => {
    if (effectiveScope === "all") return k !== "section";
    if (effectiveScope === "notes") return k === "note";
    if (effectiveScope === "terminals") return k === "terminal";
    if (effectiveScope === "browsers") return k === "browser";
    if (effectiveScope === "files") return k === "file";
    if (effectiveScope === "drawings") return k === "drawing";
    return false;
  };

  if (want("terminal")) {
    for (const p of useProjectStore.getState().projects) {
      for (const w of p.worktrees) {
        for (const t of w.terminals) {
          if (t.stashed || seen.has(t.id)) continue;
          seen.add(t.id);
          targets.push({
            id: t.id,
            kind: "terminal",
            title: t.customTitle?.trim() || t.title,
            rect: { x: t.x, y: t.y, w: t.width, h: t.height },
            projectId: p.id,
            worktreeId: w.id,
          });
        }
      }
    }
  }

  if (want("browser")) {
    for (const card of Object.values(useBrowserCardStore.getState().cards)) {
      if (seen.has(card.id)) continue;
      seen.add(card.id);
      targets.push({
        id: card.id,
        kind: "browser",
        title: card.title || card.url,
        rect: { x: card.x, y: card.y, w: card.w, h: card.h },
      });
    }
  }

  if (want("file")) {
    for (const tile of Object.values(useFileTileStore.getState().tiles)) {
      if (seen.has(tile.id)) continue;
      seen.add(tile.id);
      targets.push({
        id: tile.id,
        kind: "file",
        title: tile.path.split(/[\\/]/).filter(Boolean).pop() ?? tile.path,
        rect: { x: tile.x, y: tile.y, w: tile.w, h: tile.h },
        filePath: tile.path,
      });
    }
  }

  for (const el of useBoardStore.getState().elements) {
    if (!isBoxedElement(el)) continue;
    // Skip children of frames/sections when doing a bulk scope arrange so internal diagrams stay intact.
    if (el.parent) continue;
    const k = elementKind(el);
    if (!want(k) || seen.has(el.id)) continue;
    seen.add(el.id);
    targets.push({
      id: el.id,
      kind: k,
      title: elementTitle(el),
      rect: { x: el.x, y: el.y, w: el.w, h: el.h },
    });
  }

  return { targets, missing };
}

function captureBeforeSnapshot(targets: readonly ResolvedCanvasTarget[]): OrgBeforeSnapshot {
  const boardIds = new Set(
    targets
      .filter((t) => t.kind === "note" || t.kind === "drawing" || t.kind === "section")
      .map((t) => t.id),
  );
  // Include all recursive descendants of moved sections/frames (and their arrows) so undo restores them cleanly.
  const allBoard = useBoardStore.getState().elements;
  const affectedIds = new Set(boardIds);
  for (const el of allBoard) {
    if (boardIds.has(el.id) && isContainer(el)) {
      for (const child of contentsOf(el, allBoard).elements) {
        affectedIds.add(child.id);
      }
    }
  }
  const affectedBoard = allBoard.filter(
    (e) =>
      affectedIds.has(e.id) ||
      (e.type === "arrow" &&
        (("ref" in e.a && affectedIds.has(e.a.ref)) || ("ref" in e.b && affectedIds.has(e.b.ref)))),
  );

  return {
    terminals: targets
      .filter((t) => t.kind === "terminal" && t.projectId && t.worktreeId)
      .map((t) => ({
        projectId: t.projectId!,
        worktreeId: t.worktreeId!,
        terminalId: t.id,
        x: t.rect.x,
        y: t.rect.y,
      })),
    browsers: targets
      .filter((t) => t.kind === "browser")
      .map((t) => ({ id: t.id, x: t.rect.x, y: t.rect.y })),
    files: targets
      .filter((t) => t.kind === "file")
      .map((t) => ({ id: t.id, x: t.rect.x, y: t.rect.y })),
    boardElements: affectedBoard.map((e) => ({ ...e })),
  };
}

function applyPlacements(
  targets: readonly ResolvedCanvasTarget[],
  placements: ReturnType<typeof computeArrangedPositions>,
): void {
  const byId = new Map(targets.map((t) => [t.id, t]));
  const terminalUpdates: Array<{
    projectId: string;
    worktreeId: string;
    terminalId: string;
    x: number;
    y: number;
  }> = [];
  const boardDeltas = new Map<string, { dx: number; dy: number }>();

  for (const placed of placements) {
    const target = byId.get(placed.id);
    if (!target) continue;
    if (target.kind === "terminal" && target.projectId && target.worktreeId) {
      terminalUpdates.push({
        projectId: target.projectId,
        worktreeId: target.worktreeId,
        terminalId: target.id,
        x: placed.x,
        y: placed.y,
      });
    } else if (target.kind === "browser") {
      useBrowserCardStore.getState().updateCard(target.id, { x: placed.x, y: placed.y });
    } else if (target.kind === "file") {
      useFileTileStore.getState().update(target.id, { x: placed.x, y: placed.y });
    } else {
      boardDeltas.set(target.id, { dx: placed.x - target.rect.x, dy: placed.y - target.rect.y });
    }
  }

  if (terminalUpdates.length > 0) {
    useProjectStore.getState().updateTerminalPositions(terminalUpdates);
  }

  if (boardDeltas.size > 0) {
    // Move board elements and all nested frame/section descendants without clobbering the user's undoStack.
    useBoardStore.setState((s) => ({
      elements: translateBoardElements(s.elements, boardDeltas),
    }));
    rerouteBroken();
    useWorkspaceStore.getState().markDirty();
  }
}

function recordOrgOp(op: Omit<CanvasOrgOp, "id" | "undone">): CanvasOrgOp {
  const full: CanvasOrgOp = { ...op, id: boardId("org"), undone: false };
  useCanvasGuideStore.setState((s) => ({
    orgOps: [...s.orgOps, full].slice(-ORG_OPS_KEPT),
  }));
  return full;
}

function notifyOrgOp(op: CanvasOrgOp): void {
  const { notify, dismiss } = useNotificationStore.getState();
  const id = notify("info", `${op.authorName}: ${op.title}`, undefined, "Canvas", {
    actions: [
      {
        label: "Show",
        run: () => {
          if (useWorkdeskViewStore.getState().mode === "grid") {
            useWorkdeskViewStore.getState().setMode("canvas");
          }
          useCanvasPageStore.getState().close();
          flyToRectDockAware(op.focusRect);
        },
      },
      {
        label: "Undo",
        run: () => {
          undoCanvasOrgOp(op.id);
          dismiss(id);
        },
      },
    ],
  });
}

/**
 * Arranges canvas tiles, notes, browsers, files, and/or drawings into a clean
 * non-overlapping row, column, grid, or grouped cluster. Always 1-click undoable.
 */
export function arrangeCanvasNodes(opts: {
  ids?: readonly string[];
  scope?: CanvasArrangeScope;
  layout?: CanvasArrangeLayout;
  gap?: number;
  columns?: number;
  origin?: { x: number; y: number };
  focus?: boolean;
  requesterTerminalId?: string;
}):
  | { ok: true; opId: string; moved: number; layout: CanvasArrangeLayout; skipped: string[] }
  | { ok: false; error: string } {
  const layout: CanvasArrangeLayout = opts.layout ?? "grid";
  const { targets, missing } = collectArrangeTargets(opts.ids, opts.scope);
  if (targets.length === 0) {
    return {
      ok: false,
      error:
        missing.length > 0
          ? `No matching movable canvas items found (${missing.join(", ")}).`
          : "No movable canvas items found for that scope.",
    };
  }

  const before = captureBeforeSnapshot(targets);
  const arrangeItems: ArrangeItem[] = targets.map((t) => ({
    id: t.id,
    kind: t.kind,
    x: t.rect.x,
    y: t.rect.y,
    w: t.rect.w,
    h: t.rect.h,
  }));
  const placements = computeArrangedPositions(arrangeItems, {
    layout,
    origin: opts.origin,
    gap: opts.gap,
    columns: opts.columns,
  });
  applyPlacements(targets, placements);

  const minX = Math.min(...placements.map((p) => p.x));
  const minY = Math.min(...placements.map((p) => p.y));
  const maxX = Math.max(...placements.map((p) => p.x + p.w));
  const maxY = Math.max(...placements.map((p) => p.y + p.h));
  const focusRect: CanvasGuideRect = {
    x: minX,
    y: minY,
    w: Math.max(200, maxX - minX),
    h: Math.max(200, maxY - minY),
  };

  const author = resolveAuthor(opts.requesterTerminalId);
  const op = recordOrgOp({
    kind: "arrange",
    title: `Organized ${placements.length} item${placements.length === 1 ? "" : "s"} (${layout})`,
    authorName: author.name,
    focusRect,
    focusId: placements[0]?.id ?? null,
    before,
  });

  if (opts.focus !== false) {
    if (useWorkdeskViewStore.getState().mode === "grid") {
      useWorkdeskViewStore.getState().setMode("canvas");
    }
    useCanvasPageStore.getState().close();
    flyToRectDockAware(focusRect);
  }
  notifyOrgOp(op);

  return { ok: true, opId: op.id, moved: placements.length, layout, skipped: missing };
}

/**
 * Wraps a set of canvas items (tiles, notes, drawings) in a titled BoardSection,
 * optionally tidying their layout first. Always 1-click undoable.
 */
export function groupCanvasNodes(opts: {
  ids: readonly string[];
  title: string;
  color?: string;
  arrange?: CanvasArrangeLayout;
  gap?: number;
  focus?: boolean;
  requesterTerminalId?: string;
}):
  | { ok: true; opId: string; sectionId: string; title: string; grouped: number; skipped: string[] }
  | { ok: false; error: string } {
  const title = opts.title?.trim();
  if (!title) return { ok: false, error: "Section title is required." };

  const { targets, missing } = collectArrangeTargets(opts.ids);
  if (targets.length === 0) {
    return {
      ok: false,
      error:
        missing.length > 0
          ? `None of the requested ids exist on this workdesk (${missing.join(", ")}).`
          : "At least one valid canvas item id is required.",
    };
  }

  const before = captureBeforeSnapshot(targets);
  let rects: CanvasGuideRect[] = targets.map((t) => t.rect);

  if (opts.arrange) {
    const placements = computeArrangedPositions(
      targets.map((t) => ({ id: t.id, kind: t.kind, ...t.rect })),
      { layout: opts.arrange, gap: opts.gap },
    );
    applyPlacements(targets, placements);
    rects = placements.map((p) => ({ x: p.x, y: p.y, w: p.w, h: p.h }));
  }

  const sectionRect = computeSectionBounds(rects);
  const sectionId = boardId("s");
  const author = resolveAuthor(opts.requesterTerminalId);
  const tileIds = targets
    .filter((t) => t.kind === "terminal" || t.kind === "browser" || t.kind === "file")
    .map((t) => t.id);
  const boardIds = new Set(
    targets
      .filter((t) => t.kind === "note" || t.kind === "drawing")
      .map((t) => t.id),
  );

  const section: BoardSection = {
    id: sectionId,
    type: "section",
    title,
    color: opts.color?.trim() || "slate",
    author: opts.requesterTerminalId
      ? { kind: "agent", agent: author.agent, name: author.name, terminalId: opts.requesterTerminalId }
      : { kind: "you" },
    ...sectionRect,
    ...(tileIds.length > 0 ? { tiles: tileIds } : {}),
  };

  useBoardStore.setState((s) => ({
    elements: [
      ...s.elements.map((e) => (boardIds.has(e.id) ? ({ ...e, parent: sectionId } as BoardElement) : e)),
      section,
    ],
  }));
  useWorkspaceStore.getState().markDirty();

  before.createdSectionId = sectionId;
  const op = recordOrgOp({
    kind: "group",
    title: `Grouped ${targets.length} item${targets.length === 1 ? "" : "s"} in "${title}"`,
    authorName: author.name,
    focusRect: sectionRect,
    focusId: sectionId,
    before,
  });

  if (opts.focus !== false) {
    focusCanvasNode({
      id: sectionId,
      kind: "section",
      mode: "canvas",
      callout: title,
      requesterTerminalId: opts.requesterTerminalId,
    });
  }
  notifyOrgOp(op);

  return { ok: true, opId: op.id, sectionId, title, grouped: targets.length, skipped: missing };
}

/** Reverts an agent `arrange_nodes` or `group_in_section` operation cleanly. */
export function undoCanvasOrgOp(opId: string): boolean {
  const op = useCanvasGuideStore.getState().orgOps.find((o) => o.id === opId);
  if (!op || op.undone) return false;

  if (op.before.terminals.length > 0) {
    useProjectStore.getState().updateTerminalPositions(op.before.terminals);
  }
  for (const b of op.before.browsers) {
    useBrowserCardStore.getState().updateCard(b.id, { x: b.x, y: b.y });
  }
  for (const f of op.before.files) {
    useFileTileStore.getState().update(f.id, { x: f.x, y: f.y });
  }

  const prevById = new Map(op.before.boardElements.map((e) => [e.id, e]));
  const createdSectionId = op.before.createdSectionId;
  if (prevById.size > 0 || createdSectionId) {
    useBoardStore.setState((s) => ({
      elements: s.elements
        .filter((e) => !createdSectionId || e.id !== createdSectionId)
        .map((e) => prevById.get(e.id) ?? e),
    }));
    rerouteBroken();
  }

  useWorkspaceStore.getState().markDirty();
  useCanvasGuideStore.setState((s) => ({
    orgOps: s.orgOps.map((o) => (o.id === opId ? { ...o, undone: true } : o)),
  }));
  return true;
}
