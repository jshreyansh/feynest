/**
 * macOS Feynest Notch Island Window & IPC Coordinator (T-103).
 *
 * Manages:
 * - Auxiliary transparent non-focus-stealing panel BrowserWindow (`notch.html`)
 * - Hardware notch vs notchless display geometry + live repositioning
 * - Focus-Aware Silence Engine (`NotchFocusController`)
 * - Coalesced snapshot pushing from `NotchAggregator`
 * - Global shortcut (`Control+Alt+Space` drawer toggle)
 * - Strictly validated, sender-checked IPC handlers behind `window.feynest.notch`
 */

import path from "node:path";
import {
  BrowserWindow,
  globalShortcut,
  ipcMain,
  powerMonitor,
  screen,
  type IpcMainInvokeEvent,
} from "electron";
import {
  computeNotchCanvasBounds,
  computeNotchShapeMetrics,
  DEFAULT_NOTCH_PREFS,
  sanitizeNotchPrefs,
  type NotchDisplayGeometry,
  type NotchDrawerTab,
  type NotchJumpTarget,
  type NotchPrefs,
  type NotchSnapshot,
  type NotchSurfaceState,
  type NotchSwitchAccountResult,
} from "../../shared/notch-island";
import { isValidAccountId } from "../../shared/accounts";
import { CHAT_ANSWER_LIMITS, type ApprovalDecision, type ChatAnswers, type SettleAskResult } from "../../shared/chat-events";
import { isBrowserAnswer } from "../../shared/browser-permission";
import { NotchFocusController } from "./focus-controller";
import { buildDisplayTopologyKey, NativeScreenProber } from "./native-screen-probe";
import { resolveTargetNotchGeometry } from "./notch-geometry";
import type { NotchAggregator } from "./notch-aggregator";

const APPROVAL_DECISIONS = new Set<ApprovalDecision>(["allow_once", "allow_always", "deny"]);
const DRAWER_TABS = new Set<NotchDrawerTab>(["manager", "agents", "inbox", "usage"]);
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export interface NotchIslandControllerDeps {
  aggregator: NotchAggregator;
  getMainWindow: () => BrowserWindow | null;
  preloadPath: string;
  devServerUrl?: string;
  prodHtmlPath: string;
  /** Switches the harness default (or active Antigravity slot) from Notch. */
  switchDefaultAccount?: (
    accountId: string,
  ) => Promise<NotchSwitchAccountResult> | NotchSwitchAccountResult;
  log?: (line: string) => void;
}

export class NotchIslandController {
  private win: BrowserWindow | null = null;
  private ready = false;
  private interactiveFocus = false;
  private pinned = false;
  private cursorEnteredOpenIsland = false;
  private suppressBlurCollapseUntil = 0;
  private mousePassThrough = true;
  private activeTab: NotchDrawerTab = "manager";
  private miniChatTerminalId: string | null = null;
  private geometry: NotchDisplayGeometry;
  private lastSnapshot: NotchSnapshot | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private displayRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private cursorTimer: ReturnType<typeof setInterval> | null = null;
  private hoverOpenTimer: ReturnType<typeof setTimeout> | null = null;
  private hoverCloseTimer: ReturnType<typeof setTimeout> | null = null;
  private cursorDisplayCandidateId: number | null = null;
  private cursorDisplaySince = 0;
  private onDisplayChangeListener: (() => void) | null = null;
  private onWakeListener: (() => void) | null = null;
  private disposed = false;
  private shortcutsRegistered = false;
  private readonly nativeProber: NativeScreenProber;
  private readonly focusController: NotchFocusController;

  constructor(private readonly deps: NotchIslandControllerDeps) {
    this.nativeProber = new NativeScreenProber(deps.log);
    this.focusController = new NotchFocusController({
      onSurfaceChange: (surface) => this.applySurface(surface),
    });
    this.geometry = this.safeGeometry();
  }

  private safeGeometry(options?: {
    cursorDisplayId?: number | null;
    preferredDisplayId?: number | null;
  }): NotchDisplayGeometry {
    try {
      const topologyKey = buildDisplayTopologyKey(screen.getAllDisplays());
      return resolveTargetNotchGeometry(this.focusController.getPrefs().displayMode, {
        cursorDisplayId: options?.cursorDisplayId,
        preferredDisplayId: options?.preferredDisplayId,
        nativeMap: this.nativeProber.getCached(topologyKey),
      });
    } catch {
      return {
        displayId: 0,
        hasNotch: false,
        notchWidth: 0,
        notchHeight: 0,
        notchCenterOffset: 0,
        menuBarHeight: 24,
        barHeight: 24,
        source: "heuristic",
        displayBounds: { x: 0, y: 0, width: 1440, height: 900 },
        scaleFactor: 2,
      };
    }
  }

