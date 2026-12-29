import * as electron from "electron";
import type { IpcMain, IpcMainInvokeEvent } from "electron";
import {
  DebuggerHubError,
  GuestDebuggerHub,
  guestDebuggerHub,
  type DebuggableWebContents,
} from "./guest-debugger-hub";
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
import {
  OffscreenBrowserPool,
  registerOffscreenBrowserIpc,
  type OffscreenBrowserPoolOptions,
} from "./offscreen-browser-pool";

/**
 * Main-process Living Paper surface lifecycle & capture guard controller
 * (Featherweight Feynest Wave 1 — Track T6).
 *
 * Implements:
 * 1. The complete Living Paper Capture Guard Matrix: refuses snapshot capture
 *    when blind sign-in `secretLocks` or auth flows are active, audio/media is
 *    playing, an active download/dialog/form-input is open, or an agent holds
 *    an active interaction lease — returning a clean redacted/placeholder state
 *    instead of ever screenshotting credentials or interrupting live work.
 * 2. Complete Never-Freeze / Never-Discard Eviction Guard Matrix.
 * 3. Shared CDP freeze/unfreeze via ref-counted `GuestDebuggerHub` with
 *    Electron 41 hidden-state fallback (`mode: "throttled-hidden"`).
 * 4. Bounded concurrency (<= 2) paper capture into `PaperSnapshotStore`
 *    (`feynest-paper://`), with post-capture race re-verification.
 * 5. Narrow, sender-validated IPC registration for T0 wiring in `electron/main.ts`.
 */

/** Grace tail (ms) after audio stops before freeze/discard is permitted. */
export const AUDIO_GUARD_GRACE_MS = 3_000;
/** Grace period (ms) before a dirty-form surface can even be frozen (never discarded). */
export const FORM_DIRTY_FREEZE_GRACE_MS = 5 * 60_000;
/** Max concurrent main-process capturePage() calls across all tiles. */
export const MAX_CONCURRENT_PAPER_CAPTURES = 2;

export interface SurfaceGuardSignals {
  /** Blind sign-in `secretLocks` active: MUST REFUSE capture, freeze, and discard. */
  secretLocked: boolean;
  /** Manual login draft, pending save-offer, OAuth child popup, Chrome sync, or password/OTP focus. */
  authOrLoginInProgress: boolean;
  /** Page is currently audible or within the 3s post-audio grace tail. */
  audible: boolean;
  /** Page has playing video/media (even if muted). */
  mediaPlaying: boolean;
  /** Active camera/microphone/screen-share grant or live MediaStream. */
  webrtcOrCapture: boolean;
  /** Progressing download initiated from this page. */
  activeDownload: boolean;
  /** Open JavaScript alert/confirm/prompt/beforeunload dialog. */
  dialogOpen: boolean;
  /** Unsaved / dirty form inputs or unsaved artifact changes. */
  formDirty: boolean;
  /** User is actively typing/focused in a form input or editable field. */
  activeFormInput: boolean;
  /** DevTools attached to this WebContents. */
  devtoolsOpen: boolean;
  /** Agent holds an active browser interaction lease / read / draw / pending ask / hold. */
  agentActive: boolean;
  /** User explicitly pinned this surface live. */
  pinnedLive: boolean;
  /** Surface is projected in Grid view or ArtifactFullView. */
  gridProjected: boolean;
  /** Whether the surface is currently visible on screen (used for muted-video freeze rule). */
  onScreen?: boolean;
}

export const EMPTY_SURFACE_GUARD_SIGNALS: Readonly<SurfaceGuardSignals> = Object.freeze({
  secretLocked: false,
  authOrLoginInProgress: false,
  audible: false,
  mediaPlaying: false,
  webrtcOrCapture: false,
  activeDownload: false,
  dialogOpen: false,
  formDirty: false,
  activeFormInput: false,
  devtoolsOpen: false,
  agentActive: false,
  pinnedLive: false,
  gridProjected: false,
});

export type CaptureGuardReason =
  | "secret_lock"
  | "auth_in_progress"
  | "audio_playing"
  | "media_playing"
  | "webrtc_active"
  | "active_download"
  | "dialog_open"
  | "active_form_input"
  | "agent_lease_active";

export type CapturePlaceholderKind = "redacted" | "live-busy";

export type CaptureGuardDecision =
  | { allowed: true; reasons: [] }
  | {
      allowed: false;
      reasons: CaptureGuardReason[];
      placeholder: CapturePlaceholderKind;
      message: string;
    };

