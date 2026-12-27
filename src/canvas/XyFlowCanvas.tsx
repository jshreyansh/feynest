import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  type OnMove,
  type NodeMouseHandler,
  type OnNodeDrag,
  type NodeChange,
  type ReactFlowInstance,
} from "@xyflow/react";
import { ALIGN_SNAP, alignRect, dropPosition, lockAxis, type AlignGuide } from "./tileMove";
import { AlignmentGuides } from "./TileFarChrome";
import {
  addProjectFromDirectoryPath,
  clearSceneFocusAndSelection,
  promptAndAddProjectToScene,
} from "./sceneCommands";
import { CanvasDragoverCue } from "./CanvasDragoverCue";
import { CanvasEmptyState } from "../components/CanvasEmptyState";
import { useCanvasDragOver } from "./useCanvasDragOver";
import { getStashedTerminalIds } from "./sceneState";
import { useProjectStore } from "../stores/projectStore";
import { useCanvasStore } from "../stores/canvasStore";
import { useRecordPlaceStore } from "../stores/recordPlaceStore";
import { useTasks } from "../tasks/taskStore";
import { newTaskAt } from "../tasks/taskActions";
import { placeSticky } from "../board/boardActions";
import { placedTasks } from "./noteEnds";
import { useCanvasToolStore } from "../stores/canvasToolStore";
import { usePreferencesStore } from "../stores/preferencesStore";
import { WallpaperLayers } from "./WallpaperLayers";
import { useSidebarDragStore } from "../stores/sidebarDragStore";
import {
  PANEL_TRANSITION_DURATION_MS,
} from "../utils/panelAnimation";
import { useT } from "../i18n/useT";
import { FamilyTreeOverlay } from "../components/FamilyTreeOverlay";
import { FocusCaretOverlay } from "../components/FocusCaretOverlay";
import { BoxSelectOverlay } from "./BoxSelectOverlay";
import { SelectionRings } from "./SelectionRings";
import { hasItem, itemForTile } from "./canvasSelection";
import { beginCanvasDrag } from "./canvasDrag";
import { placeTile, registerLiveTiles, startGroupMove, type GroupMove } from "./groupMove";
import { useSelectionStore } from "../stores/selectionStore";
import { LayerErrorBoundary } from "../components/LayerErrorBoundary";
import { CanvasCardLayer } from "./CanvasCardLayer";
import { BoardLayer, boardElementAt } from "../board/BoardLayer";
import { BoardDrawOverlay } from "../board/BoardDrawOverlay";
import { BoardChrome, ZoomPill } from "../board/BoardChrome";
import { useBoardKeys } from "../board/useBoardKeys";
import { createText } from "../board/boardActions";
import { tileDropped } from "../board/boardMembership";
import { tileRects } from "../board/boardTargets";
import { mediaFiles, placeMediaFiles } from "../board/boardMedia";
import { useBoardStore } from "../stores/boardStore";
import { PetOverlay } from "../pet/PetOverlay";
import { useBoxSelect } from "../hooks/useBoxSelect";
import { useTrackpadSwipeFocus } from "./trackpadSwipeFocus";
import {
  isScrollableOverflow,
  mergeScrollRooms,
  resolveTerminalWheelConsumer,
  scrollRoomFromScrollElement,
  scrollRoomFromXtermBuffer,
  type TerminalScrollRoom,
} from "./terminalWheelRouting";
import { getTerminalScrollPosition } from "../terminal/terminalRegistry";
import {
  publishTerminalGeometry,
  unpublishTerminalGeometry,
} from "../terminal/terminalGeometryRegistry";
import { resolveTerminalMountMode } from "../terminal/terminalRuntimePolicy";
import {
  destroyTerminalRuntime,
  getTerminalRuntime,
  setTerminalRuntimeMode,
  updateTerminalRuntime,
} from "../terminal/terminalRuntimeStore";
import { fromFlowViewport, toFlowViewport } from "./viewportAdapter";
import { buildCanvasFlowNodes, buildFileFlowNodes, buildTaskFlowNodes } from "./nodeProjection";
import { useFileTileStore } from "../stores/fileTileStore";
import { showFilesOnCanvas } from "../files/fileTileActions";
import { xyflowNodeTypes, type CanvasFlowNode } from "./xyflowNodes";
import {
  getLeftPanelInset,
  getVisibleCanvasWorldRect,
  rectIntersectsCanvasViewport,
} from "./viewportBounds";
import { clampScale, zoomAtClientPoint } from "./viewportZoom";
import { useBrowserCardStore } from "../stores/browserCardStore";
import {
  collectFocusableNodes,
  closestFocusableNode,
  focusableNodeKey,
  type FocusableNode,
} from "./focusableNodes";
import { flyToBounds } from "../utils/panToTerminal";
import { openNewAgentAsSet } from "../actions/managerChatMode";
import { createSwipeDetector } from "./swipeDetector";
import { resolveCollisions } from "./collisionResolver";
import { WorktreeLabelLayer } from "./WorktreeLabelLayer";
import { ConnectionLayer, RestingWiresLayer } from "./ConnectionLayer";
import { SpatialWaypointsLayer } from "./SpatialWaypointsLayer";
import { ContextMenu } from "../components/ContextMenu";
import { CanvasCloudMenu, type CanvasCloudPoint } from "./CanvasCloudMenu";
import { createTerminalInScene } from "../actions/terminalSceneActions";
import { addBrowserCardToScene } from "../actions/sceneCardActions";
import type { TerminalType } from "../types";

const EMPTY_EDGES: never[] = [];
const WHEEL_ZOOM_SENSITIVITY = 0.005;
const SNAP_GRID: [number, number] = [10, 10];
const CONTEXT_MENU_TERMINAL_TYPES: { label: string; type: TerminalType }[] = [
  { label: "New Shell", type: "shell" },
  { label: "New Claude", type: "claude" },
  { label: "New Codex", type: "codex" },
  { label: "New Antigravity", type: "antigravity" },
  { label: "New Lazygit", type: "lazygit" },
];
function normalizeWheelDelta(event: {
  deltaMode: number;
  deltaY: number;
}): number {
  switch (event.deltaMode) {
    case WheelEvent.DOM_DELTA_LINE:
      return event.deltaY * 16;
    case WheelEvent.DOM_DELTA_PAGE:
      return event.deltaY * window.innerHeight;
    default:
      return event.deltaY;
  }
}

/**
 * Build a stable cache key for the terminal layout.
 * In the flat canvas model, each terminal's own position and size
 * determines the layout (no project/worktree container offsets).
 */
