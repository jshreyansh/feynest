import type { ActivityLevel, WorkdeskActivityDay } from "../../../shared/workdesk-activity";
import type { UsageBucket } from "../../types";

/**
 * Pure calculations and visual geometry for Feynest's monochrome "Usage in Ink"
 * redesign (art_qtfza4tl32 artboards 1–5).
 *
 * Zero DOM/React/Electron imports so both renderer components and Node unit
 * tests share one deterministic source of truth.
 */

export const INK_LEVEL_VARS = [
  "var(--ink-0)",
  "var(--ink-1)",
  "var(--ink-2)",
  "var(--ink-3)",
  "var(--ink-4)",
] as const;

/**
 * Option A ("Dots that grow") radii for a 17px reference cell (usage.js).
 * Scales proportionally with actual cell size.
 */
export const GROWING_DOT_BASE_CELL = 17;
export const GROWING_DOT_BASE_RADII = [1.3, 2.9, 4.6, 6.4, 8.3] as const;

export function dotRadiusForLevel(level: ActivityLevel, cellSize: number): number {
  const safeLevel = Math.max(0, Math.min(4, Math.round(level))) as ActivityLevel;
  const safeCell = Math.max(1, cellSize);
  return (GROWING_DOT_BASE_RADII[safeLevel] * safeCell) / GROWING_DOT_BASE_CELL;
}

export function inkVarForLevel(level: ActivityLevel): string {
  const safeLevel = Math.max(0, Math.min(4, Math.round(level))) as ActivityLevel;
  return INK_LEVEL_VARS[safeLevel];
}

/**
 * Computes how much of a quota reset window has elapsed (0..100%), used to
 * draw the upright time-elapsed pacing mark on 5-hour and 7-day limit bars.
 * Returns null when `resetsAt` is missing, invalid, or outside the window.
 */
export function computeQuotaElapsedPct(
  resetsAt: string | undefined,
  windowHours: number,
  nowMs: number = Date.now(),
): number | null {
  if (!resetsAt || !Number.isFinite(windowHours) || windowHours <= 0) return null;
  const resetMs = Date.parse(resetsAt);
  if (!Number.isFinite(resetMs)) return null;
  const windowMs = windowHours * 3_600_000;
  const remainingMs = resetMs - nowMs;
  if (remainingMs < 0 || remainingMs > windowMs) return null;
  const elapsed = ((windowMs - remainingMs) / windowMs) * 100;
  return Math.min(100, Math.max(0, Math.round(elapsed)));
}

/**
 * Amber (--status-warn) is the ONLY remaining color on Usage limit bars,
 * reserved strictly for limits that are nearly used up (>= 80%).
 */
export function isQuotaNearlyUsed(usedPct: number): boolean {
  return Number.isFinite(usedPct) && usedPct >= 80;
}

const NICE_SHEET_STEPS = [
  0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000,
] as const;

export function pickSheetStep(maxValue: number, maxSheets = 15): number {
  if (!Number.isFinite(maxValue) || maxValue <= 0) return 0;
  const safeMaxSheets = Math.max(1, Math.floor(maxSheets));
  const rawMinStep = maxValue / safeMaxSheets;
  for (const step of NICE_SHEET_STEPS) {
    if (step >= rawMinStep) return step;
  }
  const mag = Math.pow(10, Math.floor(Math.log10(rawMinStep)));
  for (const mult of [1, 2, 2.5, 5, 10]) {
    if (mult * mag >= rawMinStep) return mult * mag;
  }
  return Math.ceil(rawMinStep);
}

export function formatSheetStepUsd(step: number): string {
  if (!Number.isFinite(step) || step <= 0) return "$0";
  if (step >= 1 && Number.isInteger(step)) return `$${step}`;
  if (step >= 1) return `$${step.toFixed(2).replace(/\.?0+$/, "")}`;
  return `$${step.toFixed(2)}`;
}

export interface TimelineSheetSlot {
  slotIndex: number;
  hourStart: number;
  hourEnd: number;
  label: string;
  cost: number;
  calls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate5m: number;
  cacheCreate1h: number;
  sheets: number;
  isCurrent: boolean;
  isFuture: boolean;
}

export interface TimelineSheetsModel {
  slots: TimelineSheetSlot[];
  step: number;
  stepLabel: string;
  peakIndex: number;
  maxCost: number;
}

function formatHourSlotLabel(hourStart: number, hourEnd: number): string {
  return `${String(hourStart).padStart(2, "0")}:00-${String(hourEnd).padStart(2, "0")}:00`;
}

