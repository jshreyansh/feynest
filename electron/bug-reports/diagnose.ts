/**
 * Allowlisted diagnostic facts for Feynest Bug Reports (§2.4).
 *
 * Strictly allowlisted typed facts ONLY: app version, channel, macOS/OS version,
 * architecture, area, active view, failing surface error code, and counts of
 * open tiles by kind.
 *
 * NEVER includes crash dumps, render-diagnostics.jsonl, transcripts, prompts,
 * terminal output, file names, paths, or URLs.
 */

import os from "node:os";
import { BUG_AREAS, type BugArea, type DiagnosticFact } from "../../shared/bug-report";

export type ActiveViewKind = "canvas" | "grid" | "chats" | "unknown";

export interface TileKindCounts {
  terminals?: number;
  browsers?: number;
  notes?: number;
  artifacts?: number;
  files?: number;
}

export interface DiagnoseInput {
  appVersion: string;
  channel?: string;
  platform?: NodeJS.Platform;
  osVersion?: string;
  arch?: string;
  area?: BugArea;
  view?: ActiveViewKind;
  errorCode?: string;
  tileCounts?: TileKindCounts;
}

const SAFE_VERSION_RE = /^[A-Za-z0-9._+-]{1,40}$/;
const SAFE_CHANNEL_RE = /^[a-z0-9-]{1,24}$/;
const SAFE_CODE_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

export function deriveReleaseChannel(version: string, isDev = false): string {
  if (isDev) return "dev";
  const lower = version.toLowerCase();
  if (lower.includes("-alpha")) return "alpha";
  if (lower.includes("-beta")) return "beta";
  if (lower.includes("-rc")) return "rc";
  if (lower.includes("-canary") || lower.includes("-nightly")) return "nightly";
  return "stable";
}

function sanitizeVersion(raw: string): string {
  const clean = raw.trim();
  return SAFE_VERSION_RE.test(clean) ? clean : "unknown";
}

function sanitizeChannel(raw: string | undefined, version: string): string {
  const candidate = (raw ?? deriveReleaseChannel(version)).trim().toLowerCase();
  return SAFE_CHANNEL_RE.test(candidate) ? candidate : "stable";
}

function formatOsFact(platform: NodeJS.Platform, osVersion: string): DiagnosticFact {
  const cleanVer = osVersion.trim().replace(/[^\w. ()-]/g, "").slice(0, 48) || "unknown";
  if (platform === "darwin") {
    return { key: "os", label: "macOS", value: cleanVer };
  }
  return { key: "os", label: "OS", value: `${platform} ${cleanVer}`.trim() };
}

function formatTileCounts(counts: TileKindCounts | undefined): string | null {
  if (!counts) return null;
  const parts: string[] = [];
  const add = (n: number | undefined, singular: string, plural: string) => {
    if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return;
    const clamped = Math.min(999, Math.floor(n));
    parts.push(`${clamped} ${clamped === 1 ? singular : plural}`);
  };
  add(counts.terminals, "terminal", "terminals");
  add(counts.browsers, "browser", "browsers");
  add(counts.notes, "note", "notes");
  add(counts.artifacts, "artifact", "artifacts");
  add(counts.files, "file", "files");
  return parts.length > 0 ? parts.join(", ") : null;
}

export function collectDiagnostics(input: DiagnoseInput): DiagnosticFact[] {
  const version = sanitizeVersion(input.appVersion);
  const channel = sanitizeChannel(input.channel, version);
  const platform = input.platform ?? process.platform;
  const osVersion = input.osVersion ?? os.release();
  const arch = (input.arch ?? process.arch).replace(/[^a-z0-9_-]/gi, "").slice(0, 24) || "unknown";
  const area: BugArea = input.area && (BUG_AREAS as readonly string[]).includes(input.area) ? input.area : "other";

  const facts: DiagnosticFact[] = [
    { key: "version", label: "Version", value: version },
    { key: "channel", label: "Channel", value: channel },
    formatOsFact(platform, osVersion),
    { key: "arch", label: "Architecture", value: arch },
    { key: "area", label: "Area", value: area },
  ];

  if (input.view && input.view !== "unknown") {
    const labelMap: Record<Exclude<ActiveViewKind, "unknown">, string> = {
      canvas: "Canvas",
      grid: "Grid",
      chats: "Chats",
    };
    facts.push({ key: "view", label: "View", value: labelMap[input.view] });
  }

  if (input.errorCode && SAFE_CODE_RE.test(input.errorCode.trim())) {
    facts.push({ key: "error_code", label: "Error code", value: input.errorCode.trim() });
  }

  const tiles = formatTileCounts(input.tileCounts);
  if (tiles) {
    facts.push({ key: "tiles", label: "Open tiles", value: tiles });
  }

  return facts;
}

/**
 * Extracts only allowlisted tile counts and active view from a persisted workspace snapshot.
 * Never reads or returns tile names, titles, prompts, paths, or URLs.
 */
export function extractAllowlistedCountsFromSnapshot(snapshot: unknown): {
  view: ActiveViewKind;
  tileCounts: TileKindCounts;
} {
  const counts: TileKindCounts = { terminals: 0, browsers: 0, notes: 0, artifacts: 0, files: 0 };
  let view: ActiveViewKind = "unknown";
  if (!snapshot || typeof snapshot !== "object") return { view, tileCounts: counts };

  const root = snapshot as Record<string, unknown>;
  const activeView = root.activeView ?? root.viewMode;
  if (activeView === "canvas" || activeView === "grid" || activeView === "chats") {
    view = activeView;
  }

  const canvases = Array.isArray(root.canvases) ? root.canvases : [];
  const activeCanvasId = typeof root.activeCanvasId === "string" ? root.activeCanvasId : null;
  const activeCanvas =
    (activeCanvasId
      ? canvases.find((c) => c && typeof c === "object" && (c as Record<string, unknown>).id === activeCanvasId)
      : canvases[0]) as Record<string, unknown> | undefined;

  if (!activeCanvas) return { view, tileCounts: counts };

  if (Array.isArray(activeCanvas.terminals)) counts.terminals = activeCanvas.terminals.length;
  if (Array.isArray(activeCanvas.browsers)) counts.browsers = activeCanvas.browsers.length;
  if (Array.isArray(activeCanvas.notes)) counts.notes = activeCanvas.notes.length;
  if (Array.isArray(activeCanvas.artifacts)) counts.artifacts = activeCanvas.artifacts.length;
  if (Array.isArray(activeCanvas.files)) counts.files = activeCanvas.files.length;

  // Some snapshots store all nodes in a `nodes` array with `type`.
  if (Array.isArray(activeCanvas.nodes) && counts.terminals === 0 && counts.browsers === 0) {
    for (const node of activeCanvas.nodes) {
      if (!node || typeof node !== "object") continue;
      const t = (node as Record<string, unknown>).type;
      if (t === "terminal") counts.terminals = (counts.terminals ?? 0) + 1;
      else if (t === "browser") counts.browsers = (counts.browsers ?? 0) + 1;
      else if (t === "note") counts.notes = (counts.notes ?? 0) + 1;
      else if (t === "artifact") counts.artifacts = (counts.artifacts ?? 0) + 1;
      else if (t === "file") counts.files = (counts.files ?? 0) + 1;
    }
  }

  return { view, tileCounts: counts };
}
