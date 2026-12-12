/**
 * Pure data contracts and layout helpers for Manager <-> User canvas co-navigation,
 * guided walkthroughs, Clicky-style pointer spotlights, clickable chat jump links,
 * note search, and undoable canvas organization (T-100).
 *
 * Shared across Electron main, feynest-bridge, and the React renderer — zero Node
 * or Electron imports.
 */

export type CanvasGuideNodeKind =
  | "note"
  | "terminal"
  | "browser"
  | "file"
  | "drawing"
  | "section";

export type CanvasFocusMode = "canvas" | "open";

export type CanvasArrangeLayout = "row" | "column" | "grid" | "cluster";

export type CanvasArrangeScope =
  | "notes"
  | "terminals"
  | "browsers"
  | "drawings"
  | "files"
  | "all";

export interface CanvasGuideRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CanvasTourStopInput {
  id: string;
  kind?: CanvasGuideNodeKind;
  mode?: CanvasFocusMode;
  title?: string;
  note?: string;
  callout?: string;
}

export interface ArrangeItem {
  id: string;
  kind: CanvasGuideNodeKind;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ArrangedPlacement {
  id: string;
  kind: CanvasGuideNodeKind;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ParsedFeynestLink {
  action: "focus" | "open";
  id: string;
  kind?: CanvasGuideNodeKind;
}

export interface CanvasNoteLike {
  id: string;
  title: string;
  text: string;
}

export interface CanvasNoteSearchHit {
  id: string;
  title: string;
  snippet: string;
}

const VALID_NODE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * Parses internal Feynest canvas jump links embedded in chat markdown:
 * - `feynest://focus/<id>` (flies canvas camera + spotlight to the item)
 * - `feynest://open/<id>`  (opens a note/file/terminal as tab or page)
 * - `feynest://note/<id>`  (opens a note directly)
 */
export function parseFeynestLink(href: string): ParsedFeynestLink | null {
  if (typeof href !== "string") return null;
  const trimmed = href.trim();
  const match = /^feynest:\/\/(focus|open|note)\/([^/?#]+)(?:\?([^#]*))?$/i.exec(trimmed);
  if (!match) return null;
  const verb = match[1].toLowerCase();
  let rawId: string;
  try {
    rawId = decodeURIComponent(match[2]).trim();
  } catch {
    return null;
  }
  if (!rawId || !VALID_NODE_ID.test(rawId)) return null;

  let kind: CanvasGuideNodeKind | undefined;
  if (verb === "note") {
    kind = "note";
  } else if (match[3]) {
    const params = new URLSearchParams(match[3]);
    const k = params.get("kind");
    if (
      k === "note" ||
      k === "terminal" ||
      k === "browser" ||
      k === "file" ||
      k === "drawing" ||
      k === "section"
    ) {
      kind = k;
    }
  }

  return {
    action: verb === "focus" ? "focus" : "open",
    id: rawId,
    ...(kind ? { kind } : {}),
  };
}

/**
 * Deterministic, non-overlapping layout engine for `arrange_nodes`.
 * Preserves relative top-to-bottom / left-to-right reading order unless
 * `layout === "cluster"`, which groups by kind (terminals, browsers, notes,
 * files, drawings, sections) in stacked rows.
 */
export function computeArrangedPositions(
  items: readonly ArrangeItem[],
  options: {
    layout: CanvasArrangeLayout;
    origin?: { x: number; y: number };
    gap?: number;
    columns?: number;
  },
): ArrangedPlacement[] {
  if (items.length === 0) return [];

  const gap = Number.isFinite(options.gap) ? Math.max(16, Math.min(400, Math.round(options.gap!))) : 48;
  const snap = (v: number) => Math.round(v / 10) * 10;

  // Anchor at explicit origin, or at the top-left of the existing items' bounding box.
  const minX = Math.min(...items.map((i) => i.x));
  const minY = Math.min(...items.map((i) => i.y));
  const originX = snap(options.origin?.x ?? minX);
  const originY = snap(options.origin?.y ?? minY);

  const byReadingOrder = [...items].sort((a, b) => (Math.abs(a.y - b.y) > 40 ? a.y - b.y : a.x - b.x));

  if (options.layout === "row") {
    let cursorX = originX;
    return byReadingOrder.map((item) => {
      const placed: ArrangedPlacement = {
        id: item.id,
        kind: item.kind,
        x: snap(cursorX),
        y: originY,
        w: item.w,
        h: item.h,
      };
      cursorX += item.w + gap;
      return placed;
    });
  }

  if (options.layout === "column") {
    let cursorY = originY;
    return byReadingOrder.map((item) => {
      const placed: ArrangedPlacement = {
        id: item.id,
        kind: item.kind,
        x: originX,
        y: snap(cursorY),
        w: item.w,
        h: item.h,
      };
      cursorY += item.h + gap;
      return placed;
    });
  }

  if (options.layout === "cluster") {
    const kindOrder: readonly CanvasGuideNodeKind[] = [
      "terminal",
      "browser",
      "note",
      "file",
      "drawing",
      "section",
    ];
    const placements: ArrangedPlacement[] = [];
    let cursorY = originY;
    for (const kind of kindOrder) {
      const group = byReadingOrder.filter((i) => i.kind === kind);
      if (group.length === 0) continue;
      let cursorX = originX;
      let rowHeight = 0;
      for (const item of group) {
        placements.push({
          id: item.id,
          kind: item.kind,
          x: snap(cursorX),
          y: snap(cursorY),
          w: item.w,
          h: item.h,
        });
        cursorX += item.w + gap;
        rowHeight = Math.max(rowHeight, item.h);
      }
      cursorY += rowHeight + Math.round(gap * 1.4);
    }
    return placements;
  }

  // Default: "grid"
  const cols =
    typeof options.columns === "number" && Number.isFinite(options.columns) && options.columns >= 1
      ? Math.min(12, Math.floor(options.columns))
      : Math.max(1, Math.ceil(Math.sqrt(byReadingOrder.length)));

  const placements: ArrangedPlacement[] = [];
  let cursorY = originY;
  for (let rowStart = 0; rowStart < byReadingOrder.length; rowStart += cols) {
    const row = byReadingOrder.slice(rowStart, rowStart + cols);
    let cursorX = originX;
    let rowHeight = 0;
    for (const item of row) {
      placements.push({
        id: item.id,
        kind: item.kind,
        x: snap(cursorX),
        y: snap(cursorY),
        w: item.w,
        h: item.h,
      });
      cursorX += item.w + gap;
      rowHeight = Math.max(rowHeight, item.h);
    }
    cursorY += rowHeight + gap;
  }
  return placements;
}

/**
 * Computes a clean padded bounding box for a `BoardSection` that encloses all
 * target rects with extra top headroom for the section title bar.
 */
export function computeSectionBounds(
  rects: readonly CanvasGuideRect[],
  padding = 56,
): CanvasGuideRect {
  if (rects.length === 0) {
    return { x: 0, y: 0, w: 480, h: 320 };
  }
  const pad = Math.max(24, Math.min(200, Math.round(padding)));
  const topHeader = 32;
  const minX = Math.min(...rects.map((r) => r.x));
  const minY = Math.min(...rects.map((r) => r.y));
  const maxX = Math.max(...rects.map((r) => r.x + r.w));
  const maxY = Math.max(...rects.map((r) => r.y + r.h));
  const snap = (v: number) => Math.round(v / 10) * 10;
  const x = snap(minX - pad);
  const y = snap(minY - pad - topHeader);
  const w = Math.max(280, snap(maxX - minX + pad * 2));
  const h = Math.max(200, snap(maxY - minY + pad * 2 + topHeader));
  return { x, y, w, h };
}

/**
 * Case-insensitive multi-word search across canvas notes (title + body).
 * Returns matches with a concise single-line snippet.
 */
export function searchCanvasNotes(
  notes: readonly CanvasNoteLike[],
  query: string,
): CanvasNoteSearchHit[] {
  const words = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return [];

  const hits: CanvasNoteSearchHit[] = [];
  for (const note of notes) {
    const haystack = `${note.title}\n${note.text}`.toLowerCase();
    if (!words.every((w) => haystack.includes(w))) continue;
    const lines = note.text
      .split(/\r?\n/)
      .map((l) => l.replace(/^#+\s*/, "").trim())
      .filter(Boolean);
    const bodyLine =
      lines.find((l, i) => i > 0 && words.some((w) => l.toLowerCase().includes(w))) ??
      lines[1] ??
      "";
    hits.push({
      id: note.id,
      title: note.title,
      snippet: bodyLine.slice(0, 120),
    });
  }
  return hits;
}