/**
 * Evaluates the Living Paper Capture Guard Matrix.
 *
 * Refuses snapshot capture whenever:
 * - blind sign-in `secretLocks` or auth/login flow is active (`placeholder: "redacted"`),
 * - audio/media/WebRTC is playing (`placeholder: "live-busy"`),
 * - an active download, JS dialog, or active form input is open (`placeholder: "live-busy"`),
 * - an agent holds an active interaction lease (`placeholder: "live-busy"`).
 */
export function evaluateCaptureGuard(signals: Partial<SurfaceGuardSignals>): CaptureGuardDecision {
  const reasons: CaptureGuardReason[] = [];
  let redact = false;

  if (signals.secretLocked) {
    reasons.push("secret_lock");
    redact = true;
  }
  if (signals.authOrLoginInProgress) {
    reasons.push("auth_in_progress");
    redact = true;
  }
  if (signals.audible) reasons.push("audio_playing");
  if (signals.mediaPlaying) reasons.push("media_playing");
  if (signals.webrtcOrCapture) reasons.push("webrtc_active");
  if (signals.activeDownload) reasons.push("active_download");
  if (signals.dialogOpen) reasons.push("dialog_open");
  if (signals.activeFormInput) reasons.push("active_form_input");
  if (signals.agentActive) reasons.push("agent_lease_active");

  if (reasons.length === 0) {
    return { allowed: true, reasons: [] };
  }

  return {
    allowed: false,
    reasons,
    placeholder: redact ? "redacted" : "live-busy",
    message: redact
      ? "Snapshot refused: protected sign-in or credential session is active."
      : `Snapshot refused: live surface activity in progress (${reasons.join(", ")}).`,
  };
}

export interface EvictionGuardDecision {
  canFreeze: boolean;
  canDiscard: boolean;
  freezeBlockers: string[];
  discardBlockers: string[];
}

/**
 * Evaluates the Living Paper Never-Freeze / Never-Discard Guard Matrix.
 */
export function evaluateEvictionGuard(
  signals: Partial<SurfaceGuardSignals>,
  opts: { idleMs?: number; formFreezeGraceMs?: number } = {},
): EvictionGuardDecision {
  const freezeBlockers: string[] = [];
  const discardBlockers: string[] = [];

  const blockBoth = (flag: boolean | undefined, reason: string) => {
    if (!flag) return;
    freezeBlockers.push(reason);
    discardBlockers.push(reason);
  };

  blockBoth(signals.secretLocked, "secret_lock");
  blockBoth(signals.authOrLoginInProgress, "auth_in_progress");
  blockBoth(signals.audible, "audio_playing");
  blockBoth(signals.webrtcOrCapture, "webrtc_active");
  blockBoth(signals.activeDownload, "active_download");
  blockBoth(signals.dialogOpen, "dialog_open");
  blockBoth(signals.devtoolsOpen, "devtools_open");
  blockBoth(signals.agentActive, "agent_lease_active");
  blockBoth(signals.pinnedLive, "pinned_live");
  blockBoth(signals.gridProjected, "grid_projected");

  if (signals.mediaPlaying) {
    // Muted playing video: NEVER discard; freeze allowed ONLY when off-screen and not audible.
    discardBlockers.push("media_playing");
    if (signals.onScreen !== false) {
      freezeBlockers.push("media_playing_visible");
    }
  }

  if (signals.activeFormInput) {
    freezeBlockers.push("active_form_input");
    discardBlockers.push("active_form_input");
  }

  if (signals.formDirty) {
    // Dirty / unsaved form input: NEVER discard; delayed freeze only after grace window.
    discardBlockers.push("form_dirty");
    const graceMs = opts.formFreezeGraceMs ?? FORM_DIRTY_FREEZE_GRACE_MS;
    const idleMs = opts.idleMs ?? 0;
    if (idleMs < graceMs) {
      freezeBlockers.push("form_dirty_grace");
    }
  }

  return {
    canFreeze: freezeBlockers.length === 0,
    canDiscard: discardBlockers.length === 0,
    freezeBlockers,
    discardBlockers,
  };
}

export interface LifecycleWebContents extends DebuggableWebContents {
  capturePage(rect?: Electron.Rectangle, opts?: { stayHidden?: boolean }): Promise<NativeImageLike>;
  getType?(): string;
  isBeingCaptured?(): boolean;
  isCurrentlyAudible?(): boolean;
  setBackgroundThrottling?(allowed: boolean): void;
}

