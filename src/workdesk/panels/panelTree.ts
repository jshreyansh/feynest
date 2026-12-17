/**
 * The grid's layout (T-111): the main pane, which holds the tabs, and the
 * panels pulled out of it, as a tree of splits. Each split lays two things
 * side by side ("row") or one above the other ("col") and gives the first
 * `share` of the room. Pure: the engine (gridEngine.ts) moves the boxes.
 */

export const MAIN = "main";
/** Stands in the tree for where a carried panel would land. */
export const SLOT = "_slot";

export type Side = "left" | "right" | "top" | "bottom";
export interface PanelLeaf {
  /** `main`, or a node's tab key: `terminal:<id>`. */
  id: string;
}
export interface PanelSplit {
  key: number;
  dir: "row" | "col";
  share: number;
  a: PanelTree;
  b: PanelTree;
}
export type PanelTree = PanelLeaf | PanelSplit;

export interface Rect { x: number; y: number; w: number; h: number }
/** Where a carried panel would go: beside one pane, or along a whole side of the grid. */
export interface DropZone { at: string; side: Side }
export const WHOLE = "whole";

export const PANEL_MIN = { w: 260, h: 160 };
export const MAIN_MIN = { w: 320, h: 220 };
/** Along a whole side, a panel takes a bit over a third. */
const WHOLE_SHARE = 0.36;

export const isLeaf = (tree: PanelTree): tree is PanelLeaf => "id" in tree;
export const onlyMain: PanelTree = { id: MAIN };

export function leavesOf(tree: PanelTree): string[] {
  return isLeaf(tree) ? [tree.id] : [...leavesOf(tree.a), ...leavesOf(tree.b)];
}
/** The panels pulled out, without the main pane. */
export function panelsOf(tree: PanelTree): string[] {
  return leavesOf(tree).filter((id) => id !== MAIN);
}
export function splitsOf(tree: PanelTree): PanelSplit[] {
  return isLeaf(tree) ? [] : [tree, ...splitsOf(tree.a), ...splitsOf(tree.b)];
}
const nextKey = (tree: PanelTree) => splitsOf(tree).reduce((max, s) => Math.max(max, s.key), 0) + 1;

/** The same tree with only the leaves `keep` accepts; the main pane always stays. */
export function keepLeaves(tree: PanelTree, keep: (id: string) => boolean): PanelTree {
  const walk = (node: PanelTree): PanelTree | null => {
    if (isLeaf(node)) return node.id === MAIN || keep(node.id) ? node : null;
    const a = walk(node.a);
    const b = walk(node.b);
    if (!a) return b;
    if (!b) return a;
    return a === node.a && b === node.b ? node : { ...node, a, b };
  };
  return walk(tree) ?? onlyMain;
}
export const withoutLeaf = (tree: PanelTree, id: string): PanelTree => (id === MAIN ? tree : keepLeaves(tree, (leaf) => leaf !== id));

export function renameLeaf(tree: PanelTree, from: string, to: string): PanelTree {
  if (isLeaf(tree)) return tree.id === from ? { id: to } : tree;
  const a = renameLeaf(tree.a, from, to);
  const b = renameLeaf(tree.b, from, to);
  return a === tree.a && b === tree.b ? tree : { ...tree, a, b };
}

export function insertLeaf(tree: PanelTree, zone: DropZone, id: string): PanelTree {
  const key = nextKey(tree);
  const split = (old: PanelTree, share: number): PanelSplit => {
    const first = zone.side === "left" || zone.side === "top";
    const dir = zone.side === "left" || zone.side === "right" ? "row" : "col";
    return { key, dir, share: first ? share : 1 - share, a: first ? { id } : old, b: first ? old : { id } };
  };
  if (zone.at === WHOLE) return split(tree, WHOLE_SHARE);
  const walk = (node: PanelTree): PanelTree => {
    if (isLeaf(node)) return node.id === zone.at ? split(node, 0.5) : node;
    const a = walk(node.a);
    const b = walk(node.b);
    return a === node.a && b === node.b ? node : { ...node, a, b };
  };
  return walk(tree);
}

export function withShare(tree: PanelTree, key: number, share: number): PanelTree {
  if (isLeaf(tree)) return tree;
  if (tree.key === key) return tree.share === share ? tree : { ...tree, share };
  const a = withShare(tree.a, key, share);
  const b = withShare(tree.b, key, share);
  return a === tree.a && b === tree.b ? tree : { ...tree, a, b };
}

/** The least room a tree needs along one direction. */
export function minOf(tree: PanelTree, dir: "row" | "col", gap: number): number {
  if (isLeaf(tree)) {
    const min = tree.id === MAIN ? MAIN_MIN : PANEL_MIN;
    return dir === "row" ? min.w : min.h;
  }
  const a = minOf(tree.a, dir, gap);
  const b = minOf(tree.b, dir, gap);
  return tree.dir === dir ? a + b + gap : Math.max(a, b);
}

export interface Divider {
  key: number;
  dir: "row" | "col";
  /** The gap it sits in. */
  rect: Rect;
  /** The room its two sides share, and how far the first may go either way. */
  length: number;
  min: number;
  max: number;
  /** How much the first side has now, px. */
  at: number;
}

export interface Placed { rects: Record<string, Rect>; dividers: Divider[] }

/**
 * Where everything goes. `loose` is the divider being dragged and how much
 * its first side has: past its limit it may give a little (see softLimit).
 * With too little room for everyone's smallest size, they shrink alike.
 */
