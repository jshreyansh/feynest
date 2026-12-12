import { useBrowserCardStore } from "../stores/browserCardStore";
import { useChatDockStore } from "../stores/chatDockStore";
import { findTerminalById, useProjectStore } from "../stores/projectStore";
import { useWorkdeskViewStore, type WorkdeskMode } from "../stores/workdeskViewStore";

/**
 * Last-interacted zoom surface for Chrome-style ⌘+ / ⌘− / ⌘0 routing.
 *
 * One mental model across Canvas and Grid modes:
 *   - ⌘+ / ⌘− / ⌘0 always zooms the surface the user last clicked or is typing in.
 *   - Clicking anywhere inside a chat view (messages, task/job tray, or input)
 *     claims zoom for chat text.
 *   - Clicking anywhere inside a browser card (page, address bar, or frame)
 *     claims zoom for that browser page.
 *   - In Grid mode the canvas is hidden, so ⌘+ / ⌘− / ⌘0 / ⌘1 NEVER silently
 *     zoom the canvas behind the grid.
 */
export type ZoomSurface =
  | { kind: "chat" }
  | { kind: "browser"; cardId: string }
  | { kind: "canvas" }
  | { kind: "grid-other" };

export type ZoomResolution =
  | { kind: "chat" }
  | { kind: "browser"; cardId: string }
  | { kind: "canvas" }
  | { kind: "none" };

export interface ResolveZoomTargetInput {
  mode: WorkdeskMode;
  /** Event target or activeElement is inside `[data-chat-surface]`. */
  targetInsideChat: boolean;
  /** Event target or activeElement is inside `[data-browser-card]`. */
  targetBrowserCardId: string | null;
  /** Event target is an editable control (input, textarea, xterm, Monaco, contenteditable). */
  editableTarget: boolean;
  /** Last surface the user clicked or focused. */
  lastSurface: ZoomSurface;
  /** Whether a chat surface is currently mounted & visible on screen. */
  anyChatVisible: boolean;
  /** Full-screen Manager Chat or Sessions overlay covering Canvas/Browser. */
  fullScreenChatOverlay: boolean;
  /** Selected canvas browser card when no terminal holds focus. */
  focusedBrowserCardId: string | null;
  /** Managed browser card open in the active Grid tab, if any. */
  gridOpenBrowserCardId: string | null;
  /** Whether the active Grid tab is an Agent Chat or Past Session view. */
  gridChatTabVisible: boolean;
  /** Whether a browser card ID exists and is a managed (zoomable) webview card. */
  isManagedBrowserCard: (cardId: string) => boolean;
}

export function resolveZoomTarget(input: ResolveZoomTargetInput): ZoomResolution {
  // 1. Direct DOM focus inside any chat surface always zooms chat text —
  //    even while typing in the chat composer, question form, or approval reply.
  if (input.targetInsideChat) {
    return { kind: "chat" };
  }

  // 2. Direct DOM focus inside a managed browser card (non-editable controls
  //    like toolbar buttons or the card frame) zooms that browser page.
  if (
    !input.editableTarget &&
    input.targetBrowserCardId &&
    input.isManagedBrowserCard(input.targetBrowserCardId)
  ) {
    return { kind: "browser", cardId: input.targetBrowserCardId };
  }

  // 3. Never steal ⌘+/⌘−/⌘0 from non-chat editable controls (xterm terminals,
  //    Monaco file editor, note editors, search boxes, browser address input).
  if (input.editableTarget) {
    return { kind: "none" };
  }

  // 4. Full-screen chat or sessions view covers Canvas & Browser completely.
  if (input.fullScreenChatOverlay) {
    return { kind: "chat" };
  }

  // 5. Grid mode: the Canvas is hidden — NEVER zoom Canvas here.
  if (input.mode === "grid") {
    if (input.lastSurface.kind === "chat" && input.anyChatVisible) {
      return { kind: "chat" };
    }
    if (input.lastSurface.kind === "browser") {
      if (input.gridOpenBrowserCardId) {
        return { kind: "browser", cardId: input.gridOpenBrowserCardId };
      }
      if (input.isManagedBrowserCard(input.lastSurface.cardId)) {
        return { kind: "browser", cardId: input.lastSurface.cardId };
      }
    }
    if (input.lastSurface.kind === "grid-other") {
      // Clicking the Grid tab chrome around an open Browser or Chat tab still
      // maps to that active tab; Overview/Tasks/Notes/Terminal stays a no-op.
      if (input.gridOpenBrowserCardId) {
        return { kind: "browser", cardId: input.gridOpenBrowserCardId };
      }
      if (input.gridChatTabVisible) {
        return { kind: "chat" };
      }
      return { kind: "none" };
    }
    // Initial/fallback state when switching into Grid mode:
    if (input.gridOpenBrowserCardId) {
      return { kind: "browser", cardId: input.gridOpenBrowserCardId };
    }
    if (input.gridChatTabVisible) {
      return { kind: "chat" };
    }
    return { kind: "none" };
  }

  // 6. Canvas mode: Canvas, Browser cards, and Docked/Popped Manager Chat can
  //    all be on screen at once — honor the last surface interacted with.
  if (input.lastSurface.kind === "chat" && input.anyChatVisible) {
    return { kind: "chat" };
  }
  if (
    input.lastSurface.kind === "browser" &&
    input.isManagedBrowserCard(input.lastSurface.cardId)
  ) {
    return { kind: "browser", cardId: input.lastSurface.cardId };
  }
  if (input.lastSurface.kind === "canvas") {
    return { kind: "canvas" };
  }
  if (
    input.focusedBrowserCardId &&
    input.isManagedBrowserCard(input.focusedBrowserCardId)
  ) {
    return { kind: "browser", cardId: input.focusedBrowserCardId };
  }
  return { kind: "canvas" };
}

