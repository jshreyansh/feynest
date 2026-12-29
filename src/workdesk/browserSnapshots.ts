import { useEffect, useState } from "react";
import { getBrowserWebview } from "../canvas/browserWebviewRegistry";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import {
  browserSurfaceId,
  isLivingPaperEnabled,
  useSurfaceLeaseStore,
} from "../surfaces/surfaceLeaseStore";
import { getSurfacePaperBridge, isProtocolPaperUrl } from "../surfaces/paperBridge";

/** Max width for overview preview thumbnails (px). */
export const BROWSER_THUMBNAIL_MAX_WIDTH = 640;
/** Max concurrent `capturePage()` calls per round so overview doesn't spike GPU/IPC. */
export const BROWSER_CAPTURE_CONCURRENCY = 2;

export interface CapturableImage {
  isEmpty(): boolean;
  getSize?(): { width: number; height: number };
  resize?(options: { width?: number; height?: number; quality?: "good" | "better" | "best" }): CapturableImage;
  toDataURL(): string;
}

/**
 * Downscales a captured page image and encodes it as a data URL for legacy
 * (pre-Living Paper) callers.
 *
 * IMPORTANT: Never call NativeImage binary buffer encoders (`toJPEG`, `toPNG`,
 * `toBitmap`) inside Electron's sandboxed renderer (`contextIsolation: true,
 * nodeIntegration: false`) because they allocate a Node Buffer without a Node
 * environment and fatally crash the renderer (`SIGTRAP`). When Living Paper is
 * enabled, snapshots are captured in main process and served via
 * `feynest-paper://` instead of retaining base64 strings in renderer memory.
 */
export function encodeBrowserThumbnail(
  image: CapturableImage,
  maxWidth = BROWSER_THUMBNAIL_MAX_WIDTH,
): string | null {
  if (image.isEmpty()) return null;
  const size = typeof image.getSize === "function" ? image.getSize() : null;
  const target =
    size && size.width > maxWidth && typeof image.resize === "function"
      ? image.resize({ width: maxWidth, quality: "good" })
      : image;
  if (target.isEmpty()) return null;
  const url = target.toDataURL();
  return url && url.length > 0 ? url : null;
}

/**
 * Live pictures of browser pages for the workdesk view and Living Paper:
 * - When `livingPaper` is active:
 *   1. Reuses any existing `feynest-paper://` URL for `paper`/`frozen` tiles
 *      without waking or re-capturing them.
 *   2. Delegates live captures to main (`window.feynest.surfaces.capturePaper`)
 *      so JPEG bytes stay in main's bounded LRU store (ZERO base64 in renderer)
 *      and capture guards (`secretLocks`, audio, downloads, agent lease) are
 *      enforced cleanly.
 * - When `livingPaper` is disabled (rollback): preserves exact legacy behavior.
 */
