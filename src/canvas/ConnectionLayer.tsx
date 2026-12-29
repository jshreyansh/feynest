import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNodes, ViewportPortal } from "@xyflow/react";
import { useCanvasStore } from "../stores/canvasStore";
import {
  useBrowserCardStore,
  type BrowserCardData,
} from "../stores/browserCardStore";
import type {
  CanvasFlowNode,
  TaskFlowNode,
  TerminalFlowNode,
} from "./nodeProjection";
import {
  endpointKey,
  getHoverFamily,
  useConnectionStore,
  type ConnectionEndpoint,
  type ConnectionEndpointKind,
} from "../stores/connectionStore";
import {
  createConnectionInScene,
  removeConnectionFromScene,
} from "../actions/sceneConnectionActions";
import {
  useBridgeActivityStore,
  connectionEventPairKey,
} from "../stores/bridgeActivityStore";
import { useProjectStore } from "../stores/projectStore";
import { useNotes } from "../board/notes";
import { useTaskStore } from "../tasks/taskStore";
import type { BoardRect } from "../types/board";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { ContextMenu } from "../components/ContextMenu";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { useT } from "../i18n/useT";
import { describeEndpoint, type EndpointLabelContext } from "./connectionLabels";
import {
  connectionFamily,
  connectionTypeSpec,
  isTwoWay,
  resolveConnectionType,
} from "../../shared/connection-types";
import {
  anchorToward,
  distributeSideAnchors,
  facingAnchors,
  orthogonalArrowHead,
  orthogonalMidpoint,
  orthogonalPath,
  orthogonalWire,
  trimOrthogonal,
} from "./wireGeometry";
import { connectionStrokeStyle, wireLabel, wireRoleLabel } from "./connectionTypeStyle";
import { connectionLabelLayout } from "./connectionLabelScale";
import { WirePanel } from "./WirePanel";
import { handoffKey, useWireMailboxStore } from "../stores/wireMailboxStore";
import { abilitiesFor } from "./wireEnds";
import { beginCanvasDrag } from "./canvasDrag";
import { findFallbackDropEndpoint, orientManualEndpoints } from "./wireDropTarget";
import { visibleWorldRect } from "./browserMountOrder";
import {
  getCurrentStillness,
  subscribeStillness,
  type StillnessAttributes,
} from "../hooks/useWindowStillness";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { prefersReducedMotion } from "../utils/motion";

/**
 * Draws every connection between canvas items — terminals, browser tiles and
 * notes — plus the small connector dots you drag new ones from.
 *
 * This is the single connection renderer. It used to be one of two: a
 * separate `ClusterLinkLayer` drew agent spawn lineage from
 * `terminal.parentTerminalId` while this layer drew user-created wires from
 * `connectionStore`, so the canvas showed two kinds of line that looked
 * related but shared no data, no persistence and no behaviour — and only the
 * wires actually granted anything (browser control, emit_event fan-out).
 * Spawning now creates a real connection tagged `origin: "spawn"`, so lineage
 * is just the subset of wires that were created by spawning, and this
 * component renders all of them.
 *
 * Two levels of detail, by zoom, replacing what the split used to give:
 *  - zoomed out — soft dashed centre-to-centre curves, hovering a node lights
 *    up everything it works with. The map-mode read of "what belongs to
 *    what", with no connector dots competing for attention.
 *  - zoomed in — curved wires with an arrow where messages arrive, connector
 *    dots on the node under the pointer, and each message as a dot travelling
 *    the wire with its first words. The working view, where you actually
 *    manipulate connections.
 *
 * The map-view highlight colours by ORIGIN, not by importance: lineage in the
 * accent, hand-drawn wires in teal, both at the same weight and opacity. An
 * earlier cut lit only lineage and left hand-drawn wires on the faint resting
 * hairline, which made a wire you drew yourself read as absent next to its
 * siblings — the two-tier split this component exists to remove, rebuilt in
 * styling. Visibility says "there's a link here"; colour says "what kind".
 *
 * Connections span two different rendering systems — terminals and notes live
 * inside React Flow's own transformed/pooled node tree, browser tiles live in
 * the parallel `CanvasCardLayer` (kept separate deliberately, see that file)
 * — so this can't use React Flow's native edges, which only know about its
 * own node registry. Instead it's a standalone SVG overlay using the exact
 * same `translate(viewport.x, viewport.y) scale(viewport.scale)` transform
 * `CanvasCardLayer` already uses, reading positions straight from the stores
 * that actually own them.
 */

