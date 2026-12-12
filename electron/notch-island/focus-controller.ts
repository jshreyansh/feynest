/**
 * Focus-Aware Silence Controller for Feynest Notch Island (T-103).
 *
 * Guarantees the core rule: "Silent in Feynest, Alive Everywhere Else".
 * - Instant hide (0ms) the moment Feynest's main window gains focus (unless
 *   presenceMode === "always" or force-summoned via hotkey/preview).
 * - Debounced show (140ms) when Feynest loses focus so fast Cmd+Tab or modal
 *   sheet transitions never cause distracting flashes.
 * - Manages compact urgent auto-peek lifecycle (5.5s default, paused on hover).
 */

import {
  computeNotchVisibility,
  DEFAULT_NOTCH_PREFS,
  type NotchPrefs,
  type NotchSurfaceState,
} from "../../shared/notch-island";

export interface FocusControllerOptions {
  blurDebounceMs?: number;
  peekDurationMs?: number;
  onSurfaceChange: (surface: NotchSurfaceState, prev: NotchSurfaceState) => void;
}

export class NotchFocusController {
  private prefs: NotchPrefs = DEFAULT_NOTCH_PREFS;
  private mainWindowFocused = true;
  private hasRunningAgents = false;
  private urgentCount = 0;
  private expanded = false;
  private peeking = false;
  private forceVisible = false;
  private hovering = false;
  private surface: NotchSurfaceState = "hidden";

  private blurTimer: ReturnType<typeof setTimeout> | null = null;
  private peekTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly blurDebounceMs: number;
  private readonly peekDurationMs: number;
  private readonly onSurfaceChange: (surface: NotchSurfaceState, prev: NotchSurfaceState) => void;

  constructor(options: FocusControllerOptions) {
    this.blurDebounceMs = options.blurDebounceMs ?? 140;
    this.peekDurationMs = options.peekDurationMs ?? 5500;
    this.onSurfaceChange = options.onSurfaceChange;
  }

  getSurface(): NotchSurfaceState {
    return this.surface;
  }

  getPrefs(): NotchPrefs {
    return this.prefs;
  }

  isMainWindowFocused(): boolean {
    return this.mainWindowFocused;
  }

  isExpanded(): boolean {
    return this.expanded;
  }

  setPrefs(prefs: NotchPrefs): void {
    this.prefs = prefs;
    if (!prefs.enabled) {
      this.expanded = false;
      this.peeking = false;
      this.forceVisible = false;
      this.clearTimers();
    }
    this.recompute();
  }

  /** Called when Feynest's main BrowserWindow gains or loses focus. */
  setMainWindowFocused(focused: boolean): void {
    if (this.blurTimer) {
      clearTimeout(this.blurTimer);
      this.blurTimer = null;
    }

    if (focused) {
      this.mainWindowFocused = true;
      // Returning to Feynest immediately dismisses transient expanded/peek states
      // unless presenceMode is "always" (where the user explicitly keeps the notch up).
      if (this.prefs.presenceMode !== "always") {
        this.expanded = false;
        this.peeking = false;
        this.forceVisible = false;
        this.clearPeekTimer();
      }
      this.recompute();
      return;
    }

    // Debounce blur so quick window-sheet or Cmd+Tab transitions don't flicker.
    this.blurTimer = setTimeout(() => {
      this.blurTimer = null;
      this.mainWindowFocused = false;
      this.recompute();
    }, this.blurDebounceMs);
  }

  /** Updates live agent & urgent counts; triggers urgent auto-peek on new asks while away. */
  setActivity(hasRunningAgents: boolean, urgentCount: number, hasNewUrgentItem: boolean): void {
    this.hasRunningAgents = hasRunningAgents;
    this.urgentCount = urgentCount;

    if (urgentCount === 0 && this.peeking) {
      this.peeking = false;
      this.clearPeekTimer();
    } else if (
      hasNewUrgentItem &&
      urgentCount > 0 &&
      this.prefs.enabled &&
      this.prefs.urgentPeek &&
      !this.expanded &&
      (!this.mainWindowFocused || this.prefs.presenceMode === "always")
    ) {
      this.triggerPeek();
    }

    this.recompute();
  }

  setExpanded(expanded: boolean, options?: { forceVisible?: boolean }): void {
    this.expanded = expanded;
    if (expanded) {
      this.peeking = false;
      this.clearPeekTimer();
      if (options?.forceVisible) this.forceVisible = true;
    } else {
      this.forceVisible = false;
    }
    this.recompute();
  }

  /** Toggles drawer open/closed (used by global hotkey & Settings Preview button). */
  toggleDrawer(forceVisible = true): boolean {
    if (!this.prefs.enabled) return false;
    if (this.expanded) {
      this.setExpanded(false);
      return false;
    }
    this.setExpanded(true, { forceVisible });
    return true;
  }

  /** Opens drawer forcefully even while Feynest is focused (hotkey / Preview). */
  summonDrawer(): void {
    if (!this.prefs.enabled) return;
    this.setExpanded(true, { forceVisible: true });
  }

  dismissPeek(): void {
    this.peeking = false;
    this.clearPeekTimer();
    this.recompute();
  }

  setHovering(hovering: boolean): void {
    this.hovering = hovering;
    if (hovering && this.peekTimer) {
      clearTimeout(this.peekTimer);
      this.peekTimer = null;
    } else if (!hovering && this.peeking) {
      this.armPeekTimer();
    }
  }

  dispose(): void {
    this.clearTimers();
  }

  private triggerPeek(): void {
    this.peeking = true;
    if (!this.hovering) this.armPeekTimer();
  }

  private armPeekTimer(): void {
    this.clearPeekTimer();
    this.peekTimer = setTimeout(() => {
      this.peekTimer = null;
      this.peeking = false;
      this.recompute();
    }, this.peekDurationMs);
  }

  private clearPeekTimer(): void {
    if (this.peekTimer) {
      clearTimeout(this.peekTimer);
      this.peekTimer = null;
    }
  }

  private clearTimers(): void {
    if (this.blurTimer) {
      clearTimeout(this.blurTimer);
      this.blurTimer = null;
    }
    this.clearPeekTimer();
  }

  private recompute(): void {
    const next = computeNotchVisibility({
      prefs: this.prefs,
      mainWindowFocused: this.mainWindowFocused,
      hasRunningAgents: this.hasRunningAgents,
      urgentCount: this.urgentCount,
      expanded: this.expanded,
      peeking: this.peeking,
      forceVisible: this.forceVisible,
    });
    if (next !== this.surface) {
      const prev = this.surface;
      this.surface = next;
      this.onSurfaceChange(next, prev);
    }
  }
}