function buildLayoutKey(
  projects: ReturnType<typeof useProjectStore.getState>["projects"],
) {
  return projects
    .map((project) =>
      [
        project.id,
        project.worktrees
          .map((worktree) =>
            [
              worktree.id,
              worktree.terminals
                .map(
                  (t) =>
                    `${t.id}:${t.x},${t.y},${t.width}x${t.height}:${t.stashed ? 1 : 0}:${t.minimized ? 1 : 0}`,
                )
                .join(","),
            ].join(":"),
          )
          .join(";"),
      ].join("|"),
    )
    .join("||");
}


function TerminalRuntimeLayer({
  projects,
}: {
  projects: ReturnType<typeof useProjectStore.getState>["projects"];
}) {
  const activeCanvasId = useCanvasRegistryStore((s) => s.activeCanvasId);
  const prevCanvasIdRef = useRef(activeCanvasId);
  const managedTerminalIdsRef = useRef<Set<string>>(new Set());
  const publishedTerminalIdsRef = useRef<Set<string>>(new Set());

  const runtimeMetas = useMemo(
    () =>
      projects.flatMap((project) =>
        project.worktrees.flatMap((worktree) =>
          worktree.terminals.map((terminal) => ({
            projectId: project.id,
            terminal,
            worktreeId: worktree.id,
            worktreePath: worktree.path,
          })),
        ),
      ),
    [projects],
  );

  // Flat terminal entries — no project/worktree offset calculation needed
  const terminalEntries = useMemo(
    () =>
      projects.flatMap((project) =>
        project.worktrees.flatMap((worktree) =>
          worktree.terminals
            .filter((t) => !t.stashed)
            .map((terminal) => ({
              absoluteRect: {
                x: terminal.x,
                y: terminal.y,
                w: terminal.width,
                h: terminal.height,
              },
              project,
              terminal,
              worktree,
            })),
        ),
      ),
    [projects],
  );

  useEffect(() => {
    const nextTerminalIds = new Set<string>();

    for (const meta of runtimeMetas) {
      nextTerminalIds.add(meta.terminal.id);
      updateTerminalRuntime(meta);
    }

    // Only destroy terminals genuinely removed within the SAME workdesk.
    // On workdesk switches, outgoing terminals are intentionally warm-parked
    // or detached by applyCanvasSceneToLive — never destroyed here.
    if (prevCanvasIdRef.current === activeCanvasId) {
      const stashedIds = getStashedTerminalIds(projects);
      for (const terminalId of managedTerminalIdsRef.current) {
        if (!nextTerminalIds.has(terminalId) && !stashedIds.has(terminalId)) {
          const runtime = getTerminalRuntime(terminalId);
          // Explicit ownership guard: never destroy a warm-parked runtime
          // belonging to another workdesk even if store updates don't batch.
          if (runtime && runtime.canvasId && runtime.canvasId !== activeCanvasId) {
            continue;
          }
          destroyTerminalRuntime(terminalId, {
            caller: "TerminalRuntimeLayer.runtimeMetasEffect",
            reason: "terminal_removed_from_runtime_metas",
          });
        }
      }
    } else {
      prevCanvasIdRef.current = activeCanvasId;
    }

    managedTerminalIdsRef.current = nextTerminalIds;
  }, [runtimeMetas, activeCanvasId]);

  useEffect(() => {
    const nextTerminalIds = new Set<string>();

    for (const entry of terminalEntries) {
      nextTerminalIds.add(entry.terminal.id);
      publishTerminalGeometry({
        h: entry.absoluteRect.h,
        projectId: entry.project.id,
        terminalId: entry.terminal.id,
        worktreeId: entry.worktree.id,
        w: entry.absoluteRect.w,
        x: entry.absoluteRect.x,
        y: entry.absoluteRect.y,
      });
    }

    for (const terminalId of publishedTerminalIdsRef.current) {
      if (!nextTerminalIds.has(terminalId)) {
        unpublishTerminalGeometry(terminalId);
      }
    }

    publishedTerminalIdsRef.current = nextTerminalIds;
  }, [terminalEntries]);

  // Only stashed vs non-stashed membership changes terminal mount mode right
  // now (resolveTerminalMountMode keeps every scene terminal "live"). Avoid
  // re-running this O(N) loop on every viewport pan/zoom frame.
  useEffect(() => {
    const visibleEntryIds = new Set(
      terminalEntries.map((entry) => entry.terminal.id),
    );

    for (const project of projects) {
      for (const worktree of project.worktrees) {
        for (const terminal of worktree.terminals) {
          if (!visibleEntryIds.has(terminal.id)) {
            setTerminalRuntimeMode(terminal.id, "parked", {
              caller: "TerminalRuntimeLayer.visibilityEffect",
              reason: "terminal_missing_from_visible_entries",
            });
          }
        }
      }
    }

    for (const entry of terminalEntries) {
      setTerminalRuntimeMode(
        entry.terminal.id,
        resolveTerminalMountMode({
          focused: entry.terminal.focused,
          visible: true,
        }),
        {
          caller: "TerminalRuntimeLayer.visibilityEffect",
          reason: "scene_terminal_entries_updated",
        },
      );
    }
  }, [projects, terminalEntries]);

  useEffect(
    () => () => {
      for (const terminalId of managedTerminalIdsRef.current) {
        destroyTerminalRuntime(terminalId, {
          caller: "TerminalRuntimeLayer.cleanup",
          reason: "terminal_runtime_layer_unmount",
        });
      }

      for (const terminalId of publishedTerminalIdsRef.current) {
        unpublishTerminalGeometry(terminalId);
      }
    },
    [],
  );

  return null;
}