export interface SurfaceGuardProviders {
  /** True when blind sign-in `secretLocks` is active for this tile/page. */
  isSecretLocked?: (tileId: string, webContentsId?: number) => boolean;
  /**
   * Monotonic secret-lock epoch counter for this tile/page (incremented on every
   * secret-lock acquisition/fill). Detects ABA `false -> true -> false` pulses
   * that occur while `capturePage()` is in flight.
   */
  getSecretLockEpoch?: (tileId: string, webContentsId?: number) => number;
  /** True when manual login draft, save-offer, OAuth popup, or Chrome sync is active. */
  isAuthInProgress?: (tileId: string, webContentsId?: number) => boolean;
  /** True when a progressing download belongs to this `webContentsId`. */
  hasActiveDownload?: (webContentsId: number) => boolean;
  /** True when an agent holds an active lease/read/draw/pending-ask/hold for `tileId`. */
  isAgentActive?: (tileId: string, webContentsId?: number) => boolean;
}

export interface SurfaceLifecycleControllerOptions {
  paperStore: PaperSnapshotStore;
  debuggerHub?: GuestDebuggerHub;
  guards?: SurfaceGuardProviders;
  getWebContents?: (webContentsId: number) => LifecycleWebContents | null;
  nativeImageFactory?: NativeImageFactory;
  maxConcurrentCaptures?: number;
  now?: () => number;
}

export interface CapturePaperRequest {
  workdeskId: string;
  tileId: string;
  webContentsId: number;
  maxWidth?: number;
  maxHeight?: number;
  targetCssWidth?: number;
  targetCssHeight?: number;
  devicePixelRatio?: number;
  quality?: number;
  theme?: "dark" | "light";
  /** Optional caller-supplied guard flags merged with main-process guard providers. */
  extraGuards?: Partial<SurfaceGuardSignals>;
}

export type CapturePaperResult =
  | ({
      ok: true;
      blocked: false;
    } & PaperSnapshotMeta)
  | {
      ok: false;
      blocked: true;
      reasons: CaptureGuardReason[];
      placeholder: CapturePlaceholderKind;
      message: string;
      url: null;
    }
  | {
      ok: false;
      blocked: false;
      reason: "invalid_args" | "invalid_target" | "unavailable" | "being_captured" | "empty_capture" | "capture_failed";
      message: string;
      url: null;
    };

export interface LifecycleStateRequest {
  tileId: string;
  webContentsId: number;
  state: "active" | "frozen";
  idleMs?: number;
  extraGuards?: Partial<SurfaceGuardSignals>;
}

export type LifecycleStateResult =
  | { ok: true; mode: "cdp-frozen" | "throttled-hidden" | "cdp-active" | "throttled-active" }
  | { ok: false; mode: "blocked" | "unavailable"; reasons: string[] };

interface TrackedWebContentsState {
  audible: boolean;
  lastAudibleEndedAt: number;
  mediaPlaying: boolean;
  webrtcOrCapture: boolean;
  dialogOpen: boolean;
  formDirty: boolean;
  activeFormInput: boolean;
  oauthPopups: number;
}

function emptyTrackedState(): TrackedWebContentsState {
  return {
    audible: false,
    lastAudibleEndedAt: 0,
    mediaPlaying: false,
    webrtcOrCapture: false,
    dialogOpen: false,
    formDirty: false,
    activeFormInput: false,
    oauthPopups: 0,
  };
}

export class SurfaceLifecycleController {
  readonly paperStore: PaperSnapshotStore;
  readonly debuggerHub: GuestDebuggerHub;
  private readonly guards: SurfaceGuardProviders;
  private readonly getWebContents: (id: number) => LifecycleWebContents | null;
  private readonly imageFactory: NativeImageFactory;
  private readonly maxConcurrentCaptures: number;
  private readonly now: () => number;
  private readonly tracked = new Map<number, TrackedWebContentsState>();
  /** Monotonic per-tile and per-WebContents secret-lock epochs (ABA race defense). */
  private readonly secretLockEpochByTile = new Map<string, number>();
  private readonly secretLockEpochByWc = new Map<number, number>();
  /** Monotonic per-WebContents lifecycle sequence so a slower "frozen" never overwrites a newer "active". */
  private readonly lifecycleSeqByWc = new Map<number, number>();
  private offscreenPool: OffscreenBrowserPool | null = null;
  private inFlightCaptures = 0;
  private captureWaiters: Array<() => void> = [];

  constructor(opts: SurfaceLifecycleControllerOptions) {
    this.paperStore = opts.paperStore;
    this.debuggerHub = opts.debuggerHub ?? guestDebuggerHub;
    this.guards = opts.guards ?? {};
    this.getWebContents =
      opts.getWebContents ??
      ((id: number) => {
        const wc = electron.webContents?.fromId?.(id);
        return (wc as unknown as LifecycleWebContents | undefined) ?? null;
      });
    this.imageFactory =
      opts.nativeImageFactory ??
      ({
        createFromBitmap: (buf, size) => electron.nativeImage.createFromBitmap(buf, size) as unknown as NativeImageLike,
      } satisfies NativeImageFactory);
    this.maxConcurrentCaptures = Math.max(
      1,
      Math.min(MAX_CONCURRENT_PAPER_CAPTURES, opts.maxConcurrentCaptures ?? MAX_CONCURRENT_PAPER_CAPTURES),
    );
    this.now = opts.now ?? Date.now;
  }

