import * as electron from "electron";
import type {
  BrowserWindowConstructorOptions,
  IpcMain,
  IpcMainInvokeEvent,
  Rectangle,
} from "electron";
import { identityIdFromPartition } from "../shared/browser-profile-import";
import { isArtifactPartition } from "./artifact-sandbox";
import { GuestDebuggerHub, guestDebuggerHub } from "./guest-debugger-hub";
import {
  PAPER_DEFAULT_JPEG_QUALITY,
  PAPER_MAX_HEIGHT,
  PAPER_MAX_WIDTH,
  PaperSnapshotStore,
  encodePaperNativeImage,
  isValidPaperTileId,
  isValidPaperWorkdeskId,
  type NativeImageFactory,
  type NativeImageLike,
  type PaperSnapshotMeta,
} from "./paper-protocol";
import type { SurfaceGuardProviders } from "./surface-lifecycle";

/**
 * Off-Paint Background Agent `BrowserWindow` Pool
 * (Featherweight Feynest Wave 2 — Track T6b).
 *
 * Hosts background agent-driven browser tasks in hidden `offscreen: true`
 * `BrowserWindow` instances (`0` macOS WindowServer CALayers) sharing the
 * tile's exact profile partition (`persist:identity-*`) so cookies & logins
 * match seamlessly without mounting a `<webview>` inside `mainWindow`.
 *
 * Key invariants:
 * 1. Strict Electron hardening & containment: `show: false`, `offscreen: true`,
 *    `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`,
 *    `webSecurity: true`, `webviewTag: false`, `setWindowOpenHandler(deny)`,
 *    `will-navigate`/`will-redirect`/`will-attach-webview` containment,
 *    session-scoped permission & download denial for owned offscreen windows,
 *    and crash-safe deferred destroy on `render-process-gone`.
 * 2. Strict partition & URL validation: refuses artifact partitions and any
 *    non-identity partition; rejects ASCII control characters; allows only
 *    normalized `http:`, `https:`, or `about:blank`.
 * 3. Bounded concurrency (`MAX_OFFSCREEN_WINDOWS = 3`) with LRU eviction of
 *    idle non-driven windows, idle reap (`IDLE_REAP_MS = 60_000`), serialized
 *    per-tile `acquire()`, and deduplicated `handoffToLive()`.
 * 4. 1 Hz dirty-gated `paint` refresh (`MIN_PAINT_INTERVAL_MS = 1000`): empty
 *    `dirtyRect` paints are skipped; rapid 60 Hz paints emit at most 1 bounded
 *    JPEG snapshot per second into `PaperSnapshotStore` with zero raw
 *    `NativeImage` retention between paints.
 * 5. Critical security guard: checks BOTH `isSecretLocked(tileId)` AND
 *    monotonic `secretLockEpoch` before persisting ANY paint or handoff frame,
 *    and evicts previously stored snapshots immediately on `notifySecretLock()`
 *    or `taintEntry()`.
 * 6. Seamless `handoffToLive(tileId)`: flushes storage, reads `{ url, title,
 *    partition, scrollOffset }` with `userGesture = false`, captures a final
 *    guarded paper frame, and destroys the offscreen window BEFORE returning
 *    so two pages never coexist.
 */

export const MAX_OFFSCREEN_WINDOWS = 3;
export const IDLE_REAP_MS = 60_000;
export const MIN_PAINT_INTERVAL_MS = 1_000;
export const OFFSCREEN_IDLE_FRAME_RATE = 1;
export const OFFSCREEN_ACTIVE_FRAME_RATE = 10;
export const DEFAULT_OFFSCREEN_WIDTH = 1280;
export const DEFAULT_OFFSCREEN_HEIGHT = 800;
export const MAX_OFFSCREEN_DIMENSION = 3840;
export const OFFSCREEN_REAP_SWEEP_MS = 15_000;

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const SCROLL_READ_SCRIPT =
  "({ x: Number(window.scrollX) || 0, y: Number(window.scrollY) || 0 })";

export type OffscreenPoolErrorCode =
  | "disposed"
  | "invalid_args"
  | "invalid_partition"
  | "invalid_url"
  | "capacity_reached";

export class OffscreenPoolError extends Error {
  constructor(
    readonly code: OffscreenPoolErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "OffscreenPoolError";
  }
}

/**
 * Validates that `partition` is a legitimate managed browser identity partition
 * (`persist:identity-<id>`) and NEVER an artifact sandbox or arbitrary partition.
 */
export function isValidOffscreenPartition(partition: unknown): partition is string {
  if (typeof partition !== "string" || partition.length === 0 || partition.length > 192) {
    return false;
  }
  if (/[\s\0\\/]|\.\./.test(partition)) return false;
  if (isArtifactPartition(partition) || /feynest-artifact/i.test(partition)) {
    return false;
  }
  return identityIdFromPartition(partition) !== null;
}

/**
 * Validates and normalizes an offscreen agent target URL (`http:`, `https:`,
 * or `about:blank`). Rejects ASCII control characters (`\x00-\x1F`, `\x7F`),
 * `file:`, `javascript:`, `data:`, `feynest-artifact:`, `feynest-paper:`, and
 * malformed strings.
 */
export function normalizeAllowedOffscreenUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string") return null;
  if (CONTROL_CHAR_RE.test(rawUrl)) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 8_192) return null;
  if (trimmed === "about:blank") return "about:blank";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function isAllowedOffscreenUrl(rawUrl: unknown): rawUrl is string {
  return normalizeAllowedOffscreenUrl(rawUrl) !== null;
}

export interface OffscreenSessionLike {
  flushStorageData?(): void | Promise<void>;
  prependListener?(
    event: "will-download",
    listener: (
      event: { preventDefault?: () => void },
      item?: { cancel?: () => void },
      webContents?: { id?: number } | null,
    ) => void,
  ): unknown;
  on?(
    event: "will-download",
    listener: (
      event: { preventDefault?: () => void },
      item?: { cancel?: () => void },
      webContents?: { id?: number } | null,
    ) => void,
  ): unknown;
  setPermissionRequestHandler?(
    handler:
      | ((
          webContents: { id?: number } | null,
          permission: string,
          callback: (permissionGranted: boolean) => void,
        ) => void)
      | null,
  ): void;
  setPermissionCheckHandler?(
    handler: ((webContents: { id?: number } | null, permission: string) => boolean) | null,
  ): void;
}