/**
 * Normalizes daily hourly/2-hour buckets into 12 two-hour stacked horizontal
 * sheet columns so height directly encodes fixed-dollar increments.
 */
export function buildTimelineSheets(
  buckets: ReadonlyArray<UsageBucket>,
  options?: {
    isToday?: boolean;
    currentHour?: number;
    maxSheets?: number;
  },
): TimelineSheetsModel {
  const isToday = options?.isToday ?? false;
  const currentHour = options?.currentHour ?? new Date().getHours();
  const maxSheets = options?.maxSheets ?? 15;

  const grouped: TimelineSheetSlot[] = Array.from({ length: 12 }, (_, idx) => {
    const hourStart = idx * 2;
    const hourEnd = hourStart + 2;
    return {
      slotIndex: idx,
      hourStart,
      hourEnd,
      label: formatHourSlotLabel(hourStart, hourEnd),
      cost: 0,
      calls: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheCreate5m: 0,
      cacheCreate1h: 0,
      sheets: 0,
      isCurrent: isToday && currentHour >= hourStart && currentHour < hourEnd,
      isFuture: isToday && hourStart > currentHour,
    };
  });

  for (const b of buckets) {
    const hour = Number.isFinite(b.hourStart) ? Math.max(0, Math.min(23, Math.floor(b.hourStart))) : 0;
    const idx = Math.floor(hour / 2);
    const slot = grouped[idx];
    if (!slot) continue;
    slot.cost += b.cost || 0;
    slot.calls += b.calls || 0;
    slot.input += b.input || 0;
    slot.output += b.output || 0;
    slot.cacheRead += b.cacheRead || 0;
    slot.cacheCreate5m += b.cacheCreate5m || 0;
    slot.cacheCreate1h += b.cacheCreate1h || 0;
  }

  let maxCost = 0;
  let peakIndex = -1;
  for (let i = 0; i < grouped.length; i++) {
    if (grouped[i].cost > maxCost) {
      maxCost = grouped[i].cost;
      peakIndex = i;
    }
  }

  const step = pickSheetStep(maxCost, maxSheets);
  if (step > 0) {
    for (const slot of grouped) {
      if (slot.cost > 0) {
        slot.sheets = Math.max(1, Math.min(maxSheets, Math.round(slot.cost / step)));
      }
    }
  }

  return {
    slots: grouped,
    step,
    stepLabel: step > 0 ? `One line is ${formatSheetStepUsd(step)}` : "",
    peakIndex,
    maxCost,
  };
}

/**
 * Resolves a raw model identifier or provider name to a built-in agent harness
 * icon key so Usage lists show real logos rather than decorative colors.
 */
export function inferModelHarness(
  modelOrProvider: string,
): "claude" | "codex" | "antigravity" | "opencode" | null {
  const m = modelOrProvider.trim().toLowerCase();
  if (!m) return null;
  if (m.startsWith("opencode:") || m === "opencode") return "opencode";
  if (m.startsWith("antigravity:") || m === "antigravity" || m.includes("gemini")) {
    return "antigravity";
  }
  if (
    m === "claude" ||
    m.startsWith("claude-") ||
    m.includes("opus") ||
    m.includes("sonnet") ||
    m.includes("haiku")
  ) {
    return "claude";
  }
  if (
    m === "codex" ||
    m.includes("codex") ||
    m.startsWith("gpt-") ||
    m.startsWith("gpt ") ||
    /^o[134]([-.\s]|$)/.test(m)
  ) {
    return "codex";
  }
  return null;
}

export type WeekCardHarness = "claude" | "codex" | "antigravity" | "opencode" | "kimi";

/**
 * Resolves a WeekShareSlice's family/label to a built-in agent icon key for the
 * frosted header pill and breakdown labels on the Share your week card.
 */
export function inferWeekSliceHarness(slice: {
  family?: string;
  label?: string;
}): WeekCardHarness | null {
  for (const raw of [slice.family ?? "", slice.label ?? ""]) {
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed) continue;
    if (trimmed.includes("kimi")) return "kimi";
    const inferred = inferModelHarness(trimmed);
    if (inferred) return inferred;
  }
  return null;
}

/**
 * Collects unique agent harness keys in slice priority order (largest share first)
 * for the unified frosted `[logos | date]` capsule on the Share week card.
 */
