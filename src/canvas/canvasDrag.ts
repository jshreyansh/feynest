/**
 * While something on the canvas is being dragged (a tile, a drawing, a box
 * being drawn, a section's edge), a browser's page doesn't take the pointer:
 * a drag crossing one lost its moves, and its release, to the page.
 */
let running = 0;
const listeners = new Set<(active: boolean) => void>();

function notify(active: boolean): void {
  for (const listener of [...listeners]) {
    listener(active);
  }
}

export function isCanvasDragActive(): boolean {
  return running > 0;
}

export function subscribeCanvasDrag(listener: (active: boolean) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** A drag began; call what it returns when it ends. It ends itself if the window loses the mouse. */
export function beginCanvasDrag(): () => void {
  let over = false;
  const wasActive = running > 0;
  running += 1;
  if (typeof document !== "undefined") {
    document.body.classList.add("tc-canvas-dragging");
  }
  if (!wasActive) notify(true);
  const end = () => {
    if (over) return;
    over = true;
    running = Math.max(0, running - 1);
    if (typeof window !== "undefined") {
      window.removeEventListener("blur", end);
    }
    if (running === 0) {
      if (typeof document !== "undefined") {
        document.body.classList.remove("tc-canvas-dragging");
      }
      notify(false);
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("blur", end);
  }
  return end;
}
