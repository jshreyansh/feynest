import * as electron from "electron";
import type { Session } from "electron";
import { artifactPageUrl, type ArtifactManifest } from "../shared/artifacts";
import { writeThumbnail } from "./artifact-store";
import { guardArtifactContents, isArtifactSession } from "./artifact-sandbox";
import {
  PAPER_DEFAULT_JPEG_QUALITY,
  PAPER_MAX_HEIGHT,
  PAPER_MAX_WIDTH,
  encodePaperNativeImage,
  type NativeImageLike,
} from "./paper-protocol";
import {
  evaluateCaptureGuard,
  type CaptureGuardDecision,
  type SurfaceGuardSignals,
} from "./surface-lifecycle";

/**
 * Pictures of an artifact (docs/architecture/artifacts.md, piece 12): drawn
 * offscreen in the workdesk's own artifact sandboxed session, never in the
 * app's default window session, one at a time. The thumbnail goes to
 * `.versions/thumb.png`; screenshot_artifact gets the full-size picture back;
 * Living Paper captures bounded `<= 1280x960` JPEGs directly into main's
 * `PaperSnapshotStore`.
 */

export interface CaptureOptions {
  width?: number;
  height?: number;
  theme?: "dark" | "light";
  version?: number;
  /** How long to let it settle after load: media decoding, charts animating. */
  settleMs?: number;
  /** Optional capture guard signals; if blocked, capture refuses cleanly. */
  guardSignals?: Partial<SurfaceGuardSignals>;
  /**
   * When true, refuses to capture unless `ses` is an installed artifact sandbox
   * session (`isArtifactSession(ses)`), preventing accidental `defaultSession` use.
   */
  requireArtifactSession?: boolean;
}

export interface ArtifactPaperCaptureResult {
  ok: true;
  jpeg: Buffer;
  width: number;
  height: number;
  decodedRgbaBytes: number;
  bytes: number;
}

export interface ArtifactPaperCaptureBlocked {
  ok: false;
  blocked: true;
  guard: Exclude<CaptureGuardDecision, { allowed: true }>;
}

let queue: Promise<unknown> = Promise.resolve();

export function captureArtifact(
  ses: Session,
  key: string,
  manifest: ArtifactManifest,
  opts: CaptureOptions = {},
): Promise<Buffer> {
  if (opts.requireArtifactSession && !isArtifactSession(ses)) {
    return Promise.reject(new Error("Artifact capture requires an installed artifact sandbox session"));
  }
  if (opts.guardSignals) {
    const decision = evaluateCaptureGuard(opts.guardSignals);
    if (!decision.allowed) {
      return Promise.reject(new Error(decision.message));
    }
  }
  const run = queue.then(() => captureNow(ses, key, manifest, opts));
  queue = run.catch(() => {});
  return run;
}

/**
 * Captures an artifact offscreen into a Living Paper bounded JPEG
 * (`<= 1280x960`, `<= 4.9 MB` decoded RGBA, quality ~82), respecting the
 * Living Paper capture guard matrix and artifact sandbox session boundary.
 */
export async function captureArtifactPaper(
  ses: Session,
  key: string,
  manifest: ArtifactManifest,
  opts: CaptureOptions & { quality?: number } = {},
): Promise<ArtifactPaperCaptureResult | ArtifactPaperCaptureBlocked> {
  if (opts.guardSignals) {
    const guard = evaluateCaptureGuard(opts.guardSignals);
    if (!guard.allowed) {
      return { ok: false, blocked: true, guard };
    }
  }
  const width = Math.min(PAPER_MAX_WIDTH, Math.max(320, Math.round(opts.width ?? PAPER_MAX_WIDTH)));
  const height = Math.min(PAPER_MAX_HEIGHT, Math.max(240, Math.round(opts.height ?? 800)));
  const png = await captureArtifact(ses, key, manifest, {
    ...opts,
    width,
    height,
    guardSignals: undefined,
  });
  const img = electron.nativeImage.createFromBuffer(png) as unknown as NativeImageLike;
  const backdropRgb: readonly [number, number, number] =
    opts.theme === "light" ? [255, 255, 255] : [26, 25, 24];
  const encoded = encodePaperNativeImage(
    img,
    {
      createFromBitmap: (buf, size) => electron.nativeImage.createFromBitmap(buf, size) as unknown as NativeImageLike,
    },
    {
      maxWidth: PAPER_MAX_WIDTH,
      maxHeight: PAPER_MAX_HEIGHT,
      quality: opts.quality ?? PAPER_DEFAULT_JPEG_QUALITY,
      backdropRgb,
    },
  );
  if (!encoded) {
    throw new Error("The artifact paper snapshot was empty");
  }
  return { ok: true, ...encoded };
}

async function captureNow(ses: Session, key: string, manifest: ArtifactManifest, opts: CaptureOptions): Promise<Buffer> {
  const width = Math.max(320, Math.min(2560, Math.round(opts.width ?? 1280)));
  const height = Math.max(240, Math.min(2560, Math.round(opts.height ?? 800)));
  const win = new electron.BrowserWindow({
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
    const small = electron.nativeImage.createFromBuffer(png).resize({ width: 640, quality: "good" }).toPNG();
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
