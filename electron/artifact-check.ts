import fs from "fs";
import path from "path";
import os from "os";
import { pathToFileURL } from "node:url";
import { BrowserWindow, type Session } from "electron";
import {
  VERSIONS_DIR,
  artifactPageUrl,
  internetAllowed,
  type ArtifactManifest,
} from "../shared/artifacts";
import type {
  ArtifactCheckOptions,
  ArtifactCheckReport,
  ArtifactCheckViewportProbe,
} from "../shared/artifact-check";
import {
  ARTIFACT_DOM_PROBE_JS,
  evaluateArtifactCheck,
  scanArtifactSources,
} from "./artifact-check-rules";
import { readManifest, writeManifest } from "./artifact-store";
import { guardArtifactContents } from "./artifact-sandbox";

/**
 * Offscreen verification runner for `check_artifact`
 * (docs/architecture/artifact-craft.md, section 3).
 *
 * Serializes all captures into a single queue in the artifacts' own sandboxed
 * session, collects real DOM probes + blocked-request warnings across dark,
 * light, phone, tile, and declared `#state=<id>` views, composites one crisp
 * contact sheet PNG offline, and saves `.versions/check.json`.
 */

const CHECK_FILE = "check.json";
const MAX_AUTO_STATES = 6;

export interface ArtifactCheckResult {
  report: ArtifactCheckReport;
  contactSheetPng: Buffer;
}

interface CapturedFrame {
  label: string;
  width: number;
  height: number;
  png: Buffer;
  probe: ArtifactCheckViewportProbe;
}

let checkQueue: Promise<unknown> = Promise.resolve();

export function checkArtifact(
  ses: Session,
  key: string,
  dir: string,
  manifest: ArtifactManifest,
  opts: ArtifactCheckOptions = {},
): Promise<ArtifactCheckResult> {
  const run = checkQueue.then(() => runCheckNow(ses, key, dir, manifest, opts));
  checkQueue = run.catch(() => {});
  return run;
}

/** Read the last saved verification report from `.versions/check.json`, if present. */
export async function readLastCheckReport(dir: string): Promise<ArtifactCheckReport | null> {
  try {
    const raw = await fs.promises.readFile(path.join(dir, VERSIONS_DIR, CHECK_FILE), "utf8");
    const parsed = JSON.parse(raw) as ArtifactCheckReport;
    return parsed?.schema === "feynest/artifact-check/v1" ? parsed : null;
  } catch {
    return null;
  }
}

async function writeCheckReport(dir: string, report: ArtifactCheckReport): Promise<void> {
  const versionsDir = path.join(dir, VERSIONS_DIR);
  await fs.promises.mkdir(versionsDir, { recursive: true });
  const target = path.join(versionsDir, CHECK_FILE);
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await fs.promises.writeFile(tmp, JSON.stringify(report, null, 2) + "\n", "utf8");
  await fs.promises.rename(tmp, target);
}

async function runCheckNow(
  ses: Session,
  key: string,
  dir: string,
  manifest: ArtifactManifest,
  opts: ArtifactCheckOptions,
): Promise<ArtifactCheckResult> {
  const allowNet = internetAllowed(manifest);
  const scanDir = opts.version ? path.join(dir, VERSIONS_DIR, String(opts.version)) : dir;
  const staticScan = await scanArtifactSources(scanDir, { allowInternet: allowNet });

  const settleMs = Math.max(200, Math.min(5000, Math.round(opts.settleMs ?? 900)));
  const frames: CapturedFrame[] = [];

  // 1. Primary 1440x900 dark viewport
  const desktopDark = await captureAndProbe(ses, key, manifest, {
    name: "desktop-dark",
    label: "1440x900 dark",
    width: 1440,
    height: 900,
    theme: "dark",
    version: opts.version,
    settleMs,
  });
  frames.push(desktopDark);

  // 2. 1440x900 light viewport (verifies honest light-theme response)
  if (opts.checkLight !== false) {
    frames.push(
      await captureAndProbe(ses, key, manifest, {
        name: "desktop-light",
        label: "1440x900 light",
        width: 1440,
        height: 900,
        theme: "light",
        version: opts.version,
        settleMs,
      }),
    );
  }

  // 3. 390x844 phone viewport
  if (opts.checkPhone !== false) {
    frames.push(
      await captureAndProbe(ses, key, manifest, {
        name: "phone-dark",
        label: "390x844 phone",
        width: 390,
        height: 844,
        theme: "dark",
        version: opts.version,
        settleMs,
      }),
    );
  }

  // 4. 640x400 canvas tile viewport
  if (opts.checkTile !== false) {
    frames.push(
      await captureAndProbe(ses, key, manifest, {
        name: "tile-dark",
        label: "640x400 tile",
        width: 640,
        height: 400,
        theme: "dark",
        version: opts.version,
        settleMs,
      }),
    );
  }

  // 5. Declared or requested interactive states (#state=<id>)
  const requestedStates = Array.isArray(opts.states) && opts.states.length > 0
    ? opts.states.map((s) => s.trim()).filter(Boolean)
    : desktopDark.probe.discoveredStates;
  const statesToVisit = [...new Set(requestedStates)].slice(0, MAX_AUTO_STATES);
  for (const state of statesToVisit) {
    frames.push(
      await captureAndProbe(ses, key, manifest, {
        name: `state:${state}`,
        label: `1440x900 state: ${state}`,
        width: 1440,
        height: 900,
        theme: "dark",
        state,
        version: opts.version,
        settleMs,
      }),
    );
  }

  const report = evaluateArtifactCheck({
    artifactId: manifest.id,
    version: opts.version ?? manifest.version,
    allowInternet: allowNet,
    staticScan,
    probes: frames.map((f) => f.probe),
  });

  await writeCheckReport(dir, report).catch((err) => {
    console.warn("[artifacts] failed to write check.json:", err);
  });

  if (report.pass && opts.version == null) {
    await markCheckedVersion(dir, report.version);
  }

  const contactSheetPng = await buildContactSheetPng(manifest.title, report, frames);
  return { report, contactSheetPng };
}