export function collectWeekCardHarnesses(
  slices: ReadonlyArray<{ family?: string; label?: string }>,
): WeekCardHarness[] {
  const seen = new Set<WeekCardHarness>();
  const out: WeekCardHarness[] = [];
  for (const slice of slices) {
    const harness = inferWeekSliceHarness(slice);
    if (harness && !seen.has(harness)) {
      seen.add(harness);
      out.push(harness);
    }
  }
  return out;
}

export type WeekCardTheme = "dark" | "light";

export interface WeekCardPalette {
  bg: string;
  border: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  badgeBg: string;
  badgeBorder: string;
  badgeSep: string;
  rule: string;
  dotShadow: string;
  inks: readonly [string, string, string, string, string];
}

/**
 * Option A · Fluted Glass & Light (Refined) palettes (art_qtfza4tl32 v6 05-week).
 * Solid opaque stepped dot inks + frosted capsule surfaces calibrated to stay
 * legible over the architectural fluted-glass backdrop in both themes.
 */
export const WEEK_CARD_PALETTES: Record<WeekCardTheme, WeekCardPalette> = {
  dark: {
    bg: "#0c0c0b",
    border: "rgba(255, 255, 255, 0.14)",
    textPrimary: "#f5f4f0",
    textSecondary: "#d2cec7",
    textMuted: "#a39f98",
    badgeBg: "rgba(12, 12, 11, 0.74)",
    badgeBorder: "rgba(255, 255, 255, 0.16)",
    badgeSep: "rgba(255, 255, 255, 0.16)",
    rule: "rgba(255, 255, 255, 0.14)",
    dotShadow: "rgba(0, 0, 0, 0.92)",
    inks: ["#55524c", "#827e76", "#b1aca4", "#dad6ce", "#ffffff"],
  },
  light: {
    bg: "#f7f6f2",
    border: "rgba(24, 22, 20, 0.14)",
    textPrimary: "#181614",
    textSecondary: "#494540",
    textMuted: "#6b655e",
    badgeBg: "rgba(250, 249, 246, 0.82)",
    badgeBorder: "rgba(24, 22, 20, 0.12)",
    badgeSep: "rgba(24, 22, 20, 0.14)",
    rule: "rgba(24, 22, 20, 0.12)",
    dotShadow: "rgba(255, 255, 255, 0.92)",
    inks: ["#c4c0b7", "#969188", "#666159", "#37342f", "#141210"],
  },
};

export type WeekCardSliceTexture = "dots" | "solid" | "lines" | "mid";

export const WEEK_CARD_SLICE_TEXTURES: readonly WeekCardSliceTexture[] = [
  "dots",
  "solid",
  "lines",
  "mid",
];

export interface WeekCardDotCell {
  week: number;
  day: number;
  dateStr: string;
  level: ActivityLevel;
}

function toLocalDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseDateKeySafe(dateStr: string): Date {
  const parts = dateStr.split("-").map(Number);
  if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
    return new Date(parts[0], parts[1] - 1, parts[2]);
  }
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/**
 * Builds an 18-week (Sun–Sat) growing-dot matrix ending on `endDate` for the
 * monochrome Share week PNG card (artboard 5).
 */
export function buildWeekCardDotMatrix({
  endDate,
  activityDays,
  dailyDots,
  weeks = 18,
}: {
  endDate: string;
  activityDays?: Record<string, Pick<WorkdeskActivityDay, "levels">>;
  dailyDots?: ReadonlyArray<{ date: string; level: ActivityLevel }>;
  weeks?: number;
}): { weeks: number; cells: WeekCardDotCell[] } {
  const end = parseDateKeySafe(endDate);
  const endKey = toLocalDateKey(end);
  const fallbackLevels = new Map<string, ActivityLevel>();
  if (dailyDots) {
    for (const dot of dailyDots) {
      fallbackLevels.set(dot.date, dot.level);
    }
  }

  const safeWeeks = Math.max(1, Math.floor(weeks));
  const start = new Date(end.getFullYear(), end.getMonth(), end.getDate());
  start.setDate(start.getDate() - start.getDay() - (safeWeeks - 1) * 7);

  const cells: WeekCardDotCell[] = [];
  for (let week = 0; week < safeWeeks; week++) {
    for (let day = 0; day < 7; day++) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + week * 7 + day);
      const dateStr = toLocalDateKey(d);
      if (dateStr > endKey) continue;
      const level: ActivityLevel =
        activityDays?.[dateStr]?.levels?.all ?? fallbackLevels.get(dateStr) ?? 0;
      cells.push({ week, day, dateStr, level });
    }
  }

  return { weeks: safeWeeks, cells };
}