export interface OffscreenWebContentsLike {
  readonly id: number;
  isDestroyed(): boolean;
  getURL(): string;
  getTitle(): string;
  loadURL(url: string): Promise<void>;
  setFrameRate?(fps: number): void;
  setWindowOpenHandler?(
    handler: (details: { url: string }) => { action: "allow" | "deny" },
  ): void;
  capturePage?(rect?: Rectangle): Promise<NativeImageLike>;
  executeJavaScript?<T = unknown>(code: string, userGesture?: boolean): Promise<T>;
  executeJavaScriptInIsolatedWorld?<T = unknown>(
    worldId: number,
    scripts: Array<{ code: string }>,
    userGesture?: boolean,
  ): Promise<T>;
  session?: OffscreenSessionLike;
  on(
    event: "paint",
    listener: (event: unknown, dirtyRect: Rectangle, image: NativeImageLike) => void,
  ): unknown;
  on(event: "destroyed", listener: () => void): unknown;
  on(event: string, listener: (...args: any[]) => void): unknown;
  removeListener?(event: string, listener: (...args: any[]) => void): unknown;
  off?(event: string, listener: (...args: any[]) => void): unknown;
}

export interface OffscreenWindowLike {
  readonly webContents: OffscreenWebContentsLike;
  isDestroyed(): boolean;
  destroy(): void;
  setSize?(width: number, height: number): void;
  on?(event: "closed", listener: () => void): unknown;
  removeListener?(event: string, listener: (...args: any[]) => void): unknown;
  off?(event: string, listener: (...args: any[]) => void): unknown;
}

export interface OffscreenAcquireRequest {
  workdeskId: string;
  tileId: string;
  url: string;
  partition: string;
  width?: number;
  height?: number;
  /** True while an agent actively drives this tile (bumps frame rate & blocks LRU/idle reap). */
  driven?: boolean;
  theme?: "dark" | "light";
}

export interface OffscreenAcquireResult {
  tileId: string;
  workdeskId: string;
  webContentsId: number;
  partition: string;
  url: string;
  reused: boolean;
}

export interface OffscreenHandoffResult {
  tileId: string;
  workdeskId: string;
  url: string;
  title: string;
  partition: string;
  scrollOffset: { x: number; y: number };
  paper: PaperSnapshotMeta | null;
  paperBlocked: boolean;
}

export interface OffscreenEntrySummary {
  tileId: string;
  workdeskId: string;
  webContentsId: number;
  partition: string;
  url: string;
  driven: boolean;
  createdAt: number;
  lastUsedAt: number;
  lastPaintStoredAt: number | null;
  paintStoredCount: number;
  paintSkippedCount: number;
  paintBlockedCount: number;
}

export interface OffscreenBrowserPoolOptions {
  paperStore: PaperSnapshotStore;
  debuggerHub?: GuestDebuggerHub;
  guards?: Pick<
    SurfaceGuardProviders,
    "isSecretLocked" | "getSecretLockEpoch" | "isAuthInProgress"
  >;
  /** Max concurrent offscreen windows (clamped to [1, MAX_OFFSCREEN_WINDOWS = 3]). */
  maxWindows?: number;
  /** Idle duration (ms) before an un-driven window is reaped (defaults to 60_000). */
  idleReapMs?: number;
  /** Minimum interval (ms) between persisted paint snapshots (defaults to 1_000). */
  minPaintIntervalMs?: number;
  /** Periodic reap sweep interval (ms). Set `0` to disable automatic background timer. */
  autoReapIntervalMs?: number;
  /** Optional guest observer preload script path. */
  guestPreloadPath?: string;
  /** Optional predicate to suppress paper refreshes (e.g. when mainWindow is hidden). */
  shouldRefreshPaper?: (tileId: string, workdeskId: string) => boolean;
  /** Optional callback fired whenever an offscreen paint/handoff persists a new paper snapshot. */
  onPaperUpdated?: (meta: PaperSnapshotMeta) => void;
  /** Injectable BrowserWindow constructor factory for deterministic unit tests. */
  createWindow?: (options: BrowserWindowConstructorOptions) => OffscreenWindowLike;
  /** Injectable NativeImage factory for unit tests outside Electron. */
  nativeImageFactory?: NativeImageFactory;
  /** Clock override for deterministic tests. */
  now?: () => number;
  /** Timer overrides for deterministic throttle tests. */
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

interface PendingPaintFrame {
  image: NativeImageLike;
  epoch: number;
}

interface PoolEntry {
  tileId: string;
  workdeskId: string;
  partition: string;
  theme: "dark" | "light";
  win: OffscreenWindowLike;
  wc: OffscreenWebContentsLike;
  wcId: number;
  driven: boolean;
  navGeneration: number;
  createdAt: number;
  lastUsedAt: number;
  lastPaintStoredAt: number | null;
  pendingPaint: PendingPaintFrame | null;
  trailingTimer: ReturnType<typeof setTimeout> | null;
  lastPaperMeta: PaperSnapshotMeta | null;
  /** Baseline secretLockEpoch captured when this offscreen session opened. */
  expectedSecretEpoch: number;
  /** True once a secretLock active or epoch toggle was detected on this session. */
  secretTainted: boolean;
  handingOff: boolean;
  closed: boolean;
  paintStoredCount: number;
  paintSkippedCount: number;
  paintBlockedCount: number;
  onPaint: (event: unknown, dirtyRect: Rectangle, image: NativeImageLike) => void;
  onWillNavigate: (event: { preventDefault?: () => void }, url: string) => void;
  onWillRedirect: (event: { preventDefault?: () => void }, url: string) => void;
  onWillAttachWebview: (event: { preventDefault?: () => void }) => void;
  onRenderProcessGone: () => void;
  onDestroyed: () => void;
  onClosed: () => void;
}

function clampDim(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isAbortedNavigationError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as { code?: unknown; errno?: unknown; message?: unknown };
  if (rec.code === "ERR_ABORTED" || rec.errno === -3) return true;
  return typeof rec.message === "string" && rec.message.includes("ERR_ABORTED");
}

function removeListenerSafe(
  target: {
    removeListener?: (ev: string, fn: (...args: any[]) => void) => unknown;
    off?: (ev: string, fn: (...args: any[]) => void) => unknown;
  },
  event: string,
  listener: (...args: any[]) => void,
): void {
  try {
    if (typeof target.removeListener === "function") target.removeListener(event, listener);
    else if (typeof target.off === "function") target.off(event, listener);
  } catch {
    // Already torn down.
  }
}

export class OffscreenBrowserPool {
  readonly paperStore: PaperSnapshotStore;
  readonly debuggerHub: GuestDebuggerHub;
  readonly maxWindows: number;
  readonly idleReapMs: number;
  readonly minPaintIntervalMs: number;

