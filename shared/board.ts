import { isSafeRelativePath } from "./artifacts";

/**
 * Design Board manifest (`board.json`, schema `feynest/board/v1`).
 * Pure types & validator: no Node, no Electron.
 */

export const BOARD_SCHEMA = "feynest/board/v1";

export type BoardFrameKind = "none" | "desktop" | "iphone" | "card";

export interface BoardArtboard {
  id: string;
  title: string;
  /** Relative path inside the artifact folder, e.g. `artboards/desktop-hero.html`. */
  file: string;
  x: number;
  y: number;
  width: number;
  height: number;
  frame?: BoardFrameKind;
}

export interface BoardFlow {
  from: string;
  to: string;
  label?: string;
}

export interface BoardTweak {
  /** CSS custom property name, e.g. `--radius`. */
  var: string;
  label: string;
  kind: "range" | "color" | "select";
  value: string | number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: Array<{ label: string; value: string }>;
}

export interface BoardManifest {
  schema: typeof BOARD_SCHEMA;
  title?: string;
  theme?: "dark" | "light";
  /** Relative path to shared CSS custom properties file (default `tokens.css`). */
  tokensFile?: string;
  artboards: BoardArtboard[];
  flows?: BoardFlow[];
  tweaks?: BoardTweak[];
}

export interface BoardCommentHandoff {
  artboardId: string;
  artboardTitle: string;
  artboardFile: string;
  xPct: number;
  yPct: number;
  comment: string;
  tweaks?: Record<string, string>;
}

export const BOARD_HANDOFF_PREFIX = "__FEYNEST_BOARD_HANDOFF__:";

export type BoardParseResult = { ok: true; board: BoardManifest } | { ok: false; error: string };

const VALID_FRAMES = new Set<BoardFrameKind>(["none", "desktop", "iphone", "card"]);

export function parseBoardManifest(raw: unknown): BoardParseResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "board.json must be an object" };
  }
  const r = raw as Record<string, unknown>;
  if (r.schema !== BOARD_SCHEMA) {
    return { ok: false, error: `unknown board schema ${JSON.stringify(r.schema)}` };
  }
  if (!Array.isArray(r.artboards) || r.artboards.length === 0) {
    return { ok: false, error: "board.json needs at least one artboard" };
  }

  let tokensFile: string | undefined;
  if (r.tokensFile != null) {
    if (!isSafeRelativePath(r.tokensFile)) {
      return { ok: false, error: "tokensFile must be a safe relative path" };
    }
    tokensFile = r.tokensFile;
  }

  const artboards: BoardArtboard[] = [];
  const ids = new Set<string>();
  for (let i = 0; i < r.artboards.length; i++) {
    const item = r.artboards[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: `artboards[${i}] must be an object` };
    }
    const a = item as Record<string, unknown>;
    const id = typeof a.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(a.id) ? a.id : "";
    if (!id) return { ok: false, error: `artboards[${i}].id is invalid` };
    if (ids.has(id)) return { ok: false, error: `duplicate artboard id ${id}` };
    ids.add(id);

    const title = typeof a.title === "string" && a.title.trim() ? a.title.trim().slice(0, 120) : id;
    if (!isSafeRelativePath(a.file)) {
      return { ok: false, error: `artboards[${i}].file must be a safe relative path` };
    }
    const x = typeof a.x === "number" && Number.isFinite(a.x) ? Math.round(a.x) : 0;
    const y = typeof a.y === "number" && Number.isFinite(a.y) ? Math.round(a.y) : 0;
    const width = typeof a.width === "number" && Number.isFinite(a.width) ? Math.max(160, Math.min(2560, Math.round(a.width))) : 800;
    const height = typeof a.height === "number" && Number.isFinite(a.height) ? Math.max(120, Math.min(2560, Math.round(a.height))) : 600;
    const frame = typeof a.frame === "string" && VALID_FRAMES.has(a.frame as BoardFrameKind) ? (a.frame as BoardFrameKind) : undefined;
    artboards.push({ id, title, file: a.file, x, y, width, height, ...(frame ? { frame } : {}) });
  }

  const flows: BoardFlow[] = [];
  if (Array.isArray(r.flows)) {
    for (const item of r.flows) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const f = item as Record<string, unknown>;
      if (typeof f.from === "string" && typeof f.to === "string" && ids.has(f.from) && ids.has(f.to) && f.from !== f.to) {
        flows.push({
          from: f.from,
          to: f.to,
          ...(typeof f.label === "string" && f.label.trim() ? { label: f.label.trim().slice(0, 60) } : {}),
        });
      }
    }
  }

  const tweaks: BoardTweak[] = [];
  if (Array.isArray(r.tweaks)) {
    for (const item of r.tweaks) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const tw = item as Record<string, unknown>;
      if (typeof tw.var !== "string" || !/^--[A-Za-z0-9_-]{1,64}$/.test(tw.var)) continue;
      if (typeof tw.label !== "string" || !tw.label.trim()) continue;
      if (tw.kind !== "range" && tw.kind !== "color" && tw.kind !== "select") continue;
      if (typeof tw.value !== "string" && typeof tw.value !== "number") continue;
      const options = Array.isArray(tw.options)
        ? tw.options
            .filter((o): o is { label: string; value: string } => !!o && typeof o === "object" && typeof (o as any).label === "string" && typeof (o as any).value === "string")
            .slice(0, 20)
        : undefined;
      tweaks.push({
        var: tw.var,
        label: tw.label.trim().slice(0, 60),
        kind: tw.kind,
        value: tw.value,
        ...(typeof tw.min === "number" && Number.isFinite(tw.min) ? { min: tw.min } : {}),
        ...(typeof tw.max === "number" && Number.isFinite(tw.max) ? { max: tw.max } : {}),
        ...(typeof tw.step === "number" && Number.isFinite(tw.step) && tw.step > 0 ? { step: tw.step } : {}),
        ...(typeof tw.unit === "string" ? { unit: tw.unit.slice(0, 12) } : {}),
        ...(options?.length ? { options } : {}),
      });
    }
  }

  return {
    ok: true,
    board: {
      schema: BOARD_SCHEMA,
      ...(typeof r.title === "string" && r.title.trim() ? { title: r.title.trim().slice(0, 160) } : {}),
      ...(r.theme === "light" || r.theme === "dark" ? { theme: r.theme } : {}),
      ...(tokensFile ? { tokensFile } : {}),
      artboards,
      ...(flows.length ? { flows } : {}),
      ...(tweaks.length ? { tweaks } : {}),
    },
  };
}
