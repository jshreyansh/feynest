/**
 * Where a wire runs between two nodes on the canvas: a cubic curve that
 * leaves one node's side straight out and arrives square on the other's, so
 * it reads as one smooth stroke instead of a ruler with corners. Pure, so it
 * is tested without a DOM.
 */

export interface WireRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

/** Which side of a node a wire leaves from or arrives at. */
export type Side = "top" | "right" | "bottom" | "left";

export interface Anchor extends Point {
  side: Side;
}

const NORMAL: Record<Side, Point> = {
  top: { x: 0, y: -1 },
  right: { x: 1, y: 0 },
  bottom: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
};

/**
 * The midpoints of the two sides that face each other. Left/right when the
 * nodes are further apart across than down, else top/bottom.
 */
export function facingAnchors(a: WireRect, b: WireRect): [Anchor, Anchor] {
  const aCx = a.x + a.w / 2;
  const aCy = a.y + a.h / 2;
  const bCx = b.x + b.w / 2;
  const bCy = b.y + b.h / 2;
  if (Math.abs(bCx - aCx) >= Math.abs(bCy - aCy)) {
    const aIsLeft = aCx <= bCx;
    return [
      { x: aIsLeft ? a.x + a.w : a.x, y: aCy, side: aIsLeft ? "right" : "left" },
      { x: aIsLeft ? b.x : b.x + b.w, y: bCy, side: aIsLeft ? "left" : "right" },
    ];
  }
  const aIsAbove = aCy <= bCy;
  return [
    { x: aCx, y: aIsAbove ? a.y + a.h : a.y, side: aIsAbove ? "bottom" : "top" },
    { x: bCx, y: aIsAbove ? b.y : b.y + b.h, side: aIsAbove ? "top" : "bottom" },
  ];
}

/** The side of `rect` facing a bare point, for a wire still being dragged. */
export function anchorToward(rect: WireRect, point: Point): [Anchor, Anchor] {
  const [from] = facingAnchors(rect, { x: point.x, y: point.y, w: 0, h: 0 });
  const opposite: Record<Side, Side> = { top: "bottom", bottom: "top", left: "right", right: "left" };
  return [from, { ...point, side: opposite[from.side] }];
}

/**
 * How far the curve's handles reach out of each node: half the distance,
 * within bounds, so short wires don't loop and long ones don't flatten.
 */
function reach(a: Point, b: Point): number {
  const distance = Math.hypot(b.x - a.x, b.y - a.y);
  return Math.min(Math.max(distance * 0.45, 30), 220);
}

export interface WireCurve {
  start: Point;
  c1: Point;
  c2: Point;
  end: Point;
}

export function wireCurve(from: Anchor, to: Anchor): WireCurve {
  const r = reach(from, to);
  const n1 = NORMAL[from.side];
  const n2 = NORMAL[to.side];
  return {
    start: { x: from.x, y: from.y },
    c1: { x: from.x + n1.x * r, y: from.y + n1.y * r },
    c2: { x: to.x + n2.x * r, y: to.y + n2.y * r },
    end: { x: to.x, y: to.y },
  };
}

export function curvePath(c: WireCurve): string {
  return `M${c.start.x},${c.start.y} C${c.c1.x},${c.c1.y} ${c.c2.x},${c.c2.y} ${c.end.x},${c.end.y}`;
}

/** The point at `t` (0 at the start, 1 at the end). */
export function curvePoint(c: WireCurve, t: number): Point {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const d = 3 * u * t * t;
  const e = t * t * t;
  return {
    x: a * c.start.x + b * c.c1.x + d * c.c2.x + e * c.end.x,
    y: a * c.start.y + b * c.c1.y + d * c.c2.y + e * c.end.y,
  };
}

/**
 * An arrowhead with its tip on `tip`, pointing the way the curve arrives
 * there. `size` is in canvas units, so callers divide by the zoom to keep it
 * the same on screen.
 */