  private readonly guards: Pick<
    SurfaceGuardProviders,
    "isSecretLocked" | "getSecretLockEpoch" | "isAuthInProgress"
  >;
  private readonly guestPreloadPath?: string;
  private readonly shouldRefreshPaper?: (tileId: string, workdeskId: string) => boolean;
  private readonly onPaperUpdated?: (meta: PaperSnapshotMeta) => void;
  private readonly createWindow: (options: BrowserWindowConstructorOptions) => OffscreenWindowLike;
  private readonly imageFactory: NativeImageFactory;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (id: ReturnType<typeof setTimeout>) => void;

  private readonly entries = new Map<string, PoolEntry>();
  private readonly byWebContentsId = new Map<number, PoolEntry>();
  private readonly localSecretEpochByTile = new Map<string, number>();
  private readonly handoffPromises = new Map<string, Promise<OffscreenHandoffResult | null>>();
  private readonly acquireChains = new Map<string, Promise<unknown>>();
  private readonly guardedSessions = new WeakSet<object>();
  private reapInterval: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  constructor(opts: OffscreenBrowserPoolOptions) {
    this.paperStore = opts.paperStore;
    this.debuggerHub = opts.debuggerHub ?? guestDebuggerHub;
    this.guards = opts.guards ?? {};
    this.maxWindows = Math.max(
      1,
      Math.min(MAX_OFFSCREEN_WINDOWS, Math.floor(opts.maxWindows ?? MAX_OFFSCREEN_WINDOWS)),
    );
    this.idleReapMs = Math.max(1_000, Math.floor(opts.idleReapMs ?? IDLE_REAP_MS));
    this.minPaintIntervalMs = Math.max(
      100,
      Math.floor(opts.minPaintIntervalMs ?? MIN_PAINT_INTERVAL_MS),
    );
    this.guestPreloadPath = opts.guestPreloadPath;
    this.shouldRefreshPaper = opts.shouldRefreshPaper;
    this.onPaperUpdated = opts.onPaperUpdated;
    this.createWindow =
      opts.createWindow ??
      ((windowOptions) =>
        new electron.BrowserWindow(windowOptions) as unknown as OffscreenWindowLike);
    this.imageFactory =
      opts.nativeImageFactory ??
      ({
        createFromBitmap: (buf, size) =>
          electron.nativeImage.createFromBitmap(buf, size) as unknown as NativeImageLike,
      } satisfies NativeImageFactory);
    this.now = opts.now ?? Date.now;
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((id) => clearTimeout(id));

    const sweepMs = opts.autoReapIntervalMs ?? OFFSCREEN_REAP_SWEEP_MS;
    if (sweepMs > 0) {
      this.reapInterval = setInterval(() => {
        this.reapIdle();
      }, sweepMs);
      this.reapInterval.unref?.();
    }
  }

  private getSecretLockEpoch(tileId: string, wcId?: number): number {
    const local = this.localSecretEpochByTile.get(tileId) ?? 0;
    const ext = this.guards.getSecretLockEpoch?.(tileId, wcId) ?? 0;
    return local + (Number.isFinite(ext) ? ext : 0);
  }

  private isSecretLocked(tileId: string, wcId?: number): boolean {
    return Boolean(this.guards.isSecretLocked?.(tileId, wcId));
  }

  private isAuthInProgress(tileId: string, wcId?: number): boolean {
    return Boolean(this.guards.isAuthInProgress?.(tileId, wcId));
  }

  /**
   * Installs offscreen-only download & permission denial guards ONCE per
   * `Session` object. Guards check `this.isOwnedWebContentsId(wc?.id)` so live
   * user `<webview>` cards sharing the identity partition are unaffected.
   */
  private ensureSessionGuards(ses: OffscreenSessionLike | undefined): void {
    if (!ses || typeof ses !== "object") return;
    if (this.guardedSessions.has(ses)) return;
    this.guardedSessions.add(ses);

    const onWillDownload = (
      event: { preventDefault?: () => void },
      item?: { cancel?: () => void },
      webContents?: { id?: number } | null,
    ) => {
      const wcId = typeof webContents?.id === "number" ? webContents.id : -1;
      if (!this.isOwnedWebContentsId(wcId)) return;
      event?.preventDefault?.();
      item?.cancel?.();
    };
    if (typeof ses.prependListener === "function") {
      ses.prependListener("will-download", onWillDownload);
    } else if (typeof ses.on === "function") {
      ses.on("will-download", onWillDownload);
    }

    ses.setPermissionRequestHandler?.((webContents, _permission, callback) => {
      const wcId = typeof webContents?.id === "number" ? webContents.id : -1;
      callback(!this.isOwnedWebContentsId(wcId));
    });
    ses.setPermissionCheckHandler?.((webContents) => {
      const wcId = typeof webContents?.id === "number" ? webContents.id : -1;
      return !this.isOwnedWebContentsId(wcId);
    });
  }

  /**
   * Notifies the pool that a blind sign-in / secretLock started on `tileId`.
   * Immediately evicts any previously persisted paper snapshot for `tileId`,
   * purges any queued paint frame, cancels pending throttle timers, and
   * increments the local monotonic epoch so delayed paint frames are blocked.
   */
  notifySecretLock(tileId: string): number {
    const next = (this.localSecretEpochByTile.get(tileId) ?? 0) + 1;
    this.localSecretEpochByTile.set(tileId, next);
    this.paperStore.deleteByTile(tileId);
    const entry = this.entries.get(tileId);
    if (entry) {
      this.taintEntry(entry);
    }
    return this.getSecretLockEpoch(tileId, entry?.wcId);
  }