  /** Initializes display listeners, native NSScreen probe, shortcuts, and IPC handlers. */
  start(): void {
    this.registerIpc();
    if (process.platform !== "darwin") return;

    this.geometry = this.safeGeometry();
    this.createWindow();
    this.registerShortcuts();

    this.onDisplayChangeListener = () => {
      // Immediately reconcile against Electron display bounds, then run debounced native probe.
      this.reconcileGeometry();
      this.scheduleNativeProbe(false);
    };
    this.onWakeListener = () => {
      this.scheduleNativeProbe(true);
    };

    screen.on("display-metrics-changed", this.onDisplayChangeListener);
    screen.on("display-added", this.onDisplayChangeListener);
    screen.on("display-removed", this.onDisplayChangeListener);
    powerMonitor.on("resume", this.onWakeListener);
    powerMonitor.on("unlock-screen", this.onWakeListener);

    this.pushSnapshotNow();
    void this.probeAndRefreshDisplays(true);
  }

  /** Attaches focus/blur/visibility listeners to the main Feynest BrowserWindow. */
  attachMainWindow(mainWin: BrowserWindow): void {
    if (process.platform !== "darwin") return;
    this.focusController.setMainWindowFocused(mainWin.isFocused() && mainWin.isVisible());

    mainWin.on("focus", () => {
      this.focusController.setMainWindowFocused(true);
    });
    mainWin.on("blur", () => {
      // If blur happened because the user clicked into the Notch window itself, keep silent rule accurate.
      if (this.win && !this.win.isDestroyed() && this.win.isFocused()) return;
      this.focusController.setMainWindowFocused(false);
    });
    mainWin.on("hide", () => {
      this.focusController.setMainWindowFocused(false);
    });
    mainWin.on("minimize", () => {
      this.focusController.setMainWindowFocused(false);
    });
    mainWin.on("show", () => {
      if (mainWin.isFocused()) this.focusController.setMainWindowFocused(true);
    });
    mainWin.on("closed", () => {
      this.focusController.setMainWindowFocused(false);
    });
  }