export function arrowHead(c: WireCurve, at: "start" | "end", size: number): string {
  // The handle next to the tip gives the direction the curve arrives from;
  // it can coincide with the tip only when the wire has no length.
  const tip = at === "end" ? c.end : c.start;
  const back = at === "end" ? c.c2 : c.c1;
  let dx = tip.x - back.x;
  let dy = tip.y - back.y;
  const len = Math.hypot(dx, dy) || 1;
  dx /= len;
  dy /= len;
  const baseX = tip.x - dx * size;
  const baseY = tip.y - dy * size;
  const half = size * 0.55;
  return `M${tip.x},${tip.y} L${baseX - dy * half},${baseY + dx * half} L${baseX + dy * half},${baseY - dx * half} Z`;
}

/** The curve with its tip end pulled back, so a stroke doesn't poke through its arrowhead. */
export function trimmed(c: WireCurve, start: number, end: number): WireCurve {
  const pull = (tip: Point, handle: Point, by: number): Point => {
    if (by <= 0) return tip;
    const dx = handle.x - tip.x;
    const dy = handle.y - tip.y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: tip.x + (dx / len) * by, y: tip.y + (dy / len) * by };
  };
  return { ...c, start: pull(c.start, c.c1, start), end: pull(c.end, c.c2, end) };
}

// ── Design System v1.0 Rounded-Orthogonal Wire Router ────────────────────────

export interface OrthogonalRoute {
  points: Point[];
  radius: number;
  fromSide: Side;
  toSide: Side;
}

export interface WireEdgeRef {
  id: string;
  fromKey: string;
  toKey: string;
}

const PORT_SPAN_START = 0.2;
const PORT_SPAN_END = 0.8;

/**
 * Distributes multiple wires that share the same side of a tile evenly across
 * the middle 60% of that edge, ordered deterministically by the opposite
 * endpoint's coordinate along the perpendicular axis (tie-broken by edge id)
 * so parallel connectors never pile onto a single midpoint dot or cross unnecessarily.
 */
export function distributeSideAnchors(
  edges: readonly WireEdgeRef[],
  rectByKey: ReadonlyMap<string, WireRect>,
): Map<string, [Anchor, Anchor]> {
  interface SlotItem {
    edgeId: string;
    end: "from" | "to";
    side: Side;
    otherCoord: number;
  }

  const baseAnchors = new Map<string, [Anchor, Anchor]>();
  const buckets = new Map<string, SlotItem[]>();

  for (const edge of edges) {
    const a = rectByKey.get(edge.fromKey);
    const b = rectByKey.get(edge.toKey);
    if (!a || !b) continue;
    const [a1, a2] = facingAnchors(a, b);
    baseAnchors.set(edge.id, [a1, a2]);

    const aCx = a.x + a.w / 2;
    const aCy = a.y + a.h / 2;
    const bCx = b.x + b.w / 2;
    const bCy = b.y + b.h / 2;

    const kFrom = `${edge.fromKey}:${a1.side}`;
    (buckets.get(kFrom) ?? buckets.set(kFrom, []).get(kFrom)!).push({
      edgeId: edge.id,
      end: "from",
      side: a1.side,
      otherCoord: a1.side === "left" || a1.side === "right" ? bCy : bCx,
    });

    const kTo = `${edge.toKey}:${a2.side}`;
    (buckets.get(kTo) ?? buckets.set(kTo, []).get(kTo)!).push({
      edgeId: edge.id,
      end: "to",
      side: a2.side,
      otherCoord: a2.side === "left" || a2.side === "right" ? aCy : aCx,
    });
  }

  for (const [bucketKey, items] of buckets) {
    if (items.length <= 1) continue;
    const sep = bucketKey.lastIndexOf(":");
    const nodeKey = bucketKey.slice(0, sep);
    const side = bucketKey.slice(sep + 1) as Side;
    const rect = rectByKey.get(nodeKey);
    if (!rect) continue;

    items.sort((x, y) => x.otherCoord - y.otherCoord || x.edgeId.localeCompare(y.edgeId));
    const n = items.length;
    for (let i = 0; i < n; i++) {
      const t = PORT_SPAN_START + ((PORT_SPAN_END - PORT_SPAN_START) * i) / (n - 1);
      const pair = baseAnchors.get(items[i].edgeId);
      if (!pair) continue;
      const idx = items[i].end === "from" ? 0 : 1;
      const prev = pair[idx];
      pair[idx] =
        side === "left" || side === "right"
          ? { x: prev.x, y: rect.y + rect.h * t, side }
          : { x: rect.x + rect.w * t, y: prev.y, side };
    }
  }

  return baseAnchors;
}