  private taintEntry(entry: PoolEntry): void {
    entry.secretTainted = true;
    entry.pendingPaint = null;
    entry.lastPaperMeta = null;
    this.paperStore.delete(entry.workdeskId, entry.tileId);
    if (entry.trailingTimer !== null) {
      this.clearTimer(entry.trailingTimer);
      entry.trailingTimer = null;
    }
  }

  private checkPaintSecurity(entry: PoolEntry): { allowed: boolean; epoch: number } {
    const epoch = this.getSecretLockEpoch(entry.tileId, entry.wcId);
    if (entry.secretTainted) return { allowed: false, epoch };
    if (this.isSecretLocked(entry.tileId, entry.wcId)) {
      this.taintEntry(entry);
      return { allowed: false, epoch };
    }
    if (epoch !== entry.expectedSecretEpoch) {
      this.taintEntry(entry);
      return { allowed: false, epoch };
    }
    if (this.isAuthInProgress(entry.tileId, entry.wcId)) {
      entry.pendingPaint = null;
      if (entry.trailingTimer !== null) {
        this.clearTimer(entry.trailingTimer);
        entry.trailingTimer = null;
      }
      return { allowed: false, epoch };
    }
    return { allowed: true, epoch };
  }

  /**
   * Acquires (or reuses) a hidden `offscreen: true` `BrowserWindow` for
   * background agent browsing on `tileId`, enforcing `MAX_OFFSCREEN_WINDOWS`,
   * partition/URL validation, strict Electron hardening & containment, and
   * per-tile serialization against concurrent `acquire` / `handoffToLive`.
   */
  acquire(req: OffscreenAcquireRequest): Promise<OffscreenAcquireResult> {
    if (this.disposed) {
      return Promise.reject(
        new OffscreenPoolError("disposed", "OffscreenBrowserPool has been disposed"),
      );
    }
    if (!isValidPaperWorkdeskId(req.workdeskId) || !isValidPaperTileId(req.tileId)) {
      return Promise.reject(
        new OffscreenPoolError(
          "invalid_args",
          `Invalid offscreen workdeskId or tileId: ${JSON.stringify({ workdeskId: req.workdeskId, tileId: req.tileId })}`,
        ),
      );
    }
    if (!isValidOffscreenPartition(req.partition)) {
      return Promise.reject(
        new OffscreenPoolError(
          "invalid_partition",
          `Refusing offscreen BrowserWindow on invalid or artifact partition: ${JSON.stringify(req.partition)}`,
        ),
      );
    }
    const normalizedUrl = normalizeAllowedOffscreenUrl(req.url);
    if (!normalizedUrl) {
      return Promise.reject(
        new OffscreenPoolError(
          "invalid_url",
          `Refusing offscreen BrowserWindow navigation to disallowed URL: ${JSON.stringify(req.url)}`,
        ),
      );
    }

    const prev = this.acquireChains.get(req.tileId) ?? Promise.resolve();
    const run = prev.then(() => this.acquireSerialized(req, normalizedUrl));
    const cleanup = () => {
      if (this.acquireChains.get(req.tileId) === tail) {
        this.acquireChains.delete(req.tileId);
      }
    };
    const tail: Promise<void> = run.then(cleanup, cleanup);
    this.acquireChains.set(req.tileId, tail);
    return run;
  }

