/**
 * Native macOS NSScreen hardware notch probe (T-103).
 *
 * Runs strictly in the Electron main process (zero new IPCs, zero renderer exposure).
 * Queries AppKit `NSScreen.screens` via `/usr/bin/osascript -l JavaScript` with a
 * fixed static script (no interpolation, no Apple Events, no TCC prompts) to obtain
 * exact `safeAreaInsets.top`, `auxiliaryTopLeftArea`, `auxiliaryTopRightArea`,
 * `NSScreenNumber` (matches Electron `Display.id`), and system status bar thickness.
 *
 * Why native read is necessary:
 * - On MacBook Air at "Larger Text" (e.g., 1280×832 @ 2x), `workArea.y - bounds.y`
 *   is 29pt (below the old 32pt heuristic), and at 1024×665 it is ~24pt (indistinguishable
 *   from a notchless external display).
 * - When macOS "Automatically hide and show the menu bar" is enabled, `workArea.y - bounds.y`
 *   is 0, whereas `NSScreen.safeAreaInsets.top` and `auxiliaryTop*Area` remain exact.
 * - Logical notch width varies with display scaling (156pt on 1280 MBA, ~179pt on 1470 MBA,
 *   ~186pt on 1512 14" MBP, ~200pt on 1728 16" MBP, ~238pt on 2056 16" MBP More Space).
 */

import { execFile } from "node:child_process";

export interface NativeScreenMetrics {
  /** macOS CGDirectDisplayID (`NSScreenNumber`), matches Electron `Display.id`. */
  displayId: number;
  hasNotch: boolean;
  /** Exact hardware notch width in logical points (`auxRight.x - (auxLeft.x + auxLeft.w)`). */
  notchWidth: number;
  /** Exact hardware notch height in logical points (`safeAreaInsets.top`). */
  notchHeight: number;
  /** Horizontal offset of physical notch center from screen center in logical points. */
  notchCenterOffset: number;
  /** System status bar thickness in logical points (e.g., 24). */
  statusBarThickness: number;
  scaleFactor: number;
}

const FIXED_JXA_SCRIPT = [
  'ObjC.import("AppKit");',
  "var screens = $.NSScreen.screens;",
  "var barThickness = 24;",
  "try { barThickness = Number($.NSStatusBar.systemStatusBar.thickness) || 24; } catch (e) {}",
  "var out = [];",
  "for (var i = 0; i < screens.count; i++) {",
  "  var s = screens.objectAtIndex(i);",
  "  var desc = s.deviceDescription;",
  '  var numObj = desc.objectForKey("NSScreenNumber");',
  "  var id = numObj ? Number(numObj.intValue) : 0;",
  "  var f = s.frame;",
  "  var safeTop = 0;",
  "  try { safeTop = Number(s.safeAreaInsets.top) || 0; } catch (e) {}",
  "  var auxL = null;",
  "  var auxR = null;",
  "  try {",
  "    var l = s.auxiliaryTopLeftArea;",
  "    if (l && l.size.width > 0 && l.size.height > 0) {",
  "      auxL = { x: Number(l.origin.x), w: Number(l.size.width), h: Number(l.size.height) };",
  "    }",
  "  } catch (e) {}",
  "  try {",
  "    var r = s.auxiliaryTopRightArea;",
  "    if (r && r.size.width > 0 && r.size.height > 0) {",
  "      auxR = { x: Number(r.origin.x), w: Number(r.size.width), h: Number(r.size.height) };",
  "    }",
  "  } catch (e) {}",
  "  out.push({",
  "    id: id,",
  "    fx: Number(f.origin.x),",
  "    fw: Number(f.size.width),",
  "    fh: Number(f.size.height),",
  "    scale: Number(s.backingScaleFactor) || 1,",
  "    safeTop: safeTop,",
  "    auxL: auxL,",
  "    auxR: auxR,",
  "    barThickness: barThickness",
  "  });",
  "}",
  "JSON.stringify(out);",
].join("\n");

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

interface RawAuxRect {
  x: number;
  w: number;
  h: number;
}

function parseAuxRect(raw: unknown): RawAuxRect | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (!isFiniteNum(obj.x) || !isFiniteNum(obj.w) || !isFiniteNum(obj.h)) return null;
  if (obj.w <= 0 || obj.h <= 0) return null;
  return { x: obj.x, w: obj.w, h: obj.h };
}

/**
 * Pure parser & strict validator for the JXA NSScreen probe stdout.
 * Exported for unit testing with synthetic/malformed payloads.
 */
