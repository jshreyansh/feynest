import type { Terminal } from "@xterm/xterm";
import { WebglAddon } from "@xterm/addon-webgl";
import { useNotificationStore } from "../stores/notificationStore";
import { getTranslations } from "../i18n/useT";
import { recordRenderDiagnostic } from "./renderDiagnostics";

interface PoolEntry {
  terminalId: string;
  addon: WebglAddonLike;
  xterm: Terminal;
  lastUsed: number;
  intentionallyDisposed: boolean;
  contextLossDisposable: { dispose(): void } | null;
}

export interface WebglAddonLike {
  onContextLoss(listener: () => void): { dispose(): void };
  clearTextureAtlas(): void;
  dispose(): void;
}

export interface AcquireWebGLOptions {
  /**
   * Explicitly gates allocation on terminal visibility. When `false`, any
   * existing WebGL context for `terminalId` is released immediately and no new
   * context is allocated.
   */
  visible?: boolean;
}

export const MAX_WEBGL_CONTEXTS = 6;
const MAX_CONTEXTS = MAX_WEBGL_CONTEXTS;
const WEBGL_NOTIFICATION_THROTTLE_MS = 60_000;
const WEBGL_UNAVAILABLE_NOTICE_KEY = "tc:webgl-unavailable-notice-at";
const WEBGL_CONTEXT_LOST_NOTICE_KEY = "tc:webgl-context-lost-notice-at";
const entries = new Map<string, PoolEntry>();
let focusedId: string | null = null;
/** Strictly monotonic counter for exact LRU ordering even within the same millisecond. */
let useSeq = 0;

let webglAddonFactory: () => WebglAddonLike = () => new WebglAddon();

/** Test hook: overrides `WebglAddon` construction for deterministic context-loss tests. */
export function setWebglAddonFactoryForTesting(
  factory: (() => WebglAddonLike) | null,
): void {
  webglAddonFactory = factory ?? (() => new WebglAddon());
}

function isDocumentHidden(): boolean {
  return (
    typeof document !== "undefined" &&
    document.visibilityState === "hidden"
  );
}

function disposeEntry(entry: PoolEntry, refreshXterm = false): void {
  entry.intentionallyDisposed = true;
  try {
    entry.contextLossDisposable?.dispose();
  } catch {
    // best-effort cleanup
  }
  entry.contextLossDisposable = null;
  try {
    entry.addon.dispose();
  } catch {
    // addon may already be disposed
  }
  if (entries.get(entry.terminalId) === entry) {
    entries.delete(entry.terminalId);
  }
  if (refreshXterm) {
    // After disposing WebglAddon, xterm restores its DOM renderer; force a
    // repaint so the terminal remains readable with zero blank frames.
    try {
      entry.xterm.refresh(0, Math.max(0, entry.xterm.rows - 1));
    } catch {
      // terminal may already be disposed
    }
  }
}

function getPoolDiagnosticData(): Record<string, unknown> {
  return {
    focused_terminal_id: focusedId,
    max_contexts: MAX_CONTEXTS,
    pool_size: entries.size,
    tracked_terminal_ids: [...entries.keys()],
  };
}