  private async acquireSerialized(
    req: OffscreenAcquireRequest,
    normalizedUrl: string,
  ): Promise<OffscreenAcquireResult> {
    // Wait for any in-flight handoffToLive() on this tile before acquiring/creating.
    while (this.handoffPromises.has(req.tileId)) {
      await this.handoffPromises.get(req.tileId)?.catch(() => undefined);
    }
    if (this.disposed) {
      throw new OffscreenPoolError("disposed", "OffscreenBrowserPool has been disposed");
    }

    const now = this.now();
    const existing = this.entries.get(req.tileId);
    if (
      existing &&
      !existing.closed &&
      !existing.handingOff &&
      !existing.win.isDestroyed() &&
      !existing.wc.isDestroyed()
    ) {
      if (existing.workdeskId === req.workdeskId && existing.partition === req.partition) {
        existing.lastUsedAt = now;
        if (req.driven !== undefined) {
          this.applyDrivenState(existing, req.driven);
        }
        if (req.width !== undefined || req.height !== undefined) {
          existing.win.setSize?.(
            clampDim(req.width, DEFAULT_OFFSCREEN_WIDTH, 320, 1920),
            clampDim(req.height, DEFAULT_OFFSCREEN_HEIGHT, 240, 1440),
          );
        }
        const currentUrl = existing.wc.getURL();
        if (normalizedUrl !== currentUrl) {
          const gen = ++existing.navGeneration;
          try {
            await existing.wc.loadURL(normalizedUrl);
          } catch (err) {
            // A superseded navigation's ERR_ABORTED must not destroy the newer navigation.
            if (existing.navGeneration !== gen && isAbortedNavigationError(err)) {
              return {
                tileId: existing.tileId,
                workdeskId: existing.workdeskId,
                webContentsId: existing.wcId,
                partition: existing.partition,
                url: existing.wc.isDestroyed() ? normalizedUrl : existing.wc.getURL() || normalizedUrl,
                reused: true,
              };
            }
            throw err;
          }
          if (
            this.disposed ||
            existing.closed ||
            existing.handingOff ||
            existing.win.isDestroyed() ||
            existing.wc.isDestroyed()
          ) {
            throw new OffscreenPoolError(
              "disposed",
              "OffscreenBrowserPool disposed or window closed during navigation",
            );
          }
        }
        return {
          tileId: existing.tileId,
          workdeskId: existing.workdeskId,
          webContentsId: existing.wcId,
          partition: existing.partition,
          url: existing.wc.getURL() || normalizedUrl,
          reused: true,
        };
      }
      // Different workdesk or profile partition: destroy old window before opening new.
      this.destroyEntry(existing);
    }

    // Enforce MAX_OFFSCREEN_WINDOWS cap: evict oldest idle non-driven window first.
    if (this.entries.size >= this.maxWindows) {
      const evicted = this.evictOldestIdle();
      if (!evicted) {
        throw new OffscreenPoolError(
          "capacity_reached",
          `OffscreenBrowserPool cap reached (${this.maxWindows} active driven windows)`,
        );
      }
    }

    const width = clampDim(req.width, DEFAULT_OFFSCREEN_WIDTH, 320, 1920);
    const height = clampDim(req.height, DEFAULT_OFFSCREEN_HEIGHT, 240, 1440);
    const windowOptions: BrowserWindowConstructorOptions = {
      show: false,
      width,
      height,
      paintWhenInitiallyHidden: true,
      webPreferences: {
        offscreen: true,
        partition: req.partition,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        nodeIntegrationInWorker: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        webviewTag: false,
        allowRunningInsecureContent: false,
        plugins: false,
        backgroundThrottling: false,
        autoplayPolicy: "document-user-activation-required",
        ...(this.guestPreloadPath ? { preload: this.guestPreloadPath } : {}),
      },
    };

    const win = this.createWindow(windowOptions);
    let entry: PoolEntry;
    try {
      const wc = win.webContents;
      const wcId = wc.id;
      const driven = Boolean(req.driven);
      const baselineEpoch = this.getSecretLockEpoch(req.tileId, wcId);

      entry = {
        tileId: req.tileId,
        workdeskId: req.workdeskId,
        partition: req.partition,
        theme: req.theme ?? "light",
        win,
        wc,
        wcId,
        driven,
        navGeneration: 1,
        createdAt: now,
        lastUsedAt: now,
        lastPaintStoredAt: null,
        pendingPaint: null,
        trailingTimer: null,
        lastPaperMeta: null,
        expectedSecretEpoch: baselineEpoch,
        secretTainted: this.isSecretLocked(req.tileId, wcId),
        handingOff: false,
        closed: false,
        paintStoredCount: 0,
        paintSkippedCount: 0,
        paintBlockedCount: 0,
        onPaint: (_event, dirtyRect, image) => {
          this.handlePaint(entry, dirtyRect, image);
        },
        onWillNavigate: (event, url) => {
          if (!isAllowedOffscreenUrl(url)) event?.preventDefault?.();
        },
        onWillRedirect: (event, url) => {
          if (!isAllowedOffscreenUrl(url)) event?.preventDefault?.();
        },
        onWillAttachWebview: (event) => {
          event?.preventDefault?.();
        },
        onRenderProcessGone: () => {
          // Defer win.destroy() off the render-process-gone stack (Electron 41 crash safety).
          this.cleanupEntry(entry, false);
          this.setTimer(() => {
            if (!win.isDestroyed()) {
              try {
                win.destroy();
              } catch {
                // Already torn down.
              }
            }
          }, 0);
        },
        onDestroyed: () => {
          this.cleanupEntry(entry, false);
        },
        onClosed: () => {
          this.cleanupEntry(entry, false);
        },
      };

      // Hardened webContents containment BEFORE loading any untrusted URL.
      wc.setWindowOpenHandler?.(() => ({ action: "deny" }));
      wc.on("will-navigate", entry.onWillNavigate);
      wc.on("will-redirect", entry.onWillRedirect);
      wc.on("will-attach-webview", entry.onWillAttachWebview);
      wc.on("render-process-gone", entry.onRenderProcessGone);
      wc.on("paint", entry.onPaint);
      wc.on("destroyed", entry.onDestroyed);
      win.on?.("closed", entry.onClosed);

      this.entries.set(req.tileId, entry);
      this.byWebContentsId.set(wcId, entry);
      this.ensureSessionGuards(wc.session);

      if (entry.secretTainted) {
        this.taintEntry(entry);
      }

      wc.setFrameRate?.(driven ? OFFSCREEN_ACTIVE_FRAME_RATE : OFFSCREEN_IDLE_FRAME_RATE);
    } catch (err) {
      if (!win.isDestroyed()) {
        try {
          win.destroy();
        } catch {
          // Ignore teardown error.
        }
      }
      throw err;
    }

    const gen = entry.navGeneration;
    try {
      await entry.wc.loadURL(normalizedUrl);
    } catch (err) {
      if (entry.navGeneration === gen && !entry.handingOff) {
        this.destroyEntry(entry);
      }
      throw err;
    }

    if (
      this.disposed ||
      entry.closed ||
      entry.handingOff ||
      entry.win.isDestroyed() ||
      entry.wc.isDestroyed()
    ) {
      this.destroyEntry(entry);
      throw new OffscreenPoolError(
        "disposed",
        "OffscreenBrowserPool disposed or window closed during initial load",
      );
    }

    return {
      tileId: entry.tileId,
      workdeskId: entry.workdeskId,
      webContentsId: entry.wcId,
      partition: entry.partition,
      url: entry.wc.getURL() || normalizedUrl,
      reused: false,
    };
  }

  private applyDrivenState(entry: PoolEntry, driven: boolean): void {
    entry.driven = driven;
    entry.lastUsedAt = this.now();
    if (!entry.wc.isDestroyed()) {
      entry.wc.setFrameRate?.(driven ? OFFSCREEN_ACTIVE_FRAME_RATE : OFFSCREEN_IDLE_FRAME_RATE);
    }
  }

  /** Marks whether an agent is actively executing actions on `tileId` (10 Hz vs 1 Hz & reap protection). */
  setDriven(tileId: string, driven: boolean): boolean {
    const entry = this.entries.get(tileId);
    if (!entry || entry.closed || entry.handingOff) return false;
    this.applyDrivenState(entry, driven);
    return true;
  }

  /** Touches LRU activity timestamp for `tileId`. */
  touch(tileId: string): boolean {
    const entry = this.entries.get(tileId);
    if (!entry || entry.closed || entry.handingOff) return false;
    entry.lastUsedAt = this.now();
    return true;
  }