/** Only the exact artifact version that passed inspection may be marked checked. */
export async function markCheckedVersion(dir: string, checkedVersion: number): Promise<void> {
  const live = await readManifest(dir);
  if (live && live.version === checkedVersion && live.checkedVersion !== checkedVersion) {
    live.checkedVersion = checkedVersion;
    await writeManifest(dir, live);
  }
}

async function captureAndProbe(
  ses: Session,
  key: string,
  manifest: ArtifactManifest,
  spec: {
    name: string;
    label: string;
    width: number;
    height: number;
    theme: "dark" | "light";
    state?: string;
    version?: number;
    settleMs: number;
  },
): Promise<CapturedFrame> {
  const win = new BrowserWindow({
    show: false,
    width: spec.width,
    height: spec.height,
    useContentSize: true,
    paintWhenInitiallyHidden: true,
    backgroundColor: spec.theme === "light" ? "#ffffff" : "#16161a",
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

  let lastPaint: Electron.NativeImage | null = null;
  const blockedRequests: string[] = [];
  const consoleErrors: Array<{ kind: string; message: string }> = [];

  win.webContents.setFrameRate(30);
  win.webContents.on("paint", (_event, _dirty, image) => {
    lastPaint = image;
  });
  win.webContents.on("console-message", (_event, level, message) => {
    // Chromium level 3 === error
    if (level >= 3 && consoleErrors.length < 20) {
      consoleErrors.push({ kind: "console.error", message: String(message).slice(0, 400) });
    }
  });
  win.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
    // ERR_BLOCKED_BY_CLIENT (-20) or ERR_BLOCKED_BY_RESPONSE (-27)
    if ((errorCode === -20 || errorCode === -27 || errorDescription.includes("BLOCKED")) && blockedRequests.length < 20) {
      blockedRequests.push(validatedURL);
    }
  });

  try {
    const url = artifactPageUrl(key, manifest, {
      theme: spec.theme,
      version: spec.version,
      state: spec.state,
    });
    await withTimeout(win.loadURL(url), 20_000, `The artifact took too long to load (${spec.name})`);

    // If a state was requested and boot.js is present, ensure state activation ran.
    if (spec.state) {
      await win.webContents
        .executeJavaScript(
          `typeof window.__feynestGoState === "function" ? window.__feynestGoState(${JSON.stringify(spec.state)}) : false`,
        )
        .catch(() => {});
    }

    await new Promise((r) => setTimeout(r, spec.settleMs));
    win.webContents.invalidate();
    await new Promise((r) => setTimeout(r, 100));

    const rawProbe = (await withTimeout(
      win.webContents.executeJavaScript(ARTIFACT_DOM_PROBE_JS),
      8_000,
      `DOM probe timed out (${spec.name})`,
    )) as Omit<ArtifactCheckViewportProbe, "name" | "width" | "height" | "theme" | "state" | "blockedRequests">;

    // Deduplicate console errors already captured by boot.js
    const mergedErrors = [...(rawProbe.runtimeErrors ?? [])];
    for (const ce of consoleErrors) {
      if (!mergedErrors.some((e) => e.message === ce.message)) mergedErrors.push(ce);
    }

    const probe: ArtifactCheckViewportProbe = {
      ...rawProbe,
      name: spec.name,
      width: spec.width,
      height: spec.height,
      theme: spec.theme,
      ...(spec.state ? { state: spec.state } : {}),
      runtimeErrors: mergedErrors,
      blockedRequests,
    };

    let image = await withTimeout(win.webContents.capturePage(), 10_000, `Capture failed (${spec.name})`);
    if (image.isEmpty() && lastPaint) image = lastPaint;
    if (image.isEmpty()) throw new Error(`The artifact drew nothing (${spec.name})`);

    return {
      label: spec.label,
      width: spec.width,
      height: spec.height,
      png: image.toPNG(),
      probe,
    };
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

/**
 * Composite captured viewport PNGs into one contact sheet image offline using
 * an isolated offscreen BrowserWindow (no native image dependencies).
 */
async function buildContactSheetPng(
  title: string,
  report: ArtifactCheckReport,
  frames: CapturedFrame[],
): Promise<Buffer> {
  if (frames.length === 1) return frames[0].png;

  const cols = frames.length <= 2 ? frames.length : 2;
  const rows = Math.ceil(frames.length / cols);
  const sheetWidth = 1440;
  const tileHeight = 420;
  const headerHeight = 64;
  const sheetHeight = Math.min(2400, headerHeight + rows * (tileHeight + 48) + 28);

  const esc = (s: string) =>
    s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

  const cardsHtml = frames
    .map((f) => {
      const dataUrl = `data:image/png;base64,${f.png.toString("base64")}`;
      const p0Count = report.p0.filter((i) => i.viewport === f.probe.name).length;
      const p1Count = report.p1.filter((i) => i.viewport === f.probe.name).length;
      const badge =
        p0Count > 0
          ? `<span class="b bad">${p0Count} P0</span>`
          : p1Count > 0
            ? `<span class="b warn">${p1Count} P1</span>`
            : `<span class="b ok">OK</span>`;
      return `<div class="card"><div class="cap"><span>${esc(f.label)}</span>${badge}</div><div class="imgw"><img src="${dataUrl}" alt="${esc(f.label)}"></div></div>`;
    })
    .join("");

  const statusClass = report.pass ? (report.p1.length ? "warn" : "ok") : "bad";
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{background:#121215;color:#f2f2f5;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;padding:16px 20px}
    header{display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;padding-bottom:10px;border-bottom:1px solid rgba(255,255,255,.1)}
    h1{font-size:15px;font-weight:600;letter-spacing:-.01em}
    .sum{font-size:12px;padding:3px 9px;border-radius:999px;font-weight:500}
    .ok{background:rgba(76,175,112,.18);color:#8ad4a4}
    .warn{background:rgba(230,180,92,.18);color:#f0c97d}
    .bad{background:rgba(235,96,96,.2);color:#f79494}
    .grid{display:grid;grid-template-columns:repeat(${cols},1fr);gap:16px}
    .card{background:#1b1b20;border:1px solid rgba(255,255,255,.09);border-radius:10px;overflow:hidden;display:flex;flex-direction:column}
    .cap{display:flex;align-items:center;justify-content:space-between;padding:8px 12px;font-size:12px;color:#b8b8c2;border-bottom:1px solid rgba(255,255,255,.07)}
    .b{font-size:11px;padding:2px 7px;border-radius:999px;font-weight:600}
    .imgw{height:${tileHeight}px;display:flex;align-items:center;justify-content:center;background:#0e0e11;padding:8px}
    img{max-width:100%;max-height:100%;object-fit:contain;border-radius:4px}
  </style></head><body>
    <header><h1>${esc(title)} (v${report.version})</h1><span class="sum ${statusClass}">${esc(report.summary)}</span></header>
    <div class="grid">${cardsHtml}</div>
  </body></html>`;

  const win = new BrowserWindow({
    show: false,
    width: sheetWidth,
    height: sheetHeight,
    useContentSize: true,
    paintWhenInitiallyHidden: true,
    backgroundColor: "#121215",
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      offscreen: true,
      backgroundThrottling: false,
    },
  });

  let sheetDir: string | undefined;
  try {
    sheetDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "feynest-contact-sheet-"));
    const sheetPath = path.join(sheetDir, "index.html");
    await fs.promises.writeFile(sheetPath, html, { mode: 0o600 });
    await withTimeout(
      win.loadURL(pathToFileURL(sheetPath).href),
      10_000,
      "Contact sheet load timed out",
    );
    await new Promise((r) => setTimeout(r, 250));
    const img = await withTimeout(win.webContents.capturePage(), 10_000, "Contact sheet capture failed");
    if (img.isEmpty()) return frames[0].png;
    return img.toPNG();
  } finally {
    if (!win.isDestroyed()) win.destroy();
    if (sheetDir) await fs.promises.rm(sheetDir, { recursive: true, force: true });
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