/**
 * Classifies a DOM element into the zoom surface it belongs to.
 * Returns `null` for transient overlays (menus, dialogs, left rail) so
 * interacting with chrome controls doesn't clobber the user's active surface.
 */
export function classifyZoomElement(el: Element | null): ZoomSurface | null {
  if (!el) return null;
  if (el.closest('[role="menu"], [role="dialog"], [role="alertdialog"]')) {
    return null;
  }
  if (el.closest("[data-chat-surface]")) {
    return { kind: "chat" };
  }
  const browserEl = el.closest("[data-browser-card]");
  if (browserEl) {
    const cardId = browserEl.getAttribute("data-browser-card");
    if (cardId) return { kind: "browser", cardId };
  }
  if (el.closest("[data-workdesk-grid]")) {
    return { kind: "grid-other" };
  }
  if (el.closest("[data-canvas-surface]")) {
    return { kind: "canvas" };
  }
  return null;
}

let lastZoomSurface: ZoomSurface = { kind: "canvas" };

export function getLastZoomSurface(): ZoomSurface {
  return lastZoomSurface;
}

export function recordZoomSurface(surface: ZoomSurface): void {
  lastZoomSurface = surface;
}

export function isManagedBrowserCardId(cardId: string): boolean {
  const card = useBrowserCardStore.getState().cards[cardId];
  return !!card && card.backend?.kind !== "connected-tab";
}

/**
 * Installs global capture-phase pointer/focus tracking plus store listeners so
 * `getLastZoomSurface()` always reflects where the user is working.
 */
export function installZoomSurfaceTracking(): () => void {
  const onPointerDown = (e: PointerEvent) => {
    const target = e.target instanceof Element ? e.target : null;
    const surface = classifyZoomElement(target);
    if (!surface) return;
    recordZoomSurface(surface);
    // Canvas handlers sometimes prevent default focus shifts on mousedown.
    // Blur any lingering chat input when the user clicks onto Canvas, Browser,
    // or another Grid pane so subsequent ⌘+ presses don't stay stuck on Chat.
    if (surface.kind !== "chat") {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.closest("[data-chat-surface]")) {
        active.blur();
      }
    }
  };

  const onFocusIn = (e: FocusEvent) => {
    const target = e.target instanceof Element ? e.target : null;
    const surface = classifyZoomElement(target);
    if (surface) recordZoomSurface(surface);
  };

  window.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("focusin", onFocusIn, true);

  let prevDockOpen = useChatDockStore.getState().open;
  const unsubDock = useChatDockStore.subscribe((state) => {
    if (state.open === prevDockOpen) return;
    prevDockOpen = state.open;
    if (state.open) {
      recordZoomSurface({ kind: "chat" });
    } else if (lastZoomSurface.kind === "chat") {
      const mode = useWorkdeskViewStore.getState().mode;
      recordZoomSurface(mode === "grid" ? { kind: "grid-other" } : { kind: "canvas" });
    }
  });

  let prevMode = useWorkdeskViewStore.getState().mode;
  let prevOpenNode = useWorkdeskViewStore.getState().openNode;
  const unsubWorkdesk = useWorkdeskViewStore.subscribe((state) => {
    if (state.mode !== prevMode) {
      prevMode = state.mode;
      if (state.mode === "canvas" && lastZoomSurface.kind === "grid-other") {
        recordZoomSurface({ kind: "canvas" });
      }
    }
    if (state.openNode !== prevOpenNode) {
      prevOpenNode = state.openNode;
      if (state.mode !== "grid") return;
      const open = state.openNode;
      if (!open) {
        recordZoomSurface({ kind: "grid-other" });
      } else if (open.kind === "browser") {
        recordZoomSurface({ kind: "browser", cardId: open.id });
      } else if (open.kind === "session") {
        recordZoomSurface({ kind: "chat" });
      } else if (open.kind === "terminal") {
        const found = findTerminalById(useProjectStore.getState().projects, open.id);
        recordZoomSurface(found?.terminal.chatMode ? { kind: "chat" } : { kind: "grid-other" });
      } else {
        recordZoomSurface({ kind: "grid-other" });
      }
    }
  });

  return () => {
    window.removeEventListener("pointerdown", onPointerDown, true);
    window.removeEventListener("focusin", onFocusIn, true);
    unsubDock();
    unsubWorkdesk();
  };
}
