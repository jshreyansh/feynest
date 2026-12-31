import { useSyncExternalStore } from "react";
import { create } from "zustand";
import * as xtermModule from "@xterm/xterm";
import type {
  Terminal as XtermTerminal,
  ILink,
  ILinkProvider,
  ITerminalAddon,
} from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { SerializeAddon } from "@xterm/addon-serialize";
import {
  acquireWebGL,
  MAX_WEBGL_CONTEXTS,
  releaseAllWebGL,
  releaseWebGL,
  touch as touchWebGL,
  rebuildTerminalAtlas,
} from "./webglContextPool";
import {
  DEFAULT_IMAGE_ADDON_STORAGE_LIMIT_MB,
  createImageSequenceScanner,
  loadImageAddonConstructor,
  type ImageSequenceScanner,
} from "./lazyImageAddon";
import {
  installRenderDiagnosticsListeners,
  recordRenderDiagnostic,
} from "./renderDiagnostics";
import { getVisibilityObserver } from "./visibilityObserver";
import {
  registerTerminal,
  serializeTerminal,
  unregisterTerminal,
} from "./terminalRegistry";
import { patchXtermMouseService } from "./xtermMouseScalePatch";
import {
  clearTerminalActivity,
  recordTerminalActivity,
} from "./terminalActivityTracker";
import { useCanvasStore } from "../stores/canvasStore";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useNotificationStore } from "../stores/notificationStore";
import {
  resolveAgentFullAccess,
  usePreferencesStore,
  type TerminalRendererMode,
} from "../stores/preferencesStore";
import { agentSupportsStickyFullAccess } from "../../shared/agent-adapters";
import { buildCustomTerminalArgs } from "../../shared/custom-agents";
import { findCustomAgent } from "../stores/customAgentsStore";
import { useCloudExecutionStore } from "../stores/cloudExecutionStore";
import { useProjectStore } from "../stores/projectStore";
import { sessionHeldByOtherTerminal } from "../actions/terminalLookup";
import { useTerminalFindStore } from "../stores/terminalFindStore";
import { getTerminalDisplayTitle } from "../stores/terminalState";
import {
  resolveTerminalWithRuntimeState,
  useTerminalRuntimeStateStore,
} from "../stores/terminalRuntimeStateStore";
import { useQuotaStore } from "../stores/quotaStore";
import { useCodexQuotaStore } from "../stores/codexQuotaStore";
import { useThemeStore, XTERM_THEMES } from "../stores/themeStore";
import type { TerminalData, TerminalStatus, TerminalType } from "../types";
import { getTerminalLaunchOptions, getTerminalPromptArgs, hasBypassArgs } from "./cliConfig";
import { folderIsThere, isMissingFolderError, noteMissingFolder } from "../actions/missingFolders";
import { launchApproval, type AgentApprovalChoice } from "./agentApprovals";
import { requestAgentApproval } from "../stores/agentApprovalStore";
import { buildFontFamily } from "./fontRegistry";
import { createPtyResizer, type PtyResizer } from "./ptyResizer";
import { DEFAULT_PTY_SIZE, validPtySize, type PtySize } from "../../shared/pty-size";
import type { TerminalAttachment } from "../../shared/terminal-attach";
import { getTranslations } from "../i18n/useT";
import { isRegisteredAppShortcutEvent } from "../stores/shortcutStore";
import type { TerminalTelemetrySnapshot } from "../../shared/telemetry";
import {
  CLI_DETECTION_MAX_ATTEMPTS,
  HOOK_SESSION_FALLBACK_MS,
  SESSION_POLL_MAX_ATTEMPTS,
  SHELL_WAITING_AFTER_SILENCE_MS,
  TELEMETRY_POLL_FAST_MS,
  TELEMETRY_POLL_SLOW_MS,
  TELEMETRY_PUSH_STALE_MS,
  TURN_COMPLETE_DEDUP_MS,
  WORKTREE_ACTIVITY_THROTTLE_MS,
} from "../../shared/lifecycleThresholds";
import { onTerminalTurnCompleted } from "./summaryScheduler";
import {
  clampPreviewAnsi,
  resolveTerminalMountMode,
  TerminalMountMode,
  toPreviewText,
} from "./terminalRuntimePolicy";
import {
  createTerminalSelectionAutoCopyState,
  markTerminalSelectionChanged,
  markTerminalSelectionCopied,
  markTerminalSelectionPointerEnded,
  markTerminalSelectionPointerStarted,
  shouldAutoCopyTerminalSelection,
  type TerminalSelectionAutoCopyState,
} from "./selectionAutoCopy";

interface TerminalRuntimeMeta {
  projectId: string;
  worktreeId: string;
  worktreePath: string;
  terminal: TerminalData;
  /** Optional explicit owning workdesk canvas id (for terminals spawned on a background workdesk). */
  canvasId?: string;
}

interface TerminalRuntimeSnapshot {
  copiedNonce: number;
  // Bumped every time a fresh runtime object is built for this terminal.
  // Tiles watch it so they can re-attach when the runtime they were bound
  // to is torn down underneath them — see the note on attachTerminalContainer.
  epoch: number;
  mode: TerminalMountMode;
  previewText: string;
  telemetry: TerminalTelemetrySnapshot | null;
  /**
   * The agent has no process right now (electron/pty-manager.ts sleepers):
   * restored asleep, or put to sleep while idle. Anything sent to it, or
   * focusing its tile, starts it again.
   */
  asleep?: boolean;
}

interface TerminalRuntimeStoreState {
  terminals: Record<string, TerminalRuntimeSnapshot>;
}

interface AttachOptions {
  onCopy?: () => void;
}

interface TerminalViewBorrow {
  container: HTMLDivElement;
  /** Who has it: "tab" (the Grid tab) or "panel" (the manager panel). */
  holder: TerminalViewHolder;
  /** Where the view goes back to: the tile's container, the latest one to ask. */
  home: HTMLDivElement | null;
  homeOptions: AttachOptions;
}

interface TerminalLifecycleCause {
  caller?: string;
  detail?: Record<string, unknown>;
  reason: string;
}

interface ManagedTerminalRuntime {
  /** No process of its own right now; see TerminalRuntimeSnapshot.asleep. */
  asleep: boolean;
  activityPending: boolean;
  activityTimer: ReturnType<typeof setTimeout> | null;
  activityThrottled: boolean;
  attachedContainer: HTMLDivElement | null;
  attachOptions: AttachOptions | null;
  /** The view is shown elsewhere for now (the workdesk view's tab); see borrowTerminalView. */
  borrow: TerminalViewBorrow | null;
  cliOverride: ReturnType<
    typeof usePreferencesStore.getState
  >["cliCommands"][TerminalType];
  currentStatus: TerminalStatus;
  detectAttempts: number;
  detectCancel: (() => void) | null;
  disposed: boolean;
  /** Detached on workdesk switch: renderer UI torn down while main-process PTY stays alive (T-116). */
  detached?: boolean;
  fitAddon: FitAddon | null;
  globalDisposers: Array<() => void>;
  /** Disposers scoped to the current xterm/host instance (drained on detachTerminalRenderer). */
  rendererDisposers: Array<() => void>;
  hasRespawned: boolean;
  /** True while the terminal's tile/viewport is offscreen or hidden (defers WebGL allocation). */
  hidden: boolean;
  hostElement: HTMLDivElement | null;
  imageAddon: ITerminalAddon | null;
  imageAddonStatus: "idle" | "loading" | "loaded" | "failed";
  imageAddonLoadPromise: Promise<boolean> | null;
  imageAddonPendingWrites: Array<{ data: string; callback?: () => void }>;
  imageAddonPendingBytes: number;
  imageAddonPendingOverflow: boolean;
  imageSequenceScanner: ImageSequenceScanner;
  /** A font size for while its view is borrowed (the workdesk tab), over the preference. */
  viewFontSize: number | null;
  inputDisposable: { dispose(): void } | null;
  meta: TerminalRuntimeMeta;
  mode: TerminalMountMode;
  outputUnsubscribe: (() => void) | null;
  ptyId: number | null;
  ptyPromise: Promise<void> | null;
  previewAnsi: string;
  previewPending: string[];
  previewPendingLen: number;
  previewSnapshotTimer: ReturnType<typeof setTimeout> | null;
  previewReplayedToRenderer: boolean;
  previewReplayInFlight: boolean;
  refreshCancel: (() => void) | null;
  rendererMode: TerminalRendererMode;
  hookFallbackTimer: ReturnType<typeof setTimeout> | null;
  lastPushAt: number;
  lastTurnCompletedAt: number;
  /** ISO timestamp of the last PTY spawn for this runtime, used for final session capture on switch. */
  launchedAt: string | null;
  removeHookSessionStarted: (() => void) | null;
  removeHookTurnComplete: (() => void) | null;
  removeHookStopFailure: (() => void) | null;
  removeTurnComplete: (() => void) | null;
  resizeDisposable: { dispose(): void } | null;
  /** Tells the process its size: a drag only as it starts and once it settles (SHR-96). */
  ptyResizer: PtyResizer | null;
  searchAddon: SearchAddon | null;
  selectionAutoCopy: TerminalSelectionAutoCopyState;
  selectionDisposable: { dispose(): void } | null;
  selectionPointerCleanup: (() => void) | null;
  serializeAddon: SerializeAddon | null;
  sessionCancel: (() => void) | null;
  /** Claude and Codex have no session until they're answered: each Enter restarts the capture clock, until one is found. */
  onSubmitCaptureSession: (() => void) | null;
  spawnTimer: ReturnType<typeof setTimeout> | null;
  started: boolean;
  /** Workdesk canvas id this runtime belongs to (for bounded warm parking across switches). */
  canvasId: string | null;
  /** Timestamp of the last shared-ticker telemetry refresh for this runtime. */
  lastTelemetryPollAt: number;
  telemetryTimer: ReturnType<typeof setInterval> | null;
  usesAgentRenderer: boolean;
  waitingTimer: ReturnType<typeof setTimeout> | null;
  wasResumeAttempt: boolean;
  watchedSessionId: string | null;
  xterm: XtermTerminal | null;
}

type XtermTerminalConstructor = new (
  options?: ConstructorParameters<typeof xtermModule.Terminal>[0],
) => XtermTerminal;
type XtermRuntimeModule = typeof xtermModule & {
  default?: { Terminal?: XtermTerminalConstructor };
};

const SPAWN_STAGGER_MS = 150;
const TERMINAL_PARKING_ROOT_ID = "tc-terminal-runtime-parking-root";

let spawnStaggerCount = 0;
let spawnStaggerResetTimer: ReturnType<typeof setTimeout> | null = null;

function nextSpawnDelay(): number {
  spawnStaggerCount += 1;
  if (spawnStaggerResetTimer) clearTimeout(spawnStaggerResetTimer);
  spawnStaggerResetTimer = setTimeout(() => {
    spawnStaggerCount = 0;
  }, 3_000);
  return spawnStaggerCount * SPAWN_STAGGER_MS;
}
const runtimeRegistry = new Map<string, ManagedTerminalRuntime>();
/** LRU order of warm-parked background workdesk canvas ids (newest last). */
const warmParkedWorkdesks: string[] = [];
/** Maximum number of recent background workdesks kept warm in the off-DOM parking root. */
export const MAX_WARM_PARKED_WORKDESKS = 1;
/** Default xterm.js in-RAM scrollback cap (lines). Keeps per-terminal heap bounded. */
export const TERMINAL_SCROLLBACK_LINES = 10_000;
/** O(1) dispatch table for the single shared `terminal:output` IPC listener. */
const ptyOutputHandlers = new Map<number, ManagedTerminalRuntime>();
let sharedOutputListener: {
  subscribeFn: unknown;
  unsubscribe: () => void;
} | null = null;
let sharedTelemetryTicker: ReturnType<typeof setInterval> | null = null;

function ensureSharedOutputListener() {
  const subscribeFn = window.feynest?.terminal?.onOutput;
  if (typeof subscribeFn !== "function") return;
  if (sharedOutputListener && sharedOutputListener.subscribeFn === subscribeFn) {
    return;
  }
  sharedOutputListener?.unsubscribe();
  const unsubscribe = subscribeFn((ptyId: number, data: string) => {
    const runtime = ptyOutputHandlers.get(ptyId);
    if (!runtime || runtime.disposed || runtime.ptyId !== ptyId) return;
    handleRuntimeOutput(runtime, data);
  });
  sharedOutputListener = { subscribeFn, unsubscribe };
}

function maybeReleaseSharedOutputListener() {
  if (ptyOutputHandlers.size === 0 && sharedOutputListener) {
    sharedOutputListener.unsubscribe();
    sharedOutputListener = null;
  }
}

function runAlignedTelemetryPoll() {
  if (runtimeRegistry.size === 0) {
    if (sharedTelemetryTicker) {
      clearInterval(sharedTelemetryTicker);
      sharedTelemetryTicker = null;
    }
    return;
  }
  const now = Date.now();
  for (const runtime of runtimeRegistry.values()) {
    if (runtime.disposed || !runtime.started) continue;
    const pushStale =
      runtime.lastPushAt > 0 &&
      now - runtime.lastPushAt > TELEMETRY_PUSH_STALE_MS;
    const dueMs = pushStale ? TELEMETRY_POLL_FAST_MS : TELEMETRY_POLL_SLOW_MS;
    if (now - runtime.lastTelemetryPollAt >= dueMs) {
      runtime.lastTelemetryPollAt = now;
      refreshTelemetry(runtime);
    }
  }
}

function ensureSharedTelemetryTicker() {
  if (sharedTelemetryTicker) return;
  sharedTelemetryTicker = setInterval(runAlignedTelemetryPoll, TELEMETRY_POLL_FAST_MS);
}

function maybeReleaseSharedTelemetryTicker() {
  if (runtimeRegistry.size === 0 && sharedTelemetryTicker) {
    clearInterval(sharedTelemetryTicker);
    sharedTelemetryTicker = null;
  }
}
let runtimeEpochCounter = 0;
const xtermRuntimeModule = xtermModule as XtermRuntimeModule;
const XtermTerminalConstructor = (xtermRuntimeModule.Terminal ??
  xtermRuntimeModule.default?.Terminal) as XtermTerminalConstructor;

function isSessionTelemetryProvider(
  type: TerminalType,
): type is "claude" | "codex" | "kimi" | "wuu" | "opencode" | "antigravity" {
  return (
    type === "claude" ||
    type === "codex" ||
    type === "kimi" ||
    type === "wuu" ||
    type === "opencode" ||
    // agy's status and title come from its summaries database (T-91).
    type === "antigravity"
  );
}

export const useTerminalRuntimeStore = create<TerminalRuntimeStoreState>(
  () => ({
    terminals: {},
  }),
);

function getT() {
  return getTranslations();
}

function updateRuntimeSnapshot(
  terminalId: string,
  patch: Partial<TerminalRuntimeSnapshot>,
) {
  useTerminalRuntimeStore.setState((state) => {
    const current = state.terminals[terminalId] ?? {
      copiedNonce: 0,
      epoch: 0,
      mode: "parked" as TerminalMountMode,
      previewText: "",
      telemetry: null,
    };
    const next = { ...current, ...patch };

    if (
      next.copiedNonce === current.copiedNonce &&
      next.epoch === current.epoch &&
      next.mode === current.mode &&
      next.previewText === current.previewText &&
      !!next.asleep === !!current.asleep &&
      sameTelemetrySnapshot(next.telemetry, current.telemetry)
    ) {
      return state;
    }

    return {
      terminals: {
        ...state.terminals,
        [terminalId]: next,
      },
    };
  });
}

function sameTelemetrySnapshot(
  left: TerminalTelemetrySnapshot | null,
  right: TerminalTelemetrySnapshot | null,
) {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.derived_status === right.derived_status &&
    left.provider === right.provider &&
    left.session_attached === right.session_attached &&
    left.session_id === right.session_id &&
    left.session_file === right.session_file &&
    left.first_user_prompt === right.first_user_prompt &&
    left.session_title === right.session_title &&
    left.last_meaningful_progress_at === right.last_meaningful_progress_at &&
    left.last_session_event_at === right.last_session_event_at &&
    left.last_session_event_kind === right.last_session_event_kind &&
    left.foreground_tool === right.foreground_tool &&
    left.active_tool_calls === right.active_tool_calls &&
    left.last_tool_event_at === right.last_tool_event_at &&
    left.task_status === right.task_status &&
    left.task_status_source === right.task_status_source &&
    left.result_exists === right.result_exists &&
    left.turn_state === right.turn_state &&
    left.context_tokens === right.context_tokens
  );
}

function removeRuntimeSnapshot(terminalId: string) {
  useTerminalRuntimeStore.setState((state) => {
    if (!(terminalId in state.terminals)) {
      return state;
    }

    const next = { ...state.terminals };
    delete next[terminalId];
    return { terminals: next };
  });
}

// Output lands in chunks roughly every 8ms (OutputBatcher, pty-manager.ts),
// and a Claude Code TUI repainting itself sits at that ceiling continuously.
// Folding every chunk straight into previewAnsi cost a full 200k-char concat,
// a clamp, two whole-buffer regex passes and a store write *per chunk* — and
// all of it ran in front of the xterm.write that actually paints the
// character you typed. Chunks now queue unmerged and fold only when someone
// reads the buffer.
const MAX_PREVIEW_PENDING_CHARS = 200_000;
const PREVIEW_SNAPSHOT_INTERVAL_MS = 250;

function readPreviewAnsi(runtime: ManagedTerminalRuntime): string {
  if (runtime.previewPending.length > 0) {
    const merged = runtime.previewAnsi + runtime.previewPending.join("");
    runtime.previewPending.length = 0;
    runtime.previewPendingLen = 0;
    runtime.previewAnsi = clampPreviewAnsi(merged);
  }
  return runtime.previewAnsi;
}

function publishPreviewText(runtime: ManagedTerminalRuntime) {
  updateRuntimeSnapshot(runtime.meta.terminal.id, {
    previewText: toPreviewText(readPreviewAnsi(runtime)),
  });
}