interface EndpointRect {
  kind: ConnectionEndpointKind;
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Point {
  x: number;
  y: number;
}

// A small dot for the eye and a generous invisible circle for the pointer
// (how tldraw/excalidraw/n8n do connection handles). The dots show only on
// the node under the pointer: four big rings on every node read as clutter.
const HANDLE_VISIBLE_RADIUS = 4;
const HANDLE_HOVER_RADIUS = 6;
const HANDLE_HIT_RADIUS = 20;
/** Arrowhead length on screen, in pixels. */
const ARROW_PX = 9;
/** The travelling dot's radius on screen, in pixels. */
const FLIGHT_DOT_PX = 4;

const FALLBACK_TERMINAL_WIDTH = 300;
const FALLBACK_TERMINAL_HEIGHT = 200;

// Below this zoom the layer crossfades from working view (curved wires +
// connector dots) to map view (soft family curves), ramping across
// [THRESHOLD - BAND, THRESHOLD] so the change arrives gradually rather than
// popping. Inherited from the old ClusterLinkLayer, which is where the
// zoomed-out reading of the canvas originally lived.
const OVERVIEW_ZOOM_THRESHOLD = 0.6;
const OVERVIEW_FADE_BAND = 0.1;
const FAMILY_OUTLINE_PADDING = 4;
const FAMILY_OUTLINE_RADIUS = 6;

// Warm Monochrome DNA (Design System v1.0): lineage uses primary monochrome
// accent; hand-drawn wires use secondary stone ink — zero decorative teal/cyan.
const LINEAGE_COLOR = "var(--accent)";
const ATTACHED_COLOR = "var(--text-secondary)";

/**
 * Terminal positions come from React Flow's own live node state (`useNodes`,
 * reactive on every render frame) rather than `projectStore`, which only
 * gets the final position on drag-*stop* — reading the store here would
 * leave connector handles and wires frozen at the pre-drag position for the
 * whole duration of a drag.
 */
function collectEndpointRects(
  terminalNodes: TerminalFlowNode[],
  taskNodes: TaskFlowNode[],
  browserCards: Record<string, BrowserCardData>,
  notes: ReadonlyArray<BoardRect & { id: string }>,
): EndpointRect[] {
  const rects: EndpointRect[] = [];
  for (const node of terminalNodes) {
    rects.push({
      kind: "terminal",
      id: node.data.terminalId,
      x: node.position.x,
      y: node.position.y,
      w: (node.style?.width as number | undefined) ?? FALLBACK_TERMINAL_WIDTH,
      h: (node.style?.height as number | undefined) ?? FALLBACK_TERMINAL_HEIGHT,
    });
  }
  // Tasks come from the same React Flow node tree as terminals, so they're
  // already live during a drag; notes are the board's stickies.
  for (const note of notes) rects.push({ kind: "note", id: note.id, x: note.x, y: note.y, w: note.w, h: note.h });
  for (const node of taskNodes) {
    rects.push({
      kind: "note",
      id: node.data.taskId,
      x: node.position.x,
      y: node.position.y,
      w: (node.style?.width as number | undefined) ?? FALLBACK_TERMINAL_WIDTH,
      h: (node.style?.height as number | undefined) ?? FALLBACK_TERMINAL_HEIGHT,
    });
  }
  for (const card of Object.values(browserCards)) {
    rects.push({ kind: "browser", id: card.id, x: card.x, y: card.y, w: card.w, h: card.h });
  }
  return rects;
}

/** Soft bowed curve between two rect centres, for the zoomed-out map view. */
function curvedPath(a: EndpointRect, b: EndpointRect): string {
  const x1 = a.x + a.w / 2;
  const y1 = a.y + a.h / 2;
  const x2 = b.x + b.w / 2;
  const y2 = b.y + b.h / 2;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  // Pull the control point off the chord so the line reads as a soft
  // connection rather than a ruler, capped so long edges across the canvas
  // don't bow into a giant arc.
  const offset = Math.min(80, len * 0.18);
  const midX = (x1 + x2) / 2;
  const midY = (y1 + y2) / 2;
  const cx = midX + (-dy / len) * offset;
  const cy = midY + (dx / len) * offset;
  return `M${x1},${y1} Q${cx},${cy} ${x2},${y2}`;
}

function handlePoints(rect: EndpointRect): Point[] {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  return [
    { x: cx, y: rect.y }, // top
    { x: rect.x + rect.w, y: cy }, // right
    { x: cx, y: rect.y + rect.h }, // bottom
    { x: rect.x, y: cy }, // left
  ];
}

export interface WireMotionGateInput {
  /** True only while a live call, handoff, or message flight is actively in progress. */
  hasActiveTransfer: boolean;
  /** True when the window is hidden, blurred, or idle (`data-window-still="true"`). */
  windowStill: boolean;
  /** True when Grid mode covers the canvas. */
  gridActive: boolean;
  /** Map-mode crossfade opacity (`>= 1` hides detailed wire motion). */
  overviewOpacity: number;
  /** True while pan/zoom/drag is in progress (`data-canvas-moving="true"`). */
  canvasMoving?: boolean;
  /** True under `prefers-reduced-motion: reduce`. */
  reducedMotion?: boolean;
  /** False when both endpoints and their connecting span are off-screen. */
  endpointsInViewport?: boolean;
}

/**
 * Stillness-by-default gate for SVG SMIL `<animateMotion>` on canvas wires.
 * Idle wires NEVER mount `<animateMotion>`; active wires animate ONLY while the
 * window is awake, the canvas is visible and settled, and the wire intersects
 * the current viewport.
 */
export function shouldAnimateWireMotion(input: WireMotionGateInput): boolean {
  if (!input.hasActiveTransfer) return false;
  if (input.windowStill) return false;
  if (input.gridActive) return false;
  if (input.overviewOpacity >= 1) return false;
  if (input.canvasMoving) return false;
  if (input.reducedMotion) return false;
  if (input.endpointsInViewport === false) return false;
  return true;
}

/** True when the bounding box spanning two endpoints intersects the visible world rect. */
export function wireIntersectsViewport(
  from: Pick<EndpointRect, "x" | "y" | "w" | "h">,
  to: Pick<EndpointRect, "x" | "y" | "w" | "h">,
  viewRect: { x: number; y: number; w: number; h: number },
): boolean {
  const minX = Math.min(from.x, to.x);
  const minY = Math.min(from.y, to.y);
  const maxX = Math.max(from.x + from.w, to.x + to.w);
  const maxY = Math.max(from.y + from.h, to.y + to.h);
  return (
    minX < viewRect.x + viewRect.w &&
    maxX > viewRect.x &&
    minY < viewRect.y + viewRect.h &&
    maxY > viewRect.y
  );
}

/** Orthogonal route with its arrow ends pulled back, so the stroke stops at the arrowhead. */
function strokeOrthogonal(
  route: ReturnType<typeof orthogonalWire>,
  arrowAtStart: boolean,
  arrowAtEnd: boolean,
  arrow: number,
) {
  return trimOrthogonal(route, arrowAtStart ? arrow * 0.7 : 0, arrowAtEnd ? arrow * 0.7 : 0);
}

/**
 * Resting orthogonal wires rendered INSIDE React Flow's `<ViewportPortal>` at
 * `z-index: -1` so every resting connector passes cleanly BEHIND terminals,
 * files, tasks, artifacts, and browser tiles (Design System v1.0).
 * Exposed segments remain hoverable/clickable and delegate interaction to the
 * upper `ConnectionLayer`.
 */
export function RestingWiresLayer() {
  const allNodes = useNodes<CanvasFlowNode>();
  const terminalNodes = useMemo(
    () => allNodes.filter((node): node is TerminalFlowNode => node.type === "terminal"),
    [allNodes],
  );
  const taskNodes = useMemo(
    () => allNodes.filter((node): node is TaskFlowNode => node.type === "task"),
    [allNodes],
  );
  const notes = useNotes();
  const scale = useCanvasStore((s) => s.viewport.scale);
  const browserCardMap = useBrowserCardStore((s) => s.cards);
  const connections = useConnectionStore((s) => s.connections);

  const rects = useMemo(
    () => collectEndpointRects(terminalNodes, taskNodes, browserCardMap, notes),
    [terminalNodes, taskNodes, browserCardMap, notes],
  );
  const rectByKey = useMemo(() => {
    const map = new Map<string, EndpointRect>();
    for (const rect of rects) map.set(`${rect.kind}:${rect.id}`, rect);
    return map;
  }, [rects]);

  const distributedAnchors = useMemo(() => {
    const edges = Object.values(connections).map((c) => ({
      id: c.id,
      fromKey: endpointKey(c.from),
      toKey: endpointKey(c.to),
    }));
    return distributeSideAnchors(edges, rectByKey);
  }, [connections, rectByKey]);

  const overviewOpacity =
    scale >= OVERVIEW_ZOOM_THRESHOLD
      ? 0
      : scale <= OVERVIEW_ZOOM_THRESHOLD - OVERVIEW_FADE_BAND
        ? 1
        : (OVERVIEW_ZOOM_THRESHOLD - scale) / OVERVIEW_FADE_BAND;

  if (overviewOpacity >= 1 || Object.keys(connections).length === 0) return null;

  const arrow = ARROW_PX / scale;
  const cornerRadius = 14 / Math.max(0.5, Math.min(1.5, scale));

  return (
    <ViewportPortal>
      <svg
        width="1"
        height="1"
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          overflow: "visible",
          pointerEvents: "none",
          zIndex: -1,
        }}
        aria-hidden="true"
      >
        {Object.values(connections).map((connection) => {
          const pair = distributedAnchors.get(connection.id);
          if (!pair) return null;
          const [a1, a2] = pair;
          const route = orthogonalWire(a1, a2, cornerRadius);
          const family = connectionFamily(connection);
          const workingStroke = connectionStrokeStyle(family, "working");
          const directed = family !== "structural";
          const arrowAtEnd = directed;
          const arrowAtStart = directed && isTwoWay(connection);
          const wireColor = connection.origin === "spawn" ? LINEAGE_COLOR : ATTACHED_COLOR;
          const wireOpacity = workingStroke.opacity * 0.85 * (1 - overviewOpacity);

          return (
            <g key={`resting:${connection.id}`}>
              <path
                d={orthogonalPath(route)}
                fill="none"
                stroke="transparent"
                strokeWidth={14}
                vectorEffect="non-scaling-stroke"
                style={{ pointerEvents: "stroke", cursor: "pointer" }}
                onMouseEnter={() =>
                  window.dispatchEvent(new CustomEvent("feynest:wire-hover", { detail: connection.id }))
                }
                onMouseLeave={() =>
                  window.dispatchEvent(new CustomEvent("feynest:wire-hover", { detail: null }))
                }
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  window.dispatchEvent(
                    new CustomEvent("feynest:wire-context", {
                      detail: { x: event.clientX, y: event.clientY, connectionId: connection.id },
                    }),
                  );
                }}
                onClick={(event) => {
                  event.stopPropagation();
                  window.dispatchEvent(
                    new CustomEvent("feynest:wire-click", {
                      detail: { x: event.clientX, y: event.clientY, connectionId: connection.id },
                    }),
                  );
                }}
              />
              <path
                d={orthogonalPath(strokeOrthogonal(route, arrowAtStart, arrowAtEnd, arrow))}
                fill="none"
                stroke={wireColor}
                strokeWidth={workingStroke.width}
                strokeDasharray={workingStroke.dash ?? undefined}
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
                style={{ opacity: wireOpacity, pointerEvents: "none" }}
              />
              {arrowAtEnd && (
                <path
                  d={orthogonalArrowHead(route, "end", arrow)}
                  fill={wireColor}
                  stroke="none"
                  style={{ opacity: wireOpacity, pointerEvents: "none" }}
                />
              )}
              {arrowAtStart && (
                <path
                  d={orthogonalArrowHead(route, "start", arrow)}
                  fill={wireColor}
                  stroke="none"
                  style={{ opacity: wireOpacity, pointerEvents: "none" }}
                />
              )}
            </g>
          );
        })}
      </svg>
    </ViewportPortal>
  );
}