  private ensureTracked(webContentsId: number): TrackedWebContentsState {
    let st = this.tracked.get(webContentsId);
    if (!st) {
      st = emptyTrackedState();
      this.tracked.set(webContentsId, st);
    }
    return st;
  }

  // ── Runtime guard state updates (wired from WebContents/session events) ──

  setAudible(webContentsId: number, audible: boolean): void {
    const st = this.ensureTracked(webContentsId);
    if (st.audible && !audible) {
      st.lastAudibleEndedAt = this.now();
    }
    st.audible = audible;
  }

  setMediaPlaying(webContentsId: number, playing: boolean): void {
    this.ensureTracked(webContentsId).mediaPlaying = playing;
  }

  setWebRtcOrCapture(webContentsId: number, active: boolean): void {
    this.ensureTracked(webContentsId).webrtcOrCapture = active;
  }

  setDialogOpen(webContentsId: number, open: boolean): void {
    this.ensureTracked(webContentsId).dialogOpen = open;
  }

  setFormDirty(webContentsId: number, dirty: boolean): void {
    this.ensureTracked(webContentsId).formDirty = dirty;
  }

  setActiveFormInput(webContentsId: number, active: boolean): void {
    this.ensureTracked(webContentsId).activeFormInput = active;
  }

  trackOAuthPopup(webContentsId: number, delta: 1 | -1): void {
    const st = this.ensureTracked(webContentsId);
    st.oauthPopups = Math.max(0, st.oauthPopups + delta);
  }

  /**
   * Increments the monotonic secret-lock epoch for `tileId` (and optional
   * `webContentsId`) whenever a blind sign-in or credential fill begins.
   * Any in-flight `capturePaper()` observing a changed epoch discards its frame.
   */
  notifySecretLock(tileId: string, webContentsId?: number): number {
    const nextTileEpoch = (this.secretLockEpochByTile.get(tileId) ?? 0) + 1;
    this.secretLockEpochByTile.set(tileId, nextTileEpoch);
    if (typeof webContentsId === "number" && Number.isSafeInteger(webContentsId)) {
      const nextWcEpoch = (this.secretLockEpochByWc.get(webContentsId) ?? 0) + 1;
      this.secretLockEpochByWc.set(webContentsId, nextWcEpoch);
    }
    // Evict any previously stored snapshot for this tile immediately (credential safety).
    this.paperStore.deleteByTile(tileId);
    this.offscreenPool?.notifySecretLock(tileId);
    return this.getSecretLockEpoch(tileId, webContentsId);
  }

  /**
   * Attaches (or creates) an `OffscreenBrowserPool` sharing this controller's
   * `PaperSnapshotStore`, `GuestDebuggerHub`, and `secretLocks` + monotonic
   * `secretLockEpoch` security guards.
   */
  attachOffscreenPool(pool: OffscreenBrowserPool | null): void {
    this.offscreenPool = pool;
  }

  getOffscreenPool(): OffscreenBrowserPool | null {
    return this.offscreenPool;
  }

  createOffscreenPool(
    opts: Omit<OffscreenBrowserPoolOptions, "paperStore" | "debuggerHub" | "guards"> = {},
  ): OffscreenBrowserPool {
    const pool = new OffscreenBrowserPool({
      ...opts,
      paperStore: this.paperStore,
      debuggerHub: this.debuggerHub,
      nativeImageFactory: opts.nativeImageFactory ?? this.imageFactory,
      now: opts.now ?? this.now,
      guards: {
        isSecretLocked: (tileId, wcId) => Boolean(this.guards.isSecretLocked?.(tileId, wcId)),
        getSecretLockEpoch: (tileId, wcId) => this.getSecretLockEpoch(tileId, wcId),
        isAuthInProgress: (tileId, wcId) => Boolean(this.guards.isAuthInProgress?.(tileId, wcId)),
      },
    });
    this.offscreenPool = pool;
    return pool;
  }