export function parseNativeScreenProbeOutput(stdout: string): Map<number, NativeScreenMetrics> {
  const result = new Map<number, NativeScreenMetrics>();
  const trimmed = stdout.trim();
  if (!trimmed) return result;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return result;
  }
  if (!Array.isArray(parsed)) return result;

  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const id = rec.id;
    const fx = rec.fx;
    const fw = rec.fw;
    const fh = rec.fh;
    const scale = rec.scale;
    const safeTop = rec.safeTop;
    const barThickness = rec.barThickness;

    if (!isFiniteNum(id) || id <= 0 || !Number.isInteger(id)) continue;
    if (!isFiniteNum(fx) || !isFiniteNum(fw) || !isFiniteNum(fh) || fw <= 0 || fh <= 0) continue;
    if (!isFiniteNum(safeTop) || safeTop < 0 || safeTop > 64) continue;
    const cleanScale = isFiniteNum(scale) && scale > 0 && scale <= 8 ? scale : 1;
    const cleanBarThickness =
      isFiniteNum(barThickness) && barThickness >= 16 && barThickness <= 64
        ? Math.round(barThickness)
        : 24;

    const auxL = parseAuxRect(rec.auxL);
    const auxR = parseAuxRect(rec.auxR);

    let hasNotch = false;
    let notchWidth = 0;
    let notchHeight = 0;
    let notchCenterOffset = 0;

    if (safeTop > 0 && auxL && auxR) {
      const gapStart = auxL.x + auxL.w;
      const gapWidth = auxR.x - gapStart;
      if (Number.isFinite(gapWidth) && gapWidth > 0 && gapWidth <= 400) {
        hasNotch = true;
        notchWidth = Math.round(gapWidth);
        notchHeight = Math.round(safeTop);
        const notchCenterX = gapStart + gapWidth / 2;
        const frameCenterX = fx + fw / 2;
        const offset = Math.round(notchCenterX - frameCenterX);
        notchCenterOffset = Math.abs(offset) <= fw / 4 ? offset : 0;
      }
    }

    result.set(id, {
      displayId: id,
      hasNotch,
      notchWidth,
      notchHeight,
      notchCenterOffset,
      statusBarThickness: cleanBarThickness,
      scaleFactor: cleanScale,
    });
  }

  return result;
}

/** Builds a stable cache key for the current Electron display topology. */
export function buildDisplayTopologyKey(
  displays: ReadonlyArray<{ id: number; bounds: { width: number; height: number }; scaleFactor: number }>,
): string {
  return [...displays]
    .sort((a, b) => a.id - b.id)
    .map((d) => `${d.id}:${d.bounds.width}x${d.bounds.height}@${d.scaleFactor}`)
    .join("|");
}

/**
 * Single-flight cached native NSScreen prober.
 * Re-runs `/usr/bin/osascript` only when the display topology key changes or `force` is true.
 */
export class NativeScreenProber {
  private cachedKey: string | null = null;
  private cachedMap = new Map<number, NativeScreenMetrics>();
  private inFlight: Promise<Map<number, NativeScreenMetrics>> | null = null;
  private loggedFailure = false;

  constructor(private readonly log?: (line: string) => void) {}

  getCached(topologyKey?: string): ReadonlyMap<number, NativeScreenMetrics> {
    if (topologyKey !== undefined && this.cachedKey !== topologyKey) {
      return new Map();
    }
    return this.cachedMap;
  }

  async probe(topologyKey: string, force = false): Promise<ReadonlyMap<number, NativeScreenMetrics>> {
    if (process.platform !== "darwin") {
      return this.cachedMap;
    }
    if (!force && this.cachedKey === topologyKey && this.cachedMap.size > 0) {
      return this.cachedMap;
    }
    if (this.inFlight) {
      return this.inFlight;
    }

    this.inFlight = new Promise<Map<number, NativeScreenMetrics>>((resolve) => {
      execFile(
        "/usr/bin/osascript",
        ["-l", "JavaScript", "-e", FIXED_JXA_SCRIPT],
        { timeout: 1500, maxBuffer: 64 * 1024 },
        (err, stdout) => {
          this.inFlight = null;
          if (err) {
            if (!this.loggedFailure) {
              this.loggedFailure = true;
              this.log?.(
                `[notch] native NSScreen probe failed, keeping heuristic fallback: ${err.message}`,
              );
            }
            resolve(this.cachedMap);
            return;
          }
          const parsed = parseNativeScreenProbeOutput(String(stdout ?? ""));
          if (parsed.size > 0) {
            this.cachedKey = topologyKey;
            this.cachedMap = parsed;
          }
          resolve(this.cachedMap);
        },
      );
    });

    return this.inFlight;
  }
}