  private handlePaint(entry: PoolEntry, dirtyRect: Rectangle, image: NativeImageLike): void {
    if (entry.closed || entry.handingOff || this.disposed || entry.wc.isDestroyed()) return;

    // 1. Dirty-rect gate: skip empty/zero-area paints immediately.
    if (!dirtyRect || dirtyRect.width <= 0 || dirtyRect.height <= 0 || !image || image.isEmpty()) {
      entry.paintSkippedCount++;
      return;
    }

    // 2. CRITICAL SECURITY GUARD: check secretLocks AND monotonic secretLockEpoch.
    const sec = this.checkPaintSecurity(entry);
    if (!sec.allowed) {
      entry.paintBlockedCount++;
      return;
    }

    // Optional visibility/refresh gate (e.g. mainWindow minimized).
    if (this.shouldRefreshPaper && !this.shouldRefreshPaper(entry.tileId, entry.workdeskId)) {
      entry.paintSkippedCount++;
      return;
    }

    const now = this.now();
    const elapsed =
      entry.lastPaintStoredAt === null ? this.minPaintIntervalMs : now - entry.lastPaintStoredAt;

    if (elapsed >= this.minPaintIntervalMs) {
      if (entry.trailingTimer !== null) {
        this.clearTimer(entry.trailingTimer);
        entry.trailingTimer = null;
      }
      entry.pendingPaint = null;
      this.persistPaintFrame(entry, image, sec.epoch, now);
      return;
    }

    // Inside 1 Hz throttle window: retain only the newest dirty frame for trailing flush.
    // Clamp waitMs against backward clock jumps so trailing flush stays bounded <= minPaintIntervalMs.
    entry.paintSkippedCount++;
    entry.pendingPaint = { image, epoch: sec.epoch };
    if (entry.trailingTimer === null) {
      const waitMs = Math.min(
        this.minPaintIntervalMs,
        Math.max(1, this.minPaintIntervalMs - elapsed),
      );
      entry.trailingTimer = this.setTimer(() => {
        entry.trailingTimer = null;
        this.flushPendingPaint(entry);
      }, waitMs);
    }
  }

  private flushPendingPaint(entry: PoolEntry): void {
    const pending = entry.pendingPaint;
    entry.pendingPaint = null;
    if (!pending || entry.closed || entry.handingOff || this.disposed || entry.wc.isDestroyed()) {
      return;
    }

    const sec = this.checkPaintSecurity(entry);
    if (!sec.allowed || sec.epoch !== pending.epoch) {
      entry.paintBlockedCount++;
      return;
    }
    if (this.shouldRefreshPaper && !this.shouldRefreshPaper(entry.tileId, entry.workdeskId)) {
      entry.paintSkippedCount++;
      return;
    }
    this.persistPaintFrame(entry, pending.image, pending.epoch, this.now());
  }

  private persistPaintFrame(
    entry: PoolEntry,
    image: NativeImageLike,
    expectedEpoch: number,
    now: number,
  ): PaperSnapshotMeta | null {
    const pre = this.checkPaintSecurity(entry);
    if (!pre.allowed || pre.epoch !== expectedEpoch) {
      entry.paintBlockedCount++;
      return null;
    }

    const backdropRgb: readonly [number, number, number] =
      entry.theme === "dark" ? [26, 25, 24] : [255, 255, 255];
    const encoded = encodePaperNativeImage(image, this.imageFactory, {
      maxWidth: PAPER_MAX_WIDTH,
      maxHeight: PAPER_MAX_HEIGHT,
      quality: PAPER_DEFAULT_JPEG_QUALITY,
      backdropRgb,
    });
    if (!encoded) {
      entry.paintSkippedCount++;
      return null;
    }

    // Re-verify security guard & monotonic epoch right before persisting to PaperSnapshotStore.
    const post = this.checkPaintSecurity(entry);
    if (!post.allowed || post.epoch !== expectedEpoch) {
      entry.paintBlockedCount++;
      return null;
    }

    const meta = this.paperStore.put({
      workdeskId: entry.workdeskId,
      tileId: entry.tileId,
      jpeg: encoded.jpeg,
      width: encoded.width,
      height: encoded.height,
      capturedAt: now,
    });
    entry.lastPaintStoredAt = now;
    entry.lastPaperMeta = meta;
    entry.paintStoredCount++;
    this.onPaperUpdated?.(meta);
    return meta;
  }

  private async readScrollOffset(wc: OffscreenWebContentsLike): Promise<{ x: number; y: number }> {
    try {
      let rawScroll: { x?: unknown; y?: unknown } | undefined;
      if (typeof wc.executeJavaScriptInIsolatedWorld === "function") {
        rawScroll = await wc.executeJavaScriptInIsolatedWorld<{ x?: unknown; y?: unknown }>(
          1,
          [{ code: SCROLL_READ_SCRIPT }],
          false,
        );
      } else if (typeof wc.executeJavaScript === "function") {
        rawScroll = await wc.executeJavaScript<{ x?: unknown; y?: unknown }>(
          SCROLL_READ_SCRIPT,
          false,
        );
      }
      const sx =
        typeof rawScroll?.x === "number" && Number.isFinite(rawScroll.x)
          ? Math.max(0, Math.round(rawScroll.x))
          : 0;
      const sy =
        typeof rawScroll?.y === "number" && Number.isFinite(rawScroll.y)
          ? Math.max(0, Math.round(rawScroll.y))
          : 0;
      return { x: sx, y: sy };
    } catch {
      return { x: 0, y: 0 };
    }
  }

  /**
   * Seamlessly hands off an offscreen agent window to a live `<webview>` tile:
   * - Deduplicates concurrent calls for the same `tileId`.
   * - Flushes storage so cookies/localStorage are persisted on the shared partition.
   * - Reads `{ url, title, partition, scrollOffset }` with `userGesture = false`.
   * - Captures a final guarded paper snapshot (refusing if `secretLocks` or
   *   `secretLockEpoch` was active/toggled before or during capture, falling back
   *   to any existing untainted `PaperSnapshotStore` entry rather than retaining
   *   raw `NativeImage` bitmaps in memory).
   * - Destroys the offscreen window BEFORE returning so two pages never coexist.
   */
  handoffToLive(tileId: string): Promise<OffscreenHandoffResult | null> {
    const existingPromise = this.handoffPromises.get(tileId);
    if (existingPromise) return existingPromise;

    const entry = this.entries.get(tileId);
    if (!entry || entry.closed) return Promise.resolve(null);

    const promise = this.runHandoff(tileId, entry);
    this.handoffPromises.set(tileId, promise);
    const cleanup = () => {
      if (this.handoffPromises.get(tileId) === promise) {
        this.handoffPromises.delete(tileId);
      }
    };
    void promise.then(cleanup, cleanup);
    return promise;
  }