  /** Returns the combined monotonic secret-lock epoch for `(tileId, webContentsId)`. */
  getSecretLockEpoch(tileId: string, webContentsId?: number): number {
    const tileEpoch = this.secretLockEpochByTile.get(tileId) ?? 0;
    const wcEpoch =
      typeof webContentsId === "number" ? (this.secretLockEpochByWc.get(webContentsId) ?? 0) : 0;
    const providerEpoch = this.guards.getSecretLockEpoch?.(tileId, webContentsId) ?? 0;
    return tileEpoch + wcEpoch + (Number.isFinite(providerEpoch) ? providerEpoch : 0);
  }

  clearWebContentsState(webContentsId: number): void {
    this.tracked.delete(webContentsId);
    this.lifecycleSeqByWc.delete(webContentsId);
    this.debuggerHub.releaseAll(webContentsId);
  }

  /** Aggregates live main-process + tracked guard signals for a surface. */
  getGuardSignals(
    tileId: string,
    webContentsId?: number,
    extra: Partial<SurfaceGuardSignals> = {},
  ): SurfaceGuardSignals {
    const wc = typeof webContentsId === "number" ? this.getWebContents(webContentsId) : null;
    const alive = !!wc && !wc.isDestroyed();
    const st = typeof webContentsId === "number" ? this.tracked.get(webContentsId) : undefined;
    const now = this.now();

    const liveAudible = alive && Boolean(wc.isCurrentlyAudible?.());
    const graceAudible = !!st && st.lastAudibleEndedAt > 0 && now - st.lastAudibleEndedAt < AUDIO_GUARD_GRACE_MS;

    return {
      secretLocked: Boolean(extra.secretLocked || this.guards.isSecretLocked?.(tileId, webContentsId)),
      authOrLoginInProgress: Boolean(
        extra.authOrLoginInProgress ||
          (st && st.oauthPopups > 0) ||
          this.guards.isAuthInProgress?.(tileId, webContentsId),
      ),
      audible: Boolean(extra.audible || liveAudible || st?.audible || graceAudible),
      mediaPlaying: Boolean(extra.mediaPlaying || st?.mediaPlaying),
      webrtcOrCapture: Boolean(extra.webrtcOrCapture || st?.webrtcOrCapture),
      activeDownload: Boolean(
        extra.activeDownload ||
          (typeof webContentsId === "number" && this.guards.hasActiveDownload?.(webContentsId)),
      ),
      dialogOpen: Boolean(extra.dialogOpen || st?.dialogOpen),
      formDirty: Boolean(extra.formDirty || st?.formDirty),
      activeFormInput: Boolean(extra.activeFormInput || st?.activeFormInput),
      devtoolsOpen: Boolean(extra.devtoolsOpen || (alive && wc.isDevToolsOpened?.())),
      agentActive: Boolean(extra.agentActive || this.guards.isAgentActive?.(tileId, webContentsId)),
      pinnedLive: Boolean(extra.pinnedLive),
      gridProjected: Boolean(extra.gridProjected),
      ...(extra.onScreen !== undefined ? { onScreen: extra.onScreen } : {}),
    };
  }