// PreviewPane renders only while a tile is parked or evicted — a live tile
// shows the real xterm surface, so its preview text is work nobody can see.
// Off the live path it still refreshes, on a timer rather than per chunk.
function schedulePreviewSnapshot(runtime: ManagedTerminalRuntime) {
  if (runtime.mode === "live" || runtime.previewSnapshotTimer) {
    return;
  }
  runtime.previewSnapshotTimer = setTimeout(() => {
    runtime.previewSnapshotTimer = null;
    if (runtime.disposed) {
      return;
    }
    publishPreviewText(runtime);
  }, PREVIEW_SNAPSHOT_INTERVAL_MS);
}

function pushPreview(runtime: ManagedTerminalRuntime, serialized: string) {
  const nextAnsi = clampPreviewAnsi(serialized);
  // This replaces the whole buffer, so anything still queued is stale.
  runtime.previewPending.length = 0;
  runtime.previewPendingLen = 0;
  if (nextAnsi === runtime.previewAnsi) {
    return;
  }

  runtime.previewAnsi = nextAnsi;
  updateRuntimeSnapshot(runtime.meta.terminal.id, {
    previewText: toPreviewText(nextAnsi),
  });
}

function appendPreview(runtime: ManagedTerminalRuntime, chunk: string) {
  if (!chunk) {
    return;
  }
  runtime.previewPending.push(chunk);
  runtime.previewPendingLen += chunk.length;
  // Keep the queue bounded: once it alone covers the clamp window, fold now
  // and let clampPreviewAnsi drop the overflow.
  if (runtime.previewPendingLen >= MAX_PREVIEW_PENDING_CHARS) {
    readPreviewAnsi(runtime);
  }
  schedulePreviewSnapshot(runtime);
}

// createTerminalRenderer's own scrollback replay only fires once, at the
// exact moment the xterm instance is created — if previewAnsi was still
// empty then (the async app-boot snapshot race: terminal tiles mount once
// with default/empty store data before the real restored snapshot lands),
// the xterm surface is created blank and stays blank forever, even though
// ensureTerminalRuntime/updateTerminalRuntime correctly backfill
// runtime.previewAnsi moments later — pushPreview only updates the LOD
// preview-pane text, it never touches an already-created xterm instance.
// Call this right after any backfill so a late-arriving scrollback still
// reaches the live renderer, exactly once.
function replayPreviewIntoRenderer(runtime: ManagedTerminalRuntime) {
  if (
    !runtime.xterm ||
    runtime.previewReplayedToRenderer ||
    !readPreviewAnsi(runtime)
  ) {
    return;
  }
  const xterm = runtime.xterm;
  runtime.previewReplayedToRenderer = true;
  // xterm.write is asynchronous — the buffer stays empty until the parser
  // drains this chunk. Anything that serializes the buffer before the
  // callback fires reads a nearly-empty terminal, so flag the window and
  // let captureRuntimePreview refuse to overwrite previewAnsi while it's
  // open. See the comment there for what that used to destroy.
  runtime.previewReplayInFlight = true;
  writeToRuntimeXterm(runtime, readPreviewAnsi(runtime), () => {
    runtime.previewReplayInFlight = false;
    if (!runtime.disposed && runtime.xterm === xterm) {
      xterm.scrollToBottom();
    }
  });
}

/** Maximum bytes buffered in `imageAddonPendingWrites` while `@xterm/addon-image` dynamically loads (4 MiB). */
export const MAX_IMAGE_ADDON_PENDING_BYTES = 4 * 1024 * 1024;

function flushImageAddonPendingWrites(
  runtime: ManagedTerminalRuntime,
  targetXterm: XtermTerminal | null,
): void {
  const pending = runtime.imageAddonPendingWrites.splice(0);
  runtime.imageAddonPendingBytes = 0;
  if (targetXterm && !runtime.disposed && runtime.xterm === targetXterm) {
    for (const item of pending) {
      if (item.callback) targetXterm.write(item.data, item.callback);
      else targetXterm.write(item.data);
    }
  } else {
    for (const item of pending) item.callback?.();
  }
}

function enqueueOrFlushWhileLoading(
  runtime: ManagedTerminalRuntime,
  xterm: XtermTerminal,
  data: string,
  callback?: () => void,
): void {
  if (runtime.imageAddonPendingOverflow) {
    if (callback) xterm.write(data, callback);
    else xterm.write(data);
    return;
  }
  if (runtime.imageAddonPendingBytes + data.length > MAX_IMAGE_ADDON_PENDING_BYTES) {
    runtime.imageAddonPendingOverflow = true;
    recordRuntimeDiagnostic(runtime, "terminal_image_addon_pending_overflow", {
      incoming_bytes: data.length,
      max_bytes: MAX_IMAGE_ADDON_PENDING_BYTES,
      pending_bytes: runtime.imageAddonPendingBytes,
    });
    flushImageAddonPendingWrites(runtime, xterm);
    if (callback) xterm.write(data, callback);
    else xterm.write(data);
    return;
  }
  runtime.imageAddonPendingWrites.push({ data, callback });
  runtime.imageAddonPendingBytes += data.length;
}

function attachLazyImageAddon(runtime: ManagedTerminalRuntime): Promise<boolean> {
  if (runtime.disposed || !runtime.xterm) {
    flushImageAddonPendingWrites(runtime, null);
    return Promise.resolve(false);
  }
  if (runtime.imageAddonStatus === "loaded") {
    return Promise.resolve(true);
  }
  if (runtime.imageAddonStatus === "failed") {
    return Promise.resolve(false);
  }
  if (runtime.imageAddonLoadPromise) {
    return runtime.imageAddonLoadPromise;
  }

  const targetXterm = runtime.xterm;
  const withheldIntro = runtime.imageSequenceScanner.takeHeld();
  runtime.imageAddonStatus = "loading";
  runtime.imageAddonPendingOverflow = false;
  let loadPromise: Promise<boolean> | null = null;
  loadPromise = (async (): Promise<boolean> => {
    try {
      const ImageAddonCtor = await loadImageAddonConstructor();
      if (
        runtime.disposed ||
        runtime.xterm !== targetXterm ||
        runtime.imageAddonLoadPromise !== loadPromise
      ) {
        return false;
      }
      const addon = new ImageAddonCtor({
        storageLimit: DEFAULT_IMAGE_ADDON_STORAGE_LIMIT_MB,
      });
      targetXterm.loadAddon(addon);
      runtime.imageAddon = addon;
      runtime.imageAddonStatus = "loaded";
      recordRuntimeDiagnostic(runtime, "terminal_image_addon_loaded");
      return true;
    } catch (error) {
      if (
        runtime.xterm === targetXterm &&
        runtime.imageAddonLoadPromise === loadPromise
      ) {
        runtime.imageAddonStatus = "failed";
      }
      recordRuntimeDiagnostic(runtime, "terminal_image_addon_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    } finally {
      // Only the currently owning load promise may clear state and drain
      // `imageAddonPendingWrites`; a stale promise from a prior detached xterm
      // must never steal or drop writes queued for a recreated xterm.
      if (runtime.imageAddonLoadPromise === loadPromise) {
        runtime.imageAddonLoadPromise = null;
        runtime.imageAddonPendingOverflow = false;
        flushImageAddonPendingWrites(runtime, targetXterm);
      }
    }
  })();

  runtime.imageAddonLoadPromise = loadPromise;
  if (withheldIntro) {
    enqueueOrFlushWhileLoading(runtime, targetXterm, withheldIntro);
  }
  return loadPromise;
}

function writeToRuntimeXterm(
  runtime: ManagedTerminalRuntime,
  data: string,
  callback?: () => void,
): void {
  const xterm = runtime.xterm;
  if (!xterm || runtime.disposed) {
    callback?.();
    return;
  }

  if (runtime.imageAddonStatus === "loading") {
    enqueueOrFlushWhileLoading(runtime, xterm, data, callback);
    return;
  }

  if (runtime.imageAddonStatus === "idle") {
    const { emit, triggerLoad } = runtime.imageSequenceScanner.consume(data);
    if (triggerLoad) {
      void attachLazyImageAddon(runtime);
      if (emit) {
        enqueueOrFlushWhileLoading(runtime, xterm, emit, callback);
      } else {
        callback?.();
      }
      return;
    }
    if (!emit) {
      callback?.();
      return;
    }
    if (callback) {
      xterm.write(emit, callback);
    } else {
      xterm.write(emit);
    }
    return;
  }

  if (callback) {
    xterm.write(data, callback);
  } else {
    xterm.write(data);
  }
}

/** Explicitly loads and attaches `@xterm/addon-image` to a live terminal on demand. */
export function ensureTerminalImageAddon(terminalId: string): Promise<boolean> {
  const runtime = runtimeRegistry.get(terminalId);
  if (!runtime) return Promise.resolve(false);
  return attachLazyImageAddon(runtime);
}

/** True when `@xterm/addon-image` has been dynamically loaded and attached to `terminalId`. */
export function hasTerminalImageAddon(terminalId: string): boolean {
  const runtime = runtimeRegistry.get(terminalId);
  return Boolean(runtime && runtime.imageAddonStatus === "loaded" && runtime.imageAddon);
}

// Park/detach snapshot the live buffer back into previewAnsi so the next
// mount can restore it. That is only safe once the terminal actually holds
// the content: xterm.write() is async, so a teardown landing in the same
// tick as a restore replay would serialize a still-empty buffer and
// overwrite the real scrollback with a ~2KB stub — which then got persisted
// to disk on the next autosave, shredding the history a bit more on every
// restart and leaving the tile blank. While a replay is in flight the
// existing previewAnsi is by definition the better copy, so keep it.
function captureRuntimePreview(runtime: ManagedTerminalRuntime) {
  if (runtime.previewReplayInFlight) {
    return;
  }
  const serialized = runtime.serializeAddon?.serialize();
  if (serialized) {
    pushPreview(runtime, serialized);
  }
}

function bumpCopiedNonce(terminalId: string) {
  useTerminalRuntimeStore.setState((state) => {
    const current = state.terminals[terminalId] ?? {
      copiedNonce: 0,
      epoch: 0,
      mode: "parked" as TerminalMountMode,
      previewText: "",
      telemetry: null,
    };

    return {
      terminals: {
        ...state.terminals,
        [terminalId]: {
          ...current,
          copiedNonce: current.copiedNonce + 1,
        },
      },
    };
  });
}

function dispatchWorktreeActivity(worktreePath: string) {
  window.dispatchEvent(
    new CustomEvent("feynest:worktree-activity", {
      detail: worktreePath,
    }),
  );
}

export async function pollSessionId(
  ptyId: number,
  cliType: string,
  worktreePath: string,
  onFound: (match: {
    sessionId: string;
    confidence?: "strong" | "medium" | "weak";
  }) => void,
  shouldCancel: () => boolean,
  detectedCliPid?: number | null,
  startedAt?: string,
  terminalId?: string,
  codexBaselineAtStart?: Promise<string | null>,
) {
  const maxAttempts =
    cliType === "antigravity"
      ? SESSION_POLL_MAX_ATTEMPTS.antigravity
      : cliType === "codex"
      ? SESSION_POLL_MAX_ATTEMPTS.codex
      : cliType === "opencode"
        ? SESSION_POLL_MAX_ATTEMPTS.opencode
      : cliType === "wuu"
        ? SESSION_POLL_MAX_ATTEMPTS.wuu
        : SESSION_POLL_MAX_ATTEMPTS.default;

  let cachedPid: number | null = detectedCliPid ?? null;
  if (!cachedPid && cliType === "claude") {
    cachedPid = (await window.feynest.terminal.getPid(ptyId)) ?? null;
  }

  let codexBaseline: string | null = null;
  if (cliType === "codex") {
    codexBaseline = await (codexBaselineAtStart ??
      window.feynest.session.getCodexLatest());
  }

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    // Always wait before polling — Codex needs time to write its session
    // file after launch.  Polling immediately on the first attempt would
    // find the PREVIOUS session in the same cwd and lock onto it because
    // onFound returns after the first match.
    await window.feynest.session.waitForDiscoveryPoll(cliType);
    if (shouldCancel()) {
      return;
    }

    let sessionId: string | null = null;
    let confidence: "strong" | "medium" | "weak" | undefined;
    if (cliType === "codex") {
      // With a baseline from before Codex started, startedAt is when its
      // session began, so an older thread is someone else's.
      const candidate = await window.feynest.session.findCodex(
        worktreePath,
        startedAt,
        codexBaselineAtStart ? startedAt : undefined,
      );
      sessionId = candidate?.sessionId ?? null;
      confidence = candidate?.confidence;
      // Reject baseline (the session that existed before this terminal
      // started) so we don't attach to a stale session.
      if (sessionId && sessionId === codexBaseline) {
        sessionId = null;
        confidence = undefined;
      }
    } else if (cliType === "claude") {
      const pid =
        cachedPid ?? (await window.feynest.terminal.getPid(ptyId)) ?? null;
      if (!cachedPid && pid) {
        cachedPid = pid;
      }
      const candidate = await window.feynest.session.findClaude(
        worktreePath,
        startedAt,
        pid,
        terminalId,
      );
      sessionId = candidate?.sessionId ?? null;
      confidence = candidate?.confidence;
    } else if (cliType === "kimi") {
      const candidate = await window.feynest.session.findKimi(
        worktreePath,
        startedAt,
      );
      sessionId = candidate?.sessionId ?? null;
      confidence = candidate?.confidence;
    } else if (cliType === "wuu") {
      const candidate = await window.feynest.session.findWuu(
        worktreePath,
        startedAt,
      );
      sessionId = candidate?.sessionId ?? null;
      confidence = candidate?.confidence;
    } else if (cliType === "antigravity") {
      const candidate = terminalId
        ? await window.feynest.session.findAntigravity(terminalId)
        : null;
      sessionId = candidate?.sessionId ?? null;
      confidence = candidate?.confidence;
    } else if (cliType === "opencode") {
      const candidate = await window.feynest.session.findOpenCode(
        worktreePath,
        startedAt,
        terminalId,
      );
      sessionId = candidate?.sessionId ?? null;
      confidence = candidate?.confidence;
    }

    if (shouldCancel()) {
      return;
    }

    if (sessionId && !sessionHeldByOtherTerminal(cliType, sessionId, terminalId)) {
      onFound({ sessionId, confidence });
      return;
    }
  }

  // OpenCode creates its session at the first message, however long after
  // launch that is, so it is never given up on: once the quick checks are
  // over, it looks again each time OpenCode writes to its database.
  if (cliType === "opencode") {
    while (!shouldCancel()) {
      await window.feynest.session.waitForOpenCodeWrite();
      if (shouldCancel()) return;
      const candidate = await window.feynest.session.findOpenCode(worktreePath, startedAt, terminalId);
      if (shouldCancel()) return;
      if (candidate?.sessionId && !sessionHeldByOtherTerminal(cliType, candidate.sessionId, terminalId)) {
        onFound({ sessionId: candidate.sessionId, confidence: candidate.confidence });
        return;
      }
    }
    return;
  }

  return "timeout";
}

function notify(type: "error" | "info" | "warn", message: string) {
  useNotificationStore.getState().notify(type, message);
}

function updateTerminalInStore(
  runtime: ManagedTerminalRuntime,
  updater: (terminal: TerminalData) => TerminalData,
) {
  runtime.meta = {
    ...runtime.meta,
    terminal: updater(runtime.meta.terminal),
  };
}

function withResolvedRuntimeMeta(
  meta: TerminalRuntimeMeta,
): TerminalRuntimeMeta {
  return {
    ...meta,
    terminal: resolveTerminalWithRuntimeState(meta.terminal),
  };
}

function setPtyId(runtime: ManagedTerminalRuntime, ptyId: number | null) {
  if (runtime.ptyId !== null && runtime.ptyId !== ptyId) {
    if (ptyOutputHandlers.get(runtime.ptyId) === runtime) {
      ptyOutputHandlers.delete(runtime.ptyId);
    }
  }
  if (ptyId === null || ptyId !== runtime.ptyId) {
    runtime.ptyResizer?.dispose();
    runtime.ptyResizer = null;
  }
  runtime.ptyId = ptyId;
  if (ptyId !== null && !runtime.disposed) {
    ptyOutputHandlers.set(ptyId, runtime);
    ensureSharedOutputListener();
  } else {
    maybeReleaseSharedOutputListener();
  }
  useTerminalRuntimeStateStore
    .getState()
    .setPtyId(runtime.meta.terminal.id, ptyId);
  updateTerminalInStore(runtime, (terminal) => ({ ...terminal, ptyId }));
}

function setAsleep(runtime: ManagedTerminalRuntime, asleep: boolean) {
  if (runtime.asleep === asleep) return;
  runtime.asleep = asleep;
  updateRuntimeSnapshot(runtime.meta.terminal.id, { asleep });
  recordRuntimeDiagnostic(runtime, asleep ? "terminal_asleep" : "terminal_awake", { pty_id: runtime.ptyId });
}

/** Is this terminal any workdesk's manager? A manager is never restored asleep or put to sleep. */
function isAnyWorkdeskManager(terminalId: string): boolean {
  return useCanvasRegistryStore.getState().canvases.some((canvas) => canvas.workspaceManagerTerminalId === terminalId);
}

/**
 * Agents seen to take a message written while they wake, resuming a real
 * session (eval/perf/real-cli-wake.ts). Others always run until checked the
 * same way: a dialog shown at start would take the message as its answer.
 */
const SLEEPS: ReadonlySet<string> = new Set(["claude", "codex"]);

/**
 * Terminals returning from Chat mode (or explicitly asked to start awake):
 * consumed once by `startProcess` so switching Chat → Terminal never drops the
 * user onto an empty sleeping placeholder PTY or waits on a stagger timer.
 */
const skipNextSleepIds = new Set<string>();

/** In-flight PTY teardown promises keyed by terminalId so callers can await exit. */
const pendingPtyDestroys = new Map<string, Promise<void>>();

/** Marks a terminal to start awake (and immediately, with no stagger) on its next runtime start. */
export function markTerminalAwakeNextStart(terminalId: string): void {
  skipNextSleepIds.add(terminalId);
}

