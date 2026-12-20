import { BrowserWindow, type Session } from "electron";
import { artifactPageUrl, type ArtifactManifest } from "../shared/artifacts";
import { writeThumbnail } from "./artifact-store";
import { guardArtifactContents } from "./artifact-sandbox";

/**
 * Pictures of an artifact (docs/architecture/artifacts.md, piece 12): drawn
 * offscreen in the artifacts' own sandboxed session, never in the app's
 * window, one at a time. The thumbnail goes to `.versions/thumb.png`;
 * screenshot_artifact gets the full-size picture back.
 */

export interface CaptureOptions {
  width?: number;
  height?: number;
  theme?: "dark" | "light";
  version?: number;
  /** How long to let it settle after load: media decoding, charts animating. */
  settleMs?: number;
}

let queue: Promise<unknown> = Promise.resolve();

export function captureArtifact(ses: Session, key: string, manifest: ArtifactManifest, opts: CaptureOptions = {}): Promise<Buffer> {
  const run = queue.then(() => captureNow(ses, key, manifest, opts));
  queue = run.catch(() => {});
  return run;
}

async function captureNow(ses: Session, key: string, manifest: ArtifactManifest, opts: CaptureOptions): Promise<Buffer> {
  const width = Math.max(320, Math.min(2560, Math.round(opts.width ?? 1280)));
  const height = Math.max(240, Math.min(2560, Math.round(opts.height ?? 800)));
  const win = new BrowserWindow({
    show: false,
    width,
    height,
    useContentSize: true,
    paintWhenInitiallyHidden: true,
    backgroundColor: opts.theme === "light" ? "#ffffff" : "#16161a",
    webPreferences: {
      session: ses,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      offscreen: true,
      backgroundThrottling: false,
      autoplayPolicy: "no-user-gesture-required",
    },
  });
  guardArtifactContents(win.webContents);
  win.webContents.setAudioMuted(true);
  // Offscreen, the frames arrive as paints; the last one is the fallback
  // when capturePage comes back empty.
  let lastPaint: Electron.NativeImage | null = null;
  win.webContents.setFrameRate(30);
  win.webContents.on("paint", (_event, _dirty, image) => {
    lastPaint = image;
  });
  try {
    const url = artifactPageUrl(key, manifest, { theme: opts.theme ?? "dark", version: opts.version });
    await withTimeout(win.loadURL(url), 20_000, "The artifact took too long to load");
    await new Promise((r) => setTimeout(r, opts.settleMs ?? 1500));
    win.webContents.invalidate();
    await new Promise((r) => setTimeout(r, 100));
    let image = await withTimeout(win.webContents.capturePage(), 10_000, "The artifact couldn't be drawn");
    if (image.isEmpty() && lastPaint) image = lastPaint;
    if (image.isEmpty()) throw new Error("The artifact drew nothing");
    return image.toPNG();
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

/** The card and tile picture: 640 wide, from a 1280×800 page in the dark theme. */
export async function captureThumbnail(ses: Session, key: string, dir: string, manifest: ArtifactManifest): Promise<boolean> {
  try {
    const png = await captureArtifact(ses, key, manifest, { width: 1280, height: 800, theme: "dark" });
    const { nativeImage } = await import("electron");
    const small = nativeImage.createFromBuffer(png).resize({ width: 640, quality: "good" }).toPNG();
    await writeThumbnail(dir, small);
    return true;
  } catch (err) {
    console.warn("[artifacts] thumbnail failed:", err);
    return false;
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}