function recordWebGLDiagnostic(
  kind: string,
  terminalId?: string,
  data: Record<string, unknown> = {},
): void {
  recordRenderDiagnostic({
    kind,
    terminalId,
    data: {
      ...getPoolDiagnosticData(),
      ...data,
    },
  });
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function getT() {
  return getTranslations();
}

function shouldNotifyWebGLIssue(storageKey: string): boolean {
  try {
    const raw = localStorage.getItem(storageKey);
    const lastNotifiedAt = raw ? Number.parseInt(raw, 10) : 0;
    if (
      Number.isFinite(lastNotifiedAt) &&
      lastNotifiedAt > 0 &&
      Date.now() - lastNotifiedAt < WEBGL_NOTIFICATION_THROTTLE_MS
    ) {
      return false;
    }
    localStorage.setItem(storageKey, String(Date.now()));
  } catch {
    // Ignore storage failures and still show the notice once.
  }

  return true;
}

function notifyWebGLFallbackHint(
  kind: "context_lost" | "unavailable",
): void {
  const storageKey =
    kind === "context_lost"
      ? WEBGL_CONTEXT_LOST_NOTICE_KEY
      : WEBGL_UNAVAILABLE_NOTICE_KEY;
  if (!shouldNotifyWebGLIssue(storageKey)) {
    return;
  }

  const t = getT();
  useNotificationStore.getState().notify(
    "warn",
    kind === "context_lost"
      ? t.terminal_renderer_webgl_context_lost
      : t.terminal_renderer_webgl_failed,
  );
}

export function rebuildTerminalAtlas(
  terminalId?: string,
  reason = "unspecified",
): void {
  if (!terminalId) {
    recordWebGLDiagnostic("render_atlas_rebuild_all", undefined, {
      reason,
    });
    for (const entry of entries.values()) {
      try {
        entry.addon.clearTextureAtlas();
      } catch (error) {
        recordWebGLDiagnostic("render_atlas_rebuild_failed", entry.terminalId, {
          error: formatError(error),
          reason,
        });
      }
    }
    return;
  }
  const entry = entries.get(terminalId);
  if (!entry) {
    recordWebGLDiagnostic("render_atlas_rebuild_skipped", terminalId, {
      reason,
    });
    return;
  }
  recordWebGLDiagnostic("render_atlas_rebuild", terminalId, {
    reason,
  });
  try {
    entry.addon.clearTextureAtlas();
  } catch (error) {
    recordWebGLDiagnostic("render_atlas_rebuild_failed", terminalId, {
      error: formatError(error),
      reason,
    });
  }
}

function resetEntryWebGL(entry: PoolEntry, reason: string): boolean {
  recordWebGLDiagnostic("webgl_reset", entry.terminalId, { reason });
  const wasFocused = focusedId === entry.terminalId;
  releaseWebGL(entry.terminalId);
  if (isDocumentHidden()) {
    return false;
  }
  const reacquired = acquireWebGL(entry.terminalId, entry.xterm);
  if (reacquired && wasFocused) {
    touch(entry.terminalId);
  }
  try {
    entry.xterm.refresh(0, Math.max(0, entry.xterm.rows - 1));
  } catch {
    // Terminal may be mid-disposal; reset is best-effort recovery.
  }
  return reacquired;
}

export function resetWebGL(terminalId?: string, reason = "unspecified"): void {
  if (!terminalId) {
    const currentEntries = [...entries.values()];
    recordWebGLDiagnostic("webgl_reset_all", undefined, {
      reason,
      reset_count: currentEntries.length,
    });
    for (const entry of currentEntries) {
      resetEntryWebGL(entry, reason);
    }
    return;
  }

  const entry = entries.get(terminalId);
  if (!entry) {
    recordWebGLDiagnostic("webgl_reset_skipped", terminalId, { reason });
    return;
  }

  resetEntryWebGL(entry, reason);
}

export function acquireWebGL(
  terminalId: string,
  xterm: Terminal,
  options?: AcquireWebGLOptions,
): boolean {
  if (options?.visible === false || isDocumentHidden()) {
    if (entries.has(terminalId)) {
      releaseWebGL(terminalId);
    }
    recordWebGLDiagnostic("webgl_acquire_deferred_hidden", terminalId, {
      document_hidden: isDocumentHidden(),
      explicit_hidden: options?.visible === false,
    });
    return false;
  }

  const existing = entries.get(terminalId);
  if (existing) {
    if (existing.xterm === xterm) {
      existing.lastUsed = ++useSeq;
      recordWebGLDiagnostic("webgl_acquire_reused", terminalId, {
        cols: xterm.cols,
        rows: xterm.rows,
      });
      return true;
    }
    disposeEntry(existing);
  }

  if (entries.size >= MAX_CONTEXTS) {
    evictLRU();
  }

  recordWebGLDiagnostic("webgl_acquire_attempt", terminalId, {
    cols: xterm.cols,
    rows: xterm.rows,
  });

  try {
    const addon = webglAddonFactory();
    const entry: PoolEntry = {
      terminalId,
      addon,
      xterm,
      lastUsed: ++useSeq,
      intentionallyDisposed: false,
      contextLossDisposable: null,
    };
    entry.contextLossDisposable = addon.onContextLoss(() => {
      // Ignore asynchronous context-loss events fired after an intentional
      // release, LRU eviction, or replacement so we never spam warnings or
      // evict a newer WebGL context for the same terminal.
      if (entry.intentionallyDisposed || entries.get(terminalId) !== entry) {
        return;
      }
      const count = (parseInt(localStorage.getItem("tc:webgl-loss-count") ?? "0", 10) || 0) + 1;
      localStorage.setItem("tc:webgl-loss-count", String(count));
      localStorage.setItem("tc:webgl-loss-last", new Date().toISOString());
      recordWebGLDiagnostic("webgl_context_lost", terminalId, {
        context_loss_count: count,
      });
      notifyWebGLFallbackHint("context_lost");
      disposeEntry(entry, true);
    });
    xterm.loadAddon(addon as unknown as WebglAddon);
    entries.set(terminalId, entry);
    recordWebGLDiagnostic("webgl_acquire_success", terminalId, {
      cols: xterm.cols,
      rows: xterm.rows,
    });
    return true;
  } catch (error) {
    recordWebGLDiagnostic("webgl_acquire_failed", terminalId, {
      error: formatError(error),
    });
    notifyWebGLFallbackHint("unavailable");
    return false;
  }
}

export function getWebGLPoolSize(): number {
  return entries.size;
}

export function hasWebGL(terminalId: string): boolean {
  return entries.has(terminalId);
}

export function releaseWebGL(terminalId: string): void {
  const entry = entries.get(terminalId);
  if (entry) {
    disposeEntry(entry);
    recordWebGLDiagnostic("webgl_release", terminalId);
  }
  if (focusedId === terminalId) {
    focusedId = null;
  }
}

/**
 * Releases every active WebGL context cleanly (with zero context-loss spam) so
 * Chromium's GPU process reclaims shader/texture VRAM while hidden or idle.
 */
export function releaseAllWebGL(reason = "unspecified"): number {
  const current = [...entries.values()];
  for (const entry of current) {
    disposeEntry(entry);
  }
  focusedId = null;
  if (current.length > 0) {
    recordWebGLDiagnostic("webgl_release_all", undefined, {
      reason,
      released_count: current.length,
    });
  }
  return current.length;
}

export function touch(terminalId: string): void {
  const entry = entries.get(terminalId);
  if (entry) {
    entry.lastUsed = ++useSeq;
  }
  focusedId = terminalId;
  recordWebGLDiagnostic("webgl_touch", terminalId);
}

function evictLRU(): void {
  let oldest: PoolEntry | null = null;
  for (const entry of entries.values()) {
    if (entry.terminalId === focusedId) continue;
    if (!oldest || entry.lastUsed < oldest.lastUsed) {
      oldest = entry;
    }
  }
  if (!oldest) {
    for (const entry of entries.values()) {
      if (!oldest || entry.lastUsed < oldest.lastUsed) {
        oldest = entry;
      }
    }
  }
  if (oldest) {
    recordWebGLDiagnostic("webgl_evict_lru", oldest.terminalId, {
      last_used: oldest.lastUsed,
    });
    disposeEntry(oldest, true);
  }
}
