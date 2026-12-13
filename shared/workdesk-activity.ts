/**
 * Pure Workdesk Activity, Streak & Share-Card calculations.
 *
 * Zero Node or Electron imports so renderer, main process, and unit tests
 * share one canonical definition of "Workdesk Momentum" — built for creators,
 * founders, researchers, and engineers rather than git-commit-only tracking.
 */

export type WorkdeskActivityMetric = "all" | "sessions" | "tasks" | "tokens" | "cost";

export type ActivityLevel = 0 | 1 | 2 | 3 | 4;

export interface WorkdeskActivityLevels {
  all: ActivityLevel;
  sessions: ActivityLevel;
  tasks: ActivityLevel;
  tokens: ActivityLevel;
  cost: ActivityLevel;
}

export interface WorkdeskActivityDay {
  /** Local calendar date YYYY-MM-DD. */
  date: string;
  /** Distinct agent sessions active on this day. */
  sessions: number;
  /** Model turns / assistant calls recorded on this day. */
  turns: number;
  /** Estimated active agent work duration in milliseconds. */
  agentMs: number;
  /** Maximum number of concurrent agent sessions active at the same moment. */
  peakAgents: number;
  /** Tasks moved to done on this day. */
  tasksDone: number;
  /** Tasks created, tried, or updated on this day. */
  tasksTouched: number;
  /** Memory notes, journal entries, and episodes created/updated on this day. */
  notesAndArtifacts: number;
  /** Total tokens across all connected accounts & harnesses. */
  tokens: number;
  /** API-equivalent USD value across all connected accounts & harnesses. */
  cost: number;
  /** Composite "Builder Pulse" score combining all workdesk signals. */
  score: number;
  /** Quartile-based 0..4 intensity levels per metric lens. */
  levels: WorkdeskActivityLevels;
}

export interface WorkdeskStreaks {
  /** Number of days with any workdesk activity in the window. */
  activeDays: number;
  /** Consecutive active days ending today (or yesterday if today hasn't started yet). */
  current: number;
  /** Longest consecutive run of active days in the window. */
  longest: number;
  /** Most recent active YYYY-MM-DD date, or null if none. */
  lastActiveDate: string | null;
}

export interface WorkdeskActivityTotals {
  sessions: number;
  turns: number;
  agentMs: number;
  peakAgents: number;
  tasksDone: number;
  notesAndArtifacts: number;
  tokens: number;
  cost: number;
}

export interface WorkdeskActivitySummary {
  spanDays: number;
  startDate: string;
  endDate: string;
  days: Record<string, WorkdeskActivityDay>;
  streaks: WorkdeskStreaks;
  totals: WorkdeskActivityTotals;
}

export interface WeekShareSlice {
  label: string;
  family: string;
  percent: number;
  tokens: number;
  cost: number;
  color: string;
}

export interface WeekShareCardData {
  startDate: string;
  endDate: string;
  rangeLabel: string;
  daysInWindow: number;
  activeDaysInWeek: number;
  streaks: WorkdeskStreaks;
  sessions: number;
  turns: number;
  tasksDone: number;
  notesAndArtifacts: number;
  agentMs: number;
  peakAgents: number;
  tokens: number;
  cost: number;
  slices: WeekShareSlice[];
  dailyDots: Array<{ date: string; level: ActivityLevel; score: number }>;
}

export interface TimeSpan {
  startMs: number;
  endMs: number;
}

/**
 * Estimates active work spans for a single session from its message timestamps.
 *
 * Consecutive timestamps separated by <= `maxGapMs` (default 90s) merge into
 * one continuous burst; each burst ends `minTurnMs` (default 15s) after its
 * last timestamp so active agent work time and concurrent parallel peaks reflect
 * real simultaneous execution rather than sequential tab-switching.
 */
export function estimateSessionSpans(
  timestampsMs: readonly number[],
  maxGapMs = 90_000,
  minTurnMs = 15_000,
): TimeSpan[] {
  const valid = timestampsMs.filter((t) => Number.isFinite(t) && t > 0).sort((a, b) => a - b);
  if (valid.length === 0) return [];

  const spans: TimeSpan[] = [];
  let start = valid[0];
  let prev = valid[0];

  for (let i = 1; i < valid.length; i++) {
    const t = valid[i];
    if (t - prev <= maxGapMs) {
      prev = t;
    } else {
      spans.push({ startMs: start, endMs: Math.max(prev + minTurnMs, start + minTurnMs) });
      start = t;
      prev = t;
    }
  }
  spans.push({ startMs: start, endMs: Math.max(prev + minTurnMs, start + minTurnMs) });
  return spans;
}

/**
 * Computes the maximum number of overlapping spans at any instant using a
 * sweep-line algorithm. A span that ends at `t` closes before another that
 * starts at `t` (non-overlapping boundary).
 */