/** ISO timestamp when this terminal's PTY was most recently launched, if known. */
export function getTerminalLaunchTimestamp(terminalId: string): string | null {
  return runtimeRegistry.get(terminalId)?.launchedAt ?? null;
}

/**
 * Restore this agent asleep instead of starting it? Only an agent resuming a
 * session it has (nothing is lost: it picks up where it was), not the
 * manager, not the tile in focus, not one with a first prompt still to send,
 * and only when the person lets idle agents sleep.
 */
function startsAsleep(runtime: ManagedTerminalRuntime): boolean {
  const terminal = runtime.meta.terminal;
  if (skipNextSleepIds.has(terminal.id)) return false;
  if (!SLEEPS.has(terminal.type)) return false;
  if (usePreferencesStore.getState().agentSleep === null) return false;
  if (typeof window.feynest.terminal.wake !== "function") return false;
  if (!terminal.sessionId || terminal.focused) return false;
  if (terminal.initialPrompt && !terminal.initialPromptSent) return false;
  if (!getTerminalLaunchOptions(terminal.type, terminal.sessionId, terminal.autoApprove, runtime.cliOverride)) return false;
  return !isAnyWorkdeskManager(terminal.id);
}

type SleepableTerminal = Pick<
  TerminalData,
  | "id"
  | "type"
  | "sessionId"
  | "autoApprove"
  | "origin"
  | "axiom"
  | "profileId"
  | "customAgentId"
  | "accountId"
  | "initialPrompt"
  | "initialPromptSent"
> & { focused?: boolean };

function findInactiveCanvasTerminal(
  terminalId: string,
): { terminal: SleepableTerminal; worktreePath: string } | null {
  const { canvases, activeCanvasId } = useCanvasRegistryStore.getState();
  for (const canvas of canvases) {
    if (canvas.id === activeCanvasId) continue;
    for (const project of canvas.scene?.projects ?? []) {
      for (const worktree of project.worktrees ?? []) {
        const hit = worktree.terminals?.find((t) => t.id === terminalId);
        if (hit) {
          return { terminal: hit, worktreePath: worktree.path };
        }
      }
    }
  }
  return null;
}

function buildSleepLaunchPayload(
  terminal: SleepableTerminal,
  worktreePath: string,
  cliOverride: ReturnType<typeof usePreferencesStore.getState>["cliCommands"][TerminalType],
  options: { liveSessionId?: string | null; requireUnfocused: boolean; preferLiveSession?: boolean },
): Record<string, unknown> | null {
  if (skipNextSleepIds.has(terminal.id)) return null;
  if (!SLEEPS.has(terminal.type)) return null;
  const preferences = usePreferencesStore.getState();
  if (preferences.agentSleep === null) return null;
  if (typeof window.feynest?.terminal?.wake !== "function") return null;
  const sessionId =
    (options.preferLiveSession
      ? options.liveSessionId || terminal.sessionId
      : terminal.sessionId || options.liveSessionId) || undefined;
  if (!sessionId) return null;
  if (options.requireUnfocused && terminal.focused) return null;
  if (terminal.initialPrompt && !terminal.initialPromptSent) return null;
  if (isAnyWorkdeskManager(terminal.id)) return null;
  const launch = getTerminalLaunchOptions(terminal.type, sessionId, terminal.autoApprove, cliOverride);
  if (!launch) return null;
  return {
    cwd: worktreePath,
    terminalId: terminal.id,
    terminalType: terminal.type,
    origin: terminal.origin ?? "user",
    theme: useThemeStore.getState().theme,
    autoCompactAt: preferences.agentAutoCompactAt,
    ...(terminal.axiom ?? {}),
    ...(terminal.profileId ? { profileId: terminal.profileId } : {}),
    ...(terminal.customAgentId ? { customAgentId: terminal.customAgentId } : {}),
    ...(terminal.accountId ? { accountId: terminal.accountId } : {}),
    shell: launch.shell,
    args: launch.args,
  };
}

/**
 * What a sleeping agent starts again with: the launch that resumes its
 * session now. Null when it can't sleep without losing anything (see
 * startsAsleep; asked by main before it puts an idle agent to sleep).
 *
 * Works for BOTH the active workdesk (via `runtimeRegistry`) and background
 * workdesks whose renderer runtimes were detached by T-116 (via
 * `useCanvasRegistryStore`), using main's live `session_id` as a fallback
 * when the session started after the user switched away.
 */
export function sleepLaunchFor(
  terminalId: string,
  liveSessionId?: string | null,
): Record<string, unknown> | null {
  const runtime = runtimeRegistry.get(terminalId);
  if (runtime) {
    if (runtime.disposed || runtime.asleep || runtime.ptyId === null) return null;
    const activeCanvasId = useCanvasRegistryStore.getState().activeCanvasId;
    const isActiveCanvas = !runtime.canvasId || runtime.canvasId === activeCanvasId;
    return buildSleepLaunchPayload(
      runtime.meta.terminal,
      runtime.meta.worktreePath,
      runtime.cliOverride,
      { liveSessionId, requireUnfocused: isActiveCanvas, preferLiveSession: !isActiveCanvas },
    );
  }
  const background = findInactiveCanvasTerminal(terminalId);
  if (!background) return null;
  const cliOverride = usePreferencesStore.getState().cliCommands[background.terminal.type];
  return buildSleepLaunchPayload(
    background.terminal,
    background.worktreePath,
    cliOverride,
    { liveSessionId, requireUnfocused: false, preferLiveSession: true },
  );
}

function setStatus(runtime: ManagedTerminalRuntime, status: TerminalStatus) {
  if (runtime.currentStatus === status) {
    return;
  }

  runtime.currentStatus = status;
  useTerminalRuntimeStateStore
    .getState()
    .setStatus(runtime.meta.terminal.id, status);
  updateTerminalInStore(runtime, (terminal) => ({ ...terminal, status }));
}

function isRuntimeOnActiveCanvas(runtime: ManagedTerminalRuntime): boolean {
  const { activeCanvasId } = useCanvasRegistryStore.getState();
  return !runtime.canvasId || runtime.canvasId === activeCanvasId;
}

function patchRuntimeSceneTerminal(
  runtime: ManagedTerminalRuntime,
  updater: (terminal: import("../types").PersistedTerminalData) => import("../types").PersistedTerminalData,
) {
  if (!runtime.canvasId || isRuntimeOnActiveCanvas(runtime)) return;
  useCanvasRegistryStore
    .getState()
    .patchBackgroundTerminal(
      runtime.canvasId,
      runtime.meta.projectId,
      runtime.meta.worktreeId,
      runtime.meta.terminal.id,
      updater,
    );
}

function setSessionId(
  runtime: ManagedTerminalRuntime,
  sessionId: string | undefined,
) {
  const prev = runtime.meta.terminal.sessionId;
  const onActive = isRuntimeOnActiveCanvas(runtime);
  const store = useProjectStore.getState();
  if (sessionId) runtime.onSubmitCaptureSession = null;

  if (onActive) {
    useTerminalRuntimeStateStore
      .getState()
      .setSessionId(runtime.meta.terminal.id, sessionId);
  }

  if (prev && prev !== sessionId && runtime.meta.terminal.customTitle) {
    if (onActive) {
      store.updateTerminalCustomTitle(
        runtime.meta.projectId,
        runtime.meta.worktreeId,
        runtime.meta.terminal.id,
        "",
      );
    } else {
      patchRuntimeSceneTerminal(runtime, (terminal) => ({
        ...terminal,
        sessionId,
        customTitle: undefined,
      }));
    }
    updateTerminalInStore(runtime, (terminal) => ({
      ...terminal,
      sessionId,
      customTitle: undefined,
    }));
  } else {
    if (!onActive) {
      patchRuntimeSceneTerminal(runtime, (terminal) => ({ ...terminal, sessionId }));
    }
    updateTerminalInStore(runtime, (terminal) => ({ ...terminal, sessionId }));
  }
}

function setAutoApprove(runtime: ManagedTerminalRuntime, autoApprove: boolean) {
  if (isRuntimeOnActiveCanvas(runtime)) {
    useProjectStore
      .getState()
      .updateTerminalAutoApprove(
        runtime.meta.projectId,
        runtime.meta.worktreeId,
        runtime.meta.terminal.id,
        autoApprove,
      );
  } else {
    patchRuntimeSceneTerminal(runtime, (terminal) => ({
      ...terminal,
      autoApprove: autoApprove || undefined,
    }));
  }
  updateTerminalInStore(runtime, (terminal) => ({
    ...terminal,
    autoApprove: autoApprove || undefined,
  }));
}

async function syncPermissionMode(
  runtime: ManagedTerminalRuntime,
  sessionId: string,
) {
  try {
    const type = runtime.meta.terminal.type;
    let shouldBypass: boolean | null = false;

    if (type === "claude" || type === "codex") {
      shouldBypass = await window.feynest.session.getBypassState(
        type,
        sessionId,
        runtime.meta.worktreePath,
      );
    }

    // Not recorded yet: keep what the terminal was launched with.
    if (runtime.disposed || shouldBypass === null) return;
    if (shouldBypass !== !!runtime.meta.terminal.autoApprove) {
      setAutoApprove(runtime, shouldBypass);
      if (agentSupportsStickyFullAccess(type)) usePreferencesStore.getState().setAgentFullAccess(type, shouldBypass);
    }
  } catch (error) {
    console.error("[terminalRuntime] failed to sync permission mode:", error);
  }
}

function clearWatchedSession(runtime: ManagedTerminalRuntime) {
  if (!runtime.watchedSessionId) {
    return;
  }

  const sessionId = runtime.watchedSessionId;
  runtime.watchedSessionId = null;
  if (isSessionTelemetryProvider(runtime.meta.terminal.type)) {
    void window.feynest.telemetry
      .detachSession(runtime.meta.terminal.id)
      .catch((error) => {
        console.error(
          "[terminalRuntime] failed to detach telemetry session:",
          error,
        );
      });
  }
  void window.feynest.session.unwatch(sessionId).catch((error) => {
    console.error("[terminalRuntime] failed to unwatch session:", error);
  });
}

function watchSession(
  runtime: ManagedTerminalRuntime,
  type: TerminalType,
  sessionId: string,
  confidence?: "strong" | "medium" | "weak",
) {
  if (runtime.disposed) {
    return;
  }

  if (runtime.watchedSessionId && runtime.watchedSessionId !== sessionId) {
    clearWatchedSession(runtime);
  }

  runtime.watchedSessionId = sessionId;
  if (isSessionTelemetryProvider(type)) {
    void window.feynest.telemetry
      .attachSession({
        terminalId: runtime.meta.terminal.id,
        provider: type,
        sessionId,
        cwd: runtime.meta.worktreePath,
        confidence: confidence ?? (type === "claude" ? "strong" : "medium"),
      })
      .catch((error: unknown) => {
        console.error("[terminalRuntime] telemetry attach failed:", error);
      });
  }
  void window.feynest.session
    .watch(type, sessionId, runtime.meta.worktreePath)
    .then((result) => {
      if (runtime.disposed || runtime.watchedSessionId !== sessionId) {
        return;
      }

      if (!result?.ok) {
        notify("warn", `Session watch failed: ${result?.reason ?? "unknown"}`);
      }
    })
    .catch((error: unknown) => {
      if (runtime.disposed || runtime.watchedSessionId !== sessionId) {
        return;
      }

      console.error("[terminalRuntime] session watch failed:", error);
    });
}

function setTerminalType(runtime: ManagedTerminalRuntime, type: TerminalType) {
  if (isRuntimeOnActiveCanvas(runtime)) {
    useProjectStore
      .getState()
      .updateTerminalType(
        runtime.meta.projectId,
        runtime.meta.worktreeId,
        runtime.meta.terminal.id,
        type,
      );
  } else {
    patchRuntimeSceneTerminal(runtime, (terminal) => ({ ...terminal, type }));
  }
  updateTerminalInStore(runtime, (terminal) => ({ ...terminal, type }));
}

function lookupCurrentTerminal(runtime: ManagedTerminalRuntime) {
  const { canvases, activeCanvasId } = useCanvasRegistryStore.getState();
  if (!runtime.canvasId || runtime.canvasId === activeCanvasId) {
    const state = useProjectStore.getState();
    const project = state.projects.find(
      (entry) => entry.id === runtime.meta.projectId,
    );
    const worktree = project?.worktrees.find(
      (entry) => entry.id === runtime.meta.worktreeId,
    );
    const terminal = worktree?.terminals.find(
      (entry) => entry.id === runtime.meta.terminal.id,
    );
    return terminal
      ? resolveTerminalWithRuntimeState(terminal)
      : resolveTerminalWithRuntimeState(runtime.meta.terminal);
  }
  const projects = canvases.find((c) => c.id === runtime.canvasId)?.scene?.projects ?? [];
  const project = projects.find((entry) => entry.id === runtime.meta.projectId);
  const worktree = project?.worktrees.find((entry) => entry.id === runtime.meta.worktreeId);
  const terminal = worktree?.terminals.find((entry) => entry.id === runtime.meta.terminal.id);
  return terminal
    ? { ...terminal, ptyId: runtime.ptyId, status: runtime.currentStatus }
    : resolveTerminalWithRuntimeState(runtime.meta.terminal);
}

function disposeInteractiveBindings(runtime: ManagedTerminalRuntime) {
  runtime.inputDisposable?.dispose();
  runtime.inputDisposable = null;
  runtime.resizeDisposable?.dispose();
  runtime.resizeDisposable = null;
}

function disposeSelectionBindings(runtime: ManagedTerminalRuntime) {
  runtime.selectionDisposable?.dispose();
  runtime.selectionDisposable = null;
  runtime.selectionPointerCleanup?.();
  runtime.selectionPointerCleanup = null;
  runtime.selectionAutoCopy = createTerminalSelectionAutoCopyState();
}

function disposeRendererBindings(runtime: ManagedTerminalRuntime) {
  disposeInteractiveBindings(runtime);
  disposeSelectionBindings(runtime);
}

function readElementNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function getElementMetrics(
  element:
    | {
        clientHeight?: unknown;
        clientWidth?: unknown;
        offsetHeight?: unknown;
        offsetWidth?: unknown;
      }
    | null
    | undefined,
) {
  if (!element) {
    return {
      client_height: null,
      client_width: null,
      offset_height: null,
      offset_width: null,
    };
  }

  return {
    client_height: readElementNumber(element.clientHeight),
    client_width: readElementNumber(element.clientWidth),
    offset_height: readElementNumber(element.offsetHeight),
    offset_width: readElementNumber(element.offsetWidth),
  };
}

function getRuntimeDiagnosticData(
  runtime: ManagedTerminalRuntime,
): Record<string, unknown> {
  return {
    attached_container_present: !!runtime.attachedContainer,
    current_status: runtime.currentStatus,
    host_metrics: getElementMetrics(runtime.hostElement),
    mode: runtime.mode,
    pty_id: runtime.ptyId,
    renderer_mode: runtime.rendererMode,
    terminal_focused: runtime.meta.terminal.focused,
    terminal_type: runtime.meta.terminal.type,
    uses_agent_renderer: runtime.usesAgentRenderer,
    xterm_present: !!runtime.xterm,
    xterm_size: runtime.xterm
      ? {
          cols: runtime.xterm.cols,
          rows: runtime.xterm.rows,
        }
      : null,
    container_metrics: getElementMetrics(runtime.attachedContainer),
  };
}

function recordRuntimeDiagnostic(
  runtime: ManagedTerminalRuntime,
  kind: string,
  data: Record<string, unknown> = {},
) {
  recordRenderDiagnostic({
    kind,
    terminalId: runtime.meta.terminal.id,
    data: {
      ...getRuntimeDiagnosticData(runtime),
      ...data,
    },
  });
}

function getLifecycleDiagnosticData(
  cause?: TerminalLifecycleCause,
): Record<string, unknown> {
  if (!cause) {
    return {};
  }

  return {
    ...(cause.caller ? { lifecycle_caller: cause.caller } : {}),
    ...(cause.detail ?? {}),
    lifecycle_reason: cause.reason,
  };
}

function shouldFitAttachedRuntime(runtime: ManagedTerminalRuntime) {
  return !!runtime.attachedContainer;
}

function isRuntimeWebGLEligible(runtime: ManagedTerminalRuntime): boolean {
  if (runtime.disposed || !runtime.xterm) return false;
  if (runtime.mode !== "live") return false;
  if (runtime.meta.terminal.minimized && !runtime.borrow) return false;
  if (runtime.hidden) return false;
  if (runtime.hostElement !== null && runtime.attachedContainer === null) {
    return false;
  }
  if (typeof document !== "undefined" && document.visibilityState === "hidden") {
    return false;
  }
  return true;
}

function ensureRuntimeWebGL(runtime: ManagedTerminalRuntime) {
  if (!isRuntimeWebGLEligible(runtime) || !runtime.xterm) {
    return false;
  }

  return acquireWebGL(runtime.meta.terminal.id, runtime.xterm, {
    visible: true,
  });
}

function syncRuntimeRenderer(runtime: ManagedTerminalRuntime) {
  if (!runtime.xterm) {
    return false;
  }

  recordRuntimeDiagnostic(runtime, "terminal_renderer_sync");

  if (runtime.rendererMode === "webgl" && isRuntimeWebGLEligible(runtime)) {
    return ensureRuntimeWebGL(runtime);
  }

  releaseWebGL(runtime.meta.terminal.id);
  return true;
}

function scheduleRuntimeRefresh(
  runtime: ManagedTerminalRuntime,
  callback: () => void,
) {
  runtime.refreshCancel?.();
  if (typeof requestAnimationFrame === "function") {
    const frameId = requestAnimationFrame(() => {
      runtime.refreshCancel = null;
      if (runtime.disposed) return;
      callback();
    });
    runtime.refreshCancel = () => {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(frameId);
      }
    };
    return;
  }

  const timerId = setTimeout(() => {
    runtime.refreshCancel = null;
    if (runtime.disposed) return;
    callback();
  }, 0);
  runtime.refreshCancel = () => {
    clearTimeout(timerId);
  };
}

