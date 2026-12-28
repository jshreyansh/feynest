import { memo, Suspense, useMemo } from "react";
import { useStore } from "@xyflow/react";
import { useBoardStore, selectedBoardElements } from "../stores/boardStore";
import { useBrowserCardStore } from "../stores/browserCardStore";
import type { BoardElement } from "../types/board";
import { bounds, inside, isBlock, type Point } from "./boardModel";
import { boardTargetLookup, collectTileRects, publishTileRects } from "./boardTargets";
import { useBoardDraft } from "./boardDraft";
import { useBoardActivitySignal } from "./boardActivitySignal";
import { createRegisteredLazyView, useMountOnceOpened } from "../components/lazyViewHelper";
import "./board.css";

const LazyBoardLayer = createRegisteredLazyView("board", () =>
  import("./BoardLayerImpl").then((m) => ({ default: m.BoardLayer })),
);

/** Every tile of the canvas, browsers too, for arrows, sections and lining up. */
function useTilePublisher(): void {
  const nodes = useStore((s) => s.nodes);
  const cards = useBrowserCardStore((s) => s.cards);
  useMemo(() => {
    const rects = collectTileRects(nodes, cards);
    publishTileRects(rects);
    return rects;
  }, [nodes, cards]);
}

export const BoardLayer = memo(function BoardLayer() {
  useTilePublisher();
  const hasElements = useBoardStore((s) => s.elements.length > 0);
  const hasTool = useBoardStore((s) => s.tool !== null);
  const hasEditing = useBoardStore((s) => s.editingId !== null);
  const hasDraft = useBoardDraft((s) => s.draft !== null);
  const hasSignal = useBoardActivitySignal((s) => s.active);
  const mounted = useMountOnceOpened(
    hasElements || hasTool || hasEditing || hasDraft || hasSignal,
  );
  if (!mounted) return null;
  return (
    <Suspense fallback={null}>
      <LazyBoardLayer />
    </Suspense>
  );
});

/** Whether a point is on a board element (for the canvas's own double-click). */
export function boardElementAt(p: Point): BoardElement | null {
  const els = useBoardStore.getState().elements;
  const lookup = boardTargetLookup(els);
  for (let i = els.length - 1; i >= 0; i--) {
    const e = els[i];
    if (isBlock(e) || e.type === "text") if (inside(bounds(e, lookup), p)) return e;
  }
  return null;
}

/** Re-export for callers that only need the current selection. */
export { selectedBoardElements };
