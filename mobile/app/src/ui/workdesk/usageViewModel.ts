import {
  formatAsOfLabel,
  formatLocalDateKey,
  formatUsageDeviceScopeLabel,
  shiftDateKey,
  type DeviceUsageBreakdownEntry,
  type MergedDeviceAccountEntry,
  type MergedDeviceQuotaEntry,
  type MergedDeviceUsageV1,
  type UsageRelayBucketV1,
  type UsageRelayPeriod,
  type UsageRelayQuotaProviderId,
  type UsageRelayWindowV1,
} from "../../../../../shared/usage-relay";
import type { DeviceSummary } from "../../link/multiHostManager";

export type MobileUsagePeriod = Exclude<UsageRelayPeriod, "custom">;

export function formatMobileCost(cost: number): string {
  if (!Number.isFinite(cost) || cost <= 0) return "$0.00";
  return cost >= 1 ? `$${cost.toFixed(2)}` : `$${cost.toFixed(3)}`;
}

export function formatMobileTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000_000) return `${(tokens / 1_000_000_000).toFixed(1)}B`;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return String(Math.round(tokens));
}

/** A model's name as its maker writes it: "Opus 5.6", "Gemini 4 Neon High", "GPT-5.4 Codex". */
export function formatMobileModelName(model: string): string {
  const long = /\[1m\]/i.test(model);
  const bare = model
    .replace(/^(antigravity|opencode):/i, "")
    .replace(/^.*\//, "")
    .replace(/\[1m\]/i, "")
    .replace(/[-@]\d{8}$/, "")
    .replace(/[()<>]/g, " ")
    .replace(/^\s*claude[-\s]+/i, "");
  const words: string[] = [];
  let afterNumber = false;
  for (const word of bare.split(/[-_\s]+/).filter(Boolean)) {
    // "4-6" is a version, 4.6.
    const digits = /^\d{1,2}$/.test(word);
    if (digits && afterNumber) words[words.length - 1] += `.${word}`;
    else if (/^gpt$/i.test(word)) words.push("GPT");
    else if (words[words.length - 1] === "GPT" && /^\d/.test(word)) words[words.length - 1] = `GPT-${word}`;
    else words.push(/^o\d/.test(word) ? word : word.charAt(0).toUpperCase() + word.slice(1));
    afterNumber = digits;
  }
  // Older Claude names put the version first: "claude-3-5-sonnet".
  if (words.length > 1 && /^[\d.]+$/.test(words[0]) && /^(Opus|Sonnet|Haiku)$/.test(words[1])) words.splice(0, 2, words[1], words[0]);
  return `${words.join(" ") || model}${long ? " (1M)" : ""}`;
}

/** Whose mark goes beside a model: the agent that ran it. */
export function agentForModel(model: string): string {
  if (/^opencode:/i.test(model)) return "opencode";
  if (/^antigravity:|gemini/i.test(model)) return "antigravity";
  if (/claude|opus|sonnet|haiku|fable/i.test(model)) return "claude";
  if (/gpt|codex|^o\d/i.test(model)) return "codex";
  return "terminal";
}

export function formatQuotaProviderTitle(provider: UsageRelayQuotaProviderId): string {
  switch (provider) {
    case "claude":
      return "Claude";
    case "codex":
      return "Codex";
    case "antigravity":
      return "Antigravity";
  }
}

export function formatMobileUsageScopePill(
  devices: readonly Pick<DeviceSummary, "macId" | "displayName">[],
  selectedHostIds: readonly string[],
): string {
  return formatUsageDeviceScopeLabel(
    devices.map((d) => ({ hostId: d.macId, hostName: d.displayName })),
    selectedHostIds,
  );
}

export function describeDeviceUsageStatus(
  dev: Pick<DeviceUsageBreakdownEntry, "online" | "status" | "asOfLabel" | "capturedAt">,
  now?: Date,
): { label: string; tone: "ok" | "warn" | "muted" } {
  if (dev.online && dev.status === "live") {
    return { label: "Live", tone: "ok" };
  }
  if (dev.status === "cached") {
    return {
      label: dev.asOfLabel ?? formatAsOfLabel(dev.capturedAt, { now }) ?? "Cached",
      tone: "warn",
    };
  }
  return { label: dev.asOfLabel ?? "Offline", tone: "muted" };
}

export function isAnyUsageLoading(devices: readonly DeviceSummary[], period: MobileUsagePeriod): boolean {
  for (const dev of devices) {
    for (const [key, entry] of Object.entries(dev.usageByRange)) {
      if (key.startsWith(`${period}:`) && entry.loading) return true;
    }
  }
  return false;
}

export function summarizeUsageHeadline(merged: MergedDeviceUsageV1): string {
  if (merged.totals.cost <= 0 && merged.totals.totalTokens <= 0) {
    return "No activity recorded yet";
  }
  const devPart =
    merged.devices.length > 1
      ? `${merged.devices.length} devices`
      : merged.devices[0]?.hostName ?? "1 device";
  return `${formatMobileCost(merged.totals.cost)} · ${formatMobileTokens(merged.totals.totalTokens)} tokens · ${devPart}`;
}

export function groupQuotasByDevice(
  quotas: readonly MergedDeviceQuotaEntry[],
): Array<{ hostId: string; hostName: string; entries: MergedDeviceQuotaEntry[] }> {
  const byHost = new Map<string, { hostId: string; hostName: string; entries: MergedDeviceQuotaEntry[] }>();
  for (const q of quotas) {
    const existing = byHost.get(q.hostId);
    if (existing) {
      existing.entries.push(q);
    } else {
      byHost.set(q.hostId, { hostId: q.hostId, hostName: q.hostName, entries: [q] });
    }
  }
  return [...byHost.values()];
}

// ── Whether there's anything to show ───────────────────────────

/** Numbers have come for this range from at least one device, even if they add up to nothing. */
export const hasUsageNumbers = (merged: MergedDeviceUsageV1): boolean => merged.devices.some((d) => d.capturedAt !== null);

/**
 * Something is on its way, so its place is held rather than filled with zeros: a device is
 * connecting, or it's awake and either hasn't been asked yet or hasn't answered.
 */
export function isUsageOnItsWay(devices: readonly DeviceSummary[], period: MobileUsagePeriod, what: "numbers" | "activity" = "numbers"): boolean {
  return devices.some((dev) => {
    if (dev.connection.kind === "connecting") return true;
    if (!dev.online) return false;
    const asked = Object.entries(dev.usageByRange).filter(([key, u]) => key.startsWith(`${period}:`) && (u.loading || u.activityLoading !== undefined)).map(([, u]) => u);
    return asked.length === 0 || asked.some((u) => u.loading || (what === "activity" && u.activityLoading));
  });
}

// ── Accounts ───────────────────────────────────────────────────

export type UsageTone = "ok" | "warn" | "bad" | "muted";

export interface LimitRow {
  label: "5h" | "7d";
  /** How much is left, 0..100. Null once the window has started over: nothing newer is known. */
  leftPct: number | null;
  resets: string | null;
  tone: UsageTone;
}

export interface AccountRow {
  key: string;
  agent: string;
  name: string;
  plan: string | null;
  /** Email and organization, when they add something to the name. */
  who: string | null;
  status: { label: string; tone: UsageTone };
  isDefault: boolean;
  limits: LimitRow[];
  groups: Array<{ name: string; limits: LimitRow[] }>;
  /** The devices it's signed in on. */
  hosts: string[];
  /** "As of 14:02", when the limits aren't from just now. */
  asOf: string | null;
}

/** Time until a window starts over: "42m", "2h 14m", "3d 4h". */
export function formatCountdown(ms: number): string {
  const mins = Math.max(1, Math.ceil(ms / 60_000));
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return mins % 60 ? `${hours}h ${mins % 60}m` : `${hours}h`;
  return hours % 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : `${Math.floor(hours / 24)}d`;
}

function limitRow(label: "5h" | "7d", w: UsageRelayWindowV1 | undefined, now: number): LimitRow[] {
  if (!w) return [];
  const left = w.resetsAt ? Date.parse(w.resetsAt) - now : null;
  if (left !== null && left <= 0) return [{ label, leftPct: null, resets: null, tone: "muted" }];
  const leftPct = Math.max(0, 100 - w.usedPct);
  return [{ label, leftPct, resets: left === null ? null : formatCountdown(left), tone: leftPct <= 5 ? "bad" : leftPct <= 20 ? "warn" : "ok" }];
}

const limitRows = (a: { fiveHour?: UsageRelayWindowV1; sevenDay?: UsageRelayWindowV1 }, now: number): LimitRow[] => [
  ...limitRow("5h", a.fiveHour, now),
  ...limitRow("7d", a.sevenDay, now),
];

function accountStatus(a: Pick<MergedDeviceAccountEntry, "status" | "rateLimited">): AccountRow["status"] {
  switch (a.status) {
    case "signed_out": return { label: "Signed out", tone: "muted" };
    case "expired": return { label: "Sign in again", tone: "bad" };
    case "rate_limited": return { label: "At its limit", tone: "bad" };
    case "near_limit": return { label: "Near its limit", tone: "warn" };
    case "api_key_mode": return { label: "API key", tone: "ok" };
    case "connected": return a.rateLimited ? { label: "At its limit", tone: "bad" } : { label: "Connected", tone: "ok" };
    default: return { label: "Not checked", tone: "muted" };
  }
}

const usable = (a: MergedDeviceAccountEntry) => a.status !== "signed_out" && a.status !== "expired";

/**
 * Every account across the devices. One signed in on several is a single row, since its limits are
 * the account's; a device that doesn't have it working keeps its own row.
 */
export function buildAccountRows(merged: Pick<MergedDeviceUsageV1, "accounts" | "quotas">, now: Date): AccountRow[] {
  const at = now.getTime();
  const same = new Map<string, MergedDeviceAccountEntry[]>();
  for (const a of merged.accounts) {
    const key = a.email && usable(a) ? `${a.harness}|${a.email.toLowerCase()}|${a.orgName ?? ""}` : `${a.hostId}|${a.id}`;
    same.set(key, [...(same.get(key) ?? []), a]);
  }
  const rows = [...same].map(([key, list]): AccountRow => {
    const a = [...list].sort((x, y) => (y.fetchedAt ?? 0) - (x.fetchedAt ?? 0))[0];
    const who = [a.email, a.orgName].filter((w): w is string => Boolean(w) && w !== a.label && !(a.email && w !== a.email && w!.includes(a.email)));
    const limits = limitRows(a, at);
    return {
      key,
      agent: a.harness,
      name: a.label,
      plan: a.planTier ?? null,
      who: who.join(" · ") || null,
      status: accountStatus(a),
      isDefault: list.some((x) => Boolean(x.isDefault)),
      limits,
      groups: (a.groups ?? []).map((g) => ({ name: g.name, limits: limitRows(g, at) })).filter((g) => g.limits.length > 0),
      hosts: [...new Set(list.map((x) => x.hostName))],
      asOf: a.stale && limits.length > 0 ? formatAsOfLabel(a.fetchedAt ? new Date(a.fetchedAt).toISOString() : a.asOf ?? null, { now }) : null,
    };
  });
  // A Mac from before accounts were sent gives one set of limits per agent.
  const told = new Set(merged.accounts.map((a) => a.hostId));
  for (const q of merged.quotas) {
    if (told.has(q.hostId)) continue;
    const limits = limitRows({
      ...(q.fiveHourPct === undefined ? {} : { fiveHour: { usedPct: q.fiveHourPct, resetsAt: q.fiveHourResetsAt } }),
      ...(q.sevenDayPct === undefined ? {} : { sevenDay: { usedPct: q.sevenDayPct, resetsAt: q.sevenDayResetsAt } }),
    }, at);
    rows.push({
      key: `${q.hostId}|${q.provider}|${q.label ?? ""}`,
      agent: q.provider,
      name: q.label ?? formatQuotaProviderTitle(q.provider),
      plan: null,
      who: null,
      status: accountStatus({ status: "connected", rateLimited: q.rateLimited }),
      isDefault: false,
      limits,
      groups: [],
      hosts: [q.hostName],
      asOf: q.stale ? formatAsOfLabel(new Date(q.fetchedAt).toISOString(), { now }) : null,
    });
  }
  return rows;
}

// ── Activity ───────────────────────────────────────────────────

export interface HeatmapCell {
  date: string;
  tokens: number;
  cost: number;
  /** 0 is nothing that day; 1 to 4 is how busy it was beside the others. */
  level: 0 | 1 | 2 | 3 | 4;
  /** Later this week, or before what the devices send. */
  outside: boolean;
}

export interface HeatmapGrid {
  /** Weeks from oldest to newest, each Sunday to Saturday. */
  weeks: HeatmapCell[][];
  /** Where each month starts, by week. */
  months: Array<{ week: number; label: string }>;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const localDate = (key: string): Date => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
};

export function buildHeatmapGrid(heatmap: Readonly<Record<string, { tokens: number; cost: number }>>, now: Date, weekCount = 13): HeatmapGrid {
  const today = formatLocalDateKey(now);
  const first = shiftDateKey(today, -now.getDay() - (weekCount - 1) * 7);
  const oldestSent = shiftDateKey(today, -89);
  const busy = Object.entries(heatmap).filter(([d, v]) => d >= first && d <= today && v.tokens > 0).map(([, v]) => v.tokens).sort((a, b) => a - b);
  const levelOf = (tokens: number): HeatmapCell["level"] => {
    if (tokens <= 0) return 0;
    // By rank, so one huge day doesn't wash out the rest.
    const below = busy.filter((t) => t <= tokens).length;
    return Math.max(1, Math.min(4, Math.ceil((below / busy.length) * 4))) as HeatmapCell["level"];
  };
  const weeks = Array.from({ length: weekCount }, (_, w) =>
    Array.from({ length: 7 }, (_, d): HeatmapCell => {
      const date = shiftDateKey(first, w * 7 + d);
      const value = heatmap[date];
      return { date, tokens: value?.tokens ?? 0, cost: value?.cost ?? 0, level: levelOf(value?.tokens ?? 0), outside: date > today || date < oldestSent };
    }),
  );
  const months: HeatmapGrid["months"] = [];
  weeks.forEach((week, w) => {
    const month = localDate(week[0].date).getMonth();
    const before = w > 0 ? localDate(weeks[w - 1][0].date).getMonth() : -1;
    if (month === before) return;
    // Two labels a week apart would run into each other.
    if (months.length > 0 && w - months[months.length - 1].week < 2) months.pop();
    months.push({ week: w, label: MONTHS[month] });
  });
  return { weeks, months };
}

export function formatDayLabel(date: string, now: Date): string {
  const today = formatLocalDateKey(now);
  if (date === today) return "Today";
  if (date === shiftDateKey(today, -1)) return "Yesterday";
  const d = localDate(date);
  return `${WEEKDAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

// ── Trend ──────────────────────────────────────────────────────

export interface TrendPoint {
  label: string;
  cost: number;
  tokens: number;
}

/** The range hour by hour or day by day, quiet ones included, up to now. */
export function buildTrend(buckets: readonly UsageRelayBucketV1[], period: MobileUsagePeriod, now: Date): TrendPoint[] {
  const byKey = new Map(buckets.map((b) => [b.key, b]));
  const point = (key: string, label: string): TrendPoint => {
    const b = byKey.get(key);
    return { label, cost: b?.cost ?? 0, tokens: b ? b.input + b.output + b.cacheRead + b.cacheCreate5m + b.cacheCreate1h : 0 };
  };
  if (period === "today") {
    // A device further east can be some hours ahead of this phone.
    const last = Math.max(now.getHours(), ...buckets.map((b) => b.hourStart ?? 0));
    return Array.from({ length: last + 1 }, (_, h) => point(`h:${String(h).padStart(2, "0")}`, `${String(h).padStart(2, "0")}:00`));
  }
  const days = period === "7d" ? 7 : 30;
  const today = formatLocalDateKey(now);
  return Array.from({ length: days }, (_, i) => {
    const date = shiftDateKey(today, i - days + 1);
    return point(date, formatDayLabel(date, now));
  });
}

/** SVG paths for a trend in a box: its line, and the area under it. */
export function trendPaths(points: readonly TrendPoint[], width: number, height: number, pad = 3): { line: string; area: string; end: { x: number; y: number } } | null {
  if (points.length === 0 || width <= 0) return null;
  const peak = Math.max(...points.map((p) => p.cost));
  const x = (i: number) => (points.length === 1 ? width - pad : pad + (i / (points.length - 1)) * (width - pad * 2));
  const y = (cost: number) => height - pad - (peak > 0 ? cost / peak : 0) * (height - pad * 2);
  const at = points.map((p, i) => `${x(i).toFixed(1)},${y(p.cost).toFixed(1)}`);
  const line = `M${at.join(" L")}`;
  const end = { x: x(points.length - 1), y: y(points[points.length - 1].cost) };
  return { line, area: `${line} L${end.x.toFixed(1)},${height} L${x(0).toFixed(1)},${height} Z`, end };
}

/** What part of the whole a row is, "<1%" rather than nothing for a small one. */
export function formatShare(part: number, whole: number): string {
  if (whole <= 0 || part <= 0) return "0%";
  const pct = Math.round((part / whole) * 100);
  return pct < 1 ? "<1%" : `${pct}%`;
}