function ensureParkingRoot(): HTMLDivElement | null {
  if (typeof document === "undefined") {
    return null;
  }

  let root = document.getElementById(
    TERMINAL_PARKING_ROOT_ID,
  ) as HTMLDivElement | null;
  if (root) {
    return root;
  }

  root = document.createElement("div");
  root.id = TERMINAL_PARKING_ROOT_ID;
  root.setAttribute("aria-hidden", "true");
  root.style.position = "fixed";
  root.style.left = "-10000px";
  root.style.top = "0";
  root.style.width = "1px";
  root.style.height = "1px";
  root.style.opacity = "0";
  root.style.pointerEvents = "none";
  root.style.overflow = "hidden";

  document.body?.appendChild(root);
  return root.parentElement ? root : null;
}

function ensureRuntimeHost(
  runtime: ManagedTerminalRuntime,
): HTMLDivElement | null {
  if (runtime.hostElement || typeof document === "undefined") {
    return runtime.hostElement;
  }

  const host = document.createElement("div");
  host.className = "tc-xterm-host nopan nodrag nowheel";
  host.style.position = "absolute";
  host.style.inset = "0";
  host.style.width = "100%";
  host.style.height = "100%";
  host.style.overflow = "hidden";
  runtime.hostElement = host;
  return host;
}

function attachTerminalHost(
  runtime: ManagedTerminalRuntime,
  container: HTMLDivElement,
): HTMLDivElement | null {
  const host = ensureRuntimeHost(runtime);
  if (!host) {
    return null;
  }

  if (host.parentElement !== container) {
    container.appendChild(host);
  }
  runtime.attachedContainer = container;
  return host;
}

function parkTerminalHost(runtime: ManagedTerminalRuntime) {
  runtime.attachedContainer = null;

  const host = runtime.hostElement;
  if (!host) {
    return;
  }

  const parkingRoot = ensureParkingRoot();
  if (parkingRoot) {
    if (host.parentElement !== parkingRoot) {
      parkingRoot.appendChild(host);
    }
    return;
  }

  host.parentElement?.removeChild(host);
}

function removeTerminalHost(runtime: ManagedTerminalRuntime) {
  runtime.attachedContainer = null;

  const host = runtime.hostElement;
  if (!host) {
    return;
  }

  host.parentElement?.removeChild(host);
  runtime.hostElement = null;
}

function wireSelectionBindings(
  runtime: ManagedTerminalRuntime,
  host: HTMLDivElement,
) {
  const xterm = runtime.xterm;
  if (!xterm) {
    return;
  }

  disposeSelectionBindings(runtime);

  const maybeAutoCopySelection = () => {
    const text = xterm.getSelection();
    if (
      !shouldAutoCopyTerminalSelection(
        runtime.selectionAutoCopy,
        text,
        "mouseup",
      )
    ) {
      return;
    }

    runtime.selectionAutoCopy = markTerminalSelectionCopied(
      runtime.selectionAutoCopy,
    );
    const copiedFrom = runtime.meta.terminal.id;
    void navigator.clipboard
      .writeText(text)
      .then(() => window.feynest.handoff?.copied(`terminal:${copiedFrom}`))
      .catch(() => {});
    bumpCopiedNonce(runtime.meta.terminal.id);
    runtime.attachOptions?.onCopy?.();
  };

  const handleSelectionMouseUp = () => {
    maybeAutoCopySelection();
    runtime.selectionAutoCopy = markTerminalSelectionPointerEnded(
      runtime.selectionAutoCopy,
    );
  };
  const handleSelectionMouseDown = () => {
    runtime.selectionAutoCopy = markTerminalSelectionPointerStarted(
      runtime.selectionAutoCopy,
    );
  };
  host.addEventListener("mousedown", handleSelectionMouseDown);
  window.addEventListener("mouseup", handleSelectionMouseUp);
  runtime.selectionPointerCleanup = () => {
    host.removeEventListener("mousedown", handleSelectionMouseDown);
    window.removeEventListener("mouseup", handleSelectionMouseUp);
  };

  runtime.selectionDisposable = xterm.onSelectionChange(() => {
    runtime.selectionAutoCopy = markTerminalSelectionChanged(
      runtime.selectionAutoCopy,
    );
  });
}

function wireRendererBindings(
  runtime: ManagedTerminalRuntime,
  host: HTMLDivElement,
) {
  wireSelectionBindings(runtime, host);
  wireInteractiveBindings(runtime);
}

function getRuntimeMouseScale(runtime: ManagedTerminalRuntime): number {
  const container = runtime.attachedContainer;
  if (!container?.closest(".terminal-tile")) {
    return 1;
  }
  return useCanvasStore.getState().viewport.scale;
}

function detachTerminalRenderer(
  runtime: ManagedTerminalRuntime,
  cause?: TerminalLifecycleCause,
  options?: { skipSerialize?: boolean },
) {
  recordRuntimeDiagnostic(runtime, "terminal_renderer_detach", {
    ...getLifecycleDiagnosticData(cause),
  });

  if (!runtime.xterm) {
    removeTerminalHost(runtime);
    return;
  }

  if (!options?.skipSerialize) {
    captureRuntimePreview(runtime);
  }

  runtime.refreshCancel?.();
  runtime.refreshCancel = null;

  for (const dispose of runtime.rendererDisposers.splice(0)) {
    try {
      dispose();
    } catch {
      // best-effort cleanup
    }
  }

  disposeRendererBindings(runtime);
  unregisterTerminal(runtime.meta.terminal.id);
  releaseWebGL(runtime.meta.terminal.id);
  runtime.xterm.dispose();
  runtime.xterm = null;
  runtime.fitAddon = null;
  runtime.serializeAddon = null;
  runtime.searchAddon = null;
  runtime.imageAddon = null;
  runtime.imageAddonStatus = "idle";
  runtime.imageAddonLoadPromise = null;
  runtime.imageAddonPendingOverflow = false;
  flushImageAddonPendingWrites(runtime, null);
  runtime.imageSequenceScanner.reset();
  removeTerminalHost(runtime);
}

function parkTerminalRenderer(
  runtime: ManagedTerminalRuntime,
  cause?: TerminalLifecycleCause,
  options?: { skipSerialize?: boolean },
) {
  recordRuntimeDiagnostic(runtime, "terminal_renderer_park", {
    ...getLifecycleDiagnosticData(cause),
  });

  runtime.refreshCancel?.();
  runtime.refreshCancel = null;

  if (!runtime.xterm) {
    parkTerminalHost(runtime);
    return;
  }

  runtime.xterm.blur();
  if (!options?.skipSerialize) {
    captureRuntimePreview(runtime);
  }

  disposeRendererBindings(runtime);
  releaseWebGL(runtime.meta.terminal.id);
  parkTerminalHost(runtime);
}

/** Keeps the size the process was told, for its next launch (SHR-95). */
function rememberPtySize(runtime: ManagedTerminalRuntime, size: PtySize) {
  const saved = runtime.meta.terminal.ptySize;
  if (saved && saved.cols === size.cols && saved.rows === size.rows) return;
  updateTerminalInStore(runtime, (terminal) => ({ ...terminal, ptySize: size }));
  useProjectStore
    .getState()
    .setTerminalPtySize(runtime.meta.projectId, runtime.meta.worktreeId, runtime.meta.terminal.id, size);
}

function startPtyResizer(runtime: ManagedTerminalRuntime, ptyId: number, startedAt: PtySize | null) {
  runtime.ptyResizer?.dispose();
  runtime.ptyResizer = createPtyResizer(
    (size) => {
      if (runtime.ptyId !== ptyId) return;
      window.feynest.terminal.resize(ptyId, size.cols, size.rows);
      rememberPtySize(runtime, size);
      recordRuntimeDiagnostic(runtime, "terminal_pty_resize", { cols: size.cols, rows: size.rows });
    },
    { initial: startedAt },
  );
}

/** Asks for the process to be the xterm's size; the resizer decides when it's told. */
function requestPtyResize(runtime: ManagedTerminalRuntime, cols: number, rows: number) {
  const size = validPtySize(cols, rows);
  if (runtime.ptyId === null || !size) return;
  // A process started here has its resizer; one attached some other way
  // gets one now, with nothing known about its size yet.
  if (!runtime.ptyResizer) startPtyResizer(runtime, runtime.ptyId, null);
  runtime.ptyResizer!.request(size);
}

/**
 * The size to start the process at: the tile's, measured, when it's on
 * screen; else the size this terminal last had. An agent that draws its
 * first screen at 80×24 and is resized while it starts can leave its input
 * box below the tile (SHR-95).
 */
function spawnSize(runtime: ManagedTerminalRuntime): { size: PtySize; source: "measured" | "last" } | null {
  if (runtime.attachedContainer && runtime.fitAddon) {
    const proposed = runtime.fitAddon.proposeDimensions();
    const measured = proposed ? validPtySize(proposed.cols, proposed.rows) : null;
    if (measured) return { size: measured, source: "measured" };
  }
  const last = runtime.meta.terminal.ptySize;
  const saved = last ? validPtySize(last.cols, last.rows) : null;
  return saved ? { size: saved, source: "last" } : null;
}

function wireInteractiveBindings(runtime: ManagedTerminalRuntime) {
  if (!runtime.xterm || runtime.ptyId === null || !runtime.attachedContainer) {
    return;
  }

  runtime.inputDisposable?.dispose();
  runtime.resizeDisposable?.dispose();

  runtime.inputDisposable = runtime.xterm.onData((data: string) => {
    if (runtime.ptyId !== null) {
      window.feynest.terminal.input(runtime.ptyId, data);
    }
    if (data.includes("\r")) {
      // A command entered in a shell gets its own detection window: the
      // attempts are bounded so a plain shell isn't probed forever, but one
      // that had printed for 90 s never noticed an agent typed into it
      // afterwards (OpenCode and agy have no hook to say so; T-92).
      if (runtime.meta.terminal.type === "shell") runtime.detectAttempts = 0;
      runtime.onSubmitCaptureSession?.();
    }
  });

  runtime.resizeDisposable = runtime.xterm.onResize(
    ({ cols, rows }: { cols: number; rows: number }) => {
      requestPtyResize(runtime, cols, rows);
    },
  );
}

function fitXtermIfMeasurable(fitAddon: FitAddon): void {
  if (typeof fitAddon.proposeDimensions === "function") {
    const proposed = fitAddon.proposeDimensions();
    if (!proposed || proposed.cols <= 0 || proposed.rows <= 0) return;
  }
  fitAddon.fit();
}

function syncAttachedTerminalGeometry(runtime: ManagedTerminalRuntime) {
  if (
    !runtime.xterm ||
    !runtime.fitAddon ||
    !shouldFitAttachedRuntime(runtime)
  ) {
    return;
  }

  fitXtermIfMeasurable(runtime.fitAddon);
  if (runtime.ptyId !== null) {
    requestPtyResize(runtime, runtime.xterm.cols, runtime.xterm.rows);
  }
  recordRuntimeDiagnostic(runtime, "terminal_runtime_fit");
}

