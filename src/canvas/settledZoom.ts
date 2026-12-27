import { useSyncExternalStore } from "react";
import { useCanvasStore } from "../stores/canvasStore";

/**
 * The canvas's zoom once it stops changing. For things sized to stay the
 * same on screen that nobody can use mid-zoom (a tile's resize zones): they
 * re-render once when the zoom ends, not on every frame of it.
 */
export const ZOOM_SETTLE_MS = 100;

let settled = useCanvasStore.getState().viewport.scale;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

useCanvasStore.subscribe((s, prev) => {
  if (s.viewport.scale === prev.viewport.scale) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    const scale = useCanvasStore.getState().viewport.scale;
    if (scale === settled) return;
    settled = scale;
    for (const changed of listeners) changed();
  }, ZOOM_SETTLE_MS);
});

const subscribe = (changed: () => void) => {
  listeners.add(changed);
  return () => listeners.delete(changed);
};
const read = () => settled;

export function useSettledZoom(): number {
  return useSyncExternalStore(subscribe, read);
}