/** The same point on the map view's quadratic curve (t = 0.5). */
function curveMidpoint(a: EndpointRect, b: EndpointRect): Point {
  const x1 = a.x + a.w / 2;
  const y1 = a.y + a.h / 2;
  const x2 = b.x + b.w / 2;
  const y2 = b.y + b.h / 2;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  // Mirrors curvedPath's control point exactly; a marker floating off the
  // curve it is meant to be marking would read as a separate object.
  const offset = Math.min(80, len * 0.18);
  const cx = (x1 + x2) / 2 + (-dy / len) * offset;
  const cy = (y1 + y2) / 2 + (dx / len) * offset;
  return { x: 0.25 * x1 + 0.5 * cx + 0.25 * x2, y: 0.25 * y1 + 0.5 * cy + 0.25 * y2 };
}

/** The wires, moved and scaled with the canvas. Only this renders on a pan: what's in it is handed in unchanged. */
function PannedWires({ children }: { children: ReactNode }) {
  const { x, y, scale } = useCanvasStore((s) => s.viewport);
  return <g transform={`translate(${x} ${y}) scale(${scale})`}>{children}</g>;
}

/** Labels placed in screen pixels from the canvas's origin, moved with a pan. */
function PannedLabels({ children }: { children: ReactNode }) {
  const x = useCanvasStore((s) => s.viewport.x);
  const y = useCanvasStore((s) => s.viewport.y);
  return (
    <div className="absolute inset-0" style={{ pointerEvents: "none", transform: `translate(${x}px, ${y}px)` }}>
      {children}
    </div>
  );
}

interface ActiveCallMotionItem {
  id: string;
  from: EndpointRect;
  to: EndpointRect;
  route: ReturnType<typeof orthogonalWire>;
  motionPath: string;
  pulseColor: string;
  isError: boolean;
}

interface ActiveFlightMotionItem {
  requestId: string;
  source: EndpointRect;
  target: EndpointRect;
  route: ReturnType<typeof orthogonalWire>;
  failed: boolean;
}

/**
 * Mounted ONLY while at least one active call or message flight is in progress.
 * Isolates live viewport, window-resize, Grid-mode, and stillness subscriptions
 * here so resting `ConnectionLayer` performs zero re-renders on pan/resize/idle
 * toggles when no wire is active, while keeping `viewWorldRect` always fresh.
 */