const URL_REGEX =
  /(https?|HTTPS?):\/\/[^\s"'!*(){}|\\\^<>`]*[^\s"':,.!?{}|\\\^~\[\]`()<>]/;

function registerModifierAwareLinkProvider(
  xterm: XtermTerminal,
  host: HTMLElement,
): () => void {
  let modifierHeld = false;
  const activeLinks = new Set<ILink>();

  const updateDecorations = () => {
    host.classList.toggle("modifier-held", modifierHeld);
    for (const link of activeLinks) {
      if (link.decorations) {
        link.decorations.underline = modifierHeld;
        link.decorations.pointerCursor = modifierHeld;
      }
    }
  };

  const onKeyChange = (e: KeyboardEvent) => {
    const held = e.metaKey || e.ctrlKey;
    if (held !== modifierHeld) {
      modifierHeld = held;
      updateDecorations();
    }
  };

  const onWindowBlur = () => {
    if (modifierHeld) {
      modifierHeld = false;
      updateDecorations();
    }
  };

  host.addEventListener("keydown", onKeyChange, true);
  host.addEventListener("keyup", onKeyChange, true);
  window.addEventListener("blur", onWindowBlur);

  const provider: ILinkProvider = {
    provideLinks(bufferLineNumber, callback) {
      const line = xterm.buffer.active.getLine(bufferLineNumber - 1);
      if (!line) {
        callback(undefined);
        return;
      }
      const text = line.translateToString(true);
      const links: ILink[] = [];
      const regex = new RegExp(URL_REGEX.source, "g");
      let match: RegExpExecArray | null;

      while ((match = regex.exec(text)) !== null) {
        const uri = match[0];
        const startX = match.index + 1;
        const endX = match.index + uri.length;
        const link: ILink = {
          range: {
            start: { x: startX, y: bufferLineNumber },
            end: { x: endX, y: bufferLineNumber },
          },
          text: uri,
          decorations: { underline: modifierHeld, pointerCursor: modifierHeld },
          activate(_event, linkText) {
            if (_event.metaKey || _event.ctrlKey) {
              window.open(linkText);
            }
          },
          dispose() {
            activeLinks.delete(link);
          },
        };
        activeLinks.add(link);
        links.push(link);
      }

      callback(links.length > 0 ? links : undefined);
    },
  };

  const linkDisposable = xterm.registerLinkProvider(provider);

  return () => {
    linkDisposable.dispose();
    host.removeEventListener("keydown", onKeyChange, true);
    host.removeEventListener("keyup", onKeyChange, true);
    window.removeEventListener("blur", onWindowBlur);
    host.classList.remove("modifier-held");
    activeLinks.clear();
  };
}

function createTerminalRenderer(
  runtime: ManagedTerminalRuntime,
  container: HTMLDivElement,
) {
  recordRuntimeDiagnostic(runtime, "terminal_renderer_create");
  const theme = useThemeStore.getState().theme;
  const preferences = usePreferencesStore.getState();
  const xterm = new XtermTerminalConstructor({
    // addon-search uses registerDecoration for match counts/highlights, and
    // xterm exposes that API behind the proposed API gate.
    allowProposedApi: true,
    allowTransparency: false,
    cursorBlink: true,
    cursorStyle: "bar",
    cursorWidth: 2,
    fontFamily: buildFontFamily(preferences.terminalFontFamily),
    fontSize: preferences.terminalFontSize,
    lineHeight: 1.4,
    minimumContrastRatio: preferences.minimumContrastRatio,
    scrollback: TERMINAL_SCROLLBACK_LINES,
    theme: XTERM_THEMES[theme],
  });
  const fitAddon = new FitAddon();
  const serializeAddon = new SerializeAddon();
  const searchAddon = new SearchAddon();
  const host = attachTerminalHost(runtime, container);
  if (!host) {
    return;
  }

  xterm.loadAddon(fitAddon);
  xterm.loadAddon(serializeAddon);
  xterm.open(host);
  // SearchAddon's DecorationManager registers markers via the live
  // renderer — load it AFTER `open()` so its `activate()` runs against an
  // initialized terminal. Loading before `open()` makes findNext silently
  // produce zero results for some paths under the WebGL renderer pool.
  xterm.loadAddon(searchAddon);

  // `@xterm/addon-image` is NOT loaded eagerly here — it is dynamically
  // imported on demand when this terminal actually emits a Sixel or iTerm2
  // inline image escape sequence (see `lazyImageAddon.ts`).

  // Pre-scales mouse coords inside xterm's hit-test so selection/drag/mouse-
  // report stay accurate when React Flow's viewport transform is non-identity.
  // See xtermMouseScalePatch.ts for the why.
  runtime.rendererDisposers.push(
    patchXtermMouseService(xterm, () => getRuntimeMouseScale(runtime)),
  );
  runtime.rendererDisposers.push(registerModifierAwareLinkProvider(xterm, host));

  xterm.attachCustomKeyEventHandler((event) => {
    if (event.type === "keydown" && isRegisteredAppShortcutEvent(event)) {
      return false;
    }

    if (event.type === "keydown" && event.metaKey) {
      if (event.key === "Backspace" && runtime.ptyId !== null) {
        window.feynest.terminal.input(runtime.ptyId, "\x15");
      }
      return false;
    }

    return true;
  });

  runtime.xterm = xterm;
  runtime.fitAddon = fitAddon;
  runtime.serializeAddon = serializeAddon;
  runtime.searchAddon = searchAddon;
  syncRuntimeRenderer(runtime);

  registerTerminal(runtime.meta.terminal.id, xterm, serializeAddon);
  replayPreviewIntoRenderer(runtime);

  wireRendererBindings(runtime, host);
  scheduleRuntimeRefresh(runtime, () => {
    syncAttachedTerminalGeometry(runtime);
    runtime.xterm?.refresh(0, (runtime.xterm?.rows ?? 1) - 1);
  });
}

function clearRuntimeTimers(runtime: ManagedTerminalRuntime) {
  if (runtime.activityTimer) {
    clearTimeout(runtime.activityTimer);
    runtime.activityTimer = null;
  }
  runtime.detectCancel?.();
  runtime.detectCancel = null;
  if (runtime.waitingTimer) {
    clearTimeout(runtime.waitingTimer);
    runtime.waitingTimer = null;
  }
  if (runtime.telemetryTimer) {
    clearInterval(runtime.telemetryTimer);
    runtime.telemetryTimer = null;
  }
  if (runtime.previewSnapshotTimer) {
    clearTimeout(runtime.previewSnapshotTimer);
    runtime.previewSnapshotTimer = null;
  }
  if (runtime.hookFallbackTimer) {
    clearTimeout(runtime.hookFallbackTimer);
    runtime.hookFallbackTimer = null;
  }
  if (runtime.spawnTimer) {
    clearTimeout(runtime.spawnTimer);
    runtime.spawnTimer = null;
  }
  runtime.refreshCancel?.();
  runtime.refreshCancel = null;
}

function setupRuntimeSubscriptions(runtime: ManagedTerminalRuntime) {
  const themeUnsubscribe = useThemeStore.subscribe((state) => {
    if (runtime.xterm) {
      runtime.xterm.options.theme = XTERM_THEMES[state.theme];
      // Theme change inverts fg/bg colours — every cached glyph in
      // the atlas was rasterised against the previous theme's text
      // colour and is now visually wrong. Drop the cache so the
      // next frame re-rasterises in the new palette. Without this,
      // xterm.refresh() alone would redraw using stale atlas
      // entries and text would look ghostly / off-palette until
      // each glyph naturally churns out of the cache.
      rebuildTerminalAtlas(runtime.meta.terminal.id, "theme_changed");
      runtime.xterm.refresh(0, runtime.xterm.rows - 1);
    }

    if (runtime.ptyId !== null) {
      window.feynest.terminal.notifyThemeChanged(runtime.ptyId);
    }
  });

  const preferencesUnsubscribe = usePreferencesStore.subscribe((state) => {
    if (!runtime.xterm) {
      return;
    }

    if (runtime.rendererMode !== state.terminalRenderer) {
      runtime.rendererMode = state.terminalRenderer;
      syncRuntimeRenderer(runtime);
    }

    const family = buildFontFamily(state.terminalFontFamily);
    // Font family / size / contrast changes all invalidate every
    // cached glyph in the atlas (wrong face, wrong dimensions, or
    // wrong foreground colour after contrast adjustment). Track
    // whether we touched any of them and rebuild once at the end.
    let atlasInvalidated = false;
    const atlasReasons: string[] = [];
    if (runtime.xterm.options.fontFamily !== family) {
      runtime.xterm.options.fontFamily = family;
      atlasInvalidated = true;
      atlasReasons.push("font_family");
      if (shouldFitAttachedRuntime(runtime)) {
        runtime.fitAddon?.fit();
      }
    }

    const fontSize = runtime.viewFontSize ?? state.terminalFontSize;
    if (runtime.xterm.options.fontSize !== fontSize) {
      runtime.xterm.options.fontSize = fontSize;
      atlasInvalidated = true;
      atlasReasons.push("font_size");
      if (shouldFitAttachedRuntime(runtime)) {
        runtime.fitAddon?.fit();
      }
    }

    if (
      runtime.xterm.options.minimumContrastRatio !== state.minimumContrastRatio
    ) {
      runtime.xterm.options.minimumContrastRatio = state.minimumContrastRatio;
      atlasInvalidated = true;
      atlasReasons.push("minimum_contrast_ratio");
      runtime.xterm.refresh(0, runtime.xterm.rows - 1);
    }

    if (atlasInvalidated) {
      rebuildTerminalAtlas(
        runtime.meta.terminal.id,
        `preferences_changed:${atlasReasons.join(",")}`,
      );
    }
  });

  runtime.globalDisposers.push(themeUnsubscribe, preferencesUnsubscribe);
}

function refreshTelemetry(runtime: ManagedTerminalRuntime) {
  if (!window.feynest?.telemetry) {
    return;
  }

  void window.feynest.telemetry
    .getTerminal(runtime.meta.terminal.id)
    .then((snapshot) => {
      if (runtime.disposed) return;
      updateRuntimeSnapshot(runtime.meta.terminal.id, {
        telemetry: snapshot,
      });
    })
    .catch(() => {
      if (runtime.disposed) return;
      updateRuntimeSnapshot(runtime.meta.terminal.id, {
        telemetry: null,
      });
    });
}

function scheduleSessionCapture(
  runtime: ManagedTerminalRuntime,
  ptyId: number,
  cliType: TerminalType,
  detectedCliPid?: number | null,
  // When the session began, and Codex's newest thread just before: polling
  // starts well after both, by when Codex's newest thread is this
  // terminal's own.
  since?: { startedAt: string; codexBaseline?: Promise<string | null> },
) {
  // Session discovery knows only these agents' sessions (Antigravity's
  // through electron/antigravity-session.ts). Polling for any other one
  // (lazygit, tmux) can only time out, and used to warn "Session capture
  // timeout" on every launch.
  if (!isSessionTelemetryProvider(cliType)) return;
  runtime.sessionCancel?.();
  let cancelled = false;
  runtime.sessionCancel = () => {
    cancelled = true;
  };

  pollSessionId(
    ptyId,
    cliType,
    runtime.meta.worktreePath,
    ({ sessionId, confidence }) => {
      setSessionId(runtime, sessionId);
      if (isSessionTelemetryProvider(cliType)) {
        watchSession(runtime, cliType, sessionId, confidence);
      }
      if (cliType === "claude" || cliType === "codex") {
        void syncPermissionMode(runtime, sessionId);
      }
    },
    () => cancelled || runtime.disposed,
    detectedCliPid,
    since?.startedAt ?? new Date().toISOString(),
    runtime.meta.terminal.id,
    since?.codexBaseline,
  ).then((result) => {
    // An agy that was never sent a message has no conversation to find;
    // that is normal, not a failure worth a warning.
    if (result === "timeout" && cliType !== "antigravity") {
      notify(
        "warn",
        `Session capture timeout for ${getTerminalDisplayTitle(runtime.meta.terminal)}`,
      );
    }
  });
}

// Claude and Codex report their session through a hook; polling is the
// fallback for a hook that never comes. Neither has a session to report
// until it's answered: Codex makes it at the first message, and Claude in a
// folder it doesn't trust yet starts only once that question is answered.
// So unless a prompt went in at launch, the fallback's clock starts at
// Enter, and each Enter restarts it until a session is found. Timed from
// launch, it ran out on an agent nobody had typed to and warned "Session
// capture timeout".
function captureHookAgentSession(
  runtime: ManagedTerminalRuntime,
  ptyId: number,
  cliType: "claude" | "codex",
  options: {
    launchedAt: string;
    codexBaseline?: Promise<string | null>;
    detectedCliPid?: number | null;
    startNow?: boolean;
  },
) {
  let firstSubmitAt: string | null = null;
  const startClock = () => {
    if (runtime.hookFallbackTimer) clearTimeout(runtime.hookFallbackTimer);
    runtime.sessionCancel?.();
    // Codex's thread is made at the first Enter, so it is matched by that
    // time; Claude's by its process's start, so by launch.
    firstSubmitAt ??= new Date().toISOString();
    const startedAt = cliType === "codex" ? firstSubmitAt : options.launchedAt;
    runtime.hookFallbackTimer = setTimeout(() => {
      runtime.hookFallbackTimer = null;
      if (runtime.disposed || runtime.meta.terminal.sessionId) return;
      console.warn(
        `[TerminalRuntime] Hook session fallback triggered for terminal=${runtime.meta.terminal.id}`,
      );
      scheduleSessionCapture(runtime, ptyId, cliType, options.detectedCliPid, {
        startedAt,
        codexBaseline: options.codexBaseline,
      });
    }, HOOK_SESSION_FALLBACK_MS);
  };
  if (options.startNow) {
    startClock();
  } else {
    runtime.onSubmitCaptureSession = startClock;
  }
}

function triggerDetection(runtime: ManagedTerminalRuntime) {
  if (runtime.meta.terminal.type !== "shell" || runtime.ptyId === null) {
    return;
  }

  if (runtime.detectAttempts >= CLI_DETECTION_MAX_ATTEMPTS) return;

  // Keep the existing wait during active output; only main owns the clock.
  if (runtime.detectCancel) return;

  let cancelled = false;
  runtime.detectCancel = () => { cancelled = true; };
  void window.feynest.terminal.waitForCliDetection().then(() => {
    if (cancelled) return;
    runtime.detectCancel = null;

    if (runtime.ptyId === null || runtime.disposed) {
      return;
    }

    runtime.detectAttempts++;
    const ptyId = runtime.ptyId;
    return window.feynest.terminal.detectCli(ptyId).then((result) => {
      if (cancelled || runtime.disposed || runtime.ptyId !== ptyId || runtime.meta.terminal.type !== "shell") return;
      const nextType = (result?.cliType ?? null) as TerminalType | null;
      if (!nextType || nextType === runtime.meta.terminal.type) {
        // Still undetected — reschedule
        triggerDetection(runtime);
        return;
      }

      setTerminalType(runtime, nextType);
      if (result?.autoApprove) {
        setAutoApprove(runtime, true);
      }
      if (nextType === "claude") {
        useQuotaStore.getState().nudge();
      } else if (nextType === "codex") {
        void useCodexQuotaStore.getState().fetch();
      }
      if (isSessionTelemetryProvider(nextType)) {
        void window.feynest.telemetry
          .updateTerminal({
            terminalId: runtime.meta.terminal.id,
            worktreePath: runtime.meta.worktreePath,
            provider: nextType,
            ptyId: runtime.ptyId,
          })
          .catch((error: unknown) => {
            console.error(
              "[terminalRuntime] telemetry provider update failed:",
              error,
            );
          });
      }
      if (nextType === "tmux" && result?.sessionName) {
        setSessionId(runtime, result.sessionName);
        return;
      }

      if (nextType === "claude" || nextType === "codex") {
        captureHookAgentSession(runtime, runtime.ptyId!, nextType, {
          launchedAt: new Date().toISOString(),
          codexBaseline:
            nextType === "codex" ? window.feynest.session.getCodexLatest() : undefined,
          detectedCliPid: result?.pid,
        });
        return;
      }
      scheduleSessionCapture(runtime, runtime.ptyId!, nextType, result?.pid);
    });
  }).catch((error) => {
    if (cancelled || runtime.disposed) return;
    runtime.detectCancel = null;
    console.error("[terminalRuntime] CLI detection failed:", error);
  });
}

function handleRuntimeOutput(runtime: ManagedTerminalRuntime, data: string) {
  appendPreview(runtime, data);
  writeToRuntimeXterm(runtime, data);
  recordTerminalActivity(runtime.meta.terminal.id, data.length);
  triggerDetection(runtime);

  if (!runtime.activityThrottled) {
    runtime.activityThrottled = true;
    dispatchWorktreeActivity(runtime.meta.worktreePath);
    runtime.activityTimer = setTimeout(() => {
      runtime.activityThrottled = false;
      runtime.activityTimer = null;
      if (runtime.activityPending) {
        runtime.activityPending = false;
        dispatchWorktreeActivity(runtime.meta.worktreePath);
      }
    }, WORKTREE_ACTIVITY_THROTTLE_MS);
  } else {
    runtime.activityPending = true;
  }

  if (runtime.currentStatus !== "active") {
    setStatus(runtime, "active");
  }

  if (runtime.waitingTimer) {
    clearTimeout(runtime.waitingTimer);
  }
  runtime.waitingTimer = setTimeout(() => {
    if (runtime.currentStatus === "active") {
      setStatus(runtime, "waiting");
      dispatchWorktreeActivity(runtime.meta.worktreePath);
    }
  }, SHELL_WAITING_AFTER_SILENCE_MS);
}

function buildTerminalRuntime(
  meta: TerminalRuntimeMeta,
): ManagedTerminalRuntime {
  const resolvedMeta = withResolvedRuntimeMeta(meta);
  const activeCanvasId = useCanvasRegistryStore.getState().activeCanvasId;
  const targetCanvasId = meta.canvasId ?? activeCanvasId;
  const isBackground = Boolean(meta.canvasId && meta.canvasId !== activeCanvasId);
  const mode: TerminalMountMode = isBackground
    ? "parked"
    : resolveTerminalMountMode({
        focused: resolvedMeta.terminal.focused,
        visible: false,
      });
  const runtime: ManagedTerminalRuntime = {
    activityPending: false,
    activityTimer: null,
    activityThrottled: false,
    attachedContainer: null,
    attachOptions: null,
    borrow: null,
    cliOverride:
      usePreferencesStore.getState().cliCommands[resolvedMeta.terminal.type] ??
      undefined,
    currentStatus: resolvedMeta.terminal.status,
    detectAttempts: 0,
    detectCancel: null,
    disposed: false,
    fitAddon: null,
    globalDisposers: [],
    rendererDisposers: [],
    hasRespawned: false,
    hidden: false,
    asleep: false,
    hostElement: null,
    imageAddon: null,
    imageAddonStatus: "idle",
    imageAddonLoadPromise: null,
    imageAddonPendingWrites: [],
    imageAddonPendingBytes: 0,
    imageAddonPendingOverflow: false,
    imageSequenceScanner: createImageSequenceScanner(),
    viewFontSize: null,
    inputDisposable: null,
    meta: resolvedMeta,
    mode,
    outputUnsubscribe: null,
    ptyId: resolvedMeta.terminal.ptyId,
    ptyPromise: null,
    previewAnsi: clampPreviewAnsi(resolvedMeta.terminal.scrollback ?? ""),
    previewPending: [],
    previewPendingLen: 0,
    previewSnapshotTimer: null,
    previewReplayedToRenderer: false,
    previewReplayInFlight: false,
    refreshCancel: null,
    rendererMode: usePreferencesStore.getState().terminalRenderer,
    hookFallbackTimer: null,
    lastPushAt: 0,
    lastTurnCompletedAt: 0,
    launchedAt: null,
    removeHookSessionStarted: null,
    removeHookTurnComplete: null,
    removeHookStopFailure: null,
    removeTurnComplete: null,
    resizeDisposable: null,
    ptyResizer: null,
    searchAddon: null,
    selectionAutoCopy: createTerminalSelectionAutoCopyState(),
    selectionDisposable: null,
    selectionPointerCleanup: null,
    serializeAddon: null,
    sessionCancel: null,
    onSubmitCaptureSession: null,
    spawnTimer: null,
    started: false,
    canvasId: targetCanvasId,
    lastTelemetryPollAt: 0,
    telemetryTimer: null,
    usesAgentRenderer: false,
    waitingTimer: null,
    wasResumeAttempt:
      !!resolvedMeta.terminal.sessionId &&
      !!getTerminalLaunchOptions(
        resolvedMeta.terminal.type,
        resolvedMeta.terminal.sessionId,
        resolvedMeta.terminal.autoApprove,
        usePreferencesStore.getState().cliCommands[
          resolvedMeta.terminal.type
        ] ?? undefined,
      ),
    watchedSessionId: null,
    xterm: null,
  };

  updateRuntimeSnapshot(resolvedMeta.terminal.id, {
    epoch: ++runtimeEpochCounter,
    mode,
    previewText: toPreviewText(readPreviewAnsi(runtime)),
    telemetry: null,
  });

  return runtime;
}

async function spawnPty(
  runtime: ManagedTerminalRuntime,
  resumeSessionId?: string,
  start: { asleep?: boolean } = {},
) {
  // A folder that's gone gets one notice for all its agents, not an error each.
  if (!(await folderIsThere(runtime.meta.worktreePath))) {
    if (runtime.disposed) return;
    holdForMissingFolder(runtime);
    return;
  }
  if (runtime.disposed) return;
  const launch = getTerminalLaunchOptions(
    runtime.meta.terminal.type,
    resumeSessionId,
    runtime.meta.terminal.autoApprove,
    runtime.cliOverride,
  );
  const options: {
    args?: string[];
    cwd: string;
    shell?: string;
    terminalId: string;
    terminalType: string;
    origin: string;
    theme: "dark" | "light";
    cols?: number;
    rows?: number;
    workflowId?: string;
    assignmentId?: string;
    repoPath?: string;
    autoCompactAt?: number | null;
    asleep?: boolean;
    profileId?: string;
    customAgentId?: string;
    accountId?: string;
    folderScript?: {
      repoPath: string;
      scriptId: string;
      branch?: string;
      isPrimary?: boolean;
    };
  } = {
    cwd: runtime.meta.worktreePath,
    terminalId: runtime.meta.terminal.id,
    terminalType: runtime.meta.terminal.type,
    origin: runtime.meta.terminal.origin ?? "user",
    theme: useThemeStore.getState().theme,
    autoCompactAt: usePreferencesStore.getState().agentAutoCompactAt,
    ...(runtime.meta.terminal.profileId ? { profileId: runtime.meta.terminal.profileId } : {}),
    ...(runtime.meta.terminal.customAgentId ? { customAgentId: runtime.meta.terminal.customAgentId } : {}),
    ...(runtime.meta.terminal.accountId ? { accountId: runtime.meta.terminal.accountId } : {}),
    ...(runtime.meta.terminal.folderScript ? { folderScript: runtime.meta.terminal.folderScript } : {}),
    // A Axiom worker says so each time it starts, restarts included, so its
    // wire keeps its role and status (electron/axiom-wire-status.ts).
    ...(runtime.meta.terminal.axiom ?? {}),
    ...(start.asleep && resumeSessionId ? { asleep: true } : {}),
  };

  let sendInitialPrompt = false;
  if (launch) {
    // Once only: a relaunch without a session to resume (an agent Feynest
    // can't discover sessions for, or one whose capture failed) would
    // otherwise start the task over from the top.
    sendInitialPrompt =
      !resumeSessionId &&
      !!runtime.meta.terminal.initialPrompt &&
      !runtime.meta.terminal.initialPromptSent;
    const promptArgs = sendInitialPrompt
      ? getTerminalPromptArgs(
          runtime.meta.terminal.type,
          runtime.meta.terminal.initialPrompt!,
        )
      : [];
    options.shell = launch.shell;
    options.args = [...launch.args, ...promptArgs];
  } else if (runtime.meta.terminal.type === "custom" && runtime.meta.terminal.customAgentId) {
    const customAgent = findCustomAgent(runtime.meta.terminal.customAgentId);
    sendInitialPrompt =
      !resumeSessionId &&
      !!runtime.meta.terminal.initialPrompt &&
      !runtime.meta.terminal.initialPromptSent;
    if (customAgent) {
      options.args = buildCustomTerminalArgs(customAgent, {
        sessionId: resumeSessionId,
        initialPrompt: sendInitialPrompt ? runtime.meta.terminal.initialPrompt : undefined,
        autoApprove: runtime.meta.terminal.autoApprove,
      });
    }
  }

  // Register hook listener BEFORE spawning pty to avoid race condition (C2)
  let hookSessionReceived = false;
  const isHookEnabled =
    (runtime.meta.terminal.type === "claude" ||
      runtime.meta.terminal.type === "codex" ||
      runtime.meta.terminal.type === "shell") &&
    !!window.feynest?.hooks;

  if (!resumeSessionId && launch && isHookEnabled) {
    runtime.removeHookSessionStarted?.();
    runtime.removeHookSessionStarted =
      window.feynest!.hooks.onSessionStarted((payload) => {
        if (payload.terminalId !== runtime.meta.terminal.id) return;
        if (runtime.disposed || hookSessionReceived) return;
        hookSessionReceived = true;

        // Cancel polling fallback
        runtime.sessionCancel?.();
        if (runtime.hookFallbackTimer) {
          clearTimeout(runtime.hookFallbackTimer);
          runtime.hookFallbackTimer = null;
        }

        if (runtime.meta.terminal.type === "shell") {
          setTerminalType(runtime, "claude");
          useQuotaStore.getState().nudge();
          void window
            .feynest!.telemetry.updateTerminal({
              terminalId: runtime.meta.terminal.id,
              worktreePath: runtime.meta.worktreePath,
              provider: "claude",
              ptyId: runtime.ptyId,
            })
            .catch(() => {});
        }

        const hookSessionType =
          runtime.meta.terminal.type === "codex" ? "codex" : "claude";
        setSessionId(runtime, payload.sessionId);
        watchSession(runtime, hookSessionType, payload.sessionId, "strong");
        void syncPermissionMode(runtime, payload.sessionId);
      });
  }

  // Read before Codex starts, so its newest thread can't be this one's.
  const codexBaseline =
    !resumeSessionId && launch && runtime.meta.terminal.type === "codex"
      ? window.feynest.session.getCodexLatest()
      : undefined;
  const launchedAt = new Date().toISOString();
  runtime.launchedAt = launchedAt;

  const startSize = spawnSize(runtime);
  if (startSize) {
    options.cols = startSize.size.cols;
    options.rows = startSize.size.rows;
  }
  recordRuntimeDiagnostic(runtime, "terminal_pty_spawn_size", {
    cols: startSize?.size.cols ?? DEFAULT_PTY_SIZE.cols,
    rows: startSize?.size.rows ?? DEFAULT_PTY_SIZE.rows,
    source: startSize?.source ?? "default",
  });

  // Never auto-relaunch a restored or already-attempted Cloud PTY on reload.
  await useCloudExecutionStore.getState().hydrate();
  const cloudExec = useCloudExecutionStore.getState().executions[runtime.meta.terminal.id];
  if (cloudExec?.location.kind === "vendor_cloud") {
    const freshLaunch =
      !cloudExec.location.cloudSessionId &&
      cloudExec.observation.attachment === "attached" &&
      cloudExec.observation.reason !== "Cloud launch requested. Do not retry automatically.";
    if (!freshLaunch) {
      setStatus(runtime, "idle");
      return;
    }
  }

  try {
    const created = await window.feynest.terminal.create(options);
    const ptyId = typeof created === "number" ? created : created.ptyId;
    const boundAccountId = typeof created === "number" ? undefined : created.accountId;
    if (runtime.disposed) {
      if (!runtime.detached && !runtimeRegistry.has(runtime.meta.terminal.id)) {
        await window.feynest.terminal.destroy(ptyId);
      }
      return;
    }

    if (boundAccountId && boundAccountId !== runtime.meta.terminal.accountId) {
      updateTerminalInStore(runtime, (terminal) => ({ ...terminal, accountId: boundAccountId }));
      if (isRuntimeOnActiveCanvas(runtime)) {
        useProjectStore
          .getState()
          .updateTerminalAccountId(
            runtime.meta.projectId,
            runtime.meta.worktreeId,
            runtime.meta.terminal.id,
            boundAccountId,
          );
      } else {
        patchRuntimeSceneTerminal(runtime, (terminal) => ({ ...terminal, accountId: boundAccountId }));
      }
    }
    if (runtime.meta.terminal.folderScript) {
      // Consume one-shot folderScript from both runtime and projectStore after spawn
      // so runtime recreation, restarts, or reloads never re-execute the script.
      updateTerminalInStore(runtime, (terminal) => {
        const { folderScript: _consumed, ...rest } = terminal;
        return rest;
      });
      if (isRuntimeOnActiveCanvas(runtime)) {
        useProjectStore
          .getState()
          .clearTerminalFolderScript(
            runtime.meta.projectId,
            runtime.meta.worktreeId,
            runtime.meta.terminal.id,
          );
      }
    }

    setPtyId(runtime, ptyId);
    startPtyResizer(runtime, ptyId, startSize?.size ?? DEFAULT_PTY_SIZE);
    if (startSize?.source === "measured") rememberPtySize(runtime, startSize.size);
    if (options.asleep) {
      setAsleep(runtime, true);
      setStatus(runtime, "idle");
    } else {
      setStatus(runtime, "running");
    }
    if (sendInitialPrompt) {
      updateTerminalInStore(runtime, (terminal) => ({ ...terminal, initialPromptSent: true }));
      if (isRuntimeOnActiveCanvas(runtime)) {
        useProjectStore
          .getState()
          .markInitialPromptSent(
            runtime.meta.projectId,
            runtime.meta.worktreeId,
            runtime.meta.terminal.id,
          );
      } else {
        patchRuntimeSceneTerminal(runtime, (terminal) => ({ ...terminal, initialPromptSent: true }));
      }
    }

    if (
      resumeSessionId &&
      isSessionTelemetryProvider(runtime.meta.terminal.type)
    ) {
      watchSession(runtime, runtime.meta.terminal.type, resumeSessionId);
    }

    // agy doesn't exit when asked to resume a conversation it can't find: it
    // warns and starts a new one. Its log names whichever it ended up in, so
    // read it after a resume too, or the next restart asks for the lost one.
    if (resumeSessionId && runtime.meta.terminal.type === "antigravity") {
      scheduleSessionCapture(runtime, ptyId, "antigravity");
    }

    if (!resumeSessionId && launch) {
      if (
        isHookEnabled &&
        (runtime.meta.terminal.type === "claude" ||
          runtime.meta.terminal.type === "codex")
      ) {
        captureHookAgentSession(runtime, ptyId, runtime.meta.terminal.type, {
          launchedAt,
          codexBaseline,
          // A prompt given at launch is a first message.
          startNow: sendInitialPrompt,
        });
      } else if (runtime.meta.terminal.type !== "shell") {
        scheduleSessionCapture(runtime, ptyId, runtime.meta.terminal.type);
      }
    }

    wireInteractiveBindings(runtime);
    syncAttachedTerminalGeometry(runtime);
    scheduleRuntimeRefresh(runtime, () => {
      syncAttachedTerminalGeometry(runtime);
      runtime.xterm?.refresh(0, (runtime.xterm?.rows ?? 1) - 1);
    });
  } catch (error) {
    if (runtime.hookFallbackTimer) {
      clearTimeout(runtime.hookFallbackTimer);
      runtime.hookFallbackTimer = null;
    }
    const message = error instanceof Error ? error.message : String(error);
    if (isMissingFolderError(message)) {
      holdForMissingFolder(runtime);
      return;
    }
    const t = getT();
    notify(
      "error",
      t.failed_create_pty(
        getTerminalDisplayTitle(runtime.meta.terminal),
        message,
      ),
    );
    setStatus(runtime, "error");
    appendPreview(
      runtime,
      `\r\n\x1b[31m[Error] Failed to create terminal: ${message}\x1b[0m\r\n`,
    );
  }
}

/**
 * Finds the process this tile already has (T-22): closing the window, a
 * reload or a crashed page leave agents running in main, and the new page
 * shows them again instead of starting a second process for the same tile.
 * Its recent output replaces the saved scrollback, and main has the program
 * redraw its screen. False when there's nothing to reattach to; the caller
 * then starts (or resumes) one as before.
 */
async function reattachPty(runtime: ManagedTerminalRuntime): Promise<boolean> {
  const terminalId = runtime.meta.terminal.id;
  // A host without reattaching (tests, the headless server) always starts one.
  if (typeof window.feynest.terminal.attach !== "function") return false;
  let found: TerminalAttachment | null;
  try {
    found = await window.feynest.terminal.attach(terminalId);
  } catch (error) {
    console.warn(`[terminalRuntime] reattach failed for ${terminalId}:`, error);
    return false;
  }
  if (!found) return false;
  if (runtime.disposed) {
    // A tile remounted meanwhile has its own runtime, which reattaches to
    // the same process; only a tile that's really destroyed (not detached on
    // workdesk switch) takes its PTY with it.
    if (!runtime.detached && !runtimeRegistry.has(terminalId)) {
      await window.feynest.terminal.destroy(found.ptyId);
    }
    return true;
  }

  if (found.replay) {
    pushPreview(runtime, found.replay);
    const xterm = runtime.xterm;
    if (xterm) {
      xterm.reset();
      runtime.previewReplayedToRenderer = false;
      replayPreviewIntoRenderer(runtime);
    }
  }
  setPtyId(runtime, found.ptyId);
  startPtyResizer(runtime, found.ptyId, found.size ?? null);
  // It's the process that was running, not a resume: if it exits, that's an
  // exit, not a session that couldn't be resumed.
  runtime.wasResumeAttempt = !!found.asleep;
  setAsleep(runtime, !!found.asleep);
  setStatus(runtime, found.asleep ? "idle" : "running");
  const shouldWake = skipNextSleepIds.delete(terminalId);
  if (found.asleep && shouldWake) {
    void window.feynest.terminal.wake?.(found.ptyId);
  }

  const type = runtime.meta.terminal.type;
  if (!runtime.meta.terminal.sessionId && found.sessionId) {
    setSessionId(runtime, found.sessionId);
  }
  const sessionId = runtime.meta.terminal.sessionId;
  if (sessionId && isSessionTelemetryProvider(type)) {
    watchSession(runtime, type, sessionId);
  } else if (type === "antigravity" || type === "opencode") {
    // Main can start a worker before its tile mounts. Reattaching that PTY
    // still needs discovery: its first message may not have a session yet.
    scheduleSessionCapture(runtime, found.ptyId, type, found.pid);
  }
  recordRuntimeDiagnostic(runtime, "terminal_pty_reattached", {
    pty_id: found.ptyId,
    pid: found.pid,
    replay_chars: found.replay.length,
  });
  wireInteractiveBindings(runtime);
  syncAttachedTerminalGeometry(runtime);
  scheduleRuntimeRefresh(runtime, () => {
    syncAttachedTerminalGeometry(runtime);
    runtime.xterm?.refresh(0, (runtime.xterm?.rows ?? 1) - 1);
  });
  return true;
}

function holdForMissingFolder(runtime: ManagedTerminalRuntime) {
  setStatus(runtime, "error");
  appendPreview(runtime, `\r\n\x1b[33m${getT().folder_missing_preview(runtime.meta.worktreePath)}\x1b[0m\r\n`);
  noteMissingFolder(runtime.meta.worktreePath, runtime.meta.terminal.id);
}

let renderRecoveryInstalled = false;

function installRenderRecoveryListeners() {
  if (
    renderRecoveryInstalled ||
    typeof document === "undefined" ||
    typeof document.addEventListener !== "function"
  ) {
    return;
  }
  renderRecoveryInstalled = true;

  const observer = getVisibilityObserver({
    subscribeLifecycleIPC: window.feynest?.lifecycle?.onVisible,
    recordDiagnostic: (event) => {
      recordRenderDiagnostic({ kind: event.kind, data: event.data });
    },
  });
  observer.install();
  observer.onHidden((reason) => {
    releaseAllWebGL(reason);
  });
  observer.onRecovery(({ reason, severity }) => {
    if (severity === "heavy") {
      // WebGL canvases lose their framebuffer when the page is genuinely
      // hidden (sleep/wake, minimize, OS Space switch), and on hide we release
      // every context so Chromium's GPU process reclaims VRAM. On return,
      // re-acquire WebGL strictly for currently visible/mounted terminals
      // (prioritizing the focused terminal) up to MAX_WEBGL_CONTEXTS.
      releaseAllWebGL(reason);
      const eligible: ManagedTerminalRuntime[] = [];
      let focusedRuntime: ManagedTerminalRuntime | null = null;
      for (const runtime of runtimeRegistry.values()) {
        if (runtime.rendererMode === "webgl" && isRuntimeWebGLEligible(runtime)) {
          if (runtime.meta.terminal.focused) {
            focusedRuntime = runtime;
          } else {
            eligible.push(runtime);
          }
        }
      }
      if (focusedRuntime) eligible.push(focusedRuntime);
      for (const runtime of eligible.slice(-MAX_WEBGL_CONTEXTS)) {
        if (!runtime.xterm) continue;
        acquireWebGL(runtime.meta.terminal.id, runtime.xterm, { visible: true });
        if (runtime.meta.terminal.focused) {
          touchWebGL(runtime.meta.terminal.id);
        }
      }
      // Refresh EVERY live terminal AFTER WebGL release & re-acquisition so
      // both re-acquired WebGL surfaces and 7th+ visible DOM-fallback surfaces
      // repaint cleanly without blank frames.
      refreshAllTerminalRenderers(reason);
      return;
    }
    refreshAllTerminalRenderers(reason);
  });
}

function startTerminalRuntime(runtime: ManagedTerminalRuntime) {
  installRenderDiagnosticsListeners();
  installRenderRecoveryListeners();

  if (runtime.started || runtime.disposed || !window.feynest) {
    return;
  }

  runtime.started = true;
  setupRuntimeSubscriptions(runtime);
  runtime.lastTelemetryPollAt = Date.now();
  refreshTelemetry(runtime);
  // Align all terminals onto one shared ticker so every due terminal refreshes
  // in the same tick and shares main's 1s `ps` snapshot instead of spawning N.
  ensureSharedTelemetryTicker();

  // Push-based telemetry: immediate updates from hook events
  if (window.feynest.telemetry?.onSnapshotChanged) {
    let prevTurnState: string | undefined;
    const removePush = window.feynest.telemetry.onSnapshotChanged(
      (payload) => {
        if (payload.terminalId !== runtime.meta.terminal.id) return;
        if (runtime.disposed) return;
        runtime.lastPushAt = Date.now();

        const snap = payload.snapshot as TerminalTelemetrySnapshot;

        if (
          snap.turn_state === "turn_complete" &&
          prevTurnState !== "turn_complete"
        ) {
          onTerminalTurnCompleted(runtime.meta.terminal.id);
        }
        prevTurnState = snap.turn_state;

        updateRuntimeSnapshot(runtime.meta.terminal.id, {
          telemetry: snap,
        });
      },
    );
    runtime.globalDisposers.push(removePush);
  }

  // Single centralized IPC listener dispatches by ptyId in O(1) instead of
  // registering N separate contextBridge listeners per terminal.
  ensureSharedOutputListener();
  runtime.outputUnsubscribe = () => {
    if (runtime.ptyId !== null && ptyOutputHandlers.get(runtime.ptyId) === runtime) {
      ptyOutputHandlers.delete(runtime.ptyId);
    }
    maybeReleaseSharedOutputListener();
  };

  // Sleep and wake happen in main (electron/pty-manager.ts); the tile follows.
  const sleepUnsubscribers = [
    window.feynest.terminal.onSlept?.((ptyId) => {
      if (ptyId !== runtime.ptyId) return;
      setAsleep(runtime, true);
      setStatus(runtime, "idle");
    }),
    window.feynest.terminal.onWoke?.((ptyId) => {
      if (ptyId !== runtime.ptyId) return;
      setAsleep(runtime, false);
      // It resumed its session: an early exit is a session that couldn't be.
      runtime.wasResumeAttempt = true;
      runtime.hasRespawned = false;
      setStatus(runtime, "running");
    }),
    window.feynest.terminal.onWakeFailed?.((ptyId, error) => {
      if (ptyId !== runtime.ptyId) return;
      const notice = `\r\n\x1b[31m[${getT().agent_wake_failed(error)}]\x1b[0m\r\n`;
      appendPreview(runtime, notice);
      writeToRuntimeXterm(runtime, notice);
    }),
  ];
  for (const unsubscribe of sleepUnsubscribers) if (unsubscribe) runtime.globalDisposers.push(unsubscribe);

  const exitUnsubscribe = window.feynest.terminal.onExit(
    (ptyId, exitCode) => {
      if (ptyId !== runtime.ptyId) {
        return;
      }

      if (runtime.waitingTimer) {
        clearTimeout(runtime.waitingTimer);
        runtime.waitingTimer = null;
      }

      if (exitCode !== 0 && runtime.wasResumeAttempt && !runtime.hasRespawned) {
        runtime.hasRespawned = true;
        clearWatchedSession(runtime);
        setSessionId(runtime, undefined);
        const expiredNotice =
          "\r\n\x1b[33m[Session expired, starting fresh...]\x1b[0m\r\n";
        appendPreview(runtime, expiredNotice);
        writeToRuntimeXterm(runtime, expiredNotice);
        void spawnPty(runtime);
        return;
      }

      // When a CLI tile's PTY exits (graceful or otherwise), keep the tile alive
      // by demoting it to a plain user shell in the same xterm. This fixes the
      // long-standing "restored CLI dies on Ctrl+C with no fallback shell" bug:
      // restored CLI tiles spawn the CLI as PID 1 (no parent shell), so killing
      // the CLI used to leave the tile dead. Now we transparently fall back.
      if (runtime.meta.terminal.type !== "shell") {
        const previousType = runtime.meta.terminal.type;
        clearWatchedSession(runtime);
        setSessionId(runtime, undefined);
        runtime.removeHookSessionStarted?.();
        runtime.removeHookSessionStarted = null;
        if (runtime.hookFallbackTimer) {
          clearTimeout(runtime.hookFallbackTimer);
          runtime.hookFallbackTimer = null;
        }
        runtime.sessionCancel?.();
        runtime.sessionCancel = null;
        runtime.onSubmitCaptureSession = null;
        runtime.wasResumeAttempt = false;
        runtime.hasRespawned = false;
        setTerminalType(runtime, "shell");
        // Note: we intentionally do not call telemetry.updateTerminal here.
        // `clearWatchedSession` already invoked `detachSession`, which flips
        // `session_attached` to false — that is the canonical signal that this
        // terminal no longer has a live CLI session. The cached `provider`
        // field is left untouched (telemetry-service.updateTerminal has no way
        // to clear it; passing `undefined` is a silent no-op).
        const fallbackNotice = `\r\n\x1b[2m[${previousType} exited with code ${exitCode}; dropped to shell]\x1b[0m\r\n`;
        appendPreview(runtime, fallbackNotice);
        writeToRuntimeXterm(runtime, fallbackNotice);
        void spawnPty(runtime);
        return;
      }

      const nextStatus = exitCode === 0 ? "success" : "error";
      setStatus(runtime, nextStatus);
      appendPreview(runtime, getT().process_exited(exitCode));
      notify(
        exitCode === 0 ? "info" : "warn",
        getT().terminal_exited(
          getTerminalDisplayTitle(runtime.meta.terminal),
          exitCode,
        ),
      );
    },
  );

  const handleTurnComplete = () => {
    const now = Date.now();
    if (now - runtime.lastTurnCompletedAt < TURN_COMPLETE_DEDUP_MS) return;
    if (
      runtime.currentStatus !== "active" &&
      runtime.currentStatus !== "waiting"
    )
      return;
    runtime.lastTurnCompletedAt = now;
    setStatus(runtime, "completed");
  };

  runtime.removeTurnComplete = window.feynest.session.onTurnComplete(
    (sessionId) => {
      const terminal = lookupCurrentTerminal(runtime);
      if (terminal?.sessionId === sessionId) {
        // Native Codex writes its effective mode in turn_context, after its
        // initial session discovery. Remember /permissions changes too.
        if (runtime.meta.terminal.type === "codex") void syncPermissionMode(runtime, sessionId);
        handleTurnComplete();
      }
    },
  );

  if (window.feynest?.hooks) {
    runtime.removeHookTurnComplete = window.feynest.hooks.onTurnComplete(
      (payload) => {
        if (payload.terminalId !== runtime.meta.terminal.id) return;
        // Reject events from a stale CLI session: after a fallback-shell
        // demotion the terminal id is reused, so a delayed hook event from
        // the dead claude/codex run could otherwise corrupt the new shell's
        // status. The terminal's current sessionId is the source of truth.
        if (
          payload.sessionId &&
          payload.sessionId !== runtime.meta.terminal.sessionId
        ) {
          return;
        }
        handleTurnComplete();
      },
    );

    runtime.removeHookStopFailure = window.feynest.hooks.onStopFailure(
      (payload) => {
        if (payload.terminalId !== runtime.meta.terminal.id) return;
        if (
          payload.sessionId &&
          payload.sessionId !== runtime.meta.terminal.sessionId
        ) {
          return;
        }
        if (payload.error) {
          setStatus(runtime, "error");
          appendPreview(
            runtime,
            `\r\n\x1b[31m[Hook error: ${payload.error}]\x1b[0m\r\n`,
          );
        }
      },
    );
  }

  runtime.globalDisposers.push(exitUnsubscribe);

  const doSpawn = (answered?: AgentApprovalChoice) => {
    if (runtime.disposed) return;
    // An agent asked to start without approvals waits until its project
    // allows it (T15.1); with "ask", it starts with approvals on.
    const project = useProjectStore.getState().projects.find((p) => p.id === runtime.meta.projectId);
    const projectPath = project?.path ?? runtime.meta.worktreePath;
    const prefs = usePreferencesStore.getState();
    const approval = launchApproval(
      !!runtime.meta.terminal.autoApprove,
      hasBypassArgs(runtime.meta.terminal.type),
      answered ?? prefs.agentApprovals[projectPath] ??
        (agentSupportsStickyFullAccess(runtime.meta.terminal.type) && resolveAgentFullAccess(prefs, runtime.meta.terminal.type) === true ? "bypass" : undefined),
    );
    if (approval === "needs-answer") {
      // Closed while it waits, it takes its question with it.
      const closed = new AbortController();
      runtime.globalDisposers.push(() => closed.abort());
      void requestAgentApproval(projectPath, project?.name ?? projectPath, closed.signal).then((choice) => doSpawn(choice));
      return;
    }
    if (approval === "ask" && runtime.meta.terminal.autoApprove) setAutoApprove(runtime, false);
    runtime.ptyPromise = spawnPty(
      runtime,
      runtime.meta.terminal.sessionId,
    ).finally(() => {
      runtime.ptyPromise = null;
    });
  };

  // For restored Claude/Codex sessions, read permission state from the
  // JSONL before spawning so the bypass flag is included in launch args.
  const needsPermissionSync =
    (runtime.meta.terminal.type === "claude" ||
      runtime.meta.terminal.type === "codex") &&
    !!runtime.meta.terminal.sessionId &&
    !runtime.meta.terminal.autoApprove;

  const scheduleSpawn = (spawn: () => void) => {
    const delay = runtime.meta.terminal.focused ? 0 : nextSpawnDelay();
    if (delay > 0) {
      if (runtime.spawnTimer) clearTimeout(runtime.spawnTimer);
      runtime.spawnTimer = setTimeout(() => {
        runtime.spawnTimer = null;
        if (runtime.disposed) return;
        spawn();
      }, delay);
    } else {
      spawn();
    }
  };

  const startProcess = () => {
    if (runtime.disposed) return;
    const forceAwake = skipNextSleepIds.delete(runtime.meta.terminal.id);
    // Restoring the workdesk: an agent with a session to resume waits asleep
    // until something is sent to it, rather than every agent starting at once.
    // An explicit switch back from Chat mode (`forceAwake`) starts awake right away.
    if (!forceAwake && startsAsleep(runtime)) {
      const startAsleep = () => {
        runtime.ptyPromise = spawnPty(runtime, runtime.meta.terminal.sessionId, { asleep: true }).finally(() => {
          runtime.ptyPromise = null;
        });
      };
      if (needsPermissionSync) void syncPermissionMode(runtime, runtime.meta.terminal.sessionId!).then(startAsleep);
      else startAsleep();
      return;
    }
    const launchNow = () => (forceAwake ? doSpawn() : scheduleSpawn(doSpawn));
    if (needsPermissionSync) {
      void syncPermissionMode(runtime, runtime.meta.terminal.sessionId!).then(launchNow);
    } else {
      launchNow();
    }
  };

  // A process still running for this tile is shown again, never started twice.
  const reattaching = reattachPty(runtime).then((attached) => {
    if (!attached) {
      startProcess();
      return;
    }
    if (needsPermissionSync && !runtime.disposed) {
      void syncPermissionMode(runtime, runtime.meta.terminal.sessionId!);
    }
  });
  runtime.ptyPromise = reattaching;
  void reattaching.finally(() => {
    if (runtime.ptyPromise === reattaching) runtime.ptyPromise = null;
  });
}

export function ensureTerminalRuntime(meta: TerminalRuntimeMeta) {
  // A manager running in the chat has no terminal process; one left over
  // from before the switch is stopped, so only one owns the session.
  if (meta.terminal.chatMode || meta.terminal.jobSource) {
    if (runtimeRegistry.has(meta.terminal.id)) {
      destroyTerminalRuntime(meta.terminal.id, { caller: "ensureTerminalRuntime", reason: "terminal_moved_to_chat" });
    }
    return null;
  }
  // Restored or already-linked Cloud terminals must never auto-relaunch a
  // second vendor create on app reload (main rejects duplicate creates).
  if (meta.terminal.execution?.location.kind === "vendor_cloud" && !runtimeRegistry.has(meta.terminal.id)) {
    const live = useCloudExecutionStore.getState().executions[meta.terminal.id];
    const loc = live?.location.kind === "vendor_cloud" ? live.location : null;
    const freshLaunch =
      Boolean(loc) &&
      !loc?.cloudSessionId &&
      live?.observation.attachment === "attached" &&
      live?.observation.reason !== "Cloud launch requested. Do not retry automatically.";
    if (!freshLaunch) return null;
  }
  const resolvedMeta = withResolvedRuntimeMeta(meta);
  const existing = runtimeRegistry.get(meta.terminal.id);
  const activeCanvasId = useCanvasRegistryStore.getState().activeCanvasId;
  const targetCanvasId = meta.canvasId ?? activeCanvasId;
  const onActiveCanvas = targetCanvasId === activeCanvasId;
  if (existing) {
    const wasMinimized = !!existing.meta.terminal.minimized;
    existing.meta = resolvedMeta;
    existing.canvasId = targetCanvasId;
    if (onActiveCanvas) {
      const warmIdx = warmParkedWorkdesks.indexOf(activeCanvasId);
      if (warmIdx >= 0) warmParkedWorkdesks.splice(warmIdx, 1);
    }
    existing.cliOverride =
      usePreferencesStore.getState().cliCommands[resolvedMeta.terminal.type] ??
      undefined;
    if (onActiveCanvas) {
      if (resolvedMeta.terminal.minimized && !existing.borrow) {
        releaseWebGL(existing.meta.terminal.id);
      } else if (wasMinimized && !resolvedMeta.terminal.minimized) {
        syncRuntimeRenderer(existing);
      }
      // Re-hydrate overlay state in case a workdesk switch reset it while warm-parked.
      const runtimeState = useTerminalRuntimeStateStore.getState();
      if (existing.ptyId !== null) runtimeState.setPtyId(meta.terminal.id, existing.ptyId);
      runtimeState.setStatus(meta.terminal.id, existing.currentStatus);
      if (resolvedMeta.terminal.sessionId) runtimeState.setSessionId(meta.terminal.id, resolvedMeta.terminal.sessionId);
      if (!readPreviewAnsi(existing) && resolvedMeta.terminal.scrollback) {
        pushPreview(existing, resolvedMeta.terminal.scrollback);
      }
      replayPreviewIntoRenderer(existing);
    }
    startTerminalRuntime(existing);
    return existing;
  }

  const runtime = buildTerminalRuntime(resolvedMeta);
  runtimeRegistry.set(meta.terminal.id, runtime);
  startTerminalRuntime(runtime);
  return runtime;
}

export function updateTerminalRuntime(meta: TerminalRuntimeMeta) {
  const resolvedMeta = withResolvedRuntimeMeta(meta);
  const previous = runtimeRegistry.get(resolvedMeta.terminal.id);
  const wasMinimized = !!previous?.meta.terminal.minimized;
  const runtime = ensureTerminalRuntime(resolvedMeta);
  if (!runtime) return;
  runtime.meta = resolvedMeta;
  runtime.cliOverride =
    usePreferencesStore.getState().cliCommands[resolvedMeta.terminal.type] ??
    undefined;

  if (resolvedMeta.terminal.minimized && !runtime.borrow) {
    releaseWebGL(runtime.meta.terminal.id);
  } else if (wasMinimized && !resolvedMeta.terminal.minimized) {
    syncRuntimeRenderer(runtime);
  }

  if (!readPreviewAnsi(runtime) && resolvedMeta.terminal.scrollback) {
    pushPreview(runtime, resolvedMeta.terminal.scrollback);
  }
  replayPreviewIntoRenderer(runtime);
}

/**
 * Updates whether a terminal's rendered container is currently visible inside
 * the viewport. Offscreen/hidden terminals release their WebGL context
 * immediately so Chromium's GPU process reclaims shader/texture RAM, and
 * visible terminals reacquire WebGL cleanly on return.
 */
export function setTerminalRuntimeVisibility(
  terminalId: string,
  visible: boolean,
): void {
  const runtime = runtimeRegistry.get(terminalId);
  if (!runtime || runtime.disposed) return;
  // Canvas tile offscreen notifications must not strip WebGL while the live
  // terminal view is actively borrowed in a Grid tab or Manager panel.
  if (!visible && runtime.borrow) return;
  const nextHidden = !visible;
  if (runtime.hidden === nextHidden) {
    if (!visible) releaseWebGL(terminalId);
    return;
  }
  runtime.hidden = nextHidden;
  recordRuntimeDiagnostic(runtime, "terminal_runtime_visibility_changed", {
    visible,
  });
  if (!visible) {
    releaseWebGL(terminalId);
    return;
  }
  if (runtime.rendererMode === "webgl" && isRuntimeWebGLEligible(runtime) && runtime.xterm) {
    acquireWebGL(terminalId, runtime.xterm, { visible: true });
  }
  if (runtime.xterm) {
    try {
      runtime.xterm.refresh(0, Math.max(0, runtime.xterm.rows - 1));
    } catch {
      // terminal may be mid-disposal
    }
  }
}

export function setTerminalRuntimeMode(
  terminalId: string,
  mode: TerminalMountMode,
  cause?: TerminalLifecycleCause,
) {
  const runtime = runtimeRegistry.get(terminalId);
  if (!runtime || runtime.mode === mode) {
    updateRuntimeSnapshot(terminalId, { mode });
    return;
  }

  const previousMode = runtime.mode;
  runtime.mode = mode;
  updateRuntimeSnapshot(terminalId, { mode });
  recordRuntimeDiagnostic(runtime, "terminal_runtime_mode_changed", {
    ...getLifecycleDiagnosticData(cause),
    next_mode: mode,
    previous_mode: previousMode,
  });

  if (mode === "live") {
    return;
  }

  // Live tiles skip per-chunk preview upkeep, so the stored text is stale by
  // the time the tile parks. Refresh it once on the way out.
  if (runtime.previewSnapshotTimer) {
    clearTimeout(runtime.previewSnapshotTimer);
    runtime.previewSnapshotTimer = null;
  }
  publishPreviewText(runtime);

  if (mode === "evicted") {
    runtime.xterm?.blur();
    detachTerminalRenderer(runtime, cause);
    return;
  }

  parkTerminalRenderer(runtime, cause);
}

export function attachTerminalContainer(
  terminalId: string,
  container: HTMLDivElement,
  options: AttachOptions = {},
) {
  const runtime = runtimeRegistry.get(terminalId);
  if (!runtime || runtime.disposed) {
    return;
  }

  // Borrowed: the tile that mounts meanwhile (a terminal added from the
  // workdesk view's tab gets its tile just after the tab) gets it back later,
  // instead of taking it from the tab and leaving that blank.
  if (runtime.borrow && runtime.borrow.container !== container) {
    runtime.borrow.home = container;
    runtime.borrow.homeOptions = options;
    recordRuntimeDiagnostic(runtime, "terminal_container_attach_while_borrowed");
    return;
  }

  runtime.attachOptions = options;
  if (runtime.mode !== "live") {
    runtime.mode = "live";
    updateRuntimeSnapshot(terminalId, { mode: "live" });
  }
  runtime.hidden = false;
  recordRuntimeDiagnostic(runtime, "terminal_container_attach", {
    has_existing_xterm: !!runtime.xterm,
  });
  if (runtime.usesAgentRenderer) {
    return;
  }

  if (!runtime.xterm) {
    createTerminalRenderer(runtime, container);
    return;
  }

  const host = attachTerminalHost(runtime, container);
  if (!host) {
    return;
  }

  syncRuntimeRenderer(runtime);
  wireRendererBindings(runtime, host);
  scheduleRuntimeRefresh(runtime, () => {
    syncAttachedTerminalGeometry(runtime);
    runtime.xterm?.refresh(0, (runtime.xterm?.rows ?? 1) - 1);
  });
}

export function detachTerminalContainer(
  terminalId: string,
  cause?: TerminalLifecycleCause,
) {
  const runtime = runtimeRegistry.get(terminalId);
  if (!runtime) {
    return;
  }

  recordRuntimeDiagnostic(runtime, "terminal_container_detach", {
    ...getLifecycleDiagnosticData(cause),
    borrowed: !!runtime.borrow,
  });
  // The tile let go while the tab has the view: nothing to go back to.
  if (runtime.borrow) {
    runtime.borrow.home = null;
    return;
  }
  parkTerminalRenderer(runtime, cause);
}

/**
 * Shows a terminal's live view somewhere else for a while (the workdesk
 * view's tab), then hands it back: the returned function puts it back in
 * its tile's container, and fits it there. Until then the view stays here,
 * even when the tile attaches after this (it becomes where the view goes
 * back to). Null for a terminal with no runtime, or one drawn by the agent
 * renderer, which has no xterm to move.
 */
export type TerminalViewHolder = "tab" | "panel";

const viewHolderListeners = new Set<() => void>();
function viewHolderChanged(): void {
  for (const listener of viewHolderListeners) listener();
}

/** Where a terminal's live view is shown away from its tile, or null when it's in its tile. */
export function terminalViewHolder(terminalId: string): TerminalViewHolder | null {
  return runtimeRegistry.get(terminalId)?.borrow?.holder ?? null;
}

/** The same, kept current: each place showing a terminal says so where it isn't drawn. */
export function useTerminalViewHolder(terminalId: string | null): TerminalViewHolder | null {
  return useSyncExternalStore(
    (listener) => {
      viewHolderListeners.add(listener);
      return () => viewHolderListeners.delete(listener);
    },
    () => (terminalId ? terminalViewHolder(terminalId) : null),
    () => null,
  );
}

/** Brings a terminal's view back to its tile from wherever it's borrowed ("Show here" on the tile). */
export function reclaimTerminalView(terminalId: string): void {
  const runtime = runtimeRegistry.get(terminalId);
  if (!runtime || runtime.disposed || !runtime.borrow) return;
  const { home, homeOptions } = runtime.borrow;
  runtime.borrow = null;
  setViewFontSize(runtime, null);
  if (home?.isConnected) {
    attachTerminalContainer(terminalId, home, homeOptions);
    fitTerminalRuntime(terminalId);
  } else {
    detachTerminalContainer(terminalId, { caller: "reclaimTerminalView", reason: "borrowed_view_returned" });
  }
  viewHolderChanged();
}

export function borrowTerminalView(
  terminalId: string,
  container: HTMLDivElement,
  fontSize?: number,
  holder: TerminalViewHolder = "tab",
): (() => void) | null {
  const runtime = runtimeRegistry.get(terminalId);
  if (!runtime || runtime.disposed || runtime.usesAgentRenderer) {
    return null;
  }
  const home = runtime.borrow ? runtime.borrow.home : runtime.attachedContainer;
  const homeOptions = runtime.borrow ? runtime.borrow.homeOptions : (runtime.attachOptions ?? {});
  // On the canvas the zoom shrinks the text; here it's at full scale, so it
  // takes its own size, and the preference comes back with the tile.
  setViewFontSize(runtime, fontSize ?? null);
  runtime.borrow = null;
  attachTerminalContainer(terminalId, container, homeOptions);
  const borrow: TerminalViewBorrow = { container, holder, home, homeOptions };
  runtime.borrow = borrow;
  fitTerminalRuntime(terminalId);
  viewHolderChanged();
  return () => {
    // Rebuilt, or borrowed by another view meanwhile: theirs now.
    if (runtimeRegistry.get(terminalId) !== runtime || runtime.disposed || runtime.borrow !== borrow) {
      return;
    }
    runtime.borrow = null;
    setViewFontSize(runtime, null);
    viewHolderChanged();
    if (borrow.home?.isConnected) {
      attachTerminalContainer(terminalId, borrow.home, borrow.homeOptions);
      fitTerminalRuntime(terminalId);
      return;
    }
    detachTerminalContainer(terminalId, { caller: "borrowTerminalView", reason: "borrowed_view_returned" });
  };
}

function setViewFontSize(runtime: ManagedTerminalRuntime, fontSize: number | null): void {
  runtime.viewFontSize = fontSize;
  const size = fontSize ?? usePreferencesStore.getState().terminalFontSize;
  if (runtime.xterm && runtime.xterm.options.fontSize !== size) runtime.xterm.options.fontSize = size;
}

export function fitTerminalRuntime(terminalId: string) {
  const runtime = runtimeRegistry.get(terminalId);
  if (!runtime?.xterm || !runtime.fitAddon) {
    return;
  }

  fitXtermIfMeasurable(runtime.fitAddon);
  if (runtime.ptyId !== null) {
    requestPtyResize(runtime, runtime.xterm.cols, runtime.xterm.rows);
  }
  recordRuntimeDiagnostic(runtime, "terminal_runtime_fit_manual");
}

export function focusTerminalRuntime(terminalId: string): boolean {
  const runtime = runtimeRegistry.get(terminalId);
  if (!runtime?.xterm) {
    return false;
  }

  recordRuntimeDiagnostic(runtime, "terminal_runtime_focus");
  runtime.xterm.focus();
  return true;
}

export function blurTerminalRuntime(terminalId: string): boolean {
  const runtime = runtimeRegistry.get(terminalId);
  if (!runtime?.xterm) {
    return false;
  }

  runtime.xterm.blur();
  return true;
}

export function selectAllTerminalRuntime(terminalId: string): boolean {
  const runtime = runtimeRegistry.get(terminalId);
  if (!runtime?.xterm) {
    return false;
  }

  runtime.xterm.selectAll();
  return true;
}

/** Starts a sleeping agent now (its tile was focused or its chip clicked). */
export function wakeTerminalRuntime(terminalId: string) {
  const runtime = runtimeRegistry.get(terminalId);
  if (!runtime || !runtime.asleep || runtime.ptyId === null) return;
  void window.feynest.terminal.wake?.(runtime.ptyId);
}

export function touchTerminalRuntime(terminalId: string) {
  const runtime = runtimeRegistry.get(terminalId);
  if (runtime?.xterm) {
    recordRuntimeDiagnostic(runtime, "terminal_runtime_touch");
    if (runtime.rendererMode === "webgl" && isRuntimeWebGLEligible(runtime)) {
      acquireWebGL(terminalId, runtime.xterm, { visible: true });
    }
    touchWebGL(terminalId);
  }
}

export function getTerminalRuntimePreviewAnsi(
  terminalId: string,
): string | null {
  const runtime = runtimeRegistry.get(terminalId);
  return runtime ? readPreviewAnsi(runtime) : null;
}

export function serializeAllTerminalRuntimeBuffers(options?: {
  /**
   * Skip synchronous xterm serialization for terminals whose PTY is live in
   * main (used on workdesk switch: main's PtyReplay is authoritative and
   * reattachPty replaces xterm content on return anyway).
   */
  skipLive?: boolean;
  /** Restrict serialization to terminals belonging to this workdesk canvas id. */
  canvasId?: string;
}): Record<string, string> {
  const serialized: Record<string, string> = {};

  for (const [terminalId, runtime] of runtimeRegistry) {
    if (options?.canvasId && runtime.canvasId && runtime.canvasId !== options.canvasId) {
      continue;
    }
    if (options?.skipLive && runtime.ptyId !== null && !runtime.asleep) {
      serialized[terminalId] = readPreviewAnsi(runtime);
      continue;
    }
    // Same hazard captureRuntimePreview guards against, on the save path:
    // an autosave landing while a restore replay is still draining would
    // serialize an empty buffer and persist that over the real scrollback.
    // An empty serialize is never worth saving either — `??` alone lets ""
    // through, so test the content, not just null.
    const liveSerialized = runtime.previewReplayInFlight
      ? null
      : serializeTerminal(terminalId);
    serialized[terminalId] = liveSerialized
      ? clampPreviewAnsi(liveSerialized)
      : readPreviewAnsi(runtime);
  }

  return serialized;
}

function teardownTerminalRuntime(
  terminalId: string,
  runtime: ManagedTerminalRuntime,
  cause: TerminalLifecycleCause | undefined,
  destroyPty: boolean,
) {
  if (useTerminalFindStore.getState().openTerminalId === terminalId) {
    useTerminalFindStore.getState().close();
  }
  if (!destroyPty) runtime.detached = true;
  runtime.disposed = true;
  clearRuntimeTimers(runtime);
  runtime.sessionCancel?.();
  runtime.sessionCancel = null;
  runtime.onSubmitCaptureSession = null;
  runtime.xterm?.blur();
  // On workdesk-switch detach (`destroyPty === false`), the PTY stays live in
  // main with its own PtyReplay buffer; skip synchronous xterm serialization
  // so switching away from a busy workdesk doesn't serialize buffers twice.
  detachTerminalRenderer(runtime, cause, {
    skipSerialize: !destroyPty && runtime.ptyId !== null && !runtime.asleep,
  });
  if (destroyPty) {
    clearWatchedSession(runtime);
  } else {
    // Keep main's telemetry session watch attached while the PTY runs in the
    // background (T-116), so background turn_state and idle sleep keep working.
    runtime.watchedSessionId = null;
  }

  runtime.outputUnsubscribe?.();
  runtime.outputUnsubscribe = null;
  runtime.removeTurnComplete?.();
  runtime.removeTurnComplete = null;
  if (runtime.hookFallbackTimer) {
    clearTimeout(runtime.hookFallbackTimer);
    runtime.hookFallbackTimer = null;
  }
  runtime.removeHookSessionStarted?.();
  runtime.removeHookSessionStarted = null;
  runtime.removeHookTurnComplete?.();
  runtime.removeHookTurnComplete = null;
  runtime.removeHookStopFailure?.();
  runtime.removeHookStopFailure = null;

  for (const dispose of runtime.globalDisposers) {
    dispose();
  }
  runtime.globalDisposers = [];

  if (runtime.borrow) {
    runtime.borrow = null;
    viewHolderChanged();
  }
  runtime.ptyResizer?.dispose();
  runtime.ptyResizer = null;

  if (runtime.ptyId !== null) {
    const ptyId = runtime.ptyId;
    setPtyId(runtime, null);
    if (destroyPty) {
      const destroyPromise = window.feynest.terminal
        .destroy(ptyId)
        .catch((error) => {
          console.error(`[terminalRuntime] failed to destroy PTY ${ptyId}:`, error);
        })
        .finally(() => {
          if (pendingPtyDestroys.get(terminalId) === destroyPromise) {
            pendingPtyDestroys.delete(terminalId);
          }
        });
      pendingPtyDestroys.set(terminalId, destroyPromise);
    }
  }

  runtimeRegistry.delete(terminalId);
  if (runtime.canvasId) {
    const warmIdx = warmParkedWorkdesks.indexOf(runtime.canvasId);
    if (warmIdx >= 0) {
      let hasRemainingForCanvas = false;
      for (const other of runtimeRegistry.values()) {
        if (other.canvasId === runtime.canvasId) {
          hasRemainingForCanvas = true;
          break;
        }
      }
      if (!hasRemainingForCanvas) {
        warmParkedWorkdesks.splice(warmIdx, 1);
      }
    }
  }
  maybeReleaseSharedOutputListener();
  maybeReleaseSharedTelemetryTicker();
  removeRuntimeSnapshot(terminalId);
  clearTerminalActivity(terminalId);
}

export function destroyTerminalRuntime(
  terminalId: string,
  cause?: TerminalLifecycleCause,
) {
  const runtime = runtimeRegistry.get(terminalId);
  if (!runtime) {
    recordRenderDiagnostic({
      kind: "terminal_runtime_destroy_skipped",
      terminalId,
      data: {
        ...getLifecycleDiagnosticData(cause),
        runtime_present: false,
      },
    });
    removeRuntimeSnapshot(terminalId);
    clearTerminalActivity(terminalId);
    return;
  }

  recordRuntimeDiagnostic(runtime, "terminal_runtime_destroy_requested", {
    ...getLifecycleDiagnosticData(cause),
    pty_present: runtime.ptyId !== null,
  });
  teardownTerminalRuntime(terminalId, runtime, cause, true);
}

/**
 * Detaches the renderer xterm/listeners for a terminal while keeping its
 * underlying main-process PTY alive (T-116). Switching back to its workdesk
 * reattaches cleanly via `reattachPty()` without interrupting workers or
 * starting duplicate processes.
 */
export function detachTerminalRuntime(
  terminalId: string,
  cause?: TerminalLifecycleCause,
) {
  const runtime = runtimeRegistry.get(terminalId);
  if (!runtime) {
    removeRuntimeSnapshot(terminalId);
    clearTerminalActivity(terminalId);
    return;
  }
  recordRuntimeDiagnostic(runtime, "terminal_runtime_detach_requested", {
    ...getLifecycleDiagnosticData(cause),
    pty_present: runtime.ptyId !== null,
  });
  teardownTerminalRuntime(terminalId, runtime, cause, false);
}

/**
 * Tears down a terminal runtime and waits for its PTY process to exit before
 * returning (bounded by `timeoutMs`). Used when switching Terminal → Chat so
 * the outgoing CLI releases session files / SQLite locks before the chat driver
 * resumes the same session.
 */
export async function destroyTerminalRuntimeAndWait(
  terminalId: string,
  cause?: TerminalLifecycleCause,
  timeoutMs = 5000,
): Promise<void> {
  const runtime = runtimeRegistry.get(terminalId);
  const inFlightSpawn = runtime?.ptyPromise ?? null;
  if (runtime) {
    destroyTerminalRuntime(terminalId, cause);
  }
  const waiters: Promise<unknown>[] = [];
  if (inFlightSpawn) waiters.push(inFlightSpawn.catch(() => {}));
  const pendingDestroy = pendingPtyDestroys.get(terminalId);
  if (pendingDestroy) waiters.push(pendingDestroy);
  if (waiters.length === 0) return;

  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      Promise.all(waiters),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function destroyAllTerminalRuntimes() {
  warmParkedWorkdesks.length = 0;
  if (spawnStaggerResetTimer) {
    clearTimeout(spawnStaggerResetTimer);
    spawnStaggerResetTimer = null;
  }
  spawnStaggerCount = 0;
  for (const terminalId of [...runtimeRegistry.keys()]) {
    destroyTerminalRuntime(terminalId, {
      caller: "destroyAllTerminalRuntimes",
      reason: "destroy_all_terminal_runtimes",
    });
  }
}

/** Destroys only the specified terminal runtimes (e.g. a deleted workdesk) without disturbing other warm-parked workdesks. */
export function destroyTerminalRuntimesById(
  terminalIds: Iterable<string>,
  canvasId?: string,
) {
  if (canvasId) {
    const idx = warmParkedWorkdesks.indexOf(canvasId);
    if (idx >= 0) warmParkedWorkdesks.splice(idx, 1);
  }
  for (const terminalId of terminalIds) {
    if (runtimeRegistry.has(terminalId)) {
      destroyTerminalRuntime(terminalId, {
        caller: "destroyTerminalRuntimesById",
        reason: "workdesk_deleted",
      });
    }
  }
}

export function detachAllTerminalRuntimes() {
  warmParkedWorkdesks.length = 0;
  for (const terminalId of [...runtimeRegistry.keys()]) {
    detachTerminalRuntime(terminalId, {
      caller: "detachAllTerminalRuntimes",
      reason: "workdesk_switch_detach",
    });
  }
}

/**
 * Parks the outgoing workdesk's terminal renderers off-DOM (releasing WebGL
 * contexts immediately while keeping xterm buffers warm for instant return).
 * Enforces an LRU cap of `maxWarmWorkdesks` recent background workdesks;
 * older workdesks are detached (freeing xterm heap while still keeping main
 * PTYs alive via T-116).
 */
export function parkWorkdeskTerminalRuntimes(
  fromCanvasId: string,
  maxWarmWorkdesks = MAX_WARM_PARKED_WORKDESKS,
) {
  // If we are switching back to a previously warm-parked workdesk, remove it
  // from the parked LRU first so enforcing `maxWarmWorkdesks = 1` does not
  // evict the incoming workdesk right before its tiles mount.
  const incomingCanvasId = useCanvasRegistryStore.getState().activeCanvasId;
  if (incomingCanvasId && incomingCanvasId !== fromCanvasId) {
    const incomingIdx = warmParkedWorkdesks.indexOf(incomingCanvasId);
    if (incomingIdx >= 0) warmParkedWorkdesks.splice(incomingIdx, 1);
  }

  let parkedCount = 0;
  let borrowCleared = false;
  for (const [terminalId, runtime] of runtimeRegistry) {
    if (runtime.canvasId !== fromCanvasId) continue;
    parkedCount += 1;
    if (runtime.borrow) {
      runtime.borrow = null;
      setViewFontSize(runtime, null);
      borrowCleared = true;
    }
    runtime.mode = "parked";
    updateRuntimeSnapshot(terminalId, { mode: "parked" });
    parkTerminalRenderer(
      runtime,
      { caller: "parkWorkdeskTerminalRuntimes", reason: "workdesk_switch_warm_park" },
      { skipSerialize: runtime.ptyId !== null && !runtime.asleep },
    );
  }
  if (borrowCleared) {
    viewHolderChanged();
  }

  const existingIdx = warmParkedWorkdesks.indexOf(fromCanvasId);
  if (existingIdx >= 0) warmParkedWorkdesks.splice(existingIdx, 1);
  if (parkedCount > 0) {
    warmParkedWorkdesks.push(fromCanvasId);
  }

  const cap = Math.max(0, Math.floor(maxWarmWorkdesks));
  while (warmParkedWorkdesks.length > cap) {
    const evictedCanvasId = warmParkedWorkdesks.shift()!;
    for (const [terminalId, runtime] of [...runtimeRegistry.entries()]) {
      if (runtime.canvasId === evictedCanvasId) {
        detachTerminalRuntime(terminalId, {
          caller: "parkWorkdeskTerminalRuntimes",
          reason: "warm_park_lru_evicted",
        });
      }
    }
  }
}

/** Read-only view of warm-parked workdesk canvas ids (oldest to newest), for diagnostics & tests. */
export function getWarmParkedWorkdeskIds(): readonly string[] {
  return [...warmParkedWorkdesks];
}

/**
 * Force every live terminal to repaint its full visible buffer.
 *
 * WebGL canvases lose their framebuffer content after the window is hidden
 * (sleep/wake, minimize, GPU process restart) because `preserveDrawingBuffer`
 * is not set. xterm's internal IntersectionObserver only triggers a catch-up
 * repaint when `_needsFullRefresh` was set during the pause—which requires
 * at least one `refreshRows` call while paused. If the terminal was idle
 * the entire time, no repaint is queued and the canvas stays blank.
 *
 * Call this on `document.visibilitychange → "visible"` and after window
 * restore/focus to guarantee every terminal repaints.
 */
export function refreshAllTerminalRenderers(reason = "unspecified") {
  recordRenderDiagnostic({
    kind: "terminal_refresh_all_renderers",
    data: { reason, runtime_count: runtimeRegistry.size },
  });
  for (const runtime of runtimeRegistry.values()) {
    if (!runtime.xterm || runtime.disposed) continue;
    try {
      runtime.xterm.refresh(0, runtime.xterm.rows - 1);
    } catch { /* terminal may be mid-disposal */ }
  }
}

export function getTerminalPtyId(terminalId: string): number | null {
  const runtime = runtimeRegistry.get(terminalId);
  return runtime?.ptyId ?? null;
}

export type { ManagedTerminalRuntime };

export function getTerminalRuntime(
  terminalId: string,
): ManagedTerminalRuntime | null {
  return runtimeRegistry.get(terminalId) ?? null;
}

/**
 * Re-read sessionId (from sidecar) and permissionMode (from JSONL) for
 * every live Claude terminal.  Call this before building a save snapshot
 * so that /resume switches and Shift+T toggles are captured.
 */
export async function refreshClaudeSessionStates(): Promise<void> {
  const tasks: Promise<void>[] = [];

  for (const runtime of runtimeRegistry.values()) {
    if (
      runtime.disposed ||
      runtime.meta.terminal.type !== "claude" ||
      runtime.ptyId === null
    ) {
      continue;
    }

    tasks.push(
      (async () => {
        const pid = await window.feynest.terminal.getPid(runtime.ptyId!);
        if (!pid || runtime.disposed) return;

        const latestSessionId =
          await window.feynest.session.getClaudeByPid(pid);
        if (runtime.disposed) return;

        if (
          latestSessionId &&
          latestSessionId !== runtime.meta.terminal.sessionId
        ) {
          setSessionId(runtime, latestSessionId);
        }

        // Re-read permissionMode from JSONL
        const sessionId = runtime.meta.terminal.sessionId;
        if (sessionId) {
          await syncPermissionMode(runtime, sessionId);
        }
      })(),
    );
  }

  await Promise.all(tasks);
}