  private async acquireCaptureSlot(): Promise<() => void> {
    if (this.inFlightCaptures >= this.maxConcurrentCaptures) {
      await new Promise<void>((resolve) => this.captureWaiters.push(resolve));
    }
    this.inFlightCaptures++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.inFlightCaptures = Math.max(0, this.inFlightCaptures - 1);
      const next = this.captureWaiters.shift();
      if (next) next();
    };
  }

  /**
   * Captures a bounded JPEG snapshot (`<= 1280x960`, quality ~82) into
   * `PaperSnapshotStore` (`feynest-paper://`), enforcing the full capture guard
   * matrix both BEFORE and AFTER capture so credentials or live activity are
   * never captured or leaked.
   */
  async capturePaper(req: CapturePaperRequest): Promise<CapturePaperResult> {
    if (!isValidPaperWorkdeskId(req.workdeskId) || !isValidPaperTileId(req.tileId)) {
      return {
        ok: false,
        blocked: false,
        reason: "invalid_args",
        message: "Invalid workdeskId or tileId",
        url: null,
      };
    }

    // 1. Pre-capture guard matrix check (NEVER touch capturePage when guarded!).
    const preSignals = this.getGuardSignals(req.tileId, req.webContentsId, req.extraGuards);
    const preGuard = evaluateCaptureGuard(preSignals);
    if (!preGuard.allowed) {
      return {
        ok: false,
        blocked: true,
        reasons: preGuard.reasons,
        placeholder: preGuard.placeholder,
        message: preGuard.message,
        url: null,
      };
    }

    const wc = this.getWebContents(req.webContentsId);
    if (!wc || wc.isDestroyed()) {
      return {
        ok: false,
        blocked: false,
        reason: "unavailable",
        message: "Target WebContents is unavailable",
        url: null,
      };
    }
    if (typeof wc.getType === "function" && wc.getType() !== "webview") {
      return {
        ok: false,
        blocked: false,
        reason: "invalid_target",
        message: `Refusing paper capture for non-webview WebContents type "${wc.getType()}"`,
        url: null,
      };
    }
    if (wc.isBeingCaptured?.()) {
      return {
        ok: false,
        blocked: false,
        reason: "being_captured",
        message: "Target WebContents is already being captured",
        url: null,
      };
    }

    const startSecretEpoch = this.getSecretLockEpoch(req.tileId, req.webContentsId);
    const releaseSlot = await this.acquireCaptureSlot();
    try {
      // Re-verify guards and secret-lock epoch after waiting for concurrency slot.
      const midSignals = this.getGuardSignals(req.tileId, req.webContentsId, req.extraGuards);
      const midGuard = evaluateCaptureGuard(midSignals);
      if (!midGuard.allowed) {
        return {
          ok: false,
          blocked: true,
          reasons: midGuard.reasons,
          placeholder: midGuard.placeholder,
          message: midGuard.message,
          url: null,
        };
      }
      if (this.getSecretLockEpoch(req.tileId, req.webContentsId) !== startSecretEpoch) {
        return {
          ok: false,
          blocked: true,
          reasons: ["secret_lock"],
          placeholder: "redacted",
          message: "Snapshot refused: protected sign-in occurred before capture.",
          url: null,
        };
      }
      if (wc.isDestroyed()) {
        return {
          ok: false,
          blocked: false,
          reason: "unavailable",
          message: "Target WebContents was destroyed",
          url: null,
        };
      }

      const rawImage = await wc.capturePage(undefined, { stayHidden: true });

      // 2. Post-capture guard & ABA secret-lock epoch race check: if secretLocks
      //    pulsed `false -> true -> false` or any guard flipped ON while
      //    `capturePage()` was in flight, discard the frame without storing!
      const postSignals = this.getGuardSignals(req.tileId, req.webContentsId, req.extraGuards);
      const postGuard = evaluateCaptureGuard(postSignals);
      if (!postGuard.allowed) {
        return {
          ok: false,
          blocked: true,
          reasons: postGuard.reasons,
          placeholder: postGuard.placeholder,
          message: postGuard.message,
          url: null,
        };
      }
      if (this.getSecretLockEpoch(req.tileId, req.webContentsId) !== startSecretEpoch) {
        return {
          ok: false,
          blocked: true,
          reasons: ["secret_lock"],
          placeholder: "redacted",
          message: "Snapshot refused: protected sign-in occurred during capture.",
          url: null,
        };
      }

      const backdropRgb: readonly [number, number, number] =
        req.theme === "dark" ? [26, 25, 24] : [255, 255, 255];
      const encoded = encodePaperNativeImage(rawImage, this.imageFactory, {
        maxWidth: req.maxWidth ?? PAPER_MAX_WIDTH,
        maxHeight: req.maxHeight ?? PAPER_MAX_HEIGHT,
        targetCssWidth: req.targetCssWidth,
        targetCssHeight: req.targetCssHeight,
        devicePixelRatio: req.devicePixelRatio,
        quality: req.quality ?? PAPER_DEFAULT_JPEG_QUALITY,
        backdropRgb,
      });
      if (!encoded) {
        return {
          ok: false,
          blocked: false,
          reason: "empty_capture",
          message: "Captured surface image was empty",
          url: null,
        };
      }

      const meta = this.paperStore.put({
        workdeskId: req.workdeskId,
        tileId: req.tileId,
        jpeg: encoded.jpeg,
        width: encoded.width,
        height: encoded.height,
        capturedAt: this.now(),
      });
      return { ok: true, blocked: false, ...meta };
    } catch (err) {
      return {
        ok: false,
        blocked: false,
        reason: "capture_failed",
        message: err instanceof Error ? err.message : String(err),
        url: null,
      };
    } finally {
      releaseSlot();
    }
  }

  /**
   * Freezes or reactivates a mounted guest `WebContents` via the ref-counted
   * `GuestDebuggerHub`, gracefully falling back to `throttled-hidden` if
   * Chromium rejects `Page.setWebLifecycleState` (Electron 41 hidden-state rule).
   */
  async setLifecycleState(req: LifecycleStateRequest): Promise<LifecycleStateResult> {
    const seq = (this.lifecycleSeqByWc.get(req.webContentsId) ?? 0) + 1;
    this.lifecycleSeqByWc.set(req.webContentsId, seq);
    const isSuperseded = () => this.lifecycleSeqByWc.get(req.webContentsId) !== seq;

    const wc = this.getWebContents(req.webContentsId);
    if (!wc || wc.isDestroyed()) {
      return { ok: false, mode: "unavailable", reasons: ["webcontents_unavailable"] };
    }
    if (typeof wc.getType === "function" && wc.getType() !== "webview") {
      return { ok: false, mode: "blocked", reasons: ["invalid_target"] };
    }

    if (req.state === "frozen") {
      const signals = this.getGuardSignals(req.tileId, req.webContentsId, req.extraGuards);
      const eviction = evaluateEvictionGuard(signals, { idleMs: req.idleMs });
      if (!eviction.canFreeze) {
        return { ok: false, mode: "blocked", reasons: eviction.freezeBlockers };
      }

      if (isSuperseded()) {
        return { ok: false, mode: "blocked", reasons: ["superseded"] };
      }
      wc.setBackgroundThrottling?.(true);
      let superseded = false;
      try {
        await this.debuggerHub.withLease(
          wc,
          "lifecycle",
          async (lease) => {
            if (isSuperseded()) {
              superseded = true;
              return;
            }
            await lease.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: false });
            if (isSuperseded()) {
              superseded = true;
              return;
            }
            await lease.sendCommand("Page.setWebLifecycleState", { state: "frozen" });
          },
          { refuseIfDevToolsOpen: true },
        );
        if (superseded || isSuperseded()) {
          return { ok: false, mode: "blocked", reasons: ["superseded"] };
        }
        return { ok: true, mode: "cdp-frozen" };
      } catch (err) {
        if (superseded || isSuperseded()) {
          return { ok: false, mode: "blocked", reasons: ["superseded"] };
        }
        if (err instanceof DebuggerHubError && err.code === "devtools_open") {
          return { ok: false, mode: "blocked", reasons: ["devtools_open"] };
        }
        // Electron 41 hidden-state caveat: Blink requires WasHidden() for CDP freeze;
        // falling back to background throttling + CSS visibility:hidden still stops painting.
        return { ok: true, mode: "throttled-hidden" };
      }
    }

    // Active / unfreeze path
    wc.setBackgroundThrottling?.(false);
    try {
      await this.debuggerHub.withLease(
        wc,
        "lifecycle",
        async (lease) => {
          await lease.sendCommand("Page.setWebLifecycleState", { state: "active" });
        },
        { refuseIfDevToolsOpen: true },
      );
      return { ok: true, mode: "cdp-active" };
    } catch {
      return { ok: true, mode: "throttled-active" };
    }
  }

  getPaperMeta(workdeskId: string, tileId: string): PaperSnapshotMeta | null {
    if (!isValidPaperWorkdeskId(workdeskId) || !isValidPaperTileId(tileId)) return null;
    return this.paperStore.get(workdeskId, tileId);
  }

  deletePaper(workdeskId: string, tileId: string): boolean {
    if (!isValidPaperWorkdeskId(workdeskId) || !isValidPaperTileId(tileId)) return false;
    return this.paperStore.delete(workdeskId, tileId);
  }

  clearWorkdeskPapers(workdeskId: string): number {
    if (!isValidPaperWorkdeskId(workdeskId)) return 0;
    this.offscreenPool?.clearWorkdesk(workdeskId);
    return this.paperStore.clearWorkdesk(workdeskId);
  }

  dispose(): void {
    this.offscreenPool?.dispose();
    this.offscreenPool = null;
    this.tracked.clear();
    this.secretLockEpochByTile.clear();
    this.secretLockEpochByWc.clear();
    this.lifecycleSeqByWc.clear();
    this.debuggerHub.releaseAll();
    this.paperStore.clearAll();
  }
}

