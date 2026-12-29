import { parseFeatherweightEnvBoolean } from "../shared/featherweight-flags";
import type { AttentionTarget } from "../shared/attention";

/**
 * Disposable Window & macOS Menu-Bar Tray Controller
 * (Featherweight Feynest Wave 2 — Track T4).
 *
 * Gated behind the `disposableWindow` switch (default `false`!).
 * When disabled, every method is a strict no-op and Electron's existing window/quit
 * lifecycle is 100% unchanged.
 *
 * When enabled:
 * - Closing the main BrowserWindow disposes (destroys) the renderer + GPU compositor
 *   window (~200–400 MB reclaimed) while Electron main, the C worker daemon, mobile
 *   bridge, and native macOS notifications stay alive in the menu bar.
 * - Maintains a live macOS menu-bar Tray with tooltip, badge title, and menu items:
 *   `Show Feynest`, `Pending Approvals (N)`, `Active Agents (N)`,
 *   `Quit & Keep Agents Running`, and `Quit & Stop All Agents`.
 * - Tracks any notification/tray click target while windowless so reopening the
 *   window focuses the exact pending approval or terminal.
 */

export const DISPOSABLE_WINDOW_ENV_VAR = "FEYNEST_FW_DISPOSABLE_WINDOW";

export interface ResolveDisposableWindowFlagOptions {
  env?: Readonly<Record<string, string | undefined>>;
  config?: { disposableWindow?: unknown } | Record<string, unknown> | null;
}

/**
 * Resolves the `disposableWindow` feature flag (default `false`).
 * Precedence: `FEYNEST_FW_DISPOSABLE_WINDOW` env > `config.disposableWindow` > `false`.
 */
export function resolveDisposableWindowFlag(options: ResolveDisposableWindowFlagOptions = {}): boolean {
  const envVal = parseFeatherweightEnvBoolean(options.env?.[DISPOSABLE_WINDOW_ENV_VAR]);
  if (envVal !== null) return envVal;
  const cfg = options.config;
  if (cfg && typeof cfg === "object" && !Array.isArray(cfg)) {
    const nested =
      "flags" in cfg && cfg.flags && typeof cfg.flags === "object" && !Array.isArray(cfg.flags)
        ? (cfg.flags as Record<string, unknown>)
        : (cfg as Record<string, unknown>);
    if (typeof nested.disposableWindow === "boolean") return nested.disposableWindow;
  }
  return false;
}

export interface DisposableWindowLike {
  isDestroyed(): boolean;
  destroy(): void;
  isMinimized?(): boolean;
  restore?(): void;
  show?(): void;
  focus?(): void;
}

export interface TrayMenuItemSpec {
  id?: string;
  label?: string;
  type?: "normal" | "separator";
  enabled?: boolean;
  click?: () => void;
}

export interface TrayHandle {
  setToolTip(tooltip: string): void;
  setTitle?(title: string): void;
  setContextMenu(items: readonly TrayMenuItemSpec[]): void;
  onClick(handler: () => void): void;
  destroy(): void;
}

export interface DisposableWindowStatus {
  pendingApprovals: number;
  activeAgents: number;
  windowOpen: boolean;
  /** Optional mobile relay state (e.g. "off" | "not_configured" | "connecting" | "live" | "error"). */
  relayState?: string;
  /** Optional indicator of whether at least one paired phone is online. */
  phoneConnected?: boolean;
}

export type DisposableWindowQuitMode = "keep_agents" | "stop_all";

export interface DisposableWindowTrayDeps {
  /** Feature gate: MUST default to `false`. */
  enabled?: boolean;
  /** Platform override for tests (defaults to `process.platform`). */
  platform?: NodeJS.Platform;
  /** Creates the native macOS Tray instance when `enabled` is true. */
  createTray?: () => TrayHandle | null;
  /** Called to create (if disposed) or focus the main BrowserWindow. */
  onShowWindow: (target?: AttentionTarget) => void;
  /** Called when the user clicks `Pending Approvals (N)` in the tray menu. */
  onOpenPendingApprovals?: () => void;
  /** Optional hook fired right before destroying the window (e.g. final renderer state flush). */
  onBeforeDisposeWindow?: (win: DisposableWindowLike) => void;
  /** Called right after the window is disposed so main clears refs & calls `attention.windowGone()`. */
  onWindowDisposed?: () => void;
  /** Called when the user selects `Quit & Keep Agents Running`. */
  onQuitKeepAgents: () => void;
  /** Called when the user selects `Quit & Stop All Agents`. */
  onQuitStopAllAgents: () => void;
  log?: (line: string) => void;
}

