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
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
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
} from "../../shared/notch-island";
import type { ApprovalDecision, ChatAnswers } from "../../shared/chat-events";
import { isBrowserAnswer } from "../../shared/browser-permission";
import { NotchFocusController } from "./focus-controller";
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
  log?: (line: string) => void;
}

export class NotchIslandController {
  private win: BrowserWindow | null = null;
  private ready = false;
  private interactiveFocus = false;
  private mousePassThrough = true;
  private activeTab: NotchDrawerTab = "manager";
  private miniChatTerminalId: string | null = null;
  private geometry: NotchDisplayGeometry;
  private lastSnapshot: NotchSnapshot | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private cursorTimer: ReturnType<typeof setInterval> | null = null;
  private hoverOpenTimer: ReturnType<typeof setTimeout> | null = null;
  private hoverCloseTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private shortcutsRegistered = false;
  private readonly focusController: NotchFocusController;

  constructor(private readonly deps: NotchIslandControllerDeps) {
    this.geometry = this.safeGeometry();
    this.focusController = new NotchFocusController({
      onSurfaceChange: (surface) => this.applySurface(surface),
    });
  }

  private safeGeometry(): NotchDisplayGeometry {
    try {
      return resolveTargetNotchGeometry(false);
    } catch {
      return {
        hasNotch: false,
        notchWidth: 0,
        notchHeight: 34,
        displayBounds: { x: 0, y: 0, width: 1440, height: 900 },
        scaleFactor: 2,
      };
    }
  }

  /** Initializes display listeners, shortcuts, and IPC handlers. Call once after app.whenReady(). */
  start(): void {
    this.registerIpc();
    if (process.platform !== "darwin") return;

    this.geometry = this.safeGeometry();
    this.createWindow();
    this.registerShortcuts();

    const onDisplayChange = () => {
      this.geometry = this.safeGeometry();
      this.syncWindowBounds();
      this.pushSnapshotNow();
    };
    screen.on("display-metrics-changed", onDisplayChange);
    screen.on("display-added", onDisplayChange);
    screen.on("display-removed", onDisplayChange);

    this.pushSnapshotNow();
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
      if (this.interactiveFocus) {
        this.setInteractiveFocus(false);
      }
      // If the user clicked outside onto another app while the drawer was open, collapse back to pill.
      if (this.focusController.isExpanded()) {
        this.focusController.setExpanded(false);
        this.miniChatTerminalId = null;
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
          this.activeTab = "manager";
          this.miniChatTerminalId = null;
          this.setMousePassThrough(false);
          this.setInteractiveFocus(true);
        } else {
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
        this.win.show();
        this.win.focus();
      } else {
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
   * Lightweight global cursor hit-tester (45ms, active ONLY while the island is visible).
   * Gives native Sikemux / TopDawg ergonomics:
   * - Everywhere outside the black liquid island shape is 100% click-through.
   * - Brushing the physical MacBook notch smoothly springs the island open.
   * - Leaving the open island (when not typing) gently springs it back into the notch.
   */
  private startCursorWatch(): void {
    if (this.cursorTimer || process.platform !== "darwin") return;
    this.cursorTimer = setInterval(() => this.pollCursor(), 45);
  }

  private stopCursorWatch(): void {
    if (this.cursorTimer) {
      clearInterval(this.cursorTimer);
      this.cursorTimer = null;
    }
    this.clearHoverTimers();
  }

  private pollCursor(): void {
    if (this.disposed || !this.win || this.win.isDestroyed()) return;
    const surface = this.focusController.getSurface();
    if (surface === "hidden") {
      this.stopCursorWatch();
      return;
    }

    let pt: { x: number; y: number };
    try {
      pt = screen.getCursorScreenPoint();
    } catch {
      return;
    }

    const hasActivity = (this.lastSnapshot?.runningCount ?? 0) > 0 || (this.lastSnapshot?.urgentCount ?? 0) > 0;
    const { screenRect: r } = computeNotchShapeMetrics(this.geometry, surface, hasActivity);

    if (surface === "pill") {
      const inNotch =
        pt.x >= r.x - 6 &&
        pt.x <= r.x + r.width + 6 &&
        pt.y >= r.y &&
        pt.y <= r.y + r.height + 5;

      this.setMousePassThrough(!inNotch);
      this.focusController.setHovering(inNotch);

      if (inNotch) {
        if (!this.hoverOpenTimer) {
          this.hoverOpenTimer = setTimeout(() => {
            this.hoverOpenTimer = null;
            if (this.focusController.getSurface() !== "pill") return;
            this.setMousePassThrough(false);
            this.focusController.setExpanded(true);
            this.pushSnapshotNow();
          }, 135);
        }
      } else if (this.hoverOpenTimer) {
        clearTimeout(this.hoverOpenTimer);
        this.hoverOpenTimer = null;
      }
      return;
    }

    // Expanded ("drawer") or urgent ("peek")
    const inIsland =
      pt.x >= r.x - 14 &&
      pt.x <= r.x + r.width + 14 &&
      pt.y >= r.y &&
      pt.y <= r.y + r.height + 14;

    this.setMousePassThrough(!inIsland);
    this.focusController.setHovering(inIsland);

    if (surface === "drawer") {
      if (inIsland || this.interactiveFocus) {
        if (this.hoverCloseTimer) {
          clearTimeout(this.hoverCloseTimer);
          this.hoverCloseTimer = null;
        }
      } else if (!this.hoverCloseTimer) {
        this.hoverCloseTimer = setTimeout(() => {
          this.hoverCloseTimer = null;
          if (this.focusController.getSurface() !== "drawer" || this.interactiveFocus) return;
          this.miniChatTerminalId = null;
          this.focusController.setExpanded(false);
          this.pushSnapshotNow();
        }, 280);
      }
    }
  }

  private syncWindowBounds(): void {
    if (!this.win || this.win.isDestroyed()) return;
    const bounds = computeNotchCanvasBounds(this.geometry);
    this.win.setBounds(bounds, false);
  }

  private applySurface(surface: NotchSurfaceState): void {
    if (!this.win || this.win.isDestroyed()) return;
    if (surface === "hidden") {
      this.stopCursorWatch();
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
    this.win.setAlwaysOnTop(true, "screen-saver", 1);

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
      const prefs = sanitizeNotchPrefs(rawPrefs);
      this.focusController.setPrefs(prefs);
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
        this.focusController.summonDrawer();
        this.pushSnapshotNow();
        return true;
      }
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
        this.miniChatTerminalId = null;
        this.setInteractiveFocus(false);
      }
      this.focusController.setExpanded(expanded);
      if (expanded && this.activeTab === "usage") {
        void this.deps.aggregator.refreshExternalUsage().then(() => this.pushSnapshotNow());
      }
      this.pushSnapshotNow();
    });

