import { useEffect, useState } from "react";
import { getBrowserWebview } from "../canvas/browserWebviewRegistry";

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
 * Downscales a captured page image and encodes it as a data URL.
 *
 * IMPORTANT: Never call `toJPEG()`, `toPNG()`, or `toBitmap()` on a `NativeImage`
 * inside Electron's renderer (`contextIsolation: true, nodeIntegration: false`):
 * those methods allocate a Node `Buffer` via `node::Buffer::Copy().ToLocalChecked()`
 * without a Node environment and fatally crash the renderer (`SIGTRAP` /
 * `V8 error: Empty MaybeLocal (v8::ToLocalChecked)`), which `try/catch` cannot catch.
 * `resize()` + `toDataURL()` only allocates V8 strings and is safe in sandboxed renderers.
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
 * Live pictures of browser pages for the workdesk view: each browser's
 * webview captured on a single-flight loop with bounded concurrency while
 * the view shows. The page itself stays on the canvas: moving a webview
 * reloads its page.
 */
export async function captureBrowser(id: string): Promise<string | null> {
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