function dedupeCollinear(pts: Point[]): Point[] {
  const out: Point[] = [];
  for (const p of pts) {
    const prev = out[out.length - 1];
    if (prev && Math.hypot(p.x - prev.x, p.y - prev.y) < 0.25) continue;
    out.push(p);
  }
  const simplified: Point[] = [];
  for (let i = 0; i < out.length; i++) {
    const prev = simplified[simplified.length - 1];
    const curr = out[i];
    const next = out[i + 1];
    if (prev && next) {
      const sameX = Math.abs(prev.x - curr.x) < 0.25 && Math.abs(curr.x - next.x) < 0.25;
      const sameY = Math.abs(prev.y - curr.y) < 0.25 && Math.abs(curr.y - next.y) < 0.25;
      if (sameX || sameY) continue;
    }
    simplified.push(curr);
  }
  return simplified;
}

/**
 * Pure rounded-orthogonal Manhattan route between two tile anchors.
 * Leaves each side perpendicularly, bridges through the midpoint corridor,
 * and clamps every corner radius to half its shortest adjacent segment.
 */
export function orthogonalWire(from: Anchor, to: Anchor, radius = 14): OrthogonalRoute {
  const horizFrom = from.side === "left" || from.side === "right";
  const horizTo = to.side === "left" || to.side === "right";
  const n1 = NORMAL[from.side];
  const n2 = NORMAL[to.side];
  const minStub = 24;

  let raw: Point[];
  if (horizFrom && horizTo) {
    const facing = (to.x - from.x) * n1.x > 0 && (from.x - to.x) * n2.x > 0;
    if (facing) {
      if (Math.abs(from.y - to.y) < 1) {
        raw = [{ x: from.x, y: from.y }, { x: to.x, y: to.y }];
      } else {
        const midX = (from.x + to.x) / 2;
        raw = [
          { x: from.x, y: from.y },
          { x: midX, y: from.y },
          { x: midX, y: to.y },
          { x: to.x, y: to.y },
        ];
      }
    } else {
      const p1 = { x: from.x + n1.x * minStub, y: from.y };
      const p2 = { x: to.x + n2.x * minStub, y: to.y };
      const midY = (from.y + to.y) / 2;
      raw = [
        { x: from.x, y: from.y },
        p1,
        { x: p1.x, y: midY },
        { x: p2.x, y: midY },
        p2,
        { x: to.x, y: to.y },
      ];
    }
  } else if (!horizFrom && !horizTo) {
    const facing = (to.y - from.y) * n1.y > 0 && (from.y - to.y) * n2.y > 0;
    if (facing) {
      if (Math.abs(from.x - to.x) < 1) {
        raw = [{ x: from.x, y: from.y }, { x: to.x, y: to.y }];
      } else {
        const midY = (from.y + to.y) / 2;
        raw = [
          { x: from.x, y: from.y },
          { x: from.x, y: midY },
          { x: to.x, y: midY },
          { x: to.x, y: to.y },
        ];
      }
    } else {
      const p1 = { x: from.x, y: from.y + n1.y * minStub };
      const p2 = { x: to.x, y: to.y + n2.y * minStub };
      const midX = (from.x + to.x) / 2;
      raw = [
        { x: from.x, y: from.y },
        p1,
        { x: midX, y: p1.y },
        { x: midX, y: p2.y },
        p2,
        { x: to.x, y: to.y },
      ];
    }
  } else if (horizFrom) {
    raw = [
      { x: from.x, y: from.y },
      { x: to.x, y: from.y },
      { x: to.x, y: to.y },
    ];
  } else {
    raw = [
      { x: from.x, y: from.y },
      { x: from.x, y: to.y },
      { x: to.x, y: to.y },
    ];
  }

  return {
    points: dedupeCollinear(raw),
    radius,
    fromSide: from.side,
    toSide: to.side,
  };
}