    ipcMain.handle("notch:set-hover", (event, hovering: unknown) => {
      if (!this.isNotchSender(event) || typeof hovering !== "boolean") return;
      this.focusController.setHovering(hovering);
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

    // Universal Actions (Chat approvals/questions + Custom CLI prompts + BrowserAsk + TaskAsk + Quick Reply + Jump)
    ipcMain.handle("notch:resolve-approval", (event, payload: unknown) => {
      if (!this.isNotchSender(event) || !payload || typeof payload !== "object") return false;
      const { terminalId, requestId, decision, note } = payload as Record<string, unknown>;
      if (typeof terminalId !== "string" || !SAFE_ID.test(terminalId)) return false;
      if (typeof requestId !== "string" || !SAFE_ID.test(requestId)) return false;
      if (typeof decision !== "string" || !APPROVAL_DECISIONS.has(decision as ApprovalDecision)) return false;
      if (note !== undefined && (typeof note !== "string" || note.length > 4000)) return false;
      const ok = this.deps.aggregator.resolveChatApproval(terminalId, requestId, decision as ApprovalDecision, note);
      this.notifyDataChanged(true);
      return ok;
    });

    ipcMain.handle("notch:answer-question", (event, payload: unknown) => {
      if (!this.isNotchSender(event) || !payload || typeof payload !== "object") return false;
      const { terminalId, requestId, answers } = payload as Record<string, unknown>;
      if (typeof terminalId !== "string" || !SAFE_ID.test(terminalId)) return false;
      if (typeof requestId !== "string" || !SAFE_ID.test(requestId)) return false;
      let cleanAnswers: ChatAnswers | null = null;
      if (answers !== null) {
        if (!answers || typeof answers !== "object" || Array.isArray(answers)) return false;
        cleanAnswers = {};
        for (const [k, v] of Object.entries(answers as Record<string, unknown>)) {
          if (typeof k !== "string" || !Array.isArray(v)) return false;
          const strs = v.filter((x): x is string => typeof x === "string").map((x) => x.slice(0, 4000));
          cleanAnswers[k] = strs;
        }
      }
      const ok = this.deps.aggregator.answerChatQuestion(terminalId, requestId, cleanAnswers);
      this.notifyDataChanged(true);
      return ok;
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

    ipcMain.handle("notch:answer-task", (event, payload: unknown) => {
      if (!this.isNotchSender(event) || !payload || typeof payload !== "object") return false;
      const { workdesk, taskId, requestId, text } = payload as Record<string, unknown>;
      if (typeof workdesk !== "string" || !SAFE_ID.test(workdesk)) return false;
      if (typeof taskId !== "string" || !SAFE_ID.test(taskId)) return false;
      if (typeof requestId !== "string" || !SAFE_ID.test(requestId)) return false;
      if (typeof text !== "string" || text.length > 1000) return false;
      const ok = this.deps.aggregator.answerTaskAsk(workdesk, taskId, requestId, text);
      this.notifyDataChanged(true);
      return ok;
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