  private async runHandoff(
    tileId: string,
    entry: PoolEntry,
  ): Promise<OffscreenHandoffResult | null> {
    if (entry.closed) return null;

    entry.handingOff = true;
    if (entry.trailingTimer !== null) {
      this.clearTimer(entry.trailingTimer);
      entry.trailingTimer = null;
    }
    entry.pendingPaint = null;

    const startEpoch = this.getSecretLockEpoch(entry.tileId, entry.wcId);
    const wc = entry.wc;
    const alive = !wc.isDestroyed();

    const url = alive ? wc.getURL() : "";
    const title = alive ? wc.getTitle() : "";
    const partition = entry.partition;
    const workdeskId = entry.workdeskId;

    let scrollOffset = { x: 0, y: 0 };
    let paper: PaperSnapshotMeta | null = null;
    let paperBlocked = false;

    try {
      if (alive) {
        try {
          await wc.session?.flushStorageData?.();
        } catch {
          // Best-effort storage flush.
        }

        scrollOffset = await this.readScrollOffset(wc);

        // Capture final guarded paper frame before destroying the offscreen window.
        const pre = this.checkPaintSecurity(entry);
        if (!pre.allowed || pre.epoch !== startEpoch) {
          paperBlocked = true;
        } else {
          let frameImage: NativeImageLike | null = null;
          if (typeof wc.capturePage === "function" && !wc.isDestroyed()) {
            try {
              const captured = await wc.capturePage();
              if (captured && !captured.isEmpty()) frameImage = captured;
            } catch {
              frameImage = null;
            }
          }

          // Re-verify secretLocks & monotonic epoch after async capturePage()!
          const post = this.checkPaintSecurity(entry);
          if (!post.allowed || post.epoch !== startEpoch) {
            paperBlocked = true;
          } else if (frameImage) {
            paper = this.persistPaintFrame(entry, frameImage, startEpoch, this.now());
          } else {
            // Fall back to existing untainted snapshot in PaperSnapshotStore (zero raw bitmap retention).
            paper = this.paperStore.get(workdeskId, tileId);
          }
        }
      }
    } finally {
      // ALWAYS destroy offscreen window before returning so two pages never coexist.
      this.destroyEntry(entry);
    }

    return {
      tileId,
      workdeskId,
      url,
      title,
      partition,
      scrollOffset,
      paper,
      paperBlocked,
    };
  }

  private evictOldestIdle(): boolean {
    let oldest: PoolEntry | null = null;
    for (const entry of this.entries.values()) {
      if (entry.driven || entry.handingOff || entry.closed) continue;
      if (!oldest || entry.lastUsedAt < oldest.lastUsedAt) {
        oldest = entry;
      }
    }
    if (!oldest) return false;
    this.destroyEntry(oldest);
    return true;
  }

  /** Reaps all idle non-driven offscreen windows past `idleReapMs`. */
  reapIdle(now = this.now()): string[] {
    const reaped: string[] = [];
    for (const entry of [...this.entries.values()]) {
      if (entry.driven || entry.handingOff || entry.closed) continue;
      if (now - entry.lastUsedAt >= this.idleReapMs) {
        this.destroyEntry(entry);
        reaped.push(entry.tileId);
      }
    }
    return reaped;
  }

  close(tileId: string): boolean {
    const entry = this.entries.get(tileId);
    if (!entry) return false;
    this.destroyEntry(entry);
    return true;
  }

  clearWorkdesk(workdeskId: string): number {
    let closed = 0;
    for (const entry of [...this.entries.values()]) {
      if (entry.workdeskId !== workdeskId) continue;
      this.destroyEntry(entry);
      closed++;
    }
    return closed;
  }

  private destroyEntry(entry: PoolEntry): void {
    this.cleanupEntry(entry, true);
  }

  private cleanupEntry(entry: PoolEntry, shouldDestroyWindow: boolean): void {
    if (entry.closed) return;
    entry.closed = true;
    if (entry.trailingTimer !== null) {
      this.clearTimer(entry.trailingTimer);
      entry.trailingTimer = null;
    }
    entry.pendingPaint = null;

    if (this.entries.get(entry.tileId) === entry) {
      this.entries.delete(entry.tileId);
    }
    if (this.byWebContentsId.get(entry.wcId) === entry) {
      this.byWebContentsId.delete(entry.wcId);
    }

    removeListenerSafe(entry.wc, "paint", entry.onPaint);
    removeListenerSafe(entry.wc, "will-navigate", entry.onWillNavigate);
    removeListenerSafe(entry.wc, "will-redirect", entry.onWillRedirect);
    removeListenerSafe(entry.wc, "will-attach-webview", entry.onWillAttachWebview);
    removeListenerSafe(entry.wc, "render-process-gone", entry.onRenderProcessGone);
    removeListenerSafe(entry.wc, "destroyed", entry.onDestroyed);
    removeListenerSafe(entry.win, "closed", entry.onClosed);

    this.debuggerHub.releaseAll(entry.wcId);

    if (shouldDestroyWindow && !entry.win.isDestroyed()) {
      try {
        entry.win.destroy();
      } catch {
        // Window already destroyed.
      }
    }
  }

  /** Lookup owned offscreen WebContents (useful for `BrowserService.guest()` integration). */
  getWebContents(tileId: string): OffscreenWebContentsLike | null {
    const entry = this.entries.get(tileId);
    if (!entry || entry.closed || entry.wc.isDestroyed()) return null;
    return entry.wc;
  }

  /** Lookup owned offscreen WebContents by numeric ID (for `BrowserService.pageById`). */
  getWebContentsById(webContentsId: number): OffscreenWebContentsLike | null {
    const entry = this.byWebContentsId.get(webContentsId);
    if (!entry || entry.closed || entry.wc.isDestroyed()) return null;
    return entry.wc;
  }