export function computePeakParallel(spans: readonly TimeSpan[]): number {
  if (spans.length === 0) return 0;
  const edges: Array<[number, number]> = [];
  for (const s of spans) {
    if (!Number.isFinite(s.startMs) || !Number.isFinite(s.endMs)) continue;
    const end = Math.max(s.startMs, s.endMs);
    edges.push([s.startMs, 1]);
    edges.push([end, -1]);
  }
  // Sort by timestamp ascending; at equal timestamps process -1 (close) before +1 (open).
  edges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  let open = 0;
  let peak = 0;
  for (const [, delta] of edges) {
    open += delta;
    if (open > peak) peak = open;
  }
  return peak;
}

/**
 * Sums total active duration across a list of spans (clamping negative spans to 0).
 */
export function sumSpanDurationMs(spans: readonly TimeSpan[]): number {
  let total = 0;
  for (const s of spans) {
    if (Number.isFinite(s.startMs) && Number.isFinite(s.endMs) && s.endMs > s.startMs) {
      total += s.endMs - s.startMs;
    }
  }
  return total;
}

/**
 * Computes the composite "Workdesk Builder Pulse" score for a single day.
 * Any genuine creator/builder signal (agent collaboration, finishing or moving
 * tasks, capturing notes/episodes, or deep agent work time) makes the day active.
 */
export function computeBuilderScore(day: {
  sessions: number;
  tasksDone: number;
  tasksTouched: number;
  notesAndArtifacts: number;
  agentMs: number;
  tokens: number;
}): number {
  const hasAnySignal =
    day.sessions > 0 ||
    day.tasksDone > 0 ||
    day.tasksTouched > 0 ||
    day.notesAndArtifacts > 0 ||
    day.agentMs > 0 ||
    day.tokens > 0;
  if (!hasAnySignal) return 0;

  const sessionPts = day.sessions * 3;
  const taskDonePts = day.tasksDone * 5;
  const taskTouchPts = Math.min(8, day.tasksTouched) * 1.25;
  const notePts = Math.min(12, day.notesAndArtifacts) * 2;
  const timePts = Math.min(24, Math.round(day.agentMs / 300_000)); // 1 pt per 5 active mins, capped
  const tokenBonus = day.tokens > 0 ? 1 : 0;

  return Math.round((sessionPts + taskDonePts + taskTouchPts + notePts + timePts + tokenBonus) * 10) / 10;
}

/**
 * Assigns 0..4 intensity levels across a series using positive-value quartiles
 * (p25 / p50 / p75) so a single extreme spike day never washes out normal
 * productive days.
 */
export function computeQuartileLevels(values: readonly number[]): ActivityLevel[] {
  const positives = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (positives.length === 0) {
    return values.map(() => 0);
  }
  const quantiles = [0.25, 0.5, 0.75].map((q) => {
    const idx = Math.min(positives.length - 1, Math.floor(q * positives.length));
    return positives[idx];
  });

  return values.map((v) => {
    if (!Number.isFinite(v) || v <= 0) return 0;
    let above = 0;
    for (const q of quantiles) {
      if (v > q) above += 1;
    }
    return Math.min(4, 1 + above) as ActivityLevel;
  });
}

