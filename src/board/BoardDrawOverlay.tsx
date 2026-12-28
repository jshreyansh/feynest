import { lazy, memo, Suspense } from "react";
import { useBoardStore } from "../stores/boardStore";

const LazyBoardDrawOverlay = lazy(() =>
  import("./BoardDrawOverlayImpl").then((m) => ({ default: m.BoardDrawOverlay })),
);

export const BoardDrawOverlay = memo(function BoardDrawOverlay() {
  const active = useBoardStore((s) => s.tool !== null);
  if (!active) return null;
  return (
    <Suspense fallback={null}>
      <LazyBoardDrawOverlay />
    </Suspense>
  );
});