const ActiveWireMotionLayer = memo(function ActiveWireMotionLayer({
  calls,
  flights,
  overviewOpacity,
}: {
  calls: readonly ActiveCallMotionItem[];
  flights: readonly ActiveFlightMotionItem[];
  overviewOpacity: number;
}) {
  const viewport = useCanvasStore((s) => s.viewport);
  const gridMode = useWorkdeskViewStore((s) => s.mode === "grid");
  const [stillness, setStillness] = useState<StillnessAttributes>(() => getCurrentStillness());
  const [windowSize, setWindowSize] = useState(() => ({
    w: typeof window !== "undefined" ? window.innerWidth : 1440,
    h: typeof window !== "undefined" ? window.innerHeight : 900,
  }));

  useEffect(() => {
    setStillness(getCurrentStillness());
    return subscribeStillness(setStillness);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => {
      setWindowSize({ w: window.innerWidth, h: window.innerHeight });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const windowStill = stillness["data-window-still"] === "true";
  const canvasMoving = stillness["data-canvas-moving"] === "true";
  const reducedMotion = prefersReducedMotion();
  const viewWorldRect = visibleWorldRect(viewport, windowSize.w, windowSize.h);
  const scale = viewport.scale;

  return (
    <>
      {calls.map((item) => {
        const inViewport = wireIntersectsViewport(item.from, item.to, viewWorldRect);
        const animateMotion = shouldAnimateWireMotion({
          hasActiveTransfer: true,
          windowStill,
          gridActive: gridMode,
          overviewOpacity,
          canvasMoving,
          reducedMotion,
          endpointsInViewport: inViewport,
        });
        if (animateMotion) {
          return (
            <circle
              key={`call-motion:${item.id}`}
              r={FLIGHT_DOT_PX / scale}
              fill={item.pulseColor}
              stroke="var(--surface-pane)"
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            >
              <animateMotion
                dur={item.isError ? "0.6s" : "1.2s"}
                repeatCount="indefinite"
                path={item.motionPath}
              />
            </circle>
          );
        }
        if (gridMode || overviewOpacity >= 1 || !inViewport) return null;
        const restMid = orthogonalMidpoint(item.route);
        return (
          <circle
            key={`call-static:${item.id}`}
            cx={restMid.x}
            cy={restMid.y}
            r={FLIGHT_DOT_PX / scale}
            fill={item.pulseColor}
            stroke="var(--surface-pane)"
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
        );
      })}

      {overviewOpacity < 1 &&
        flights.map((flight) => {
          const inViewport = wireIntersectsViewport(flight.source, flight.target, viewWorldRect);
          if (
            !shouldAnimateWireMotion({
              hasActiveTransfer: true,
              windowStill,
              gridActive: gridMode,
              overviewOpacity,
              canvasMoving,
              reducedMotion,
              endpointsInViewport: inViewport,
            })
          ) {
            return null;
          }
          return (
            <circle
              key={`flight:${flight.requestId}`}
              r={FLIGHT_DOT_PX / scale}
              fill={flight.failed ? "var(--status-err)" : "var(--accent)"}
              stroke="var(--surface-pane)"
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
              style={{ opacity: 1 - overviewOpacity }}
            >
              <animateMotion
                ref={(el) => (el as SVGAnimationElement | null)?.beginElement()}
                begin="indefinite"
                dur="0.9s"
                fill="freeze"
                calcMode="spline"
                keyTimes="0;1"
                keySplines="0.4 0 0.2 1"
                path={orthogonalPath(flight.route)}
              />
            </circle>
          );
        })}
    </>
  );
});

export function ConnectionLayer() {
  // useNodes()'s generic is a type hint only — it does not filter at
  // runtime, and the node tree now also holds task nodes, so this
  // must explicitly narrow to terminals before anything here can assume
  // node.data.terminalId exists.
  const allNodes = useNodes<CanvasFlowNode>();
  const terminalNodes = useMemo(
    () => allNodes.filter((node): node is TerminalFlowNode => node.type === "terminal"),
    [allNodes],
  );
  const taskNodes = useMemo(
    () => allNodes.filter((node): node is TaskFlowNode => node.type === "task"),
    [allNodes],
  );
  const notes = useNotes();
  // Not the whole viewport: a pan moves this layer (PannedWires, PannedLabels)
  // without rendering every wire, dot and label again.
  const scale = useCanvasStore((s) => s.viewport.scale);
  const browserCardMap = useBrowserCardStore((s) => s.cards);
  const connections = useConnectionStore((s) => s.connections);
  const pending = useConnectionStore((s) => s.pending);
  const activeCalls = useBridgeActivityStore((s) => s.activeCalls);
  const activeConnectionEvents = useBridgeActivityStore(
    (s) => s.activeConnectionEvents,
  );
  const flights = useBridgeActivityStore((s) => s.flights);
  const recentByPair = useBridgeActivityStore((s) => s.recentByPair);
  const [hoveredHandle, setHoveredHandle] = useState<string | null>(null);
  // The node a wire being dragged would connect to if let go now.
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);
  // An endpoint key (`kind:id`), so a browser or note can be the hover source
  // just as well as a terminal — otherwise a hand-drawn wire only lights from
  // the terminal end, and hovering the browser you wired up does nothing.
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [hoveredWireId, setHoveredWireId] = useState<string | null>(null);
  // Right-clicking a wire used to delete it outright, with no menu and no
  // confirmation — one stray click on a 14px-wide hit area silently destroyed
  // a link the user may have spent a task setting up. Now it opens a menu,
  // and the menu asks.
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    connectionId: string;
  } | null>(null);
  const [pendingRemovalId, setPendingRemovalId] = useState<string | null>(null);
  const [waitingMenu, setWaitingMenu] = useState<{ x: number; y: number; terminalId: string } | null>(null);
  const waitingMail = useWireMailboxStore((s) => s.waiting);
  const heldMail = useWireMailboxStore((s) => s.held);
  const axiomStatus = useWireMailboxStore((s) => s.axiom);
  const handoffStatus = useWireMailboxStore((s) => s.handoffs);
  // Opened by clicking a wire's type label — a separate piece of state from
  // `menu` (the right-click one) so the two can never fight over one anchor.
  const [typeMenu, setTypeMenu] = useState<{
    x: number;
    y: number;
    connectionId: string;
  } | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);

  // Two events rather than one: `terminal-hover` predates connections (the old
  // ClusterLinkLayer used it, and WorktreeLabelLayer/FamilyTreeOverlay still
  // do, reading its detail as a bare terminal id), so it can't be widened to
  // carry other kinds without breaking them. `node-hover` carries a full
  // endpoint and is what BrowserCard, notes and TaskNode emit.
  useEffect(() => {
    const handleTerminal = (event: Event) => {
      const id = (event as CustomEvent<string | null>).detail;
      setHoveredKey(id ? `terminal:${id}` : null);
    };
    const handleNode = (event: Event) => {
      const endpoint = (event as CustomEvent<ConnectionEndpoint | null>).detail;
      setHoveredKey(endpoint ? endpointKey(endpoint) : null);
    };
    const handleWireHover = (event: Event) => {
      setHoveredWireId((event as CustomEvent<string | null>).detail ?? null);
    };
    const handleWireClick = (event: Event) => {
      const detail = (event as CustomEvent<{ x: number; y: number; connectionId: string }>).detail;
      if (detail) setTypeMenu(detail);
    };
    const handleWireContext = (event: Event) => {
      const detail = (event as CustomEvent<{ x: number; y: number; connectionId: string }>).detail;
      if (detail) setMenu(detail);
    };
    window.addEventListener("feynest:terminal-hover", handleTerminal);
    window.addEventListener("feynest:node-hover", handleNode);
    window.addEventListener("feynest:wire-hover", handleWireHover);
    window.addEventListener("feynest:wire-click", handleWireClick);
    window.addEventListener("feynest:wire-context", handleWireContext);
    return () => {
      window.removeEventListener("feynest:terminal-hover", handleTerminal);
      window.removeEventListener("feynest:node-hover", handleNode);
      window.removeEventListener("feynest:wire-hover", handleWireHover);
      window.removeEventListener("feynest:wire-click", handleWireClick);
      window.removeEventListener("feynest:wire-context", handleWireContext);
    };
  }, []);

  const rects = useMemo(
    () => collectEndpointRects(terminalNodes, taskNodes, browserCardMap, notes),
    [terminalNodes, taskNodes, browserCardMap, notes],
  );
  const rectsRef = useRef(rects);
  rectsRef.current = rects;
  const rectByKey = useMemo(() => {
    const map = new Map<string, EndpointRect>();
    for (const rect of rects) map.set(`${rect.kind}:${rect.id}`, rect);
    return map;
  }, [rects]);
  const distributedAnchors = useMemo(() => {
    const edges = Object.values(connections).map((c) => ({
      id: c.id,
      fromKey: endpointKey(c.from),
      toKey: endpointKey(c.to),
    }));
    return distributeSideAnchors(edges, rectByKey);
  }, [connections, rectByKey]);

  // Which rects (terminal AND browser sides) are currently part of an
  // in-flight browser-bridge call, so both the wire and both endpoints'
  // handles can be highlighted together — not just the browser tile the
  // event technically named. `browserId` is the only id the event carries
  // (see electron/api-server.ts's browserAction); the terminal side is
  // resolved here via whichever connection actually pairs that browser
  // with a terminal.
  const activeRectKeys = useMemo(() => {
    const map = new Map<string, { status: "active" | "error" }>();
    for (const connection of Object.values(connections)) {
      const browserEndpoint =
        connection.from.kind === "browser"
          ? connection.from
          : connection.to.kind === "browser"
            ? connection.to
            : null;
      const terminalEndpoint =
        connection.from.kind === "terminal"
          ? connection.from
          : connection.to.kind === "terminal"
            ? connection.to
            : null;
      if (browserEndpoint && terminalEndpoint) {
        const call = activeCalls[browserEndpoint.id];
        if (call) {
          map.set(`browser:${browserEndpoint.id}`, call);
          map.set(`terminal:${terminalEndpoint.id}`, call);
        }
      }

      const pairKey = connectionEventPairKey(connection.from, connection.to);
      const event = activeConnectionEvents[pairKey];
      if (event) {
        map.set(`${connection.from.kind}:${connection.from.id}`, event);
        map.set(`${connection.to.kind}:${connection.to.id}`, event);
      }
    }
    return map;
  }, [connections, activeCalls, activeConnectionEvents]);

  // 0 = fully zoomed-in working view, 1 = fully zoomed-out map view. The two
  // renderings crossfade against each other across the band so neither pops.
  const overviewOpacity =
    scale >= OVERVIEW_ZOOM_THRESHOLD
      ? 0
      : scale <= OVERVIEW_ZOOM_THRESHOLD - OVERVIEW_FADE_BAND
        ? 1
        : (OVERVIEW_ZOOM_THRESHOLD - scale) / OVERVIEW_FADE_BAND;
  const isOverview = overviewOpacity > 0;
  // Connector dots would be unusable (and visually noisy) at map zoom, and
  // a drag in progress must keep them regardless of zoom so the user can
  // still see where they're dropping.
  const showHandles = overviewOpacity < 1 || pending !== null;

  // Only read while a confirmation is open, but hooks can't be conditional —
  // these are cheap store reads.
  const t = useT();
  const projects = useProjectStore((s) => s.projects);
  const tasks = useTaskStore((s) => s.tasks);
  const canvases = useCanvasRegistryStore((s) => s.canvases);
  const activeCanvasId = useCanvasRegistryStore((s) => s.activeCanvasId);

  const labelContext = useMemo<EndpointLabelContext>(() => {
    const activeCanvas =
      canvases.find((canvas) => canvas.id === activeCanvasId) ?? canvases[0];
    return {
      projects,
      browserCards: browserCardMap,
      notes: [...notes, ...Object.values(tasks)],
      workspaceManagerTerminalId:
        activeCanvas?.workspaceManagerTerminalId ?? null,
      strings: {
        workspaceManager: t.connection_endpoint_workspace_manager,
        unknownTerminal: t.connection_endpoint_unknown_terminal,
        unknownBrowser: t.connection_endpoint_unknown_browser,
        unknownNote: t.connection_endpoint_unknown_note,
      },
    };
  }, [projects, browserCardMap, notes, tasks, canvases, activeCanvasId, t]);

  const pendingRemoval = pendingRemovalId
    ? (connections[pendingRemovalId] ?? null)
    : null;
  const removalBody = useMemo(() => {
    if (!pendingRemoval) return null;
    const a = describeEndpoint(pendingRemoval.from, labelContext);
    const b = describeEndpoint(pendingRemoval.to, labelContext);
    const sentence = t.connection_remove_dialog_body
      .replace("{a}", a)
      .replace("{b}", b);
    // What actually changes for the user, which differs by wire: a
    // terminal↔browser wire is the thing granting browser control, and a spawn
    // wire gets rebuilt from parentTerminalId on the next load, so promising
    // permanence there would be a lie.
    const involvesBrowser =
      pendingRemoval.from.kind === "browser" ||
      pendingRemoval.to.kind === "browser";
    const effect =
      pendingRemoval.origin === "spawn"
        ? t.connection_remove_effect_spawn
        : involvesBrowser
          ? t.connection_remove_effect_browser
          : null;
    return { sentence, effect };
  }, [pendingRemoval, labelContext, t]);

  // One layout for every label on the canvas — they all share a zoom.
  const labelLayout = useMemo(
    () => connectionLabelLayout(scale),
    [scale],
  );

  // Resolved rather than stored, so a wire deleted while its menu is open
  // closes the menu instead of leaving it pointed at nothing.
  const typeMenuTarget = useMemo(() => {
    if (!typeMenu) return null;
    const connection = connections[typeMenu.connectionId];
    if (!connection) return null;
    return { x: typeMenu.x, y: typeMenu.y, connection };
  }, [typeMenu, connections]);

  const { spawnKeys, attachedKeys } = useMemo(
    () => getHoverFamily(connections, hoveredKey),
    [connections, hoveredKey],
  );
  // `spawnKeys` always holds the hovered node itself, so "is anything actually
  // connected to what I'm hovering" needs more than a non-empty check.
  const hasFamily = spawnKeys.size > 1 || attachedKeys.size > 0;

  // Global drag tracking while a connection is being drawn — mousemove
  // updates the live cursor (in flow coords), mouseup hit-tests whatever
  // DOM element is under the cursor for a `data-connect-id` ancestor
  // (BrowserCard's root / TerminalNode's root both carry one) rather than
  // trying to have each handle claim the event itself, which would race
  // against a window-level listener in an order-sensitive way.
  useLayoutEffect(() => {
    if (!pending) return;
    const store = useConnectionStore.getState();
    // Disable pointer events on browser <webview>/<iframe> while dragging a wire
    // so dragging across or dropping onto a browser tile never loses mousemove/mouseup.
    const endDrag = beginCanvasDrag();

    const toFlow = (clientX: number, clientY: number): Point => {
      const container = containerRef.current;
      const originX = container?.getBoundingClientRect().left ?? 0;
      const originY = container?.getBoundingClientRect().top ?? 0;
      const { viewport } = useCanvasStore.getState();
      return {
        x: (clientX - originX - viewport.x) / viewport.scale,
        y: (clientY - originY - viewport.y) / viewport.scale,
      };
    };

    // event.target alone isn't enough: our own connector dots and wire
    // paths sit visually on top of every card (this layer renders after
    // CanvasCardLayer), so when the cursor is right over a dot — exactly
    // where you're aiming to drop a connection — event.target is that dot,
    // and `.closest("[data-connect-id]")` on it walks up through this
    // layer's own DOM tree, which never has that attribute, and misses
    // the real card underneath entirely. elementsFromPoint returns every
    // element stacked at that point, not just the topmost, so it finds
    // the actual card regardless of what's drawn above it.
    const endpointAt = (clientX: number, clientY: number): ConnectionEndpoint | null => {
      for (const el of document.elementsFromPoint(clientX, clientY)) {
        const match = (el as HTMLElement).closest?.("[data-connect-id]") as HTMLElement | null;
        if (!match) continue;
        const kind = match.dataset.connectKind as ConnectionEndpointKind | undefined;
        const id = match.dataset.connectId;
        if (!kind || !id) continue;
        // The node the wire starts from isn't somewhere it can end; keep
        // scanning underneath in case it slightly overlaps a valid target.
        if (kind === pending.from.kind && id === pending.from.id) continue;
        return { kind, id };
      }
      // Fallback: connector dots protrude HANDLE_HIT_RADIUS outside the card's
      // DOM border, so dropping directly onto a target node's outer dot should
      // still connect cleanly.
      return findFallbackDropEndpoint(
        toFlow(clientX, clientY),
        rectsRef.current,
        pending.from,
        HANDLE_HIT_RADIUS / useCanvasStore.getState().viewport.scale,
      );
    };

    const cancel = () => {
      setDropTargetKey(null);
      store.endPending(undefined);
    };

    const handleMove = (event: MouseEvent) => {
      store.updatePendingCursor(toFlow(event.clientX, event.clientY));
      const over = endpointAt(event.clientX, event.clientY);
      const key = over ? endpointKey(over) : null;
      setDropTargetKey((current) => (current === key ? current : key));
    };

    const handleUp = (event: MouseEvent) => {
      setDropTargetKey(null);
      const over = endpointAt(event.clientX, event.clientY);
      const resolved = store.endPending(over ?? undefined);
      if (resolved) {
        const oriented = orientManualEndpoints(resolved.from, resolved.to);
        createConnectionInScene(oriented.from, oriented.to);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      cancel();
    };

    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("blur", cancel);
    return () => {
      endDrag();
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("blur", cancel);
    };
  }, [pending !== null]);

  const activeCallMotionItems = useMemo<ActiveCallMotionItem[]>(() => {
    if (Object.keys(activeCalls).length === 0) return [];
    const cornerRadius = 14 / Math.max(0.5, Math.min(1.5, scale));
    const items: ActiveCallMotionItem[] = [];
    for (const connection of Object.values(connections)) {
      const browserEndpoint =
        connection.from.kind === "browser" ? connection.from : connection.to;
      const activeCall =
        browserEndpoint.kind === "browser"
          ? activeCalls[browserEndpoint.id]
          : undefined;
      if (!activeCall) continue;
      const eventPairKey = connectionEventPairKey(connection.from, connection.to);
      if (activeConnectionEvents[eventPairKey]) continue;
      const from = rectByKey.get(`${connection.from.kind}:${connection.from.id}`);
      const to = rectByKey.get(`${connection.to.kind}:${connection.to.id}`);
      if (!from || !to) continue;
      const pair = distributedAnchors.get(connection.id);
      const [a1, a2] = pair ?? facingAnchors(from, to);
      const route = orthogonalWire(a1, a2, cornerRadius);
      const isError = activeCall.status === "error";
      items.push({
        id: connection.id,
        from,
        to,
        route,
        motionPath: orthogonalPath(
          from.kind === "terminal" ? route : orthogonalWire(a2, a1, cornerRadius),
        ),
        pulseColor: isError ? "var(--status-err)" : "var(--accent)",
        isError,
      });
    }
    return items;
  }, [activeCalls, activeConnectionEvents, connections, rectByKey, distributedAnchors, scale]);

  const activeFlightMotionItems = useMemo<ActiveFlightMotionItem[]>(() => {
    const list = Object.values(flights);
    if (list.length === 0) return [];
    const cornerRadius = 14 / Math.max(0.5, Math.min(1.5, scale));
    const items: ActiveFlightMotionItem[] = [];
    for (const flight of list) {
      const source = rectByKey.get(endpointKey(flight.source));
      const target = rectByKey.get(endpointKey(flight.target));
      if (!source || !target) continue;
      const [s1, s2] = facingAnchors(source, target);
      items.push({
        requestId: flight.requestId,
        source,
        target,
        route: orthogonalWire(s1, s2, cornerRadius),
        failed: flight.status === "failed",
      });
    }
    return items;
  }, [flights, rectByKey, scale]);

  return (
    <div ref={containerRef} className="absolute inset-0" style={{ pointerEvents: "none" }}>
      <svg
        className="absolute inset-0"
        width="100%"
        height="100%"
        style={{ pointerEvents: "none" }}
        aria-hidden="true"
      >
        <PannedWires>
          {Object.values(connections).map((connection) => {
            const from = rectByKey.get(`${connection.from.kind}:${connection.from.id}`);
            const to = rectByKey.get(`${connection.to.kind}:${connection.to.id}`);
            if (!from || !to) return null;
            const pair = distributedAnchors.get(connection.id);
            const [a1, a2] = pair ?? facingAnchors(from, to);
            const cornerRadius = 14 / Math.max(0.5, Math.min(1.5, scale));
            const route = orthogonalWire(a1, a2, cornerRadius);

            const browserEndpoint =
              connection.from.kind === "browser" ? connection.from : connection.to;
            const activeCall =
              browserEndpoint.kind === "browser"
                ? activeCalls[browserEndpoint.id]
                : undefined;

            const eventPairKey = connectionEventPairKey(connection.from, connection.to);
            const activeEvent = activeConnectionEvents[eventPairKey];

            const isActive = !!activeCall || !!activeEvent;
            const isError =
              activeCall?.status === "error" || activeEvent?.status === "error";
            const pulseColor = isError ? "var(--status-err)" : "var(--accent)";

            const fromKey = endpointKey(connection.from);
            const toKey = endpointKey(connection.to);
            const isElevatedWorking =
              isActive ||
              hoveredWireId === connection.id ||
              hoveredKey === fromKey ||
              hoveredKey === toKey ||
              typeMenu?.connectionId === connection.id;
            const isLineageEdge =
              hasFamily &&
              connection.origin === "spawn" &&
              spawnKeys.has(fromKey) &&
              spawnKeys.has(toKey);
            const isAttachedEdge =
              hasFamily &&
              !isLineageEdge &&
              ((spawnKeys.has(fromKey) && attachedKeys.has(toKey)) ||
                (spawnKeys.has(toKey) && attachedKeys.has(fromKey)));
            const isHighlighted = isLineageEdge || isAttachedEdge;
            const highlightColor = isAttachedEdge
              ? ATTACHED_COLOR
              : LINEAGE_COLOR;

            const family = connectionFamily(connection);
            const workingStroke = connectionStrokeStyle(family, "working");
            const overviewStroke = connectionStrokeStyle(family, "overview");

            const arrow = ARROW_PX / scale;
            const directed = family !== "structural";
            const arrowAtEnd = directed;
            const arrowAtStart = directed && isTwoWay(connection);
            const wireColor = isActive ? pulseColor : "var(--text-primary)";
            const wireOpacity = (isActive ? 1 : Math.min(1, workingStroke.opacity + 0.15)) * (1 - overviewOpacity);

            return (
              <g key={connection.id}>
                {overviewOpacity < 1 && isElevatedWorking && (
                  <>
                    <path
                      d={orthogonalPath(route)}
                      fill="none"
                      stroke="transparent"
                      strokeWidth={14}
                      vectorEffect="non-scaling-stroke"
                      style={{ pointerEvents: "stroke", cursor: "pointer" }}
                      onMouseEnter={() => setHoveredWireId(connection.id)}
                      onMouseLeave={() => setHoveredWireId((cur) => (cur === connection.id ? null : cur))}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        setMenu({
                          x: event.clientX,
                          y: event.clientY,
                          connectionId: connection.id,
                        });
                      }}
                      onClick={(event) => {
                        event.stopPropagation();
                        setTypeMenu({
                          x: event.clientX,
                          y: event.clientY,
                          connectionId: connection.id,
                        });
                      }}
                    />
                    <path
                      d={orthogonalPath(strokeOrthogonal(route, arrowAtStart, arrowAtEnd, arrow))}
                      fill="none"
                      stroke={wireColor}
                      strokeWidth={isActive ? 2.25 : workingStroke.width + 0.35}
                      strokeDasharray={workingStroke.dash ?? undefined}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      vectorEffect="non-scaling-stroke"
                      style={{
                        opacity: wireOpacity,
                        pointerEvents: "none",
                        transition: "stroke 0.15s ease, opacity 0.15s ease",
                      }}
                    />
                    {arrowAtEnd && (
                      <path
                        d={orthogonalArrowHead(route, "end", arrow)}
                        fill={wireColor}
                        stroke="none"
                        style={{ opacity: wireOpacity, pointerEvents: "none", transition: "fill 0.15s ease, opacity 0.15s ease" }}
                      />
                    )}
                    {arrowAtStart && (
                      <path
                        d={orthogonalArrowHead(route, "start", arrow)}
                        fill={wireColor}
                        stroke="none"
                        style={{ opacity: wireOpacity, pointerEvents: "none", transition: "fill 0.15s ease, opacity 0.15s ease" }}
                      />
                    )}
                  </>
                )}
                {isOverview && (
                  <path
                    d={curvedPath(from, to)}
                    fill="none"
                    stroke={
                      isHighlighted
                        ? `color-mix(in srgb, ${highlightColor} 70%, transparent)`
                        : "var(--text-faint)"
                    }
                    strokeWidth={overviewStroke.width}
                    strokeDasharray={overviewStroke.dash ?? undefined}
                    vectorEffect="non-scaling-stroke"
                    style={{
                      opacity:
                        (isHighlighted ? 0.85 : overviewStroke.opacity) *
                        overviewOpacity,
                      transition:
                        "stroke var(--duration-quick) var(--ease-out-soft), opacity var(--duration-quick) var(--ease-out-soft)",
                    }}
                  />
                )}
              </g>
            );
          })}

          {(activeCallMotionItems.length > 0 || activeFlightMotionItems.length > 0) && (
            <ActiveWireMotionLayer
              calls={activeCallMotionItems}
              flights={activeFlightMotionItems}
              overviewOpacity={overviewOpacity}
            />
          )}

          {pending &&
            (() => {
              const from = rectByKey.get(`${pending.from.kind}:${pending.from.id}`);
              if (!from) return null;
              const target = dropTargetKey ? rectByKey.get(dropTargetKey) : undefined;
              const reoriented = target
                ? orientManualEndpoints(pending.from, { kind: target.kind, id: target.id }).reoriented
                : false;
              const [s1, s2] = target
                ? (reoriented ? facingAnchors(target, from) : facingAnchors(from, target))
                : anchorToward(from, pending.cursor);
              const pendingRoute = orthogonalWire(s1, s2, 14 / Math.max(0.5, Math.min(1.5, scale)));
              const arrow = ARROW_PX / scale;
              return (
                <>
                  <path
                    d={orthogonalPath(strokeOrthogonal(pendingRoute, false, true, arrow))}
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth={1.75}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeDasharray={target ? undefined : "5 4"}
                    vectorEffect="non-scaling-stroke"
                    style={{ opacity: target ? 0.95 : 0.6 }}
                  />
                  <path d={orthogonalArrowHead(pendingRoute, "end", arrow)} fill="var(--accent)" style={{ opacity: target ? 0.95 : 0.6 }} />
                </>
              );
            })()}

          {pending &&
            dropTargetKey &&
            (() => {
              const rect = rectByKey.get(dropTargetKey);
              if (!rect) return null;
              return (
                <rect
                  x={rect.x - 3 / scale}
                  y={rect.y - 3 / scale}
                  width={rect.w + 6 / scale}
                  height={rect.h + 6 / scale}
                  rx={10 / scale}
                  fill="color-mix(in srgb, var(--accent) 6%, transparent)"
                  stroke="var(--accent)"
                  strokeWidth={1.5}
                  vectorEffect="non-scaling-stroke"
                  style={{ opacity: 0.9 }}
                />
              );
            })()}

          {isOverview &&
            hasFamily &&
            rects
              .filter((rect) => {
                const key = `${rect.kind}:${rect.id}`;
                return spawnKeys.has(key) || attachedKeys.has(key);
              })
              .map((rect) => {
                // Outlined in whichever colour its wire was drawn in, so the
                // browser you hand-wired reads as part of the highlighted set
                // without being mistaken for a spawned agent.
                const isAttached = attachedKeys.has(`${rect.kind}:${rect.id}`);
                return (
                  <rect
                    key={`family-outline:${rect.kind}:${rect.id}`}
                    x={rect.x - FAMILY_OUTLINE_PADDING}
                    y={rect.y - FAMILY_OUTLINE_PADDING}
                    width={rect.w + FAMILY_OUTLINE_PADDING * 2}
                    height={rect.h + FAMILY_OUTLINE_PADDING * 2}
                    rx={FAMILY_OUTLINE_RADIUS}
                    ry={FAMILY_OUTLINE_RADIUS}
                    fill="none"
                    stroke={isAttached ? ATTACHED_COLOR : LINEAGE_COLOR}
                    strokeWidth={1}
                    vectorEffect="non-scaling-stroke"
                    style={{
                      opacity: 0.4 * overviewOpacity,
                      transition:
                        "opacity var(--duration-quick) var(--ease-out-soft)",
                    }}
                  />
                );
              })}

          {showHandles &&
            rects.map((rect) => {
            const rectKey = `${rect.kind}:${rect.id}`;
            const isDragSource =
              pending?.from.kind === rect.kind && pending?.from.id === rect.id;

            const activeCall = activeRectKeys.get(rectKey);
            const isActive = activeCall !== undefined;
            const activeColor =
              activeCall?.status === "error" ? "var(--red)" : "var(--accent)";
            // Dots show on the node under the pointer (or one of its dots), on
            // the node a wire is being dragged from, and while it is busy. The
            // hit circles stay live on every node, so moving off a node's edge
            // onto its dot doesn't make the dot vanish under the pointer.
            const isDropTarget = pending !== null && dropTargetKey === rectKey;
            const showDots =
              hoveredKey === rectKey ||
              hoveredHandle?.startsWith(`${rectKey}:`) === true ||
              isDragSource ||
              isDropTarget ||
              isActive;

            return handlePoints(rect).map((point, index) => {
              const handleKey = `${rectKey}:${index}`;
              const isHovered = hoveredHandle === handleKey;
              const isLit = isHovered || isActive;
              const visibleRadius =
                (isLit ? HANDLE_HOVER_RADIUS : HANDLE_VISIBLE_RADIUS) /
                scale;

              return (
                <g key={handleKey}>
                  {/* Invisible, much larger than the dot you actually see —
                      the whole reason the old 5px dots were nearly
                      unclickable. `data-scene-box-select-block` matters
                      just as much as the size: XyFlowCanvas's marquee
                      box-select listens on `onMouseDownCapture`, which
                      fires during the CAPTURE phase — top-down, before this
                      circle's own (bubble-phase) onMouseDown ever runs. So
                      calling stopPropagation() inside that handler is too
                      late; the box-select drag has already started by
                      then. `data-scene-box-select-block` is the existing
                      escape hatch BrowserCard's own drag/resize handles
                      already rely on for the same reason — the capture
                      handler checks for this attribute and bails out
                      before initiating box-select. */}
                  <circle
                    data-scene-box-select-block
                    cx={point.x}
                    cy={point.y}
                    r={HANDLE_HIT_RADIUS / scale}
                    fill="transparent"
                    style={{ pointerEvents: "auto", cursor: "crosshair" }}
                    onMouseEnter={() => setHoveredHandle(handleKey)}
                    onMouseLeave={() =>
                      setHoveredHandle((current) =>
                        current === handleKey ? null : current,
                      )
                    }
                    onMouseDown={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      const container = containerRef.current;
                      const originX = container?.getBoundingClientRect().left ?? 0;
                      const originY = container?.getBoundingClientRect().top ?? 0;
                      const { viewport } = useCanvasStore.getState();
                      const flowX = (event.clientX - originX - viewport.x) / viewport.scale;
                      const flowY = (event.clientY - originY - viewport.y) / viewport.scale;
                      useConnectionStore
                        .getState()
                        .startPending({ kind: rect.kind, id: rect.id }, { x: flowX, y: flowY });
                    }}
                  />
                  <circle
                    cx={point.x}
                    cy={point.y}
                    r={visibleRadius}
                    fill={isLit ? activeColor : "var(--surface)"}
                    stroke={isActive ? activeColor : "var(--accent)"}
                    strokeWidth={1.5}
                    vectorEffect="non-scaling-stroke"
                    style={{
                      pointerEvents: "none",
                      // Fades out with the map-view crossfade, but a drag in
                      // progress keeps them fully visible at any zoom.
                      opacity: showDots
                        ? (isLit ? 1 : 0.9) * (pending !== null ? 1 : 1 - overviewOpacity)
                        : 0,
                      transition:
                        "r 0.1s ease, fill 0.1s ease, stroke 0.15s ease, opacity 0.12s ease",
                    }}
                  />
                </g>
              );
            });
          })}
        </PannedWires>
      </svg>

      {/* Type labels, as HTML rather than SVG <text>: they are buttons, they
          need to be tab-reachable and hoverable, and their size is decided in
          screen pixels (see connectionLabelScale) — so they are positioned in
          screen space instead of riding the SVG's canvas transform. */}
      {labelLayout.visible && (
        <PannedLabels>
          {Object.values(connections).map((connection) => {
            const from = rectByKey.get(endpointKey(connection.from));
            const to = rectByKey.get(endpointKey(connection.to));
            if (!from || !to) return null;
            const pair = distributedAnchors.get(connection.id);
            const [a1, a2] = pair ?? facingAnchors(from, to);
            const wireMid = orthogonalMidpoint(orthogonalWire(a1, a2, 14 / Math.max(0.5, Math.min(1.5, scale))));
            const curveMid = curveMidpoint(from, to);
            const mid = {
              x: wireMid.x + (curveMid.x - wireMid.x) * overviewOpacity,
              y: wireMid.y + (curveMid.y - wireMid.y) * overviewOpacity,
            };
            const type = resolveConnectionType(connection);
            const spec = connectionTypeSpec(type);
            const twoWay = isTwoWay(connection) && spec.family !== "structural";
            const label = wireLabel({
              connection,
              tailAbilities: abilitiesFor(connection, connection.from),
            });
            // A Axiom worker's wire, or a wire that gives a role, says what
            // the agent at its far end is and how its work is going.
            const roleLabel = wireRoleLabel({
              connection,
              axiom: connection.to.kind === "terminal" ? axiomStatus[connection.to.id] : undefined,
              handoffForward: handoffStatus[handoffKey(connection.from.id, connection.to.id)],
              handoffBack: twoWay ? handoffStatus[handoffKey(connection.to.id, connection.from.id)] : undefined,
            });
            const labelText = roleLabel
              ? roleLabel.status
                ? t.wire_label_axiom
                    .replace("{role}", roleLabel.role ?? t.wire_label_handoff)
                    .replace("{status}", t[roleLabel.status as keyof typeof t] as string)
                : roleLabel.role!
              : label.kind === "purpose"
                ? label.text
                : t[label.key];

            return (
              <button
                key={`type-label:${connection.id}`}
                type="button"
                data-scene-box-select-block
                aria-label={t.connection_label_aria.replace("{label}", labelText)}
                title={connection.purpose}
                className="absolute rounded-full border transition-colors duration-quick hover:text-[var(--text-primary)] hover:border-[var(--accent)]/50"
                style={{
                  left: mid.x * scale,
                  top: mid.y * scale,
                  transform: "translate(-50%, -50%)",
                  pointerEvents: "auto",
                  fontFamily: '"Geist Mono", monospace',
                  fontSize: labelLayout.fontPx,
                  lineHeight: 1.2,
                  padding: "2px 8px",
                  boxShadow: "0 1px 3px rgb(0 0 0 / 0.25)",
                  whiteSpace: "nowrap",
                  maxWidth: 220,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  background: "var(--surface)",
                  borderColor: "var(--border)",
                  borderStyle: "solid",
                  // Plain links say nothing runs, so their label recedes the
                  // same way their stroke does.
                  color:
                    spec.family === "structural"
                      ? "var(--text-muted)"
                      : "var(--text-secondary)",
                  opacity: labelLayout.opacity,
                  cursor: "pointer",
                }}
                onMouseDown={(event) => {
                  // Capture-phase marquee box-select is already blocked by the
                  // data attribute; this stops the canvas from starting a pan.
                  event.stopPropagation();
                }}
                onClick={(event) => {
                  event.stopPropagation();
                  setTypeMenu({
                    x: event.clientX,
                    y: event.clientY,
                    connectionId: connection.id,
                  });
                }}
              >
                {twoWay ? "⇄ " : ""}
                {labelText}
              </button>
            );
          })}
        </PannedLabels>
      )}

      {/* How many messages along wires are waiting for an agent's turn to
          end (electron/wire-mailbox.ts), over the agent's top-right corner.
          Clicking it offers to deliver them now or throw them away. */}
      {overviewOpacity < 1 && Object.keys(waitingMail).length > 0 && (
        <PannedLabels>
          {Object.entries(waitingMail).map(([terminalId, items]) => {
            const rect = rectByKey.get(`terminal:${terminalId}`);
            if (!rect) return null;
            return (
              <button
                key={`waiting:${terminalId}`}
                type="button"
                data-scene-box-select-block
                data-testid="wire-waiting-badge"
                title={`${heldMail[terminalId] ? t.wire_waiting_held_title : t.wire_waiting_title}\n${items.map((item) => `• ${item.preview}`).join("\n")}`}
                className="absolute rounded-full border text-[11px]"
                style={{
                  left: (rect.x + rect.w) * scale,
                  top: rect.y * scale,
                  transform: "translate(-100%, calc(-100% - 6px))",
                  pointerEvents: "auto",
                  padding: "1px 8px",
                  whiteSpace: "nowrap",
                  fontFamily: '"Geist Mono", monospace',
                  background: "var(--surface)",
                  borderColor: "color-mix(in srgb, var(--accent) 55%, var(--border))",
                  color: "var(--accent)",
                  opacity: 1 - overviewOpacity,
                  cursor: "pointer",
                }}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  setWaitingMenu({ x: event.clientX, y: event.clientY, terminalId });
                }}
              >
                ✉ {(heldMail[terminalId] ? t.wire_waiting_held_badge : t.wire_waiting_badge).replace("{n}", String(items.length))}
              </button>
            );
          })}
        </PannedLabels>
      )}

      {/* The first words of each message, beside the node it is arriving at,
          for as long as its dot is on the wire. */}
      {labelLayout.visible && overviewOpacity < 1 && (
        <PannedLabels>
          {Object.values(flights).map((flight) => {
            if (!flight.preview) return null;
            const source = rectByKey.get(endpointKey(flight.source));
            const target = rectByKey.get(endpointKey(flight.target));
            if (!source || !target) return null;
            const [, arrive] = facingAnchors(source, target);
            const failed = flight.status === "failed";
            // Beside the end of the wire, outside the node it arrives at:
            // never over the node it is talking to, nor over the last stretch
            // of wire where its dot lands.
            const gap = 10;
            const shift: Record<typeof arrive.side, string> = {
              left: `translate(calc(-100% - ${gap}px), calc(-100% - ${gap}px))`,
              right: `translate(${gap}px, calc(-100% - ${gap}px))`,
              top: `translate(${gap}px, calc(-100% - ${gap}px))`,
              bottom: `translate(${gap}px, ${gap}px)`,
            };
            return (
              <div
                key={`flight-preview:${flight.requestId}`}
                className="tc-wire-preview absolute rounded-md border"
                style={{
                  left: arrive.x * scale,
                  top: arrive.y * scale,
                  transform: shift[arrive.side],
                  maxWidth: 260,
                  padding: "3px 8px",
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  fontFamily: '"Geist Mono", monospace',
                  fontSize: 11,
                  lineHeight: 1.3,
                  background: "var(--surface)",
                  borderColor: failed ? "var(--red)" : "color-mix(in srgb, var(--accent) 45%, var(--border))",
                  color: failed ? "var(--red)" : "var(--text-secondary)",
                  boxShadow: "0 2px 8px rgb(0 0 0 / 0.3)",
                  opacity: 1 - overviewOpacity,
                }}
              >
                {flight.preview}
              </div>
            );
          })}
        </PannedLabels>
      )}

      {/* Outside the <svg> because both are HTML, and inside a
          pointer-events: auto wrapper because this layer's root disables
          pointer events for everything that isn't a wire or a handle.
          ConfirmDialog portals to document.body, so it escapes that anyway. */}
      {typeMenuTarget && (
        <div style={{ pointerEvents: "auto" }}>
          <WirePanel
            key={typeMenuTarget.connection.id}
            x={typeMenuTarget.x}
            y={typeMenuTarget.y}
            connection={typeMenuTarget.connection}
            fromName={describeEndpoint(typeMenuTarget.connection.from, labelContext)}
            toName={describeEndpoint(typeMenuTarget.connection.to, labelContext)}
            recent={
              recentByPair[
                connectionEventPairKey(typeMenuTarget.connection.from, typeMenuTarget.connection.to)
              ] ?? []
            }
            nameOf={(endpoint) => describeEndpoint(endpoint, labelContext)}
            onClose={() => setTypeMenu(null)}
          />
        </div>
      )}

      {waitingMenu && (
        <div style={{ pointerEvents: "auto" }}>
          <ContextMenu
            x={waitingMenu.x}
            y={waitingMenu.y}
            items={[
              {
                label: t.wire_waiting_deliver,
                onClick: () => void window.feynest.wires.flushWaiting(waitingMenu.terminalId),
              },
              { type: "separator" },
              {
                label: t.wire_waiting_discard,
                danger: true,
                onClick: () => void window.feynest.wires.discardWaiting(waitingMenu.terminalId),
              },
            ]}
            onClose={() => setWaitingMenu(null)}
          />
        </div>
      )}

      {menu && (
        <div style={{ pointerEvents: "auto" }}>
          <ContextMenu
            x={menu.x}
            y={menu.y}
            items={[
              // The label is the primary way in; this exists for the case
              // where the label is too small to aim at, or hidden.
              {
                label: t.connection_open_panel,
                onClick: () =>
                  setTypeMenu({
                    x: menu.x,
                    y: menu.y,
                    connectionId: menu.connectionId,
                  }),
              },
              { type: "separator" },
              {
                label: t.connection_remove,
                danger: true,
                onClick: () => setPendingRemovalId(menu.connectionId),
              },
            ]}
            onClose={() => setMenu(null)}
          />
        </div>
      )}

      <ConfirmDialog
        open={removalBody !== null}
        title={t.connection_remove_dialog_title}
        body={
          removalBody && (
            <>
              <div>{removalBody.sentence}</div>
              {removalBody.effect && (
                <div className="mt-2 text-[var(--text-muted)]">
                  {removalBody.effect}
                </div>
              )}
            </>
          )
        }
        confirmLabel={t.connection_remove_confirm}
        confirmTone="danger"
        onCancel={() => setPendingRemovalId(null)}
        onConfirm={() => {
          if (pendingRemovalId) removeConnectionFromScene(pendingRemovalId);
          setPendingRemovalId(null);
        }}
      />
    </div>
  );

}
