import fs from "fs";
import path from "path";
import type {
  ArtifactCheckIssue,
  ArtifactCheckReport,
  ArtifactCheckViewportProbe,
} from "../shared/artifact-check";
import { walkArtifact } from "./artifact-store";

/**
 * Pure static and DOM-probe evaluation rules for `check_artifact`
 * (docs/architecture/artifact-craft.md, section 3).
 *
 * Zero Electron dependency so every rule can be unit-tested directly under Node.
 */

const TEXT_EXTENSIONS = new Set([".html", ".htm", ".css", ".js", ".mjs", ".svg"]);
const MAX_STATIC_SCAN_BYTES = 2 * 1024 * 1024;

export interface StaticScanResult {
  issues: ArtifactCheckIssue[];
  scannedFiles: number;
}

/** Strip JS single-line and block comments cheaply for static regex checks. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1 ");
}

/**
 * Scan the artifact's HTML/CSS/JS files on disk for deterministic P0/P1 faults
 * that shouldn't ship in an offline Feynest artifact.
 */
export async function scanArtifactSources(
  dir: string,
  opts: { allowInternet: boolean },
): Promise<StaticScanResult> {
  const issues: ArtifactCheckIssue[] = [];
  const files = await walkArtifact(dir);
  let scannedFiles = 0;
  let totalBytes = 0;
  let usesKitTokens = false;
  let referencesGeist = false;
  let definesGeistFontFace = false;

  const seenAlerts = new Set<string>();
  const seenExternalUrls = new Set<string>();
  const seenRawSelects = new Set<string>();

  for (const f of files) {
    const ext = path.extname(f.rel).toLowerCase();
    if (!TEXT_EXTENSIONS.has(ext)) continue;
    if (f.size > 512 * 1024 || totalBytes + f.size > MAX_STATIC_SCAN_BYTES) continue;
    let raw: string;
    try {
      raw = await fs.promises.readFile(f.abs, "utf8");
    } catch {
      continue;
    }
    scannedFiles++;
    totalBytes += f.size;

    if (raw.includes("/__feynest/kit/v1/tokens.css") || raw.includes("/__feynest/viewers/viewer.css")) {
      usesKitTokens = true;
    }
    if (/@font-face\s*\{[^}]*Geist/i.test(raw)) {
      definesGeistFontFace = true;
    }
    if (/font-family[^;]*["']?Geist/i.test(raw)) {
      referencesGeist = true;
    }

    const stripped = ext === ".html" || ext === ".htm" || ext === ".js" || ext === ".mjs" ? stripComments(raw) : raw;

    // P0: Forbidden blocking browser dialogs (alert / confirm / prompt)
    if (ext === ".html" || ext === ".htm" || ext === ".js" || ext === ".mjs") {
      const dialogMatch = stripped.match(/(?:^|[^\w.$])(alert|confirm|prompt)\s*\(/);
      if (dialogMatch && !seenAlerts.has(f.rel)) {
        seenAlerts.add(f.rel);
        issues.push({
          severity: "p0",
          code: "forbidden-modal-dialog",
          message: `Uses blocking ${dialogMatch[1]}() dialog in ${f.rel}`,
          detail: "Replace browser alert/confirm/prompt dialogs with an inline status notice or modal UI.",
        });
      }
    }

    // P1: External CDN/network asset references while artifact is offline
    if (!opts.allowInternet) {
      const externalMatches = [
        ...raw.matchAll(/(?:src|href)\s*=\s*["'](https?:\/\/[^"']+)["']/gi),
        ...raw.matchAll(/@import\s+(?:url\()?["']?(https?:\/\/[^"')]+)["']?\)?/gi),
        ...raw.matchAll(/url\(\s*["']?(https?:\/\/[^"')]+)["']?\s*\)/gi),
      ];
      for (const m of externalMatches) {
        const url = m[1];
        // Regular <a href="https://..."> outbound links are fine; only flag asset loads.
        const idx = m.index ?? 0;
        const prefix = raw.slice(Math.max(0, idx - 40), idx);
        if (/<a\b[^>]*$/i.test(prefix) && /^href/i.test(m[0])) continue;
        if (seenExternalUrls.size < 6 && !seenExternalUrls.has(url)) {
          seenExternalUrls.add(url);
          issues.push({
            severity: "p1",
            code: "external-asset-offline",
            message: `References external asset ${url} in ${f.rel} while offline`,
            detail: "Offline artifacts block external network requests via CSP. Use /__feynest/kit/v1/ or bundle assets locally.",
          });
        }
      }
    }

    // P1: Raw unstyled <select> element in HTML
    if (ext === ".html" || ext === ".htm") {
      if (/<select\b/i.test(raw) && !/appearance\s*:\s*none/i.test(raw) && !seenRawSelects.has(f.rel)) {
        seenRawSelects.add(f.rel);
        issues.push({
          severity: "p1",
          code: "raw-unstyled-select",
          message: `Contains raw <select> element in ${f.rel}`,
          detail: "Style select controls with appearance: none or use a segmented/menu control.",
        });
      }
    }
  }

  if (referencesGeist && !usesKitTokens && !definesGeistFontFace) {
    issues.push({
      severity: "p1",
      code: "missing-geist-font-face",
      message: "References Geist font family without @font-face or /__feynest/kit/v1/tokens.css",
      detail: "Without local @font-face rules, Geist silently falls back to system fonts offline.",
    });
  }

  return { issues, scannedFiles };
}

/**
 * Self-contained browser probe executed inside the sandboxed artifact window
 * via `webContents.executeJavaScript`. Returns an `ArtifactCheckViewportProbe`
 * (minus caller-supplied name/width/height/theme/state/blockedRequests).
 */
export const ARTIFACT_DOM_PROBE_JS = `(() => {
  const parseRgb = (str) => {
    if (!str) return null;
    const m = str.match(/rgba?\\(\\s*(\\d+(?:\\.\\d+)?)[,\\s]+(\\d+(?:\\.\\d+)?)[,\\s]+(\\d+(?:\\.\\d+)?)(?:\\s*[,/]\\s*(\\d*(?:\\.\\d+)?))?\\s*\\)/i);
    if (!m) return null;
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
  };
  const lum = (c) => {
    const f = (v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const contrastRatio = (c1, c2) => {
    const l1 = lum(c1);
    const l2 = lum(c2);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const effectiveBg = (el) => {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const bg = parseRgb(getComputedStyle(cur).backgroundColor);
      if (bg && bg.a >= 0.85) return bg;
      cur = cur.parentElement;
    }
    const htmlBg = parseRgb(getComputedStyle(document.documentElement).backgroundColor);
    if (htmlBg && htmlBg.a >= 0.85) return htmlBg;
    const isLight = document.documentElement.dataset.theme === "light";
    return isLight ? { r: 255, g: 255, b: 255, a: 1 } : { r: 22, g: 22, b: 26, a: 1 };
  };

  const docEl = document.documentElement;
  const body = document.body || docEl;
  const bodyCs = getComputedStyle(body);
  const bg = effectiveBg(body);
  const fg = parseRgb(bodyCs.color) || { r: 240, g: 240, b: 245, a: 1 };

  const brokenImages = [];
  for (const img of Array.from(document.images || [])) {
    const r = img.getBoundingClientRect();
    if (img.complete && img.naturalWidth === 0 && (r.width > 0 || r.height > 0 || img.getAttribute("src"))) {
      brokenImages.push({ src: (img.getAttribute("src") || "").slice(0, 200), alt: (img.alt || "").slice(0, 80) });
      if (brokenImages.length >= 10) break;
    }
  }

  const discovered = new Set();
  if (typeof window.__feynestListStates === "function") {
    try {
      for (const id of window.__feynestListStates()) {
        if (typeof id === "string" && id.trim()) discovered.add(id.trim());
      }
    } catch {}
  }
  const fxScript = document.getElementById("fx-states");
  if (fxScript && fxScript.textContent) {
    try {
      const parsed = JSON.parse(fxScript.textContent);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const id = typeof item === "string" ? item : item && typeof item.id === "string" ? item.id : "";
          if (id.trim()) discovered.add(id.trim());
        }
      }
    } catch {}
  }
  document.querySelectorAll("[data-fx-state]").forEach((n) => {
    const id = n.getAttribute("data-fx-state");
    if (id && id.trim()) discovered.add(id.trim());
  });

  const fontsLoaded = [];
  if (document.fonts) {
    const seenFonts = new Set();
    for (const f of document.fonts) {
      if (f.status === "loaded") {
        const name = String(f.family || "").replace(/^["']|["']$/g, "");
        if (name && !seenFonts.has(name)) {
          seenFonts.add(name);
          fontsLoaded.push(name);
        }
      }
    }
  }

  let totalTextNodes = 0;
  let microTextNodes = 0;
  let maxHeadingSize = 0;
  const bodyFontSize = parseFloat(bodyCs.fontSize) || 14;
  const radii = new Set();
  const contrastFailures = [];
  const clippedLabels = [];
  let tinyTouchTargets = 0;
  let borderedBoxes = 0;

  const vw = window.innerWidth || docEl.clientWidth || 1280;
  const vh = window.innerHeight || docEl.clientHeight || 800;

  const elements = Array.from(body.querySelectorAll("*")).slice(0, 600);
  for (const el of elements) {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) < 0.05) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;

    // Border radius consistency check on cards/buttons/containers
    const br = parseFloat(cs.borderTopLeftRadius);
    if (Number.isFinite(br) && br >= 2 && br < 999 && rect.width >= 24 && rect.height >= 20) {
      radii.add(Math.round(br));
    }

    // Impeccable heuristic: count visible bordered card-like containers in viewport
    const bw = parseFloat(cs.borderTopWidth) || 0;
    if (bw > 0 && rect.width >= 100 && rect.height >= 48 && rect.top < vh && rect.bottom > 0) {
      borderedBoxes++;
    }

    // Impeccable heuristic: tiny touch targets in mobile viewport
    const tag = el.tagName;
    if (vw <= 450 && (tag === "BUTTON" || tag === "A" || el.getAttribute("role") === "tab" || el.getAttribute("role") === "button")) {
      if (rect.height < 24 && rect.width < 44 && rect.top < vh && rect.bottom > 0) {
        tinyTouchTargets++;
      }
    }

    // Clipped single-line interactive labels without ellipsis
    if ((tag === "BUTTON" || tag === "A" || el.getAttribute("role") === "tab") && clippedLabels.length < 8) {
      if ((cs.overflowX === "hidden" || cs.overflow === "hidden") && cs.textOverflow !== "ellipsis" && el.scrollWidth > el.clientWidth + 4) {
        const label = (el.innerText || "").trim().slice(0, 60);
        if (label) clippedLabels.push(label);
      }
    }

    if (/^H[1-4]$/.test(tag)) {
      const hs = parseFloat(cs.fontSize) || 0;
      if (hs > maxHeadingSize) maxHeadingSize = hs;
    }

    // Inspect direct text content for typography & contrast
    const hasDirectText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent && n.textContent.trim().length > 0);
    if (!hasDirectText) continue;
    const text = (el.innerText || "").trim();
    if (!text) continue;
    const fs = parseFloat(cs.fontSize) || bodyFontSize;
    totalTextNodes++;
    if (fs < 12) microTextNodes++;

    if (contrastFailures.length < 10 && rect.top < vh * 1.5 && rect.bottom > 0) {
      const c = parseRgb(cs.color);
      if (c && c.a >= 0.8) {
        const bgc = effectiveBg(el);
        const weight = parseInt(cs.fontWeight, 10) || 400;
        const large = fs >= 24 || (fs >= 18.66 && weight >= 600);
        const required = large ? 3.0 : 4.5;
        const ratio = contrastRatio(c, bgc);
        if (ratio < required - 0.15) {
          contrastFailures.push({
            text: text.slice(0, 60),
            ratio: Math.round(ratio * 100) / 100,
            required,
            fontSize: Math.round(fs * 10) / 10,
          });
        }
      }
    }
  }

  return {
    ready: docEl.dataset.ready ?? null,
    declaredTheme: docEl.dataset.theme ?? null,
    bgColor: "rgb(" + bg.r + ", " + bg.g + ", " + bg.b + ")",
    fgColor: "rgb(" + fg.r + ", " + fg.g + ", " + fg.b + ")",
    bgLuminance: Math.round(lum(bg) * 1000) / 1000,
    fgLuminance: Math.round(lum(fg) * 1000) / 1000,
    textLength: (body.innerText || "").trim().length,
    scrollWidth: Math.max(docEl.scrollWidth || 0, body.scrollWidth || 0),
    clientWidth: docEl.clientWidth || vw,
    scrollHeight: Math.max(docEl.scrollHeight || 0, body.scrollHeight || 0),
    clientHeight: docEl.clientHeight || vh,
    brokenImages,
    runtimeErrors: Array.isArray(window.__feynestErrors) ? window.__feynestErrors.slice(0, 20) : [],
    discoveredStates: Array.from(discovered),
    fontsLoaded,
    typography: {
      totalTextNodes,
      microTextNodes,
      bodyFontSize: Math.round(bodyFontSize * 10) / 10,
      maxHeadingSize: Math.round(maxHeadingSize * 10) / 10,
    },
    distinctRadii: radii.size,
    contrastFailures,
    clippedLabels,
    tinyTouchTargets,
    borderedBoxes,
  };
})()`;

/**
 * Evaluate static source scan + live viewport probes into a deterministic
 * `ArtifactCheckReport` (P0 blocking issues, P1 craft warnings, info notes).
 */
export function evaluateArtifactCheck(params: {
  artifactId: string;
  version: number;
  allowInternet: boolean;
  staticScan: StaticScanResult;
  probes: ArtifactCheckViewportProbe[];
  now?: number;
}): ArtifactCheckReport {
  const issues: ArtifactCheckIssue[] = [...params.staticScan.issues];
  const discoveredStates = new Set<string>();
  const checkedViewports = params.probes.map((p) => p.name);

  for (const probe of params.probes) {
    for (const st of probe.discoveredStates) discoveredStates.add(st);

    // P0: Ready error
    if (probe.ready === "error") {
      issues.push({
        severity: "p0",
        code: "viewer-render-error",
        viewport: probe.name,
        message: `Artifact reported render error on ${probe.name}`,
      });
    }

    // P0: Runtime errors
    for (const err of probe.runtimeErrors.slice(0, 5)) {
      issues.push({
        severity: "p0",
        code: "runtime-error",
        viewport: probe.name,
        message: `${err.kind} on ${probe.name}: ${err.message}`,
        ...(err.source ? { detail: `${err.source}${err.line ? `:${err.line}` : ""}` } : {}),
      });
    }

    // P0: Broken images
    for (const img of probe.brokenImages.slice(0, 5)) {
      issues.push({
        severity: "p0",
        code: "broken-image",
        viewport: probe.name,
        message: `Broken image on ${probe.name}: ${img.src || "(empty src)"}`,
        ...(img.alt ? { detail: `alt="${img.alt}"` } : {}),
      });
    }

    // P0: Blank render
    if (probe.textLength === 0 && probe.scrollHeight <= 4 && probe.brokenImages.length === 0) {
      issues.push({
        severity: "p0",
        code: "blank-render",
        viewport: probe.name,
        message: `Artifact rendered blank content on ${probe.name}`,
      });
    }

    // P0: Horizontal overflow on desktop or phone viewports
    if (probe.scrollWidth > probe.clientWidth + 2) {
      issues.push({
        severity: "p0",
        code: "horizontal-overflow",
        viewport: probe.name,
        message: `Horizontal overflow on ${probe.name}: scrollWidth ${probe.scrollWidth}px > viewport ${probe.clientWidth}px`,
      });
    }

    // P1: Blocked external requests while offline
    if (probe.blockedRequests.length > 0 && !params.allowInternet) {
      issues.push({
        severity: "p1",
        code: "blocked-network-request",
        viewport: probe.name,
        message: `${probe.blockedRequests.length} external request(s) blocked offline on ${probe.name}`,
        detail: probe.blockedRequests.slice(0, 4).join(", "),
      });
    }

    // P1: Micro-typography overuse (> 40% text nodes below 12px on primary desktop viewport)
    if (probe.name === "desktop-dark" && probe.typography.totalTextNodes >= 10) {
      const ratio = probe.typography.microTextNodes / probe.typography.totalTextNodes;
      if (ratio > 0.4) {
        issues.push({
          severity: "p1",
          code: "micro-typography-overuse",
          viewport: probe.name,
          message: `${Math.round(ratio * 100)}% of text nodes are smaller than 12px (${probe.typography.microTextNodes}/${probe.typography.totalTextNodes})`,
          detail: "Raise body copy to 14-15px and secondary metadata to at least 12px.",
        });
      }
      if (probe.typography.bodyFontSize < 13) {
        issues.push({
          severity: "p1",
          code: "small-body-font",
          viewport: probe.name,
          message: `Body font size is ${probe.typography.bodyFontSize}px (recommended >= 14px)`,
        });
      }
      if (probe.textLength > 400 && probe.typography.maxHeadingSize > 0 && probe.typography.maxHeadingSize / probe.typography.bodyFontSize < 1.25) {
        issues.push({
          severity: "p1",
          code: "weak-heading-hierarchy",
          viewport: probe.name,
          message: `Heading hierarchy is flat (max heading ${probe.typography.maxHeadingSize}px vs body ${probe.typography.bodyFontSize}px)`,
        });
      }
    }

    // P1: Corner radius proliferation (impeccable consistency check)
    if (probe.name === "desktop-dark" && probe.distinctRadii > 6) {
      issues.push({
        severity: "p1",
        code: "inconsistent-border-radii",
        viewport: probe.name,
        message: `Uses ${probe.distinctRadii} distinct border radii on ${probe.name} (recommended <= 6)`,
      });
    }

    // P1: Card soup heuristic (impeccable density check)
    if (probe.name === "desktop-dark" && probe.borderedBoxes > 16) {
      issues.push({
        severity: "p1",
        code: "card-soup-density",
        viewport: probe.name,
        message: `High visual clutter: ${probe.borderedBoxes} bordered boxes in the initial viewport`,
        detail: "Group related content using typography and spacing instead of wrapping every block in a bordered card.",
      });
    }

    // P1: Clipped interactive labels
    if (probe.clippedLabels.length > 0) {
      issues.push({
        severity: "p1",
        code: "clipped-labels",
        viewport: probe.name,
        message: `${probe.clippedLabels.length} interactive label(s) clipped on ${probe.name}`,
        detail: probe.clippedLabels.slice(0, 4).join(" | "),
      });
    }

    // P1: Tiny touch targets on phone viewport
    if (probe.width <= 450 && probe.tinyTouchTargets > 0) {
      issues.push({
        severity: "p1",
        code: "tiny-touch-targets",
        viewport: probe.name,
        message: `${probe.tinyTouchTargets} interactive control(s) smaller than 24px on ${probe.name}`,
      });
    }

    // P1: Contrast failures (WCAG AA)
    if (probe.contrastFailures.length > 0 && (probe.name === "desktop-dark" || probe.name === "desktop-light")) {
      const worst = probe.contrastFailures[0];
      issues.push({
        severity: "p1",
        code: "low-contrast-text",
        viewport: probe.name,
        message: `${probe.contrastFailures.length} text element(s) failed WCAG AA contrast on ${probe.name} (e.g. "${worst.text}" at ${worst.ratio}:1 < ${worst.required}:1)`,
      });
    }
  }

  // P0: Honest light-theme verification (compare desktop-dark vs desktop-light)
  const darkProbe = params.probes.find((p) => p.name === "desktop-dark");
  const lightProbe = params.probes.find((p) => p.name === "desktop-light");
  let themeResponds: boolean | null = null;
  if (darkProbe && lightProbe) {
    const bgDelta = Math.abs(lightProbe.bgLuminance - darkProbe.bgLuminance);
    const fgDelta = Math.abs(lightProbe.fgLuminance - darkProbe.fgLuminance);
    themeResponds = bgDelta >= 0.08 || fgDelta >= 0.08 || lightProbe.bgColor !== darkProbe.bgColor;
    if (!themeResponds) {
      issues.push({
        severity: "p0",
        code: "light-theme-ignored",
        viewport: "desktop-light",
        message: `Requested ?theme=light but page rendered the same background (${lightProbe.bgColor}) and luminance (${lightProbe.bgLuminance}) as dark mode`,
        detail: "Include /__feynest/kit/v1/boot.js + tokens.css or handle [data-theme='light'] so light screenshots aren't silently dark.",
      });
    }
  }

  const p0 = issues.filter((i) => i.severity === "p0");
  const p1 = issues.filter((i) => i.severity === "p1");
  const info = issues.filter((i) => i.severity === "info");
  const pass = p0.length === 0;

  const summary = pass
    ? p1.length === 0
      ? `PASS: ${checkedViewports.length} viewports checked, 0 P0, 0 P1.`
      : `PASS with ${p1.length} craft warning(s): ${checkedViewports.length} viewports checked, 0 P0.`
    : `FAIL: ${p0.length} blocking P0 issue(s), ${p1.length} P1 warning(s) across ${checkedViewports.length} viewports.`;

  return {
    schema: "feynest/artifact-check/v1",
    artifactId: params.artifactId,
    version: params.version,
    checkedAt: params.now ?? Date.now(),
    pass,
    themeResponds,
    discoveredStates: [...discoveredStates],
    checkedViewports,
    p0,
    p1,
    info,
    summary,
  };
}
