/**
 * Shared spatial / code mark contract used across:
 * - Phase 1: In-app GitHub Bug Reporter (pixel covers, brush, circle annotations)
 * - Phase 2: Persistent Diff Line Notes (anchored file + line range + quote)
 * - Phase 3: Proof Lens (circled visual promise at a stated viewport width)
 *
 * Coordinates on visual marks are normalized 0..1 relative to the marked surface
 * so marks stay faithful across Retina scales and resizes.
 */

export interface MarkPoint {
  /** Normalized 0..1 X coordinate. */
  x: number;
  /** Normalized 0..1 Y coordinate. */
  y: number;
}

export interface MarkBox {
  /** Normalized 0..1 left edge. */
  x: number;
  /** Normalized 0..1 top edge. */
  y: number;
  /** Normalized 0..1 width. */
  w: number;
  /** Normalized 0..1 height. */
  h: number;
}

export type CoverReason = "typed" | "content" | "page" | "locked" | "you";

export type VisualMark =
  | {
      id?: string;
      kind: "cover";
      box: MarkBox;
      why: CoverReason;
      /** Locked covers (e.g. blind sign-in / protected page) cannot be lifted by the user. */
      locked?: boolean;
      label?: string;
    }
  | {
      id?: string;
      kind: "brush";
      points: MarkPoint[];
      /** Normalized width relative to surface short edge (0.005..0.15). */
      width: number;
    }
  | {
      id?: string;
      kind: "circle";
      points: MarkPoint[];
    };

export type DiffSide = "old" | "new" | "context";

export interface DiffLineMark {
  id: string;
  kind: "diff-line";
  /** Repo-relative path. */
  filePath: string;
  side: DiffSide;
  startLine: number;
  endLine: number;
  /** Exact source text of the marked lines at the time the note was written. */
  snippet: string;
  /** Diff identity (commit/worktree hash) when created. */
  diffFingerprint: string;
  /** User's note text attached to these lines. */
  note: string;
  /** Optional target agent terminal id. */
  targetTerminalId?: string | null;
  createdAt: number;
  /** Set when delivered to an agent. */
  deliveredAt?: number | null;
}

export type Mark = VisualMark | DiffLineMark;

/** Clamp a normalized 0..1 box strictly inside the surface. */
export function clampMarkBox(box: MarkBox): MarkBox {
  const x = Math.max(0, Math.min(1, Number.isFinite(box.x) ? box.x : 0));
  const y = Math.max(0, Math.min(1, Number.isFinite(box.y) ? box.y : 0));
  const w = Math.max(0, Math.min(1 - x, Number.isFinite(box.w) ? box.w : 0));
  const h = Math.max(0, Math.min(1 - y, Number.isFinite(box.h) ? box.h : 0));
  return { x, y, w, h };
}

/** Union two normalized boxes (used to union pre- and post-capture sensitive rects). */
export function unionMarkBoxes(a: MarkBox, b: MarkBox): MarkBox {
  const ca = clampMarkBox(a);
  const cb = clampMarkBox(b);
  const x1 = Math.min(ca.x, cb.x);
  const y1 = Math.min(ca.y, cb.y);
  const x2 = Math.max(ca.x + ca.w, cb.x + cb.w);
  const y2 = Math.max(ca.y + ca.h, cb.y + cb.h);
  return clampMarkBox({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
}

/**
 * Resolves a saved DiffLineMark against the current file lines.
 * Follows an exact multi-line match if the lines moved; never guesses on fuzzy edits.
 */
export function relocateDiffLineMark(
  mark: Pick<DiffLineMark, "startLine" | "endLine" | "snippet">,
  currentLines: readonly string[],
): { status: "exact" | "moved" | "changed"; startLine: number; endLine: number } {
  const needle = mark.snippet.split("\n");
  const len = needle.length;
  if (len === 0 || currentLines.length < len) {
    return { status: "changed", startLine: mark.startLine, endLine: mark.endLine };
  }
  const matchesAt = (zeroIdx: number): boolean => {
    if (zeroIdx < 0 || zeroIdx + len > currentLines.length) return false;
    for (let i = 0; i < len; i++) {
      if (currentLines[zeroIdx + i] !== needle[i]) return false;
    }
    return true;
  };
  const origIdx = mark.startLine - 1;
  if (matchesAt(origIdx)) {
    return { status: "exact", startLine: mark.startLine, endLine: mark.startLine + len - 1 };
  }
  // Search nearest exact match first.
  let bestIdx = -1;
  let bestDist = Infinity;
  for (let i = 0; i <= currentLines.length - len; i++) {
    if (matchesAt(i)) {
      const d = Math.abs(i - origIdx);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
  }
  if (bestIdx >= 0) {
    return { status: "moved", startLine: bestIdx + 1, endLine: bestIdx + len };
  }
  return { status: "changed", startLine: mark.startLine, endLine: mark.endLine };
}