function safeCount(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : fallback;
}

function formatPhoneMenuLabel(status: Readonly<DisposableWindowStatus>): string | null {
  if (status.relayState === "off" || status.relayState === "not_configured") return null;
  if (status.relayState === "error") return "Phone: Error";
  if (status.relayState === "connecting") return "Phone: Connecting…";
  if (status.phoneConnected === true) return "Phone: Connected";
  if (status.relayState === "live") return "Phone: Ready";
  return null;
}

function formatPhoneTooltipSuffix(status: Readonly<DisposableWindowStatus>): string | null {
  if (status.relayState === "off" || status.relayState === "not_configured") return null;
  if (status.relayState === "error") return "Phone error";
  if (status.relayState === "connecting") return "Phone connecting";
  if (status.phoneConnected === true) return "Phone connected";
  if (status.relayState === "live") return "Phone ready";
  return null;
}

export function buildDisposableTrayMenuItems(
  status: Readonly<DisposableWindowStatus>,
  actions: {
    showWindow: () => void;
    openPendingApprovals: () => void;
    quitKeepAgents: () => void;
    quitStopAllAgents: () => void;
  },
): TrayMenuItemSpec[] {
  const pending = safeCount(status.pendingApprovals, 0);
  const active = safeCount(status.activeAgents, 0);
  const phoneLabel = formatPhoneMenuLabel(status);
  return [
    {
      id: "show-feynest",
      label: "Show Feynest",
      type: "normal",
      enabled: true,
      click: actions.showWindow,
    },
    {
      id: "pending-approvals",
      label: `Pending Approvals (${pending})`,
      type: "normal",
      enabled: pending > 0,
      click: actions.openPendingApprovals,
    },
    {
      id: "active-agents",
      label: `Active Agents (${active})`,
      type: "normal",
      enabled: false,
    },
    ...(phoneLabel
      ? [
          {
            id: "phone-status",
            label: phoneLabel,
            type: "normal" as const,
            enabled: false,
          },
        ]
      : []),
    { type: "separator" },
    {
      id: "quit-keep-agents",
      label: "Quit & Keep Agents Running",
      type: "normal",
      enabled: true,
      click: actions.quitKeepAgents,
    },
    {
      id: "quit-stop-all",
      label: "Quit & Stop All Agents",
      type: "normal",
      enabled: true,
      click: actions.quitStopAllAgents,
    },
  ];
}

export function formatDisposableTrayTooltip(status: Readonly<DisposableWindowStatus>): string {
  const pending = safeCount(status.pendingApprovals, 0);
  const active = safeCount(status.activeAgents, 0);
  let base = "";
  if (pending > 0) {
    const pWord = pending === 1 ? "approval" : "approvals";
    const aWord = active === 1 ? "agent" : "agents";
    base =
      active > 0
        ? `${pending} pending ${pWord}, ${active} active ${aWord}`
        : `${pending} pending ${pWord}`;
  } else if (active > 0) {
    base = `${active} active ${active === 1 ? "agent" : "agents"} running`;
  }
  const phone = formatPhoneTooltipSuffix(status);
  if (base && phone) return `Feynest — ${base} · ${phone}`;
  if (base) return `Feynest — ${base}`;
  if (phone) return `Feynest — ${phone}`;
  return "Feynest";
}

export class DisposableWindowTrayController {
  private readonly enabled: boolean;
  private readonly platform: NodeJS.Platform;
  private tray: TrayHandle | null = null;
  private status: DisposableWindowStatus = {
    pendingApprovals: 0,
    activeAgents: 0,
    windowOpen: true,
  };
  private quitting = false;
  private quitMode: DisposableWindowQuitMode | null = null;
  private pendingTarget: AttentionTarget | null = null;
  private lastMenuSnapshot: TrayMenuItemSpec[] = [];
  private lastTooltip = "";
  private disposed = false;

