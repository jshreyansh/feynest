/**
 * Main-window open/ready state tracker (Featherweight v0.67).
 *
 * Regression fix for v0.66.0: Electron's `webContents.on("did-start-loading")`
 * fires for subframe, iframe, `<webview>`, and resource loads inside the main
 * window, whereas `did-finish-load` only fires for main-frame document loads.
 * Tying `isMainWindowOpen()` to `did-start-loading` permanently flipped the
 * window state to `"closed"` after the first subframe load — causing the
 * closed-window fail-closed approval guard to downgrade Antigravity/Claude/Codex
 * out of Full Access while the desktop window was open in front of the user.
 *
 * Only real main-frame cross-document navigations (`did-start-navigation` with
 * `isMainFrame && !isSameDocument`), renderer crashes (`render-process-gone`),
 * window close, and disposable-window teardown may mark the window closed.
 */

export interface MainWindowOpenCallbacks {
  /** Fired only when the effective open state transitions (`true -> false` or `false -> true`). */
  onChange?: (open: boolean) => void;
}

export class MainWindowOpenTracker {
  private windowAlive: (() => boolean) | null = null;
  private rendererReady = false;
  private lastReportedOpen = false;

  constructor(private readonly callbacks: MainWindowOpenCallbacks = {}) {}

  /** Returns true iff a live, non-crashed main BrowserWindow has finished loading its main document. */
  isOpen(): boolean {
    return Boolean(this.rendererReady && this.windowAlive && this.windowAlive());
  }

  /** Attaches a newly created BrowserWindow lifecycle predicate (resets ready until `did-finish-load`). */
  attachWindow(windowAlive: () => boolean): void {
    this.windowAlive = windowAlive;
    this.rendererReady = false;
    this.syncTransition();
  }

  /**
   * Handles Electron `webContents.on("did-start-navigation", details)`.
   * Subframe and same-document navigations NEVER mark the main window closed.
   */
  onDidStartNavigation(details: { isMainFrame: boolean; isSameDocument: boolean }): boolean {
    if (!details.isMainFrame || details.isSameDocument) return false;
    this.rendererReady = false;
    return this.syncTransition();
  }

  /** Handles Electron `webContents.on("did-finish-load")`. */
  onDidFinishLoad(): boolean {
    if (!this.windowAlive || !this.windowAlive()) {
      this.rendererReady = false;
      return this.syncTransition();
    }
    this.rendererReady = true;
    return this.syncTransition();
  }

  /** Handles Electron `webContents.on("render-process-gone")`. */
  onRenderProcessGone(): boolean {
    this.rendererReady = false;
    return this.syncTransition();
  }

  /** Handles BrowserWindow `"closed"` or disposable-window disposal. */
  onWindowClosed(): boolean {
    this.windowAlive = null;
    this.rendererReady = false;
    return this.syncTransition();
  }

  private syncTransition(): boolean {
    const next = this.isOpen();
    if (next === this.lastReportedOpen) return false;
    this.lastReportedOpen = next;
    this.callbacks.onChange?.(next);
    return true;
  }
}