function dateKeyToEpochDay(dateStr: string): number {
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return Number.NaN;
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

/**
 * Computes active-day count, longest streak, and current running streak.
 *
 * Grace rule: if today has no activity yet, the current streak is still alive
 * through yesterday so it doesn't show "0" every morning before you start work.
 */
export function computeWorkdeskStreaks(
  activeDateStrings: readonly string[],
  todayDateStr: string,
): WorkdeskStreaks {
  const todayEpoch = dateKeyToEpochDay(todayDateStr);
  const uniqueDays = Array.from(
    new Set(
      activeDateStrings
        .map((d) => ({ str: d, day: dateKeyToEpochDay(d) }))
        .filter((x) => Number.isFinite(x.day) && x.day <= todayEpoch)
        .map((x) => x.day),
    ),
  ).sort((a, b) => a - b);

  if (uniqueDays.length === 0) {
    return { activeDays: 0, current: 0, longest: 0, lastActiveDate: null };
  }

  let longest = 0;
  let run = 0;
  for (let i = 0; i < uniqueDays.length; i++) {
    if (i > 0 && uniqueDays[i] === uniqueDays[i - 1] + 1) {
      run += 1;
    } else {
      run = 1;
    }
    if (run > longest) longest = run;
  }

  const lastEpoch = uniqueDays[uniqueDays.length - 1];
  let current = 0;
  if (lastEpoch === todayEpoch || lastEpoch === todayEpoch - 1) {
    let expected = lastEpoch;
    for (let i = uniqueDays.length - 1; i >= 0; i--) {
      if (uniqueDays[i] === expected) {
        current += 1;
        expected -= 1;
      } else {
        break;
      }
    }
  }

  const lastDate = new Date(lastEpoch * 86_400_000);
  const lastActiveDate = `${lastDate.getUTCFullYear()}-${String(lastDate.getUTCMonth() + 1).padStart(2, "0")}-${String(lastDate.getUTCDate()).padStart(2, "0")}`;

  return {
    activeDays: uniqueDays.length,
    current,
    longest,
    lastActiveDate,
  };
}

/**
 * Classifies a raw model identifier into a clean human family label + signature
 * color for the Shareable Week Card stacked bar.
 */
export function classifyModelFamily(rawModel: string): {
  family: string;
  label: string;
  color: string;
} {
  const m = rawModel.trim().toLowerCase();
  if (m.includes("opus")) {
    return { family: "claude-opus", label: "Claude Opus", color: "#d47452" };
  }
  if (m.includes("sonnet")) {
    return { family: "claude-sonnet", label: "Claude Sonnet", color: "#de956a" };
  }
  if (m.includes("haiku")) {
    return { family: "claude-haiku", label: "Claude Haiku", color: "#e8b892" };
  }
  if (m.includes("claude")) {
    return { family: "claude", label: "Claude", color: "#d47452" };
  }
  if (m.includes("gpt-5") || m.includes("codex") || m.includes("o3") || m.includes("o4") || m.includes("gpt-")) {
    return { family: "codex", label: "OpenAI / Codex", color: "#5db39e" };
  }
  if (m.includes("gemini") || m.startsWith("antigravity:")) {
    return { family: "gemini", label: "Gemini", color: "#d8b263" };
  }
  if (m.includes("kimi")) {
    return { family: "kimi", label: "Kimi", color: "#c4b7a6" };
  }
  if (m.includes("deepseek")) {
    return { family: "deepseek", label: "DeepSeek", color: "#8fa69c" };
  }
  if (m.includes("qwen")) {
    return { family: "qwen", label: "Qwen", color: "#b88c6c" };
  }
  return { family: "other", label: "Other", color: "#6c6862" };
}

/**
 * Builds clean stacked-bar slices (top <=5 families >= 3%, remainder rolled into
 * "Other") whose integer percentages always sum to 100.
 */
export function buildWeekShareSlices(
  modelTotals: ReadonlyArray<{ model: string; tokens: number; cost: number }>,
): WeekShareSlice[] {
  const byFamily = new Map<
    string,
    { family: string; label: string; color: string; tokens: number; cost: number }
  >();

  for (const item of modelTotals) {
    if (item.tokens <= 0 && item.cost <= 0) continue;
    const meta = classifyModelFamily(item.model);
    const existing = byFamily.get(meta.family);
    if (existing) {
      existing.tokens += item.tokens;
      existing.cost += item.cost;
    } else {
      byFamily.set(meta.family, { ...meta, tokens: item.tokens, cost: item.cost });
    }
  }

  const ranked = [...byFamily.values()].sort((a, b) => b.tokens - a.tokens || b.cost - a.cost);
  const grandTokens = ranked.reduce((acc, item) => acc + item.tokens, 0);
  if (grandTokens <= 0) return [];

  const kept: typeof ranked = [];
  let otherTokens = 0;
  let otherCost = 0;

  for (const item of ranked) {
    const share = (item.tokens / grandTokens) * 100;
    if (item.family !== "other" && kept.length < 5 && share >= 3) {
      kept.push(item);
    } else {
      otherTokens += item.tokens;
      otherCost += item.cost;
    }
  }
  if (otherTokens > 0) {
    kept.push({
      family: "other",
      label: "Other",
      color: "#6c6862",
      tokens: otherTokens,
      cost: otherCost,
    });
  }

  // Largest-remainder integer percentage rounding so slices sum to 100%.
  const exact = kept.map((k) => (k.tokens / grandTokens) * 100);
  const floors = exact.map((e) => Math.floor(e));
  let remainder = 100 - floors.reduce((a, b) => a + b, 0);
  const order = exact
    .map((e, i) => ({ i, frac: e - floors[i] }))
    .sort((a, b) => b.frac - a.frac);
  for (let k = 0; k < remainder && k < order.length; k++) {
    floors[order[k].i] += 1;
  }

  return kept
    .map((item, i) => ({
      label: item.label,
      family: item.family,
      percent: floors[i],
      tokens: item.tokens,
      cost: item.cost,
      color: item.color,
    }))
    .filter((s) => s.percent > 0);
}

/**
 * Formats milliseconds into crisp human-readable duration (e.g. "4h 18m", "42m", "<1m").
 */
export function formatAgentDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0m";
  const mins = Math.round(ms / 60_000);
  if (mins < 1) return "<1m";
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}