export interface RegisterSurfaceLifecycleIpcOptions {
  ipcMain: IpcMain;
  controller: SurfaceLifecycleController;
  isAppSender: (event: IpcMainInvokeEvent) => boolean;
  /** Optional hook wired to `ArtifactSandboxRegistry.getSession(workdeskId)`. */
  ensureArtifactPartition?: (workdeskId: string) => { partition: string };
  /** Optional offscreen agent pool (defaults to `controller.getOffscreenPool()`). */
  offscreenPool?: OffscreenBrowserPool | null;
}

/**
 * Registers narrow, main-window-sender-validated IPC handlers for Living Paper
 * (`surface:*`). Designed so T0 wires `electron/main.ts` in 3–5 lines.
 */
export function registerSurfaceLifecycleIpc(opts: RegisterSurfaceLifecycleIpcOptions): void {
  const { ipcMain, controller, isAppSender } = opts;

  const assertSender = (event: IpcMainInvokeEvent) => {
    if (!isAppSender(event)) throw new Error("Surface lifecycle IPC is only for the app window");
  };

  ipcMain.handle("surface:capture-paper", (event, raw: unknown): Promise<CapturePaperResult> => {
    assertSender(event);
    const args = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const workdeskId = typeof args.workdeskId === "string" ? args.workdeskId : "";
    const tileId = typeof args.tileId === "string" ? args.tileId : typeof args.surfaceId === "string" ? args.surfaceId : "";
    const webContentsId = typeof args.webContentsId === "number" && Number.isSafeInteger(args.webContentsId) ? args.webContentsId : -1;
    if (webContentsId <= 0 || webContentsId === event.sender.id) {
      return Promise.resolve({
        ok: false,
        blocked: false,
        reason: "invalid_target",
        message: "Refusing to capture sender window WebContents",
        url: null,
      });
    }
    return controller.capturePaper({
      workdeskId,
      tileId,
      webContentsId,
      maxWidth: typeof args.maxWidth === "number" ? args.maxWidth : undefined,
      maxHeight: typeof args.maxHeight === "number" ? args.maxHeight : undefined,
      targetCssWidth: typeof args.targetCssWidth === "number" ? args.targetCssWidth : undefined,
      targetCssHeight: typeof args.targetCssHeight === "number" ? args.targetCssHeight : undefined,
      devicePixelRatio: typeof args.devicePixelRatio === "number" ? args.devicePixelRatio : undefined,
      quality: typeof args.quality === "number" ? args.quality : undefined,
      theme: args.theme === "dark" || args.theme === "light" ? args.theme : undefined,
    });
  });

  ipcMain.handle("surface:set-lifecycle-state", (event, raw: unknown): Promise<LifecycleStateResult> => {
    assertSender(event);
    const args = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const tileId = typeof args.tileId === "string" ? args.tileId : typeof args.surfaceId === "string" ? args.surfaceId : "";
    const webContentsId = typeof args.webContentsId === "number" && Number.isSafeInteger(args.webContentsId) ? args.webContentsId : -1;
    if (webContentsId <= 0 || webContentsId === event.sender.id) {
      return Promise.resolve({ ok: false, mode: "blocked", reasons: ["self_target_forbidden"] });
    }
    const state = args.state === "frozen" ? "frozen" : "active";
    return controller.setLifecycleState({ tileId, webContentsId, state });
  });

  ipcMain.handle("surface:get-guard-signals", (event, raw: unknown): SurfaceGuardSignals => {
    assertSender(event);
    const args = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const tileId = typeof args.tileId === "string" ? args.tileId : typeof args.surfaceId === "string" ? args.surfaceId : "";
    const webContentsId = typeof args.webContentsId === "number" && Number.isSafeInteger(args.webContentsId) ? args.webContentsId : undefined;
    return controller.getGuardSignals(tileId, webContentsId);
  });

  ipcMain.handle("surface:get-paper", (event, raw: unknown): PaperSnapshotMeta | null => {
    assertSender(event);
    const args = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const workdeskId = typeof args.workdeskId === "string" ? args.workdeskId : "";
    const tileId = typeof args.tileId === "string" ? args.tileId : typeof args.surfaceId === "string" ? args.surfaceId : "";
    return controller.getPaperMeta(workdeskId, tileId);
  });

  ipcMain.handle("surface:delete-paper", (event, raw: unknown): boolean => {
    assertSender(event);
    const args = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const workdeskId = typeof args.workdeskId === "string" ? args.workdeskId : "";
    const tileId = typeof args.tileId === "string" ? args.tileId : typeof args.surfaceId === "string" ? args.surfaceId : "";
    return controller.deletePaper(workdeskId, tileId);
  });

  ipcMain.handle("surface:clear-workdesk", (event, workdeskId: unknown): number => {
    assertSender(event);
    return typeof workdeskId === "string" ? controller.clearWorkdeskPapers(workdeskId) : 0;
  });

  if (opts.ensureArtifactPartition) {
    const ensure = opts.ensureArtifactPartition;
    ipcMain.handle("surface:ensure-artifact-partition", (event, workdeskId: unknown): { partition: string } => {
      assertSender(event);
      if (typeof workdeskId !== "string" || !workdeskId.trim()) {
        throw new Error("Invalid workdeskId");
      }
      return ensure(workdeskId.trim());
    });
  }

  const offscreenPool = opts.offscreenPool ?? controller.getOffscreenPool();
  if (offscreenPool) {
    registerOffscreenBrowserIpc({
      ipcMain,
      pool: offscreenPool,
      isAppSender,
    });
  }
}