  constructor(private readonly deps: DisposableWindowTrayDeps) {
    this.enabled = deps.enabled === true;
    this.platform = deps.platform ?? process.platform;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  isQuitting(): boolean {
    return this.quitting;
  }

  getQuitMode(): DisposableWindowQuitMode | null {
    return this.quitMode;
  }

  getStatus(): Readonly<DisposableWindowStatus> {
    return { ...this.status };
  }

  getMenuItems(): readonly TrayMenuItemSpec[] {
    return this.lastMenuSnapshot;
  }

  getTooltip(): string {
    return this.lastTooltip;
  }

  /** Initializes the menu-bar Tray icon when `enabled === true`. Strict no-op when disabled. */
  start(): boolean {
    if (!this.enabled || this.disposed) return false;
    if (this.tray) return true;
    const handle = this.deps.createTray?.() ?? null;
    if (!handle) return false;
    this.tray = handle;
    handle.onClick(() => {
      this.openWindowForTarget();
    });
    this.refreshTray();
    return true;
  }

  /**
   * True when closing the main window should dispose the renderer window and keep
   * Electron main + daemon + mobile bridge running in the menu bar instead of quitting.
   */
  shouldHideInsteadOfQuit(): boolean {
    return this.enabled && !this.quitting && !this.disposed;
  }

  /**
   * Intercepts BrowserWindow `"close"` events in disposable-window mode: prevents
   * standard quit teardown and destroys the BrowserWindow to reclaim ~200–400 MB
   * renderer + GPU memory while main, daemon, tray, and phone bridge remain alive.
   *
   * Returns `true` if the close was intercepted and disposed; `false` if normal
   * Electron close/quit behavior should proceed.
   */
  handleWindowClose(
    event: { preventDefault(): void } | null | undefined,
    win: DisposableWindowLike | null | undefined,
  ): boolean {
    if (!this.shouldHideInsteadOfQuit()) return false;
    event?.preventDefault();
    return this.disposeMainWindow(win);
  }

  /**
   * Explicitly disposes (destroys) the main BrowserWindow to free renderer + GPU RAM
   * while keeping main + daemon + mobile bridge alive.
   */
  disposeMainWindow(win: DisposableWindowLike | null | undefined): boolean {
    if (!this.enabled || this.disposed) return false;
    this.pendingTarget = null;
    this.status = { ...this.status, windowOpen: false };
    if (win && !win.isDestroyed()) {
      try {
        this.deps.onBeforeDisposeWindow?.(win);
      } catch (error) {
        this.deps.log?.(`[disposable-window] before-dispose hook failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      win.destroy();
    }
    this.deps.onWindowDisposed?.();
    this.refreshTray();
    return true;
  }

  /**
   * Call from Electron `app.on("window-all-closed")`.
   * Returns `true` when the app MUST stay alive in menu-bar mode (skip `app.quit()`).
   */
  handleWindowAllClosed(): boolean {
    return this.shouldHideInsteadOfQuit();
  }

  /** Updates live tray status counts & window state, refreshing tooltip, badge, and menu. */
  updateStatus(patch: Partial<DisposableWindowStatus>): void {
    const nextRelayState = "relayState" in patch ? patch.relayState : this.status.relayState;
    const nextPhoneConnected = "phoneConnected" in patch ? patch.phoneConnected : this.status.phoneConnected;
    const next: DisposableWindowStatus = {
      pendingApprovals: safeCount(patch.pendingApprovals, this.status.pendingApprovals),
      activeAgents: safeCount(patch.activeAgents, this.status.activeAgents),
      windowOpen: patch.windowOpen ?? this.status.windowOpen,
      ...(nextRelayState !== undefined ? { relayState: nextRelayState } : {}),
      ...(nextPhoneConnected !== undefined ? { phoneConnected: nextPhoneConnected } : {}),
    };
    const unchanged =
      next.pendingApprovals === this.status.pendingApprovals &&
      next.activeAgents === this.status.activeAgents &&
      next.windowOpen === this.status.windowOpen &&
      next.relayState === this.status.relayState &&
      next.phoneConnected === this.status.phoneConnected;
    this.status = next;
    if (!this.enabled || this.disposed) return;
    if (!unchanged || this.lastMenuSnapshot.length === 0) {
      this.refreshTray();
    }
  }

  /**
   * Recreates or focuses the main window (triggered by Tray click, `Show Feynest`,
   * `Pending Approvals`, or clicking a native macOS notification while windowless).
   */
  openWindowForTarget(target?: AttentionTarget): void {
    if (target !== undefined) {
      if (!this.status.windowOpen) {
        this.pendingTarget = target;
      } else {
        this.pendingTarget = null;
      }
    } else {
      this.pendingTarget = null;
    }
    this.deps.onShowWindow(target);
  }

  /** Returns and clears any queued notification/tray target once the recreated window is ready. */
  consumePendingTarget(): AttentionTarget | null {
    const target = this.pendingTarget;
    this.pendingTarget = null;
    return target;
  }

  /**
   * Marks the controller as quitting (e.g. from macOS Cmd+Q / `app.on("before-quit")`)
   * and tears down the tray WITHOUT re-invoking `onQuitKeepAgents` / `onQuitStopAllAgents`.
   */
  beginQuit(mode: DisposableWindowQuitMode = "keep_agents"): void {
    if (this.quitting) return;
    this.quitting = true;
    this.quitMode = mode;
    this.dispose();
  }

  /** Initiates quit in either `keep_agents` (detach daemonized chats/PTYs) or `stop_all` mode. */
  requestQuit(mode: DisposableWindowQuitMode): void {
    if (this.quitting) return;
    this.quitting = true;
    this.quitMode = mode;
    this.dispose();
    if (mode === "keep_agents") {
      this.deps.onQuitKeepAgents();
    } else {
      this.deps.onQuitStopAllAgents();
    }
  }

  /** Tears down the Tray icon and clears internal state. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pendingTarget = null;
    const tray = this.tray;
    this.tray = null;
    try {
      tray?.destroy();
    } catch {
      // Ignore already-destroyed tray handle.
    }
  }

  private refreshTray(): void {
    const items = buildDisposableTrayMenuItems(this.status, {
      showWindow: () => this.openWindowForTarget(),
      openPendingApprovals: () => {
        if (this.deps.onOpenPendingApprovals) {
          this.deps.onOpenPendingApprovals();
        } else {
          this.openWindowForTarget();
        }
      },
      quitKeepAgents: () => this.requestQuit("keep_agents"),
      quitStopAllAgents: () => this.requestQuit("stop_all"),
    });
    const tooltip = formatDisposableTrayTooltip(this.status);
    this.lastMenuSnapshot = items;
    this.lastTooltip = tooltip;
    if (!this.tray) return;
    this.tray.setToolTip(tooltip);
    if (this.platform === "darwin" && this.tray.setTitle) {
      this.tray.setTitle(this.status.pendingApprovals > 0 ? String(this.status.pendingApprovals) : "");
    }
    this.tray.setContextMenu(items);
  }
}

/**
 * Helper for Electron main (`electron/main.ts`) to create a real native `Tray` adapter
 * without pulling Electron runtime imports into Node test suites.
 */
export function createElectronTrayFactory<
  TIcon extends { isEmpty(): boolean; setTemplateImage?(flag: boolean): void },
  TMenu,
>(electron: {
  Tray: new (icon: TIcon) => {
    setToolTip(text: string): void;
    setTitle?(text: string): void;
    setContextMenu(menu: TMenu): void;
    on(event: "click", listener: () => void): void;
    destroy(): void;
  };
  Menu: {
    buildFromTemplate(
      template: Array<
        | { type: "separator" }
        | { label: string; enabled: boolean; click?: () => void }
      >,
    ): TMenu;
  };
  nativeImage: {
    createFromPath(path: string): TIcon;
    createEmpty(): TIcon;
  };
  iconPath?: string;
}): () => TrayHandle {
  return () => {
    const icon = electron.iconPath ? electron.nativeImage.createFromPath(electron.iconPath) : null;
    if (icon && !icon.isEmpty()) {
      icon.setTemplateImage?.(true);
    }
    const nativeTray = new electron.Tray(icon && !icon.isEmpty() ? icon : electron.nativeImage.createEmpty());
    return {
      setToolTip: (tooltip) => nativeTray.setToolTip(tooltip),
      setTitle: (title) => nativeTray.setTitle?.(title),
      setContextMenu: (items) => {
        const menu = electron.Menu.buildFromTemplate(
          items.map((item) =>
            item.type === "separator"
              ? { type: "separator" }
              : {
                  label: item.label ?? "",
                  enabled: item.enabled ?? true,
                  ...(item.click ? { click: item.click } : {}),
                },
          ),
        );
        nativeTray.setContextMenu(menu);
      },
      onClick: (handler) => {
        nativeTray.on("click", handler);
      },
      destroy: () => nativeTray.destroy(),
    };
  };
}
