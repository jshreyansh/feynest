import { useCallback, useSyncExternalStore } from "react";
import { useCanvasStore } from "../stores/canvasStore";
import { rectsIntersect, visibleWorldRect, type WorldRect } from "./browserMountOrder";

function subscribe(changed: () => void): () => void {
  const stop = useCanvasStore.subscribe(changed);
  window.addEventListener("resize", changed);
  return () => {
    stop();
    window.removeEventListener("resize", changed);
  };
}

/** Whether a rectangle on the canvas is on screen, or just off it. Only crossing the edge re-renders. */
export function useNearScreen(rect: WorldRect | undefined): boolean {
  const { x = 0, y = 0, w = 0, h = 0 } = rect ?? {};
  const read = useCallback(
    () => rectsIntersect(visibleWorldRect(useCanvasStore.getState().viewport, window.innerWidth, window.innerHeight), { x, y, w, h }),
    [x, y, w, h],
  );
  return useSyncExternalStore(subscribe, read);
}