  isOwnedWebContentsId(webContentsId: number): boolean {
    const entry = this.byWebContentsId.get(webContentsId);
    return Boolean(entry && !entry.closed && !entry.wc.isDestroyed());
  }

  has(tileId: string): boolean {
    const entry = this.entries.get(tileId);
    return Boolean(entry && !entry.closed && !entry.win.isDestroyed());
  }

  size(): number {
    return this.entries.size;
  }

  getSummary(tileId: string): OffscreenEntrySummary | null {
    const entry = this.entries.get(tileId);
    if (!entry || entry.closed) return null;
    return {
      tileId: entry.tileId,
      workdeskId: entry.workdeskId,
      webContentsId: entry.wcId,
      partition: entry.partition,
      url: entry.wc.isDestroyed() ? "" : entry.wc.getURL(),
      driven: entry.driven,
      createdAt: entry.createdAt,
      lastUsedAt: entry.lastUsedAt,
      lastPaintStoredAt: entry.lastPaintStoredAt,
      paintStoredCount: entry.paintStoredCount,
      paintSkippedCount: entry.paintSkippedCount,
      paintBlockedCount: entry.paintBlockedCount,
    };
  }

  list(): OffscreenEntrySummary[] {
    const out: OffscreenEntrySummary[] = [];
    for (const tileId of this.entries.keys()) {
      const s = this.getSummary(tileId);
      if (s) out.push(s);
    }
    return out;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.reapInterval !== null) {
      clearInterval(this.reapInterval);
      this.reapInterval = null;
    }
    for (const entry of [...this.entries.values()]) {
      this.destroyEntry(entry);
    }
    this.entries.clear();
    this.byWebContentsId.clear();
    this.localSecretEpochByTile.clear();
  }
}

export interface RegisterOffscreenBrowserIpcOptions {
  ipcMain: IpcMain;
  pool: OffscreenBrowserPool;
  isAppSender: (event: IpcMainInvokeEvent) => boolean;
}

function extractValidatedTileId(raw: unknown): string | null {
  if (typeof raw === "string") {
    return isValidPaperTileId(raw) ? raw : null;
  }
  if (!isPlainObject(raw)) return null;
  const candidate =
    typeof raw.tileId === "string"
      ? raw.tileId
      : typeof raw.surfaceId === "string"
        ? raw.surfaceId
        : "";
  return isValidPaperTileId(candidate) ? candidate : null;
}

function isValidOptionalDim(value: unknown): value is number | undefined {
  if (value === undefined) return true;
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= MAX_OFFSCREEN_DIMENSION
  );
}

/**
 * Registers narrow, sender-validated, fail-closed IPC handlers for
 * `OffscreenBrowserPool` (`surface:offscreen-*`). Designed for concise T0
 * wiring in `electron/main.ts` and `electron/preload.ts`.
 */
export function registerOffscreenBrowserIpc(opts: RegisterOffscreenBrowserIpcOptions): void {
  const { ipcMain, pool, isAppSender } = opts;

  const assertSender = (event: IpcMainInvokeEvent) => {
    if (!isAppSender(event)) {
      throw new Error("Offscreen browser pool IPC is only for the app window");
    }
  };

  ipcMain.handle("surface:offscreen-acquire", async (event, raw: unknown) => {
    assertSender(event);
    if (!isPlainObject(raw)) {
      return { ok: false as const, code: "invalid_args", message: "Expected plain object payload" };
    }
    if (!isValidOptionalDim(raw.width) || !isValidOptionalDim(raw.height)) {
      return {
        ok: false as const,
        code: "invalid_args",
        message: `width and height must be finite numbers in (0, ${MAX_OFFSCREEN_DIMENSION}]`,
      };
    }
    if (raw.driven !== undefined && typeof raw.driven !== "boolean") {
      return { ok: false as const, code: "invalid_args", message: "driven must be a boolean" };
    }
    if (raw.theme !== undefined && raw.theme !== "dark" && raw.theme !== "light") {
      return {
        ok: false as const,
        code: "invalid_args",
        message: 'theme must be "dark" or "light"',
      };
    }
    try {
      const res = await pool.acquire({
        workdeskId: typeof raw.workdeskId === "string" ? raw.workdeskId : "",
        tileId:
          typeof raw.tileId === "string"
            ? raw.tileId
            : typeof raw.surfaceId === "string"
              ? raw.surfaceId
              : "",
        url: typeof raw.url === "string" ? raw.url : "",
        partition: typeof raw.partition === "string" ? raw.partition : "",
        width: raw.width,
        height: raw.height,
        driven: raw.driven,
        theme: raw.theme,
      });
      return { ok: true as const, ...res };
    } catch (err) {
      const code = err instanceof OffscreenPoolError ? err.code : "acquire_failed";
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false as const, code, message };
    }
  });

  ipcMain.handle("surface:offscreen-set-driven", (event, raw: unknown): boolean => {
    assertSender(event);
    if (!isPlainObject(raw)) return false;
    const tileId = extractValidatedTileId(raw);
    if (!tileId || typeof raw.driven !== "boolean") return false;
    return pool.setDriven(tileId, raw.driven);
  });

  ipcMain.handle(
    "surface:offscreen-handoff",
    (event, raw: unknown): Promise<OffscreenHandoffResult | null> => {
      assertSender(event);
      const tileId = extractValidatedTileId(raw);
      if (!tileId) return Promise.resolve(null);
      return pool.handoffToLive(tileId);
    },
  );

  ipcMain.handle("surface:offscreen-close", (event, raw: unknown): boolean => {
    assertSender(event);
    const tileId = extractValidatedTileId(raw);
    if (!tileId) return false;
    return pool.close(tileId);
  });

  ipcMain.handle(
    "surface:offscreen-status",
    (event, raw?: unknown): OffscreenEntrySummary | OffscreenEntrySummary[] | null => {
      assertSender(event);
      if (raw === undefined) return pool.list();
      const tileId = extractValidatedTileId(raw);
      if (!tileId) return null;
      return pool.getSummary(tileId);
    },
  );
}