function XyFlowCanvasInner() {
  const t = useT();
  // Never subscribe to the viewport here: it would re-render the whole canvas
  // on every frame of a pan or zoom. Read it with getState() where it's needed.
  const isAnimating = useCanvasStore((state) => state.isAnimating);
  const rightPanelCollapsed = useCanvasStore(
    (state) => state.rightPanelCollapsed,
  );
  const rightPanelWidth = useCanvasStore((state) => state.rightPanelWidth);
  const projects = useProjectStore((state) => state.projects);
  const petEnabled = usePreferencesStore((state) => state.petEnabled);
  const activityHeatmapEnabled = usePreferencesStore(
    (state) => state.activityHeatmapEnabled,
  );
  const wallpaperLook = usePreferencesStore((state) => state.wallpaperLook);
  const canvasBackgroundImage = usePreferencesStore(
    (state) => state.canvasBackgroundImage,
  );
  const canvasTool = useCanvasToolStore((state) => state.tool);
  const spaceHeld = useCanvasToolStore((state) => state.spaceHeld);
  const { handleMouseDown: handleBoxSelectMouseDown } = useBoxSelect();
  const layoutKey = useMemo(() => buildLayoutKey(projects), [projects]);
  const tasks = useTasks();
  const places = useRecordPlaceStore((state) => state.places);
  const onCanvas = useMemo(() => placedTasks(tasks, places), [tasks, places]);
  const taskLayoutKey = useMemo(() => onCanvas.map(({ task, rect }) => `${task.id}:${rect.x},${rect.y},${rect.w}x${rect.h}`).join("|"), [onCanvas]);
  const fileTiles = useFileTileStore((state) => state.tiles);
  const boardTool = useBoardStore((state) => state.tool);
  const isDrawing = !!boardTool;
  const isPanMode = canvasTool === "hand" || spaceHeld;
  const [isPanning, setIsPanning] = useState(false);
  const previousAnimatingRef = useRef(isAnimating);
  const canvasContainerRef = useRef<HTMLDivElement>(null);
  useTrackpadSwipeFocus(canvasContainerRef);
  useBoardKeys();

  const focusMode = useCanvasStore((state) => state.focusMode);
  const browserCardMap = useBrowserCardStore((state) => state.cards);
  const focusSwipeDetectorRef = useRef(createSwipeDetector());
  const previousFocusableListRef = useRef<FocusableNode[]>([]);

  const reactFlow = useReactFlow();
  const [contextMenu, setContextMenu] = useState<{
    clientX: number;
    clientY: number;
    flowX: number;
    flowY: number;
  } | null>(null);
  /** Where "Start in Cloud..." was picked; it outlives the menu it was picked from. */
  const [cloudPoint, setCloudPoint] = useState<CanvasCloudPoint | null>(null);

  const handlePaneContextMenu = useCallback(
    (event: React.MouseEvent | MouseEvent) => {
      event.preventDefault();
      const flow = reactFlow.screenToFlowPosition({
        x: event.clientX,
        y: event.clientY,
      });
      setContextMenu({
        clientX: event.clientX,
        clientY: event.clientY,
        flowX: flow.x,
        flowY: flow.y,
      });
    },
    [reactFlow],
  );

  const handleContextMenuPick = useCallback(
    (type: TerminalType) => {
      if (!contextMenu) return;
      const {
        focusedProjectId,
        focusedWorktreeId,
        projects: currentProjects,
      } = useProjectStore.getState();
      let projectId = focusedProjectId;
      let worktreeId = focusedWorktreeId;
      if (!projectId || !worktreeId) {
        const fallbackProject = currentProjects[0];
        const fallbackWorktree = fallbackProject?.worktrees[0];
        if (!fallbackProject || !fallbackWorktree) {
          return;
        }
        projectId = fallbackProject.id;
        worktreeId = fallbackWorktree.id;
      }
      const created = createTerminalInScene({
        projectId,
        worktreeId,
        type,
        position: { x: contextMenu.flowX, y: contextMenu.flowY },
      });
      openNewAgentAsSet(created.id);
    },
    [contextMenu],
  );

  const handleAddBrowserFromMenu = useCallback(() => {
    if (!contextMenu) return;
    addBrowserCardToScene({ x: contextMenu.flowX, y: contextMenu.flowY });
  }, [contextMenu]);

  const handleAddTaskFromMenu = useCallback(() => {
    if (contextMenu) newTaskAt({ x: contextMenu.flowX, y: contextMenu.flowY });
  }, [contextMenu]);

  const handleAddNoteFromMenu = useCallback(() => {
    if (contextMenu) placeSticky({ x: contextMenu.flowX, y: contextMenu.flowY });
  }, [contextMenu]);

  // Bounded click-to-front tile stacking (Design System v1.0: 20..399).
  const [tileStack, setTileStack] = useState<string[]>([]);
  const raiseTile = useCallback((id: string) => {
    setTileStack((prev) =>
      prev[prev.length - 1] === id ? prev : [...prev.filter((x) => x !== id), id],
    );
  }, []);
  const selectedIdsKey = useSelectionStore((s) =>
    s.selectedItems
      .map((item) =>
        item.type === "terminal" ? item.terminalId : item.type === "task" ? item.taskId : "",
      )
      .filter(Boolean)
      .join(","),
  );
  useEffect(() => {
    if (!selectedIdsKey) return;
    const ids = selectedIdsKey.split(",");
    if (ids.length === 1 && ids[0]) raiseTile(ids[0]);
  }, [selectedIdsKey, raiseTile]);

  const projectedNodes = useMemo(() => {
    const raw = [
      ...buildCanvasFlowNodes(projects),
      ...buildTaskFlowNodes(onCanvas),
      ...buildFileFlowNodes(Object.values(fileTiles)),
    ];
    const maxSpan = 379; // 20..399
    return raw.map((node) => {
      const idx = tileStack.indexOf(node.id);
      const zIndex = idx >= 0 ? 20 + Math.min(idx + 1, maxSpan) : 20;
      return { ...node, zIndex };
    });
  }, [layoutKey, taskLayoutKey, fileTiles, tileStack]);
  const [nodes, setNodes, onNodesChange] =
    useNodesState<CanvasFlowNode>(projectedNodes);

  useEffect(() => {
    setNodes(projectedNodes);
  }, [projectedNodes, setNodes]);

  // Moving a tile (tileMove.ts): it snaps to its neighbours' edges and
  // centres with a guide (⌘ held: no snapping), and Shift keeps it on one
  // axis. Applied to React Flow's position changes as the drag goes.
  const [guides, setGuides] = useState<AlignGuide[]>([]);
  const modifiersRef = useRef({ shift: false, meta: false });
  const dragStartRef = useRef(new Map<string, { x: number; y: number }>());
  const snappedRef = useRef(new Map<string, { x: boolean; y: boolean }>());
  // Several selected, moved by dragging this one of them (groupMove.ts).
  const groupRef = useRef<{ leader: string; at: { x: number; y: number }; move: GroupMove } | null>(null);
  const endDragRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    registerLiveTiles((places) => reactFlow.setNodes((ns) => ns.map((n) => (places.has(n.id) ? { ...n, position: places.get(n.id)! } : n))));
    return () => registerLiveTiles(null);
  }, [reactFlow]);
  useEffect(() => {
    const track = (e: KeyboardEvent) => {
      modifiersRef.current = { shift: e.shiftKey, meta: e.metaKey || e.ctrlKey };
    };
    const reset = () => {
      modifiersRef.current = { shift: false, meta: false };
    };
    window.addEventListener("keydown", track, true);
    window.addEventListener("keyup", track, true);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("keydown", track, true);
      window.removeEventListener("keyup", track, true);
      window.removeEventListener("blur", reset);
    };
  }, []);
  const handleNodesChange = useCallback(
    (changes: NodeChange<CanvasFlowNode>[]) => {
      let nextGuides: AlignGuide[] | null = null;
      const group = groupRef.current;
      const adjusted = changes.map((change) => {
        if (change.type !== "position" || !change.dragging || !change.position) return change;
        const node = reactFlow.getNode(change.id);
        if (!node) return change;
        const { shift, meta } = modifiersRef.current;
        let { x, y } = change.position;
        let axes = { x: true, y: true };
        const start = dragStartRef.current.get(change.id);
        if (shift && start) {
          const locked = lockAxis(start, { x, y });
          x = locked.x;
          y = locked.y;
          axes = { x: locked.free === "x", y: locked.free === "y" };
        }
        if (meta) {
          snappedRef.current.delete(change.id);
          nextGuides = [];
          return { ...change, position: { x, y } };
        }
        const size = (n: { measured?: { width?: number; height?: number }; width?: number; height?: number }) => ({ w: n.measured?.width ?? n.width ?? 0, h: n.measured?.height ?? n.height ?? 0 });
        const others = reactFlow
          .getNodes()
          .filter((n) => n.id !== change.id && !n.hidden && !group?.move.moving.tiles.has(n.id))
          .map((n) => ({ x: n.position.x, y: n.position.y, ...size(n) }))
          // Browsers aren't React Flow's, and are lined up with all the same.
          .concat(tileRects().filter((r) => r.kind === "card" && !group?.move.moving.tiles.has(r.id)).map(({ x, y, w, h }) => ({ x, y, w, h })))
          .filter((r) => r.w > 0 && r.h > 0);
        const aligned = alignRect({ x, y, ...size(node) }, others, ALIGN_SNAP / reactFlow.getViewport().zoom, axes);
        snappedRef.current.set(change.id, { x: aligned.snappedX, y: aligned.snappedY });
        nextGuides = aligned.guides;
        return { ...change, position: { x: aligned.x, y: aligned.y } };
      });
      if (nextGuides) setGuides(nextGuides);
      // The rest of what's selected follows, in the same frame.
      const lead = group && adjusted.find((c) => c.type === "position" && c.id === group.leader && c.dragging);
      const from = group && dragStartRef.current.get(group.leader);
      if (group && from && lead?.type === "position" && lead.position) {
        group.at = lead.position;
        const places = group.move.shift(lead.position.x - from.x, lead.position.y - from.y, group.leader);
        for (const [id, position] of places) adjusted.push({ id, type: "position", position, dragging: true });
      }
      onNodesChange(adjusted);
    },
    [onNodesChange, reactFlow],
  );

  useEffect(
    () => () => {
      useCanvasStore.getState().registerViewportAdapter(null);
    },
    [],
  );

  const focusableList = useMemo(
    () => collectFocusableNodes(nodes, browserCardMap),
    [nodes, browserCardMap],
  );

  const goToOffset = useCallback(
    (direction: 1 | -1) => {
      const state = useCanvasStore.getState();
      if (!state.focusMode.active) return;
      const list = focusableList;
      if (list.length === 0) return;
      const currentIndex = list.findIndex(
        (n) => focusableNodeKey(n.kind, n.id) === state.focusMode.currentKey,
      );
      const nextIndex = Math.min(
        Math.max(currentIndex + direction, 0),
        list.length - 1,
      );
      if (nextIndex === currentIndex) return;
      const target = list[nextIndex];
      flyToBounds(target.x, target.y, target.w, target.h);
      state.setFocusModeCurrentKey(focusableNodeKey(target.kind, target.id));
    },
    [focusableList],
  );

  // Resolve the entry node on activation, follow node create/delete while
  // focused, and exit gracefully if the canvas becomes empty — the only
  // ways `focusMode.currentKey` should change outside of an explicit swipe.
  useEffect(() => {
    if (!focusMode.active) {
      previousFocusableListRef.current = focusableList;
      return;
    }

    if (focusableList.length === 0) {
      useCanvasStore.getState().exitFocusMode();
      previousFocusableListRef.current = focusableList;
      return;
    }

    const currentStillExists =
      focusMode.currentKey !== null &&
      focusableList.some(
        (n) => focusableNodeKey(n.kind, n.id) === focusMode.currentKey,
      );

    if (focusMode.currentKey === null) {
      const visibleRect = getVisibleCanvasWorldRect(
        useCanvasStore.getState().viewport,
        rightPanelCollapsed,
        rightPanelWidth,
      );
      const centerPoint = {
        x: visibleRect.x + visibleRect.w / 2,
        y: visibleRect.y + visibleRect.h / 2,
      };
      const closest = closestFocusableNode(focusableList, centerPoint);
      if (closest) {
        flyToBounds(closest.x, closest.y, closest.w, closest.h);
        useCanvasStore
          .getState()
          .setFocusModeCurrentKey(focusableNodeKey(closest.kind, closest.id));
      }
    } else if (!currentStillExists) {
      const previousList = previousFocusableListRef.current;
      const previousIndex = previousList.findIndex(
        (n) => focusableNodeKey(n.kind, n.id) === focusMode.currentKey,
      );
      const fallbackIndex = Math.min(
        Math.max(previousIndex, 0),
        focusableList.length - 1,
      );
      const fallback = focusableList[fallbackIndex];
      if (fallback) {
        flyToBounds(fallback.x, fallback.y, fallback.w, fallback.h);
        useCanvasStore
          .getState()
          .setFocusModeCurrentKey(
            focusableNodeKey(fallback.kind, fallback.id),
          );
      }
    } else if (
      previousFocusableListRef.current.length > 0 &&
      focusableList.length > previousFocusableListRef.current.length
    ) {
      const previousKeys = new Set(
        previousFocusableListRef.current.map((n) =>
          focusableNodeKey(n.kind, n.id),
        ),
      );
      const created = focusableList.find(
        (n) => !previousKeys.has(focusableNodeKey(n.kind, n.id)),
      );
      if (created) {
        flyToBounds(created.x, created.y, created.w, created.h);
        useCanvasStore
          .getState()
          .setFocusModeCurrentKey(focusableNodeKey(created.kind, created.id));
      }
    }

    previousFocusableListRef.current = focusableList;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusableList, focusMode.active, focusMode.currentKey]);

  useEffect(() => {
    if (!focusMode.active) return;
    const handler = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        goToOffset(-1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        goToOffset(1);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [focusMode.active, goToOffset]);

  const handleInit = useCallback(
    (reactFlow: ReactFlowInstance<CanvasFlowNode>) => {
      useCanvasStore.getState().registerViewportAdapter({
        setViewport: (nextViewport, options) => {
          void reactFlow.setViewport(
            {
              x: nextViewport.x,
              y: nextViewport.y,
              zoom: nextViewport.scale,
            },
            options,
          );
        },
        getViewport: () => {
          const current = reactFlow.getViewport();
          return fromFlowViewport(current);
        },
      });
      useCanvasStore
        .getState()
        .syncViewportFromRenderer(fromFlowViewport(reactFlow.getViewport()));
    },
    [],
  );

  const handleMove = useCallback<OnMove>(
    (_event, nextViewport) => {
      const vp = fromFlowViewport(nextViewport);
      const snapped = {
        x: Math.round(vp.x),
        y: Math.round(vp.y),
        scale: vp.scale,
      };

      // Snap viewport translation to integer pixels during pan. When the
      // transform has fractional coordinates, 1px borders / background dots /
      // text edges render across sub-pixel boundaries and snap between pixel
      // grids frame-to-frame. This produces the "stutter" and eye-strain the
      // user describes as "low grid adhesion". Rounding forces the GPU
      // compositor to align to physical pixels, eliminating the jitter.
      if (snapped.x !== vp.x || snapped.y !== vp.y) {
        reactFlow.setViewport(
          { x: snapped.x, y: snapped.y, zoom: snapped.scale },
          { duration: 0 },
        );
      }

      useCanvasStore.getState().syncViewportFromRenderer(snapped);
    },
    [reactFlow],
  );

  const handleMoveEnd = useCallback<OnMove>((_event, nextViewport) => {
    const vp = fromFlowViewport(nextViewport);
    const snapped = {
      x: Math.round(vp.x),
      y: Math.round(vp.y),
      scale: vp.scale,
    };
    useCanvasStore.getState().commitViewportFromRenderer(snapped);
  }, []);

  const handlePaneClick = useCallback(() => {
    clearSceneFocusAndSelection();
  }, []);

  const handleNodeClick = useCallback<NodeMouseHandler<CanvasFlowNode>>(
    (_event, node) => {
      // Space-held panning is a transient override on top of whatever
      // tool is active — a click that lands while Space is down is the
      // tail of a pan gesture, so suppress the activate. Persistent
      // Hand mode is different: clicking a terminal there is the user's
      // way of getting *into* a terminal without leaving Hand. Without
      // this distinction the now-default Hand tool can't focus a
      // worktree by clicking, which made the canvas feel inert.
      if (spaceHeld) return;
      if (node.type !== "terminal") return;
      const { projectId, worktreeId } = node.data;
      useProjectStore.getState().setFocusedWorktree(projectId, worktreeId);
    },
    [spaceHeld],
  );

  const handleNodeDragStart = useCallback<OnNodeDrag<CanvasFlowNode>>((_event, node) => {
    dragStartRef.current.set(node.id, { ...node.position });
    endDragRef.current?.();
    endDragRef.current = beginCanvasDrag();
    snappedRef.current.delete(node.id);
    const item = itemForTile(node.id);
    const items = useSelectionStore.getState().selectedItems;
    if (!item || items.length === 0) return;
    if (!hasItem(items, item)) useSelectionStore.getState().setSelectedItems([item]);
    else if (items.length > 1) groupRef.current = { leader: node.id, at: { ...node.position }, move: startGroupMove(items, { live: false }) };
  }, []);

  const handleNodeDragStop = useCallback<OnNodeDrag<CanvasFlowNode>>(
    (_event, node) => {
      endDragRef.current?.();
      endDragRef.current = null;
      const group = groupRef.current;
      if (group && group.leader === node.id) {
        const start = dragStartRef.current.get(node.id) ?? group.at;
        const to = dropPosition(group.at, SNAP_GRID[0], snappedRef.current.get(node.id) ?? null);
        groupRef.current = null;
        dragStartRef.current.delete(node.id);
        snappedRef.current.delete(node.id);
        setGuides([]);
        const dx = to.x - start.x;
        const dy = to.y - start.y;
        // Where they're let go, at once: the drop saves them there.
        group.move.shift(dx, dy);
        group.move.drop(dx, dy);
        return;
      }
      // On the grid, except along an axis it snapped to a neighbour.
      const dropped = dropPosition(node.position, SNAP_GRID[0], snappedRef.current.get(node.id) ?? null);
      dragStartRef.current.delete(node.id);
      snappedRef.current.delete(node.id);
      setGuides([]);
      // Dropped into a board section, or out of one.
      tileDropped(node.id, {
        x: dropped.x,
        y: dropped.y,
        w: node.measured?.width ?? node.width ?? 0,
        h: node.measured?.height ?? node.height ?? 0,
      });
      if (node.type === "file" || node.type === "task") {
        placeTile(node.id, dropped);
        return;
      }

      // Write terminal position back to store
      const { projectId, worktreeId, terminalId } = node.data;
      const snappedX = dropped.x;
      const snappedY = dropped.y;
      useProjectStore
        .getState()
        .updateTerminalPosition(
          projectId,
          worktreeId,
          terminalId,
          snappedX,
          snappedY,
        );

      // Resolve collisions after drag
      const allProjects = useProjectStore.getState().projects;
      const allRects = allProjects.flatMap((p) =>
        p.worktrees.flatMap((w) =>
          w.terminals
            .filter((t) => !t.stashed)
            .map((t) => ({
              id: t.id,
              x: t.id === terminalId ? snappedX : t.x,
              y: t.id === terminalId ? snappedY : t.y,
              width: t.width,
              height: t.height,
            })),
        ),
      );
      const resolved = resolveCollisions(allRects, 8, terminalId);
      const updatePos = useProjectStore.getState().updateTerminalPosition;
      for (const rect of resolved) {
        if (rect.id === terminalId) continue;
        const original = allRects.find((r) => r.id === rect.id);
        if (original && (original.x !== rect.x || original.y !== rect.y)) {
          for (const p of allProjects) {
            for (const w of p.worktrees) {
              if (w.terminals.some((t) => t.id === rect.id)) {
                updatePos(p.id, w.id, rect.id, rect.x, rect.y);
              }
            }
          }
        }
      }
    },
    [],
  );

  const handleDrop = useCallback(
    async (event: React.DragEvent) => {
      event.preventDefault();
      event.stopPropagation();

      const files = Array.from(event.dataTransfer.files);
      if (files.length === 0) {
        return;
      }
      // Read now: after the first await the drop's items are gone.
      const media = mediaFiles(files, event.dataTransfer.items);
      const at = reactFlow.screenToFlowPosition({ x: event.clientX, y: event.clientY });

      const file = files[0];
      const dirPath = window.feynest.fs.getFilePath(file);
      if (!dirPath) {
        // A picture dragged out of a web page has no path, only its bytes.
        if (media.length > 0) await placeMediaFiles(media, at);
        return;
      }

      // A file from one of this workdesk's folders shows as a tile; a
      // folder is added to the workdesk.
      const info = await window.feynest.fileTiles.inspect(dirPath).catch(() => null);
      if (info?.ok) {
        const paths = files.map((f) => window.feynest.fs.getFilePath(f)).filter((p): p is string => !!p);
        await showFilesOnCanvas(paths, reactFlow.screenToFlowPosition({ x: event.clientX, y: event.clientY }));
        return;
      }

      // A file from elsewhere (a screenshot, a download) is saved in the
      // workdesk and shown as a tile where it's let go. A folder is added.
      if (media.length > 0) {
        await placeMediaFiles(media, at);
        return;
      }

      await addProjectFromDirectoryPath(dirPath, t);
    },
    [t, reactFlow],
  );

  const { state: dragOverState, handlers: dragOverHandlers } =
    useCanvasDragOver({ onDrop: handleDrop });

  // A file dragged from the Files panel onto the canvas shows there as a
  // tile, where it's let go. Over a terminal, the terminal takes it.
  const isPanelFileDrag = (event: React.DragEvent) =>
    Array.from(event.dataTransfer.types).includes("application/x-feynest-file") &&
    !(event.target as Element).closest?.("[data-handoff-terminal-id]");
  const handleContainerDragOver = (event: React.DragEvent) => {
    if (isPanelFileDrag(event)) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      return;
    }
    dragOverHandlers.onDragOver(event);
  };
  const handleContainerDrop = (event: React.DragEvent) => {
    if (isPanelFileDrag(event)) {
      event.preventDefault();
      const paths = event.dataTransfer.getData("application/x-feynest-file").split("\n").filter(Boolean);
      void showFilesOnCanvas(paths, reactFlow.screenToFlowPosition({ x: event.clientX, y: event.clientY }));
      return;
    }
    dragOverHandlers.onDrop(event);
  };

  const handleAddProject = useCallback(async () => {
    await promptAndAddProjectToScene(t);
  }, [t]);

  // Collect combined vertical scroll room from any scrollable DOM ancestors
  // between `start` and `boundary` (inclusive). Used for Chat-mode agent tiles
  // (`[data-chat-body]`), job output tiles (`[data-job-output]`), and other
  // scrollable `.nowheel` canvas tiles (tasks, file previews).
  const collectDomScrollRoom = useCallback(
    (start: Element, boundary: Element): TerminalScrollRoom | null => {
      const rooms: TerminalScrollRoom[] = [];
      let current: Element | null = start;
      while (current) {
        if (
          current instanceof HTMLElement &&
          current.scrollHeight > current.clientHeight + 1
        ) {
          const style = window.getComputedStyle(current);
          if (isScrollableOverflow(style.overflowY)) {
            const room = scrollRoomFromScrollElement(current);
            if (room.canScrollUp || room.canScrollDown) {
              rooms.push(room);
            }
          }
        }
        if (current === boundary) break;
        current = current.parentElement;
      }
      return mergeScrollRooms(rooms);
    },
    [],
  );

  // Terminal renderers mount into `.tc-xterm-host` or `.tc-wterm-host`, while
  // Chat-mode tiles render into `[data-chat-body]` and job output tiles into
  // `[data-job-output]`. Every scrollable host on the canvas has to be
  // recognised here — anything missed can never receive a wheel event, because
  // the capture-phase handler below swallows everything it does not explicitly
  // hand off.
  const resolveWheelConsumerForEvent = useCallback(
    (event: WheelEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) {
        return "canvas" as const;
      }

      const host = target.closest(".tc-xterm-host, .tc-wterm-host");
      const tile = host?.closest("[data-handoff-terminal-id]");
      if (host && tile) {
        const terminalId = tile.getAttribute("data-handoff-terminal-id");
        const bufferPosition = terminalId
          ? getTerminalScrollPosition(terminalId)
          : null;

        let room: TerminalScrollRoom | null = null;
        if (bufferPosition) {
          room = scrollRoomFromXtermBuffer(bufferPosition);
        } else if (host instanceof HTMLElement) {
          // wterm renders into a plain DOM scroll container rather than an xterm
          // buffer, so its remaining travel comes off the element itself.
          room = scrollRoomFromScrollElement(host);
        }

        return resolveTerminalWheelConsumer({
          deltaX: event.deltaX,
          deltaY: event.deltaY,
          overTerminal: true,
          terminalFocused: tile.getAttribute("data-focused") === "true",
          room,
        });
      }

      const chatOrJobHost = target.closest("[data-chat-body], [data-job-output]");
      const chatTile = chatOrJobHost?.closest("[data-handoff-terminal-id]");
      if (chatOrJobHost && chatTile) {
        const room = collectDomScrollRoom(target, chatOrJobHost);
        return resolveTerminalWheelConsumer({
          deltaX: event.deltaX,
          deltaY: event.deltaY,
          overTerminal: true,
          terminalFocused: chatTile.getAttribute("data-focused") === "true",
          room,
        });
      }

      const nowheelHost = target.closest(".nowheel");
      if (nowheelHost) {
        // CodeMirror manages its own virtual viewport inside `.cm-scroller`.
        if (target.closest(".cm-scroller")) {
          return resolveTerminalWheelConsumer({
            deltaX: event.deltaX,
            deltaY: event.deltaY,
            overTerminal: true,
            terminalFocused: false,
            room: { canScrollUp: true, canScrollDown: true },
          });
        }
        const room = collectDomScrollRoom(target, nowheelHost);
        if (room) {
          return resolveTerminalWheelConsumer({
            deltaX: event.deltaX,
            deltaY: event.deltaY,
            overTerminal: true,
            terminalFocused: false,
            room,
          });
        }
      }

      return "canvas" as const;
    },
    [collectDomScrollRoom],
  );

  const handleWheelCapture = useCallback(
    (event: WheelEvent) => {
      if (useCanvasStore.getState().focusMode.active) {
        // Focus view owns the wheel entirely: pinch/pan do nothing, only a
        // quick 2-finger horizontal flick pages to the next/previous node.
        // Only exempt genuinely vertical-dominant gestures (real scrollback
        // intent) to the terminal under the cursor — a horizontal swipe
        // must always reach the pager below, even while the cursor sits on
        // top of the focused node's content (which it will, immediately
        // after the very first page, since focus view zooms that node to
        // fill the screen). Gating only on vertical/horizontal dominance,
        // not on hovering, is what keeps back-to-back swipes working
        // without needing to nudge the cursor between them.
        const isVerticalDominant =
          Math.abs(event.deltaY) >= Math.abs(event.deltaX);
        if (
          isVerticalDominant &&
          resolveWheelConsumerForEvent(event) === "terminal"
        ) {
          return;
        }

        event.preventDefault();
        event.stopPropagation();

        const { triggered, direction } =
          focusSwipeDetectorRef.current.handleWheel(event);
        if (triggered && direction) {
          goToOffset(direction);
        }
        return;
      }

      const isPinch = event.ctrlKey || event.metaKey;

      // Pinch (Cmd/Ctrl + wheel, or trackpad pinch which Chromium
      // synthesises as ctrlKey=true): always zoom canvas, regardless of
      // cursor position. Terminal has no zoom concept.
      if (isPinch) {
        event.preventDefault();
        event.stopPropagation();

        const delta = normalizeWheelDelta(event);
        if (Math.abs(delta) < 0.001) {
          return;
        }

        const current = useCanvasStore.getState().viewport;
        const scaleFactor = Math.exp(-delta * WHEEL_ZOOM_SENSITIVITY);
        const nextViewport = zoomAtClientPoint({
          clientX: event.clientX,
          clientY: event.clientY,
          nextScale: clampScale(current.scale * scaleFactor),
          viewport: current,
        });

        useCanvasStore.getState().setViewport(nextViewport);
        return;
      }

      // Non-pinch wheel: this handler owns ALL canvas pan, since React Flow's
      // panOnScroll is disabled. The exception is a terminal under the cursor
      // that can consume the gesture as scrollback — the focused tile always
      // can, an unfocused one only while it still has buffer left to travel in
      // that direction, after which the gesture chains on to the camera.
      // See terminalWheelRouting.ts for the full rule.
      if (resolveWheelConsumerForEvent(event) === "terminal") {
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      // Read viewport fresh from the store, not from the closure.
      // Wheel events fire 60+/s; closure-captured viewport stays stale
      // until React re-renders, so multiple in-flight events would all
      // base off the same old position and overwrite each other.
      const current = useCanvasStore.getState().viewport;
      // 0.5 matches React Flow's panOnScrollSpeed default. Keeps the
      // pan speed consistent with what users were used to before this
      // change, and is what handleMove's snap was tuned for.
      const PAN_SPEED = 0.5;
      useCanvasStore.getState().setViewport({
        ...current,
        x: Math.round(current.x - event.deltaX * PAN_SPEED),
        y: Math.round(current.y - event.deltaY * PAN_SPEED),
      });
    },
    [
      goToOffset,
      resolveWheelConsumerForEvent,
    ],
  );

  // Attached as a real native listener (not JSX onWheelCapture) because
  // React registers onWheel/onWheelCapture as passive by default, which
  // silently no-ops preventDefault() — fine for plain pan/zoom (nothing
  // else competes for the gesture) but fatal for focus view's swipe-to-
  // page, which must actually suppress the browser/OS's native 2-finger
  // "swipe = back/forward navigation" gesture it's repurposing. Mirrors
  // trackpadSwipeFocus.ts's own listener for the same reason.
  useEffect(() => {
    const container = canvasContainerRef.current;
    if (!container) return;
    container.addEventListener("wheel", handleWheelCapture, {
      passive: false,
      capture: true,
    });
    return () => {
      container.removeEventListener("wheel", handleWheelCapture, {
        capture: true,
      });
    };
  }, [handleWheelCapture]);

  // A double-click on empty canvas, in Select: text, written where you clicked.
  const handleContainerDoubleClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (isPanMode || useBoardStore.getState().tool) return;
      const target = event.target as Element;
      if (!target.closest(".react-flow__pane") || target.closest(".react-flow__node, [data-board-el], [data-scene-box-select-block]")) return;
      const at = reactFlow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
      if (boardElementAt(at)) return;
      createText(at);
    },
    [isPanMode, reactFlow],
  );

  const handleContainerMouseDown = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (isPanMode && event.button === 0) {
        setIsPanning(true);
      }
      handleBoxSelectMouseDown(event);
    },
    [handleBoxSelectMouseDown, isPanMode],
  );

  useEffect(() => {
    if (!isPanning) return;
    const stop = () => setIsPanning(false);
    window.addEventListener("mouseup", stop);
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("mouseup", stop);
      window.removeEventListener("blur", stop);
    };
  }, [isPanning]);

  // isPanning takes precedence over isPanMode for the cursor: if the
  // user holds Space, presses the mouse, then releases Space before
  // mouseup, the gesture is still in flight and the cursor must keep
  // saying "grabbing". Without this, the cursor snaps back to default
  // mid-drag.
  const cursorClass = isDrawing
    ? "cursor-crosshair"
    : isPanning
      ? "cursor-grabbing"
      : isPanMode
        ? "cursor-grab"
        : "";

  // Cursors set on the outer div lose to the `cursor: text !important`
  // rule that .tc-xterm-host / .xterm enforces inside terminal tiles.
  // Toggle body classes that the matching CSS overrides target so the
  // pan cursor wins everywhere on the canvas, not just over empty
  // pane.
  useEffect(() => {
    const body = document.body;
    body.classList.toggle("tc-canvas-pan-mode", isPanMode || isPanning);
    body.classList.toggle("tc-canvas-pan-grabbing", isPanning);
    return () => {
      body.classList.remove("tc-canvas-pan-mode");
      body.classList.remove("tc-canvas-pan-grabbing");
    };
  }, [isPanMode, isPanning]);

  const gridMode = useWorkdeskViewStore((s) => s.mode === "grid");

  return (
    <div
      ref={canvasContainerRef}
      data-canvas-surface=""
      // Full-bleed. The chrome floats over the canvas rather than squeezing
      // it, so there is no edge for an unpainted corner to appear at.
      // Under the grid view only the dotted background shows: the tiles,
      // wires and handles would ghost through the grid's glass. The browser
      // layer stays, for a browser laid over its grid tab.
      // The wallpaper stays under the grid view too, as the image did.
      className={`fixed inset-0 overflow-hidden canvas-bg ${cursorClass} ${gridMode ? "[&>*:not(#canvas-card-layer):not(#canvas-wallpaper)]:invisible" : ""}`}
      data-activity-heatmap={activityHeatmapEnabled ? "true" : undefined}
      onMouseDownCapture={handleContainerMouseDown}
      onDoubleClick={handleContainerDoubleClick}
      onDragEnter={dragOverHandlers.onDragEnter}
      onDragOver={handleContainerDragOver}
      onDragLeave={dragOverHandlers.onDragLeave}
      onDrop={handleContainerDrop}
    >
      {canvasBackgroundImage && <WallpaperLayers id="canvas-wallpaper" image={canvasBackgroundImage} look={wallpaperLook} />}
      <TerminalRuntimeLayer projects={projects} />
      <ReactFlow
        className={gridMode ? "tc-xyflow tc-rf-in-grid" : "tc-xyflow"}
        style={{ willChange: isAnimating ? "transform" : undefined }}
        defaultViewport={toFlowViewport(useCanvasStore.getState().viewport)}
        nodes={nodes}
        edges={EMPTY_EDGES}
        nodeTypes={xyflowNodeTypes}
        onInit={handleInit}
        onNodesChange={handleNodesChange}
        onMove={handleMove}
        onMoveEnd={handleMoveEnd}
        onPaneClick={handlePaneClick}
        onPaneContextMenu={handlePaneContextMenu}
        onNodeClick={handleNodeClick}
        onNodeDragStart={handleNodeDragStart}
        onNodeDragStop={handleNodeDragStop}
        nodesConnectable={false}
        nodesDraggable={!isPanMode && !focusMode.active}
        nodesFocusable={false}
        edgesFocusable={false}
        elementsSelectable={false}
        // Shift and ⌘ are ours (useBoxSelect), not React Flow's own selecting.
        selectionKeyCode={null}
        multiSelectionKeyCode={null}
        selectNodesOnDrag={false}
        // In Hand mode (or Space-held), left+middle both pan. In Move
        // mode, only middle-button pans — the left button is reserved
        // for marquee on empty canvas (handled by useBoxSelect) and
        // node drag (handled by React Flow's nodesDraggable).
        panOnDrag={isPanMode ? [0, 1] : [1]}
        // In Select, a double-click on empty canvas writes text (as in
        // tldraw); in Hand it still zooms in.
        zoomOnDoubleClick={isPanMode}
        snapToGrid
        snapGrid={SNAP_GRID}
        zoomOnScroll={false}
        zoomOnPinch={false}
        minZoom={0.1}
        maxZoom={2}
        // Runtime park/live policy already downshifts offscreen terminals to
        // preview mode. Letting React Flow also cull offscreen nodes causes
        // TerminalTile remount churn during viewport animation and focus
        // cycling, which in turn destabilizes xterm/WebGL lifecycle.
        preventScrolling
        proOptions={{ hideAttribution: true }}
      >
        {(!canvasBackgroundImage || wallpaperLook.showGrid) && <Background gap={20} size={2} color="var(--border)" />}
        <AlignmentGuides guides={guides} />
        {!gridMode && (
          <LayerErrorBoundary name="Resting wires">
            <RestingWiresLayer />
          </LayerErrorBoundary>
        )}
        <LayerErrorBoundary name="Board">
          <BoardLayer />
        </LayerErrorBoundary>
      </ReactFlow>

      {contextMenu && (
        <ContextMenu
          x={contextMenu.clientX}
          y={contextMenu.clientY}
          items={[
            {
              label: t.canvas_empty_action,
              onClick: () => {
                void handleAddProject();
              },
            },
            { type: "separator" },
            ...CONTEXT_MENU_TERMINAL_TYPES.map(({ label, type }) => ({
              label,
              onClick: () => handleContextMenuPick(type),
            })),
            {
              label: t.cloud_start_here,
              onClick: () => setCloudPoint(contextMenu),
            },
            {
              label: "New Browser",
              onClick: handleAddBrowserFromMenu,
            },
            {
              label: "New Task",
              onClick: handleAddTaskFromMenu,
            },
            {
              label: "New Note",
              onClick: handleAddNoteFromMenu,
            },
          ]}
          onClose={() => setContextMenu(null)}
        />
      )}
      {cloudPoint && <CanvasCloudMenu point={cloudPoint} onClose={() => setCloudPoint(null)} />}

      {/* One boundary per overlay, not one around the group: sharing a
          boundary would mean a crash in any of them takes out all of them,
          which is the same failure mode at a smaller scale. The terminals
          themselves are NOT wrapped here — they live in TerminalRuntimeLayer
          above, and a boundary around that would unmount live PTY views. */}
      <LayerErrorBoundary name="Selection">
        {!gridMode && <SelectionRings />}
        <BoxSelectOverlay />
      </LayerErrorBoundary>
      <LayerErrorBoundary name="Browser cards">
        <CanvasCardLayer />
      </LayerErrorBoundary>
      {!gridMode && (
        <LayerErrorBoundary name="Connections">
          <ConnectionLayer />
        </LayerErrorBoundary>
      )}
      {!gridMode && !focusMode.active && (
        <LayerErrorBoundary name="Board tools">
          <BoardDrawOverlay />
          <BoardChrome />
        </LayerErrorBoundary>
      )}
      {/* Focus view hides the board's tools; its own button stays, the way out. */}
      {!gridMode && focusMode.active && (
        <LayerErrorBoundary name="Focus">
          <ZoomPill focusing />
        </LayerErrorBoundary>
      )}
      {petEnabled && (
        <LayerErrorBoundary name="Pet">
          <PetOverlay />
        </LayerErrorBoundary>
      )}

      {/* Laid on the page, above the grid view's panel: canvas only. */}
      {!gridMode && (
        <LayerErrorBoundary name="Worktree labels">
          <WorktreeLabelLayer />
        </LayerErrorBoundary>
      )}

      {!gridMode && (
        <LayerErrorBoundary name="Waypoints">
          <SpatialWaypointsLayer />
        </LayerErrorBoundary>
      )}

      {!gridMode && (
        <LayerErrorBoundary name="Agent tree">
          <FamilyTreeOverlay />
        </LayerErrorBoundary>
      )}

      <CanvasDragoverCue
        active={dragOverState.isDragOver}
        showChip={
          dragOverState.isDragOver &&
          dragOverState.isFolderDrop &&
          projects.length > 0
        }
      />

      {projects.length === 0 && (
        <CanvasEmptyState isDragOver={dragOverState.isDragOver} />
      )}
    </div>
  );
}

export function XyFlowCanvas() {
  // The caret is laid on the page, above the grid view's panel: canvas only.
  const gridMode = useWorkdeskViewStore((s) => s.mode === "grid");
  return (
    <ReactFlowProvider>
      <XyFlowCanvasInner />
      {!gridMode && <FocusCaretOverlay />}
    </ReactFlowProvider>
  );
}