export async function captureBrowser(id: string): Promise<string | null> {
  if (isLivingPaperEnabled()) {
    const surfaceStore = useSurfaceLeaseStore.getState();
    const sid = browserSurfaceId(id);
    if (surfaceStore.redactedReasons[sid]) {
      return null;
    }
    const existing = surfaceStore.surfaces[sid];
    if (
      existing &&
      (existing.state === "paper" || existing.state === "frozen") &&
      isProtocolPaperUrl(existing.snapshot.snapshotPath)
    ) {
      return existing.snapshot.snapshotPath;
    }

    const webview = getBrowserWebview(id);
    if (!webview) {
      return isProtocolPaperUrl(existing?.snapshot.snapshotPath)
        ? existing!.snapshot.snapshotPath
        : null;
    }

    const bridge = getSurfacePaperBridge();
    if (bridge?.capturePaper) {
      try {
        const webContentsId = (webview as unknown as { getWebContentsId?: () => number }).getWebContentsId?.();
        if (typeof webContentsId === "number" && Number.isSafeInteger(webContentsId)) {
          const workdeskId = useCanvasRegistryStore.getState().activeCanvasId ?? "default";
          const res = await bridge.capturePaper({
            workdeskId,
            tileId: sid,
            webContentsId,
            devicePixelRatio: typeof window !== "undefined" ? window.devicePixelRatio : 1.5,
          });
          if (!res) return null;
          if (res.blocked) {
            if (res.placeholder === "redacted") {
              surfaceStore.setRedacted(sid, res.reasons?.[0] ?? "secret_lock");
            }
            return null;
          }
          if (res.ok && isProtocolPaperUrl(res.url)) {
            surfaceStore.updateSnapshot(sid, {
              snapshotPath: res.url,
              capturedAt: res.capturedAt ?? Date.now(),
              width: res.width,
              height: res.height,
              stale: false,
            });
            return res.url;
          }
          return null;
        }
      } catch (error) {
        console.warn(`[workdesk] main paper capture failed for ${id}:`, error);
        return null;
      }
    }
    // Under Living Paper without a wired main bridge, never leak base64 strings into the surface store.
    return isProtocolPaperUrl(existing?.snapshot.snapshotPath)
      ? existing!.snapshot.snapshotPath
      : null;
  }

  const webview = getBrowserWebview(id);
  // A browser driving a Chrome tab through the extension has no webview here.
  if (!webview) return null;
  try {
    const image = await webview.capturePage();
    return encodeBrowserThumbnail(image as unknown as CapturableImage);
  } catch (error) {
    // Not attached or still loading: no picture this round, the next one tries again.
    console.warn(`[workdesk] couldn't capture browser ${id}:`, error);
    return null;
  }
}

/** Captures a batch of browser ids with bounded concurrency, stopping early when cancelled. */
export async function captureBrowserBatch(
  ids: readonly string[],
  capture: (id: string) => Promise<string | null>,
  options: { concurrency?: number; isCancelled?: () => boolean } = {},
): Promise<Array<readonly [string, string | null]>> {
  const limit = Math.max(1, options.concurrency ?? BROWSER_CAPTURE_CONCURRENCY);
  const results = new Array<readonly [string, string | null]>(ids.length);
  let cursor = 0;

  const worker = async () => {
    while (cursor < ids.length) {
      if (options.isCancelled?.()) return;
      const idx = cursor++;
      const id = ids[idx];
      const url = await capture(id);
      results[idx] = [id, url] as const;
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(limit, ids.length) }, () => worker()),
  );
  return results.filter((entry): entry is readonly [string, string | null] => entry !== undefined);
}

export function useBrowserSnapshots(ids: readonly string[], active: boolean, everyMs: number): Record<string, string> {
  const [snapshots, setSnapshots] = useState<Record<string, string>>({});
  const key = ids.join("|");
  useEffect(() => {
    if (!active || ids.length === 0) return;
    let cancelled = false;
    let timer: number | null = null;
    let inFlight = false;

    const scheduleNext = () => {
      if (cancelled) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        void run();
      }, everyMs);
    };

    const run = async () => {
      if (cancelled || inFlight) return;
      if (typeof document !== "undefined" && document.hidden) {
        return;
      }
      inFlight = true;
      try {
        const entries = await captureBrowserBatch(ids, captureBrowser, {
          concurrency: BROWSER_CAPTURE_CONCURRENCY,
          isCancelled: () => cancelled,
        });
        if (cancelled) return;
        setSnapshots((prev) => {
          let changed = false;
          const next: Record<string, string> = {};
          for (const [id, url] of entries) {
            const kept = url ?? prev[id];
            if (kept) {
              next[id] = kept;
              if (prev[id] !== kept) changed = true;
            }
          }
          if (!changed && Object.keys(prev).length === Object.keys(next).length) {
            return prev;
          }
          return next;
        });
      } finally {
        inFlight = false;
        scheduleNext();
      }
    };

    const onVisibility = () => {
      if (cancelled || document.hidden) return;
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      void run();
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    void run();

    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, [key, active, everyMs]); // eslint-disable-line react-hooks/exhaustive-deps
  return snapshots;
}
