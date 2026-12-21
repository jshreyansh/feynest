import { useEffect, useId, useRef, type RefObject } from "react";

export interface DismissLayerEntry {
  id: string;
  onDismiss: () => void;
  /** Return true if the DOM target belongs to this layer (or its trigger). */
  contains: (target: Node) => boolean;
  /** When false (e.g. a busy ConfirmDialog), Escape/outside-click is blocked. */
  canDismiss?: () => boolean;
  /** Whether clicking outside this layer should call onDismiss. Defaults to false. */
  dismissOnOutsideClick?: boolean;
  /** Whether pressing Escape should call onDismiss. Defaults to true. */
  dismissOnEscape?: boolean;
}

const layers: DismissLayerEntry[] = [];
let attached = false;

function onGlobalKeyDown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || layers.length === 0) return;
  const top = layers[layers.length - 1];
  if (top.dismissOnEscape === false) return;
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
  if (top.canDismiss && !top.canDismiss()) return;
  top.onDismiss();
}

function onGlobalMouseDown(event: MouseEvent): void {
  if (layers.length === 0) return;
  const target = event.target;
  if (!(target instanceof Node)) return;

  // Check from top of stack downward. If the click lands inside the topmost
  // layer, nothing dismisses. If it lands outside the topmost layer, dismiss
  // only the topmost dismissOnOutsideClick layer (so a portaled Dropdown
  // inside WirePanel or Modal never dismisses its host on click).
  const top = layers[layers.length - 1];
  if (top.contains(target)) return;
  if (!top.dismissOnOutsideClick) return;
  if (top.canDismiss && !top.canDismiss()) return;
  top.onDismiss();
}

function ensureListeners(): void {
  if (attached || typeof window === "undefined") return;
  attached = true;
  window.addEventListener("keydown", onGlobalKeyDown, true);
  window.addEventListener("mousedown", onGlobalMouseDown, true);
}

function maybeDetachListeners(): void {
  if (!attached || layers.length > 0 || typeof window === "undefined") return;
  attached = false;
  window.removeEventListener("keydown", onGlobalKeyDown, true);
  window.removeEventListener("mousedown", onGlobalMouseDown, true);
}

export function registerDismissLayer(entry: DismissLayerEntry): () => void {
  const existingIdx = layers.findIndex((l) => l.id === entry.id);
  if (existingIdx >= 0) layers.splice(existingIdx, 1);
  layers.push(entry);
  ensureListeners();

  return () => {
    const idx = layers.findIndex((l) => l.id === entry.id);
    if (idx >= 0) layers.splice(idx, 1);
    maybeDetachListeners();
  };
}

/**
 * Returns true if `target` is contained by the layer `id` OR any layer stacked
 * above it (such as a portaled Dropdown opened from inside WirePanel or Modal).
 */
export function isTargetInsideLayerOrAbove(id: string, target: Node | null): boolean {
  if (!target) return false;
  const idx = layers.findIndex((l) => l.id === id);
  if (idx < 0) return false;
  for (let i = idx; i < layers.length; i++) {
    if (layers[i].contains(target)) return true;
  }
  return false;
}

/** Returns the current stack depth (useful for tests). */
export function getDismissStackDepth(): number {
  return layers.length;
}

export function useDismissLayer({
  open,
  onDismiss,
  containerRef,
  triggerRef,
  canDismiss,
  dismissOnOutsideClick = false,
  dismissOnEscape = true,
}: {
  open: boolean;
  onDismiss: () => void;
  containerRef: RefObject<HTMLElement | null>;
  triggerRef?: RefObject<HTMLElement | null>;
  canDismiss?: () => boolean;
  dismissOnOutsideClick?: boolean;
  dismissOnEscape?: boolean;
}): string {
  const id = useId();
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const canDismissRef = useRef(canDismiss);
  canDismissRef.current = canDismiss;

  useEffect(() => {
    if (!open) return;
    return registerDismissLayer({
      id,
      onDismiss: () => onDismissRef.current(),
      contains: (target) =>
        Boolean(
          containerRef.current?.contains(target) ||
            triggerRef?.current?.contains(target),
        ),
      canDismiss: () => (canDismissRef.current ? canDismissRef.current() : true),
      dismissOnOutsideClick,
      dismissOnEscape,
    });
  }, [open, id, containerRef, triggerRef, dismissOnOutsideClick, dismissOnEscape]);

  return id;
}