export function placeTree(tree: PanelTree, area: Rect, gap: number, loose?: { key: number; px: number } | null): Placed {
  const rects: Record<string, Rect> = {};
  const dividers: Divider[] = [];
  const walk = (node: PanelTree, r: Rect) => {
    if (isLeaf(node)) {
      rects[node.id] = r;
      return;
    }
    const row = node.dir === "row";
    const length = Math.max(0, (row ? r.w : r.h) - gap);
    const min = minOf(node.a, node.dir, gap);
    const max = length - minOf(node.b, node.dir, gap);
    const wanted = length * node.share;
    const held = max >= min ? Math.min(max, Math.max(min, wanted)) : (length * min) / (min + length - max);
    const at = Math.max(0, Math.round(loose?.key === node.key ? loose.px : held));
    const a: Rect = row ? { ...r, w: at } : { ...r, h: at };
    const b: Rect = row
      ? { ...r, x: r.x + at + gap, w: Math.max(0, length - at) }
      : { ...r, y: r.y + at + gap, h: Math.max(0, length - at) };
    dividers.push({
      key: node.key,
      dir: node.dir,
      rect: row ? { x: r.x + at, y: r.y, w: gap, h: r.h } : { x: r.x, y: r.y + at, w: r.w, h: gap },
      length,
      min,
      max,
      at,
    });
    walk(node.a, a);
    walk(node.b, b);
  };
  walk(tree, area);
  return { rects, dividers };
}

/** Past a limit a dragged edge gives a little, less and less, and springs back when let go. */
export function softLimit(value: number, min: number, max: number): number {
  const give = (over: number) => (over * 0.55) / (1 + (over * 0.55) / 70);
  if (value < min) return min - give(min - value);
  if (value > max) return max + give(value - max);
  return value;
}

/** How close to the grid's own edge asks for the whole side. */
const EDGE = 30;
const EDGE_TOP = 14;
/** Further in than this on the main pane is its middle: back into the tabs. */
const MAIN_MIDDLE = 0.36;
/** Holds the side being shown until the pointer is clearly nearer another. */
const STICKY = 0.05;

/**
 * Where a carried panel would land with the pointer at (x, y), or null for
 * back into the tabs. `base` is the layout without it, so what's previewed
 * never moves the thing being aimed at. `tabs` is the tab lane's box.
 */
export function dropZoneAt(input: {
  base: PanelTree;
  area: Rect;
  gap: number;
  x: number;
  y: number;
  tabs: Rect;
  last?: DropZone | null;
}): DropZone | null {
  const { base, area, gap, x, y, tabs, last } = input;
  const fits = (zone: DropZone) => {
    const next = insertLeaf(base, zone, SLOT);
    return minOf(next, "row", gap) <= area.w && minOf(next, "col", gap) <= area.h ? zone : null;
  };
  // Just left of the grid is the manager's chat or the navigator: beside it.
  if (x < area.x) return x > area.x - 70 && y >= area.y && y <= area.y + area.h ? fits({ at: WHOLE, side: "left" }) : null;
  if (x >= tabs.x && x <= tabs.x + tabs.w && y >= tabs.y && y <= tabs.y + tabs.h) return null;
  if (!isLeaf(base)) {
    const side: Side | null =
      x < area.x + EDGE ? "left"
      : x > area.x + area.w - EDGE ? "right"
      : y > area.y + area.h - EDGE ? "bottom"
      : y < area.y + EDGE_TOP ? "top"
      : null;
    if (side) return fits({ at: WHOLE, side });
  }
  const { rects } = placeTree(base, area, gap);
  const half = gap / 2;
  const hit = Object.entries(rects).find(([, r]) => x >= r.x - half && x <= r.x + r.w + half && y >= r.y - half && y <= r.y + r.h + half);
  if (!hit) return null;
  const [id, r] = hit;
  const fx = (x - r.x) / r.w;
  const fy = (y - r.y) / r.h;
  const far: Record<Side, number> = { left: fx, right: 1 - fx, top: fy, bottom: 1 - fy };
  if (last?.at === id) far[last.side] -= STICKY;
  const side = (Object.keys(far) as Side[]).sort((a, b) => far[a] - far[b])[0];
  if (id === MAIN && far[side] > MAIN_MIDDLE) return null;
  return fits({ at: id, side });
}

const KINDS = new Set(["terminal", "browser", "note", "session", "file", "tasks", "usage", "tool"]);
const DEEPEST = 24;

/** A layout read back from storage: anything unreadable is dropped, never guessed at. */
export function readTree(value: unknown): PanelTree {
  const seen = new Set<string>();
  let key = 0;
  const walk = (raw: unknown, depth: number): PanelTree | null => {
    if (!raw || typeof raw !== "object" || depth > DEEPEST) return null;
    const node = raw as Record<string, unknown>;
    if (typeof node.id === "string") {
      const colon = node.id.indexOf(":");
      const known = node.id === MAIN || (colon > 0 && colon < node.id.length - 1 && KINDS.has(node.id.slice(0, colon)));
      if (!known || seen.has(node.id)) return null;
      seen.add(node.id);
      return { id: node.id };
    }
    const a = walk(node.a, depth + 1);
    const b = walk(node.b, depth + 1);
    if (!a) return b;
    if (!b) return a;
    if (node.dir !== "row" && node.dir !== "col") return null;
    const share = typeof node.share === "number" && node.share > 0 && node.share < 1 ? node.share : 0.5;
    return { key: ++key, dir: node.dir, share, a, b };
  };
  const tree = walk(value, 0);
  return tree && seen.has(MAIN) && leavesOf(tree).includes(MAIN) ? tree : onlyMain;
}