/** SVG path string with quadratic rounded corners clamped to half each adjacent segment. */
export function orthogonalPath(route: OrthogonalRoute): string {
  const pts = route.points;
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M${pts[0].x},${pts[0].y}`;
  if (pts.length === 2) return `M${pts[0].x},${pts[0].y} L${pts[1].x},${pts[1].y}`;

  const segs: string[] = [`M${pts[0].x},${pts[0].y}`];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const next = pts[i + 1];
    const d1 = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    const d2 = Math.hypot(next.x - curr.x, next.y - curr.y);
    const r = Math.min(route.radius, d1 / 2, d2 / 2);
    if (r < 0.5) {
      segs.push(`L${curr.x},${curr.y}`);
      continue;
    }
    const bx = curr.x - ((curr.x - prev.x) / d1) * r;
    const by = curr.y - ((curr.y - prev.y) / d1) * r;
    const ax = curr.x + ((next.x - curr.x) / d2) * r;
    const ay = curr.y + ((next.y - curr.y) / d2) * r;
    segs.push(`L${bx},${by} Q${curr.x},${curr.y} ${ax},${ay}`);
  }
  const last = pts[pts.length - 1];
  segs.push(`L${last.x},${last.y}`);
  return segs.join(" ");
}

/** Arc-length midpoint along an orthogonal route (for centered labels). */
export function orthogonalMidpoint(route: OrthogonalRoute): Point {
  const pts = route.points;
  if (pts.length === 0) return { x: 0, y: 0 };
  if (pts.length === 1) return pts[0];
  let total = 0;
  const lengths: number[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const len = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
    lengths.push(len);
    total += len;
  }
  if (total === 0) return pts[0];
  let target = total / 2;
  for (let i = 0; i < lengths.length; i++) {
    if (target <= lengths[i] || i === lengths.length - 1) {
      const t = lengths[i] > 0 ? target / lengths[i] : 0;
      return {
        x: pts[i].x + (pts[i + 1].x - pts[i].x) * t,
        y: pts[i].y + (pts[i + 1].y - pts[i].y) * t,
      };
    }
    target -= lengths[i];
  }
  return pts[pts.length - 1];
}

/** Pulls the start and/or end of an orthogonal route back so strokes stop cleanly at arrowheads. */
export function trimOrthogonal(route: OrthogonalRoute, startTrim: number, endTrim: number): OrthogonalRoute {
  const pts = route.points.map((p) => ({ ...p }));
  if (pts.length < 2) return { ...route, points: pts };
  if (startTrim > 0) {
    const len = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    const pull = Math.min(startTrim, len * 0.45);
    if (len > 0) {
      pts[0] = {
        x: pts[0].x + ((pts[1].x - pts[0].x) / len) * pull,
        y: pts[0].y + ((pts[1].y - pts[0].y) / len) * pull,
      };
    }
  }
  if (endTrim > 0) {
    const n = pts.length;
    const len = Math.hypot(pts[n - 1].x - pts[n - 2].x, pts[n - 1].y - pts[n - 2].y);
    const pull = Math.min(endTrim, len * 0.45);
    if (len > 0) {
      pts[n - 1] = {
        x: pts[n - 1].x - ((pts[n - 1].x - pts[n - 2].x) / len) * pull,
        y: pts[n - 1].y - ((pts[n - 1].y - pts[n - 2].y) / len) * pull,
      };
    }
  }
  return { ...route, points: pts };
}

/** Arrowhead pointing cleanly into the start or end of an orthogonal route. */
export function orthogonalArrowHead(route: OrthogonalRoute, at: "start" | "end", size: number): string {
  const pts = route.points;
  if (pts.length < 2) return "";
  const tip = at === "end" ? pts[pts.length - 1] : pts[0];
  const back = at === "end" ? pts[pts.length - 2] : pts[1];
  let dx = tip.x - back.x;
  let dy = tip.y - back.y;
  const len = Math.hypot(dx, dy) || 1;
  dx /= len;
  dy /= len;
  const baseX = tip.x - dx * size;
  const baseY = tip.y - dy * size;
  const half = size * 0.55;
  return `M${tip.x},${tip.y} L${baseX - dy * half},${baseY + dx * half} L${baseX + dy * half},${baseY - dx * half} Z`;
}