  /** Notifies the island that underlying agent/task/browser state changed (coalesced). */
  notifyDataChanged(urgent = false): void {
    if (this.disposed || process.platform !== "darwin") return;
    if (urgent) {
      if (this.refreshTimer) {
        clearTimeout(this.refreshTimer);
        this.refreshTimer = null;
      }
      this.pushSnapshotNow();
      return;
    }
    if (this.refreshTimer) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      this.pushSnapshotNow();
    }, 65);
  }

  dispose(): void {
    this.disposed = true;
    this.stopCursorWatch();
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    if (this.displayRefreshTimer) {
      clearTimeout(this.displayRefreshTimer);
      this.displayRefreshTimer = null;
    }
    if (this.onDisplayChangeListener) {
      screen.removeListener("display-metrics-changed", this.onDisplayChangeListener);
      screen.removeListener("display-added", this.onDisplayChangeListener);
      screen.removeListener("display-removed", this.onDisplayChangeListener);
      this.onDisplayChangeListener = null;
    }
    if (this.onWakeListener) {
      powerMonitor.removeListener("resume", this.onWakeListener);
      powerMonitor.removeListener("unlock-screen", this.onWakeListener);
      this.onWakeListener = null;
    }
    this.focusController.dispose();
    if (this.shortcutsRegistered) {
      try {
        globalShortcut.unregister("Control+Alt+Space");
      } catch {
        // App may already be quitting.
      }
      this.shortcutsRegistered = false;
    }
    if (this.win && !this.win.isDestroyed()) {
      this.win.destroy();
    }
    this.win = null;
  }

  private createWindow(): void {
    if (this.win && !this.win.isDestroyed()) return;
    // Fixed transparent canvas anchored flush at y = displayBounds.y (Sikemux-style).
    // Never jump-resizes the OS window; the single black island shape spring-morphs smoothly in CSS.
    const bounds = computeNotchCanvasBounds(this.geometry);

    const win = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      show: false,
      focusable: false,
      acceptFirstMouse: true,
      // Required on macOS so AppKit's constrainFrameRect does not push y = 0 below the menu bar.
      enableLargerThanScreen: true,
      type: "panel",
      webPreferences: {
        preload: this.deps.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    win.setAlwaysOnTop(true, "screen-saver", 1);
    win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    // Start click-through everywhere until cursor enters the drawn black island shape.
    win.setIgnoreMouseEvents(true, { forward: true });
    this.mousePassThrough = true;
    // Re-apply bounds after elevating level so macOS keeps y=0 flush with the hardware notch.
    win.setBounds(bounds, false);

    win.webContents.on("did-finish-load", () => {
      this.ready = true;
      this.pushSnapshotNow();
      this.applySurface(this.focusController.getSurface());
    });

    win.on("blur", () => {
      if (Date.now() < this.suppressBlurCollapseUntil) return;
      if (this.interactiveFocus) {
        this.interactiveFocus = false;
        try {
          win.setFocusable(false);
        } catch {
          // Ignore macOS panel focus transition race.
        }
      }
      // If the user clicked outside onto another app while the drawer was open, unpin and collapse.
      if (this.focusController.isExpanded()) {
        this.pinned = false;
        this.cursorEnteredOpenIsland = false;
        this.focusController.setExpanded(false);
        this.miniChatTerminalId = null;
        this.pushSnapshotNow();
      }
    });

    win.on("closed", () => {
      this.win = null;
      this.ready = false;
    });

    if (this.deps.devServerUrl) {
      const base = this.deps.devServerUrl.endsWith("/") ? this.deps.devServerUrl : `${this.deps.devServerUrl}/`;
      void win.loadURL(`${base}notch.html`);
    } else {
      void win.loadFile(this.deps.prodHtmlPath);
    }

    this.win = win;
  }

  private registerShortcuts(): void {
    if (this.shortcutsRegistered) return;
    try {
      globalShortcut.register("Control+Alt+Space", () => {
        if (!this.focusController.getPrefs().enabled) return;
        const opened = this.focusController.toggleDrawer(true);
        if (opened) {
          this.pinned = true;
          this.cursorEnteredOpenIsland = false;
          this.activeTab = "manager";
          this.miniChatTerminalId = null;
          this.setMousePassThrough(false);
          this.setInteractiveFocus(true);
        } else {
          this.pinned = false;
          this.cursorEnteredOpenIsland = false;
          this.setInteractiveFocus(false);
        }
        this.pushSnapshotNow();
      });
      this.shortcutsRegistered = true;
    } catch (error) {
      this.deps.log?.(`[notch] globalShortcut registration skipped: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private setInteractiveFocus(focused: boolean): void {
    this.interactiveFocus = focused;
    if (!this.win || this.win.isDestroyed()) return;
    try {
      this.win.setFocusable(focused);
      if (focused) {
        this.suppressBlurCollapseUntil = 0;
        this.win.show();
        this.win.focus();
      } else {
        // macOS may emit `blur` asynchronously after win.blur(); guard briefly so a programmatic
        // unfocus never collapses a drawer reopened immediately afterward.
        this.suppressBlurCollapseUntil = Date.now() + 180;
        this.win.blur();
      }
    } catch {
      // Ignore macOS panel focus transition race.
    }
  }

  private setMousePassThrough(passThrough: boolean): void {
    if (this.mousePassThrough === passThrough) return;
    this.mousePassThrough = passThrough;
    if (!this.win || this.win.isDestroyed()) return;
    try {
      if (passThrough) {
        this.win.setIgnoreMouseEvents(true, { forward: true });
      } else {
        this.win.setIgnoreMouseEvents(false);
      }
    } catch {
      // Ignore panel transition race.
    }
  }

  private clearHoverTimers(): void {
    if (this.hoverOpenTimer) {
      clearTimeout(this.hoverOpenTimer);
      this.hoverOpenTimer = null;
    }
    if (this.hoverCloseTimer) {
      clearTimeout(this.hoverCloseTimer);
      this.hoverCloseTimer = null;
    }
  }

  /**
   * Adaptive global cursor hit-tester (active ONLY while the island is visible):
   * 45ms when expanded/peeking or when the cursor is near the top bar, relaxing
   * to 200ms while resting as a collapsed pill away from the top edge.
   */
  private startCursorWatch(): void {
    if (this.cursorTimer || process.platform !== "darwin") return;
    this.scheduleNextCursorPoll(45);
  }

  private scheduleNextCursorPoll(delayMs: number): void {
    if (this.disposed) return;
    this.cursorTimer = setTimeout(() => {
      this.cursorTimer = null;
      const nextMs = this.pollCursor();
      if (nextMs !== null && !this.disposed) {
        this.scheduleNextCursorPoll(nextMs);
      }
    }, delayMs);
  }

  private stopCursorWatch(): void {
    if (this.cursorTimer) {
      clearTimeout(this.cursorTimer);
      this.cursorTimer = null;
    }
    this.clearHoverTimers();
  }

  private pollCursor(): number | null {
    if (this.disposed || !this.win || this.win.isDestroyed()) return null;
    const surface = this.focusController.getSurface();
    if (surface === "hidden") {
      this.stopCursorWatch();
      return null;
    }

    let pt: { x: number; y: number };
    try {
      pt = screen.getCursorScreenPoint();
    } catch {
      return 200;
    }

    const hasActivity = (this.lastSnapshot?.runningCount ?? 0) > 0 || (this.lastSnapshot?.urgentCount ?? 0) > 0;

    // Follow-mouse multi-display switching: only while resting on the collapsed pill, never mid-drawer/peek.
    if (
      surface === "pill" &&
      !this.pinned &&
      !this.interactiveFocus &&
      this.focusController.getPrefs().displayMode === "cursor"
    ) {
      try {
        const cursorDisplay = screen.getDisplayNearestPoint(pt);
        if (cursorDisplay.id !== this.geometry.displayId) {
          const now = Date.now();
          if (this.cursorDisplayCandidateId !== cursorDisplay.id) {
            this.cursorDisplayCandidateId = cursorDisplay.id;
            this.cursorDisplaySince = now;
          } else if (now - this.cursorDisplaySince >= 350) {
            this.cursorDisplayCandidateId = null;
            this.cursorDisplaySince = 0;
            this.reconcileGeometry({ cursorDisplayId: cursorDisplay.id });
            return 45;
          }
        } else {
          this.cursorDisplayCandidateId = null;
          this.cursorDisplaySince = 0;
        }
      } catch {
        // Ignore transient screen query errors during display transitions.
      }
    } else {
      this.cursorDisplayCandidateId = null;
      this.cursorDisplaySince = 0;
    }

    const { screenRect: r } = computeNotchShapeMetrics(this.geometry, surface, hasActivity);

    if (surface === "pill") {
      // Tight click-through bounds (+2pt) avoid swallowing clicks on adjacent menu bar icons,
      // while hover-to-open uses a slightly gentler margin for effortless notch brushing.
      const inClickShape =
        pt.x >= r.x - 2 &&
        pt.x <= r.x + r.width + 2 &&
        pt.y >= r.y &&
        pt.y <= r.y + r.height + 2;
      const inHoverZone =
        pt.x >= r.x - 6 &&
        pt.x <= r.x + r.width + 6 &&
        pt.y >= r.y &&
        pt.y <= r.y + r.height + 5;

      this.setMousePassThrough(!inClickShape);
      this.focusController.setHovering(inHoverZone);

      if (inHoverZone) {
        if (!this.hoverOpenTimer) {
          this.hoverOpenTimer = setTimeout(() => {
            this.hoverOpenTimer = null;
            if (this.focusController.getSurface() !== "pill") return;
            this.pinned = false;
            this.cursorEnteredOpenIsland = true;
            this.setMousePassThrough(false);
            this.focusController.setExpanded(true);
            this.pushSnapshotNow();
          }, 135);
        }
      } else if (this.hoverOpenTimer) {
        clearTimeout(this.hoverOpenTimer);
        this.hoverOpenTimer = null;
      }
      return inHoverZone || pt.y <= r.y + 140 ? 45 : 200;
    }

    // Expanded ("drawer") or urgent ("peek"):
    // Tight click-through on the visible shape (+2pt); generous hover-keep tolerance (40pt below).
    const inClickShape =
      pt.x >= r.x - 2 &&
      pt.x <= r.x + r.width + 2 &&
      pt.y >= r.y &&
      pt.y <= r.y + r.height + 2;
    const inHoverZone =
      pt.x >= r.x - 14 &&
      pt.x <= r.x + r.width + 14 &&
      pt.y >= r.y &&
      pt.y <= r.y + r.height + 40;

    if (inClickShape) {
      this.cursorEnteredOpenIsland = true;
    }

    this.setMousePassThrough(!inClickShape);
    this.focusController.setHovering(inHoverZone);

    if (surface === "drawer") {
      if (inHoverZone || this.interactiveFocus || this.pinned || !this.cursorEnteredOpenIsland) {
        if (this.hoverCloseTimer) {
          clearTimeout(this.hoverCloseTimer);
          this.hoverCloseTimer = null;
        }
      } else if (!this.hoverCloseTimer) {
        this.hoverCloseTimer = setTimeout(() => {
          this.hoverCloseTimer = null;
          if (this.focusController.getSurface() !== "drawer" || this.interactiveFocus || this.pinned) {
            return;
          }
          this.cursorEnteredOpenIsland = false;
          this.miniChatTerminalId = null;
          this.focusController.setExpanded(false);
          this.pushSnapshotNow();
        }, 450);
      }
    }
    return 45;
  }

  private scheduleNativeProbe(force: boolean): void {
    if (this.disposed) return;
    if (this.displayRefreshTimer) {
      clearTimeout(this.displayRefreshTimer);
    }
    this.displayRefreshTimer = setTimeout(() => {
      this.displayRefreshTimer = null;
      void this.probeAndRefreshDisplays(force);
    }, 300);
  }

  private async probeAndRefreshDisplays(force: boolean): Promise<void> {
    if (this.disposed || process.platform !== "darwin") return;
    let topologyKey = "";
    try {
      topologyKey = buildDisplayTopologyKey(screen.getAllDisplays());
    } catch {
      return;
    }
    await this.nativeProber.probe(topologyKey, force);
    if (this.disposed) return;
    this.reconcileGeometry();
  }

  private reconcileGeometry(options?: {
    cursorDisplayId?: number | null;
    forceSync?: boolean;
  }): void {
    if (this.disposed || process.platform !== "darwin") return;

    let displays: Electron.Display[] = [];
    try {
      displays = screen.getAllDisplays();
    } catch {
      return;
    }

    const currentStillConnected = displays.some((d) => d.id === this.geometry.displayId);
    const surface = this.focusController.getSurface();
    const openSurface = surface === "drawer" || surface === "peek";

    // If the display hosting an open drawer/peek was unplugged, collapse safely before relocating.
    if (openSurface && !currentStillConnected) {
      this.pinned = false;
      this.cursorEnteredOpenIsland = false;
      this.miniChatTerminalId = null;
      this.setInteractiveFocus(false);
      this.focusController.setExpanded(false);
    }

    // Keep an active drawer/peek locked to its current display in cursor-follow mode.
    const lockCurrentDisplay =
      this.focusController.getPrefs().displayMode === "cursor" &&
      currentStillConnected &&
      (openSurface || this.pinned || this.interactiveFocus);

    const next = this.safeGeometry({
      cursorDisplayId: options?.cursorDisplayId,
      preferredDisplayId: lockCurrentDisplay ? this.geometry.displayId : null,
    });

    const displayChanged = next.displayId !== this.geometry.displayId;
    const geometryChanged =
      displayChanged ||
      next.hasNotch !== this.geometry.hasNotch ||
      next.notchWidth !== this.geometry.notchWidth ||
      next.notchHeight !== this.geometry.notchHeight ||
      next.notchCenterOffset !== this.geometry.notchCenterOffset ||
      next.menuBarHeight !== this.geometry.menuBarHeight ||
      next.barHeight !== this.geometry.barHeight ||
      next.source !== this.geometry.source ||
      next.scaleFactor !== this.geometry.scaleFactor ||
      next.displayBounds.x !== this.geometry.displayBounds.x ||
      next.displayBounds.y !== this.geometry.displayBounds.y ||
      next.displayBounds.width !== this.geometry.displayBounds.width ||
      next.displayBounds.height !== this.geometry.displayBounds.height;

    if (!geometryChanged && !options?.forceSync) return;

    this.geometry = next;
    this.applyWindowBounds(displayChanged);
    this.pushSnapshotNow();
  }

  private applyWindowBounds(displayChanged: boolean): void {
    if (!this.win || this.win.isDestroyed()) return;
    const bounds = computeNotchCanvasBounds(this.geometry);
    const wasVisible = this.win.isVisible();

    if (displayChanged && wasVisible) {
      this.win.hide();
    }

    this.win.setAlwaysOnTop(true, "screen-saver", 1);
    this.win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    this.win.setBounds(bounds, false);

    // Moving a BrowserWindow across mixed-DPI displays (e.g., 2x Retina <-> 1x external)
    // can scale the first setBounds call using the previous display's backingScaleFactor.
    // Re-apply once if the resulting bounds differ.
    const actual = this.win.getBounds();
    if (
      actual.x !== bounds.x ||
      actual.y !== bounds.y ||
      actual.width !== bounds.width ||
      actual.height !== bounds.height
    ) {
      this.win.setBounds(bounds, false);
    }

    if (displayChanged && wasVisible && this.focusController.getSurface() !== "hidden") {
      this.pushSnapshotNow();
      if (this.interactiveFocus) {
        this.win.show();
        this.win.focus();
      } else {
        this.win.showInactive();
      }
    }
  }

  private applySurface(surface: NotchSurfaceState): void {
    if (!this.win || this.win.isDestroyed()) return;
    if (surface === "hidden") {
      this.stopCursorWatch();
      this.pinned = false;
      this.cursorEnteredOpenIsland = false;
      if (this.interactiveFocus) {
        this.interactiveFocus = false;
        this.win.setFocusable(false);
      }
      this.setMousePassThrough(true);
      if (this.win.isVisible()) this.win.hide();
      if (this.lastSnapshot) {
        this.lastSnapshot = { ...this.lastSnapshot, surface };
      }
      this.pushSnapshotToRenderer();
      return;
    }

    this.clearHoverTimers();

    const wasHidden = !this.win.isVisible();
    if (wasHidden) {
      if (this.focusController.getPrefs().displayMode === "cursor") {
        try {
          const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
          this.reconcileGeometry({ cursorDisplayId: cursorDisplay.id });
        } catch {
          // Ignore transient screen query errors when revealing.
        }
      }
      this.applyWindowBounds(false);
    }

    if (surface === "drawer" || surface === "peek") {
      this.setMousePassThrough(false);
    }

    if (this.interactiveFocus) {
      this.win.show();
      this.win.focus();
    } else if (!this.win.isVisible()) {
      // showInactive never steals keyboard focus from Chrome / Xcode / Slack!
      this.win.showInactive();
    }
    this.startCursorWatch();

    if (this.lastSnapshot) {
      this.lastSnapshot = { ...this.lastSnapshot, surface };
    }
    this.pushSnapshotToRenderer();
  }

  private pushSnapshotNow(): void {
    if (this.disposed) return;

    const { snapshot, hasNewUrgent } = this.deps.aggregator.buildSnapshot({
      surface: this.focusController.getSurface(),
      geometry: this.geometry,
      prefs: this.focusController.getPrefs(),
      activeTab: this.activeTab,
      miniChatTerminalId: this.miniChatTerminalId,
    });

    const hasRunning = snapshot.runningCount > 0;
    this.focusController.setActivity(hasRunning, snapshot.urgentCount, hasNewUrgent);

    // Re-sync surface into snapshot in case setActivity triggered pill / peek transition.
    snapshot.surface = this.focusController.getSurface();
    this.lastSnapshot = snapshot;
    this.pushSnapshotToRenderer();
  }

  private pushSnapshotToRenderer(): void {
    if (!this.ready || !this.win || this.win.isDestroyed() || !this.lastSnapshot) return;
    this.win.webContents.send("notch:state", this.lastSnapshot);
  }

  // --- Sender validation (AGENTS.md least-privilege IPC) ---

  private isNotchSender(event: IpcMainInvokeEvent): boolean {
    return !!this.win && !this.win.isDestroyed() && event.sender === this.win.webContents;
  }

  private isMainSender(event: IpcMainInvokeEvent): boolean {
    const mainWin = this.deps.getMainWindow();
    return !!mainWin && !mainWin.isDestroyed() && event.sender === mainWin.webContents;
  }

  private isTrustedSender(event: IpcMainInvokeEvent): boolean {
    return this.isNotchSender(event) || this.isMainSender(event);
  }

  private registerIpc(): void {
    // Settings / Main-window controls
    ipcMain.handle("notch:configure", (event, rawPrefs: unknown) => {
      if (!this.isTrustedSender(event)) return DEFAULT_NOTCH_PREFS;
      const prevMode = this.focusController.getPrefs().displayMode;
      const prefs = sanitizeNotchPrefs(rawPrefs);
      this.focusController.setPrefs(prefs);
      if (prevMode !== prefs.displayMode) {
        this.reconcileGeometry({ forceSync: true });
      }
      this.pushSnapshotNow();
      return prefs;
    });

    ipcMain.handle("notch:get-prefs", (event) => {
      if (!this.isTrustedSender(event)) return DEFAULT_NOTCH_PREFS;
      return this.focusController.getPrefs();
    });

    ipcMain.handle("notch:preview", (event, open?: unknown) => {
      if (!this.isTrustedSender(event)) return false;
      if (process.platform !== "darwin") return false;
      const wantOpen = typeof open === "boolean" ? open : !this.focusController.isExpanded();
      if (wantOpen) {
        // Pin the preview drawer open so pollCursor's hover-close timer won't collapse it
        // while the pointer is still over Settings; focus it so Esc or clicking outside dismisses cleanly.
        this.pinned = true;
        this.cursorEnteredOpenIsland = false;
        this.setMousePassThrough(false);
        this.focusController.summonDrawer();
        this.setInteractiveFocus(true);
        this.pushSnapshotNow();
        return true;
      }
      this.pinned = false;
      this.cursorEnteredOpenIsland = false;
      this.setInteractiveFocus(false);
      this.focusController.setExpanded(false);
      this.pushSnapshotNow();
      return false;
    });

    // Notch renderer read & UI state
    ipcMain.handle("notch:get-snapshot", (event) => {
      if (!this.isTrustedSender(event)) return null;
      if (!this.lastSnapshot) this.pushSnapshotNow();
      return this.lastSnapshot;
    });

    ipcMain.handle("notch:get-mini-chat", (event, terminalId: unknown) => {
      if (!this.isNotchSender(event)) return null;
      if (typeof terminalId !== "string" || !SAFE_ID.test(terminalId)) return null;
      return this.deps.aggregator.getMiniChat(terminalId);
    });

    ipcMain.handle("notch:set-expanded", (event, expanded: unknown, tab?: unknown) => {
      if (!this.isNotchSender(event) || typeof expanded !== "boolean") return;
      if (typeof tab === "string" && DRAWER_TABS.has(tab as NotchDrawerTab)) {
        this.activeTab = tab as NotchDrawerTab;
      }
      if (!expanded) {
        this.pinned = false;
        this.cursorEnteredOpenIsland = false;
        this.miniChatTerminalId = null;
        this.setInteractiveFocus(false);
      } else {
        this.cursorEnteredOpenIsland = true;
      }
      this.focusController.setExpanded(expanded);
      if (expanded && this.activeTab === "usage") {
        void this.deps.aggregator.refreshExternalUsage().then(() => this.pushSnapshotNow());
      }
      this.pushSnapshotNow();
    });

    ipcMain.handle("notch:set-tab", (event, tab: unknown) => {
      if (!this.isNotchSender(event) || typeof tab !== "string" || !DRAWER_TABS.has(tab as NotchDrawerTab)) return;
      this.activeTab = tab as NotchDrawerTab;
      this.miniChatTerminalId = null;
      if (tab === "usage") {
        void this.deps.aggregator.refreshExternalUsage().then(() => this.pushSnapshotNow());
      }
      this.pushSnapshotNow();
    });

    ipcMain.handle("notch:set-mini-chat", (event, terminalId: unknown) => {
      if (!this.isNotchSender(event)) return;
      if (terminalId !== null && (typeof terminalId !== "string" || !SAFE_ID.test(terminalId))) return;
      this.miniChatTerminalId = terminalId;
      this.pushSnapshotNow();
    });

    ipcMain.handle("notch:set-interactive-focus", (event, focused: unknown) => {
      if (!this.isNotchSender(event) || typeof focused !== "boolean") return;
      this.setInteractiveFocus(focused);
    });

    ipcMain.handle("notch:dismiss-peek", (event) => {
      if (!this.isNotchSender(event)) return;
      this.focusController.dismissPeek();
      this.pushSnapshotNow();
    });

    ipcMain.handle("notch:refresh-usage", async (event) => {
      if (!this.isNotchSender(event)) return;
      await this.deps.aggregator.refreshExternalUsage(true);
      this.pushSnapshotNow();
    });

    ipcMain.handle("notch:switch-account", async (event, accountId: unknown): Promise<NotchSwitchAccountResult> => {
      if (!this.isNotchSender(event) || !isValidAccountId(accountId)) {
        return { ok: false, error: "Invalid account id." };
      }
      if (!this.deps.switchDefaultAccount) {
        return { ok: false, error: "Account switching unavailable." };
      }
      const res = await this.deps.switchDefaultAccount(accountId);
      if (res.ok) {
        await this.deps.aggregator.refreshExternalUsage(true);
        this.pushSnapshotNow();
      }
      return res;
    });

    // Universal Actions (Chat approvals/questions + Custom CLI prompts + BrowserAsk + TaskAsk + Quick Reply + Jump)
    ipcMain.handle("notch:resolve-approval", (event, payload: unknown): SettleAskResult => {
      if (!this.isNotchSender(event) || !payload || typeof payload !== "object") return { ok: false, reason: "invalid", problem: "malformed" };
      const { terminalId, requestId, decision, note } = payload as Record<string, unknown>;
      if (typeof terminalId !== "string" || !SAFE_ID.test(terminalId)) return { ok: false, reason: "invalid", problem: "malformed" };
      if (typeof requestId !== "string" || !SAFE_ID.test(requestId)) return { ok: false, reason: "invalid", problem: "malformed" };
      if (typeof decision !== "string" || !APPROVAL_DECISIONS.has(decision as ApprovalDecision)) return { ok: false, reason: "invalid", problem: "malformed" };
      if (note !== undefined && (typeof note !== "string" || note.length > CHAT_ANSWER_LIMITS.maxAnswerChars)) return { ok: false, reason: "invalid", problem: "too_long" };
      const result = this.deps.aggregator.resolveChatApproval(terminalId, requestId, decision as ApprovalDecision, note);
      this.notifyDataChanged(true);
      return result;
    });

    ipcMain.handle("notch:answer-question", (event, payload: unknown): SettleAskResult => {
      if (!this.isNotchSender(event) || !payload || typeof payload !== "object") return { ok: false, reason: "invalid", problem: "malformed" };
      const { terminalId, requestId, answers } = payload as Record<string, unknown>;
      if (typeof terminalId !== "string" || !SAFE_ID.test(terminalId)) return { ok: false, reason: "invalid", problem: "malformed" };
      if (typeof requestId !== "string" || !SAFE_ID.test(requestId)) return { ok: false, reason: "invalid", problem: "malformed" };
      let cleanAnswers: ChatAnswers | null = null;
      if (answers !== null) {
        if (!answers || typeof answers !== "object" || Array.isArray(answers)) return { ok: false, reason: "invalid", problem: "malformed" };
        const entries = Object.entries(answers as Record<string, unknown>);
        if (entries.length > CHAT_ANSWER_LIMITS.maxQuestions) return { ok: false, reason: "invalid", problem: "too_many" };
        cleanAnswers = {};
        for (const [k, v] of entries) {
          if (typeof k !== "string" || k.length > CHAT_ANSWER_LIMITS.maxIdChars || !Array.isArray(v)) return { ok: false, reason: "invalid", problem: "malformed" };
          if (v.length > CHAT_ANSWER_LIMITS.maxPicks) return { ok: false, reason: "invalid", problem: "too_many" };
          if (!v.every((x): x is string => typeof x === "string")) return { ok: false, reason: "invalid", problem: "malformed" };
          if (!v.every((x) => x.length <= CHAT_ANSWER_LIMITS.maxAnswerChars)) return { ok: false, reason: "invalid", problem: "too_long" };
          cleanAnswers[k] = v;
        }
      }
      const result = this.deps.aggregator.answerChatQuestion(terminalId, requestId, cleanAnswers);
      this.notifyDataChanged(true);
      return result;
    });

    ipcMain.handle("notch:answer-terminal", (event, terminalId: unknown, text: unknown) => {
      if (!this.isNotchSender(event)) return false;
      if (typeof terminalId !== "string" || !SAFE_ID.test(terminalId)) return false;
      if (typeof text !== "string" || text.length > 4000) return false;
      const ok = this.deps.aggregator.answerTerminalPrompt(terminalId, text);
      this.notifyDataChanged(true);
      return ok;
    });

    ipcMain.handle("notch:answer-browser", (event, payload: unknown) => {
      if (!this.isNotchSender(event) || !payload || typeof payload !== "object") return false;
      const { askId, answer } = payload as Record<string, unknown>;
      if (typeof askId !== "string" || !/^ask-[a-z0-9-]{1,40}$/.test(askId)) return false;
      if (!isBrowserAnswer(answer)) return false;
      const ok = this.deps.aggregator.answerBrowserAsk(askId, answer);
      this.notifyDataChanged(true);
      return ok;
    });

    ipcMain.handle("notch:answer-task", async (event, payload: unknown) => {
      if (!this.isNotchSender(event) || !payload || typeof payload !== "object") {
        return { ok: false, error: "Invalid request." };
      }
      const { workdesk, taskId, requestId, text } = payload as Record<string, unknown>;
      if (typeof workdesk !== "string" || !SAFE_ID.test(workdesk)) return { ok: false, error: "Invalid workdesk." };
      if (typeof taskId !== "string" || !SAFE_ID.test(taskId)) return { ok: false, error: "Invalid task id." };
      if (typeof requestId !== "string" || !SAFE_ID.test(requestId)) return { ok: false, error: "Invalid request id." };
      if (typeof text !== "string" || text.length > 1000) return { ok: false, error: "Reply text is invalid." };
      const result = await this.deps.aggregator.answerTaskAsk(workdesk, taskId, requestId, text);
      this.notifyDataChanged(true);
      return result;
    });

    ipcMain.handle("notch:send-reply", (event, terminalId: unknown, text: unknown) => {
      if (!this.isNotchSender(event)) return false;
      if (typeof terminalId !== "string" || !SAFE_ID.test(terminalId)) return false;
      if (typeof text !== "string" || text.length === 0 || text.length > 20_000) return false;
      const ok = this.deps.aggregator.sendReply(terminalId, text);
      this.notifyDataChanged(true);
      return ok;
    });

    ipcMain.handle("notch:jump", (event, target: unknown) => {
      if (!this.isNotchSender(event) || !target || typeof target !== "object") return;
      const t = target as Record<string, unknown>;
      let clean: NotchJumpTarget | null = null;
      if (t.kind === "terminal" && typeof t.terminalId === "string" && SAFE_ID.test(t.terminalId)) {
        clean = { kind: "terminal", terminalId: t.terminalId };
      } else if (t.kind === "browser" && typeof t.cardId === "string" && SAFE_ID.test(t.cardId)) {
        clean = { kind: "browser", cardId: t.cardId };
      } else if (
        t.kind === "task" &&
        typeof t.workdesk === "string" &&
        SAFE_ID.test(t.workdesk) &&
        typeof t.taskId === "string" &&
        SAFE_ID.test(t.taskId)
      ) {
        clean = { kind: "task", workdesk: t.workdesk, taskId: t.taskId };
      } else if (t.kind === "workdesk") {
        clean = { kind: "workdesk" };
      }
      if (!clean) return;
      this.pinned = false;
      this.cursorEnteredOpenIsland = false;
      this.setInteractiveFocus(false);
      this.focusController.setExpanded(false);
      this.miniChatTerminalId = null;
      this.deps.aggregator.jumpToTarget(clean);
    });
  }
}

export function getNotchProdHtmlPath(mainDir: string): string {
  return path.join(mainDir, "../dist/notch.html");
}
