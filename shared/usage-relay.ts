/**
 * Unified Multi-Device Usage over Feynest's E2EE Relay (v1).
 *
 * Follows docs/architecture/multi-machine.md frozen invariants:
 * - One owner per host, zero sync (each host serves its own read-only snapshot;
 *   clients aggregate purely for display and cache read-only snapshots offline).
 * - Host-qualified addressing everywhere (`hostId` + `range`).
 * - E2EE pairwise transport only (compact bounded payloads under relay frame limits).
 * - Zero `PROD` badges (only local dev builds may set `channel: "dev"`).
 */

import type { AccountHarnessId, AccountStatus } from "./accounts";
import { computeWorkdeskStreaks } from "./workdesk-activity";

export const USAGE_RELAY_VERSION = 1 as const;

export type UsageRelayPeriod = "today" | "7d" | "30d" | "custom";
export type UsageRelayHostKind = "laptop" | "desktop" | "server" | "unknown";
export type UsageRelayQuotaProviderId = "claude" | "codex" | "antigravity";

export const USAGE_RELAY_LIMITS = {
  maxHostIdChars: 128,
  maxHostNameChars: 80,
  maxBuckets: 90,
  maxModels: 24,
  maxProjects: 24,
  maxHeatmapDays: 90,
  maxQuotas: 12,
  maxAccounts: 32,
  maxAccountGroups: 8,
  maxReadOnlyHarnesses: 8,
  maxApiConnections: 24,
  maxCustomRangeDays: 90,
} as const;

export interface UsageRelayRangeV1 {
  period: UsageRelayPeriod;
  /** YYYY-MM-DD local date (for "today" or single-day "custom" anchor). */
  date?: string;
  /** YYYY-MM-DD inclusive start date (for "7d" | "30d" | "custom"). */
  startDate?: string;
  /** YYYY-MM-DD inclusive end date (for "7d" | "30d" | "custom"). */
  endDate?: string;
  /** Include bounded daily heatmap cells (default true). */
  includeHeatmap?: boolean;
  /** Include cached provider quota snapshots if available (default true). */
  includeQuotas?: boolean;
  /**
   * How much to answer with. "accounts": only what's signed in, at once, without reading any logs.
   * "activity": everything, waiting a moment for account limits that are being refreshed. Left out:
   * everything. A host from before this ignores it and answers in full.
   */
  detail?: UsageRelayDetail;
}

export type UsageRelayDetail = "accounts" | "activity";

export interface NormalizedUsageRelayRangeV1 {
  period: UsageRelayPeriod;
  startDate: string;
  endDate: string;
  includeHeatmap: boolean;
  includeQuotas: boolean;
  detail?: UsageRelayDetail;
}

export interface UsageRelayBucketV1 {
  /** Stable merge key: e.g. "h:09" for hourly buckets or "2026-12-26" for daily buckets. */
  key: string;
  label: string;
  hourStart?: number;
  date?: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate5m: number;
  cacheCreate1h: number;
  cost: number;
  calls: number;
}

export interface UsageRelayModelV1 {
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate5m: number;
  cacheCreate1h: number;
  cost: number;
  calls: number;
}

export interface UsageRelayProjectV1 {
  /** Privacy-safe project label (basename or display name; never raw secret paths). */
  name: string;
  /** Normalized merge key (lowercased project name or anonymized key). */
  key: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate5m: number;
  cacheCreate1h: number;
  cost: number;
  calls: number;
}

export interface UsageRelayHeatmapCellV1 {
  date: string;
  tokens: number;
  cost: number;
}

export interface UsageRelayQuotaProviderV1 {
  provider: UsageRelayQuotaProviderId;
  label?: string;
  /** 0..100 integer percentage */
  fiveHourPct?: number;
  fiveHourResetsAt?: string;
  /** 0..100 integer percentage */
  sevenDayPct?: number;
  sevenDayResetsAt?: string;
  fetchedAt: number;
  stale?: boolean;
  rateLimited?: boolean;
}

export interface UsageRelayWindowV1 {
  /** How much of the window is used, 0..100. */
  usedPct: number;
  resetsAt?: string;
}

/** One signed-in account, as the person sees it on the Mac. Never a path, a token or an org id. */
export interface UsageRelayAccountV1 {
  /** Feynest's own opaque id for it, unique on that host only. */
  id: string;
  harness: AccountHarnessId;
  label: string;
  email?: string;
  orgName?: string;
  planTier?: string;
  status: AccountStatus;
  isDefault?: boolean;
  fiveHour?: UsageRelayWindowV1;
  sevenDay?: UsageRelayWindowV1;
  /** Limits per model group, such as Antigravity's Gemini and Claude & GPT groups. */
  groups?: Array<{ name: string; fiveHour?: UsageRelayWindowV1; sevenDay?: UsageRelayWindowV1 }>;
  /** When the limits were read; left out when they never were. */
  fetchedAt?: number;
  stale?: boolean;
  rateLimited?: boolean;
}

/** A harness Feynest only reads usage from, such as OpenCode. */
export interface UsageRelayReadOnlyHarnessV1 {
  harness: string;
  title: string;
  detail?: string;
  connected: boolean;
}

/** A model provider connected by API. Never its key, a hint of it, or its address. */
export interface UsageRelayApiConnectionV1 {
  id: string;
  name: string;
  presetId?: string;
  kind?: string;
  defaultModel?: string;
}

export interface UsageRelayStreaksV1 {
  activeDays: number;
  current: number;
  longest: number;
  lastActiveDate?: string;
}

export interface UsageRelayTotalsV1 {
  sessions: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate5m: number;
  cacheCreate1h: number;
  totalTokens: number;
  cost: number;
}

export interface UsageRelaySnapshotV1 {
  v: 1;
  hostId: string;
  hostName: string;
  /** Only set on local dev builds; normal production apps omit this entirely. */
  channel?: "dev";
  kind?: UsageRelayHostKind;
  capturedAt: string;
  range: {
    period: UsageRelayPeriod;
    startDate: string;
    endDate: string;
  };
  totals: UsageRelayTotalsV1;
  buckets: UsageRelayBucketV1[];
  models: UsageRelayModelV1[];
  projects: UsageRelayProjectV1[];
  heatmap?: UsageRelayHeatmapCellV1[];
  quotas?: UsageRelayQuotaProviderV1[];
  accounts?: UsageRelayAccountV1[];
  readOnlyHarnesses?: UsageRelayReadOnlyHarnessV1[];
  apiConnections?: UsageRelayApiConnectionV1[];
  streaks?: UsageRelayStreaksV1;
  /** Only the accounts were asked for: the totals and lists are empty, not zero. */
  partial?: "accounts";
}

/** What a host says that isn't about one range, so it's worth showing whichever range is open. */
export interface UsageRelayStandingV1 {
  accountsAt?: string;
  quotas?: UsageRelayQuotaProviderV1[];
  accounts?: UsageRelayAccountV1[];
  readOnlyHarnesses?: UsageRelayReadOnlyHarnessV1[];
  apiConnections?: UsageRelayApiConnectionV1[];
  heatmap?: UsageRelayHeatmapCellV1[];
  streaks?: UsageRelayStreaksV1;
}

export interface DeviceUsageSource {
  hostId: string;
  hostName: string;
  channel?: "dev";
  kind?: UsageRelayHostKind;
  isLocal?: boolean;
  online: boolean;
  lastSeenAt?: string;
  snapshot: UsageRelaySnapshotV1 | null;
  /** Reachable now, even when `snapshot` stops at an earlier day. Same as `online` when left out. */
  awake?: boolean;
  /** Accounts, heatmap and streaks from any of its snapshots. Taken from `snapshot` when left out. */
  standing?: UsageRelayStandingV1;
}

export interface DeviceUsageBreakdownEntry {
  hostId: string;
  hostName: string;
  channel?: "dev";
  kind?: UsageRelayHostKind;
  isLocal: boolean;
  online: boolean;
  /** "unavailable": it's awake, but hasn't given its numbers for this range. */
  status: "live" | "cached" | "offline" | "unavailable";
  capturedAt: string | null;
  /** Human-readable offline/staleness label such as "As of 14:02" when cached/offline. */
  asOfLabel: string | null;
  sessions: number;
  totalTokens: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate5m: number;
  cacheCreate1h: number;
  cost: number;
  sharePct: number;
  quotas: UsageRelayQuotaProviderV1[];
}

export interface MergedDeviceQuotaEntry extends UsageRelayQuotaProviderV1 {
  hostId: string;
  hostName: string;
}

export interface MergedDeviceAccountEntry extends UsageRelayAccountV1 {
  hostId: string;
  hostName: string;
  /** When that host last said so. */
  asOf?: string;
}
export type MergedReadOnlyHarnessEntry = UsageRelayReadOnlyHarnessV1 & { hostId: string; hostName: string };
export type MergedApiConnectionEntry = UsageRelayApiConnectionV1 & { hostId: string; hostName: string };

export interface MergedDeviceUsageV1 {
  v: 1;
  selectedHostIds: string[];
  allHostIds: string[];
  isAllDevices: boolean;
  onlineCount: number;
  cachedCount: number;
  offlineCount: number;
  totals: UsageRelayTotalsV1;
  buckets: UsageRelayBucketV1[];
  models: UsageRelayModelV1[];
  projects: UsageRelayProjectV1[];
  heatmap: Record<string, { tokens: number; cost: number }>;
  devices: DeviceUsageBreakdownEntry[];
  quotas: MergedDeviceQuotaEntry[];
  /** Every device's accounts, in device order. */
  accounts: MergedDeviceAccountEntry[];
  readOnlyHarnesses: MergedReadOnlyHarnessEntry[];
  apiConnections: MergedApiConnectionEntry[];
  /** Null until a device has sent its streaks or heatmap. */
  streaks: UsageRelayStreaksV1 | null;
  latestCapturedAt: string | null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_PERIODS: ReadonlySet<string> = new Set(["today", "7d", "30d", "custom"]);
const VALID_KINDS: ReadonlySet<string> = new Set(["laptop", "desktop", "server", "unknown"]);
const VALID_QUOTA_PROVIDERS: ReadonlySet<string> = new Set(["claude", "codex", "antigravity"]);
const VALID_ACCOUNT_STATUS: ReadonlySet<string> = new Set([
  "connected", "near_limit", "rate_limited", "expired", "signed_out", "api_key_mode", "unknown",
]);
/** Limits said longer ago than this are shown as of then, even from a host that's awake. */
const ACCOUNTS_FRESH_MS = 10 * 60_000;

export function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function formatLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function shiftDateKey(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function daysBetweenInclusive(startDate: string, endDate: string): number {
  const [sy, sm, sd] = startDate.split("-").map(Number);
  const [ey, em, ed] = endDate.split("-").map(Number);
  const sMs = Date.UTC(sy, sm - 1, sd);
  const eMs = Date.UTC(ey, em - 1, ed);
  return Math.floor((eMs - sMs) / 86_400_000) + 1;
}

function nonNegInt(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return 0;
  return Math.round(value);
}

function nonNegFloat(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return 0;
  return value;
}

function roundCost(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function cleanLabel(value: unknown, fallback: string, maxLen = 80): string {
  if (typeof value !== "string") return fallback;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, maxLen);
  return cleaned || fallback;
}

export function computeTotalsTokens(t: {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate5m: number;
  cacheCreate1h: number;
}): number {
  return t.input + t.output + t.cacheRead + t.cacheCreate5m + t.cacheCreate1h;
}

/**
 * Validates and normalizes an incoming `get_usage` range request.
 * Returns null if the range is malformed or exceeds safety bounds.
 */
export function normalizeUsageRelayRange(
  raw: unknown,
  nowDate: Date = new Date(),
): NormalizedUsageRelayRangeV1 | null {
  const today = formatLocalDateKey(nowDate);
  if (raw === undefined || raw === null) {
    return {
      period: "today",
      startDate: today,
      endDate: today,
      includeHeatmap: true,
      includeQuotas: true,
    };
  }
  if (typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const period = typeof r.period === "string" ? r.period : "today";
  if (!VALID_PERIODS.has(period)) return null;
  if (r.includeHeatmap !== undefined && typeof r.includeHeatmap !== "boolean") return null;
  if (r.includeQuotas !== undefined && typeof r.includeQuotas !== "boolean") return null;

  const includeHeatmap = r.includeHeatmap !== false;
  const includeQuotas = r.includeQuotas !== false;
  // A detail this version doesn't know is answered in full.
  const detail = r.detail === "accounts" || r.detail === "activity" ? { detail: r.detail as UsageRelayDetail } : {};

  if (period === "today") {
    const anchor = r.date !== undefined ? r.date : r.endDate !== undefined ? r.endDate : today;
    if (!isValidIsoDate(anchor)) return null;
    return { period: "today", startDate: anchor, endDate: anchor, includeHeatmap, includeQuotas, ...detail };
  }

  if (period === "7d" || period === "30d") {
    const span = period === "7d" ? 7 : 30;
    const endDate = r.endDate !== undefined ? r.endDate : r.date !== undefined ? r.date : today;
    if (!isValidIsoDate(endDate)) return null;
    const startDate =
      r.startDate !== undefined ? r.startDate : shiftDateKey(endDate, -(span - 1));
    if (!isValidIsoDate(startDate)) return null;
    const days = daysBetweenInclusive(startDate, endDate);
    if (days < 1 || days > USAGE_RELAY_LIMITS.maxCustomRangeDays) return null;
    return { period, startDate, endDate, includeHeatmap, includeQuotas, ...detail };
  }

  // period === "custom"
  const singleDate = r.date;
  const startDate = r.startDate ?? singleDate;
  const endDate = r.endDate ?? singleDate ?? startDate;
  if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate)) return null;
  const days = daysBetweenInclusive(startDate, endDate);
  if (days < 1 || days > USAGE_RELAY_LIMITS.maxCustomRangeDays) return null;
  return { period: "custom", startDate, endDate, includeHeatmap, includeQuotas, ...detail };
}

/** Deterministic cache key for a usage range (used by both Desktop & Mobile caches). */
export function usageRangeCacheKey(range: {
  period: UsageRelayPeriod;
  startDate: string;
  endDate: string;
}): string {
  return `${range.period}:${range.startDate}:${range.endDate}`;
}

/**
 * The saved snapshot that can stand in for a range: the same days, whatever the period was called.
 * Failing that, a window that was still running when it was saved: this month up to yesterday, or a
 * rolling 7 or 30 days that overlaps. Never another day's numbers.
 */
export function snapshotForRange(
  snapshots: Iterable<UsageRelaySnapshotV1>,
  range: { period: UsageRelayPeriod; startDate: string; endDate: string },
): UsageRelaySnapshotV1 | null {
  const newest = [...snapshots].filter((s) => !s.partial).sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt));
  const exact = newest.find((s) => s.range.startDate === range.startDate && s.range.endDate === range.endDate);
  if (exact) return exact;
  if (range.startDate === range.endDate) return null;
  return (
    newest.find(({ range: r, capturedAt }) => {
      if (r.startDate === range.startDate) {
        return r.endDate < range.endDate && formatLocalDateKey(new Date(capturedAt)) <= r.endDate;
      }
      return r.period === range.period && r.period !== "custom" && r.startDate <= range.endDate && r.endDate >= range.startDate;
    }) ?? null
  );
}

/** The newest word on each thing that isn't about one range, from all of a host's snapshots. */
export function standingUsage(snapshots: Iterable<UsageRelaySnapshotV1>): UsageRelayStandingV1 {
  const newest = [...snapshots].sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt));
  // One snapshot for all of the accounts, so a sign-out isn't undone by an older list.
  const signedIn = newest.find((s) => s.accounts) ?? newest.find((s) => s.quotas);
  const heatmap = newest.find((s) => s.heatmap)?.heatmap;
  const streaks = newest.find((s) => s.streaks)?.streaks;
  return {
    ...(signedIn ? { accountsAt: signedIn.capturedAt } : {}),
    ...(signedIn?.quotas ? { quotas: signedIn.quotas } : {}),
    ...(signedIn?.accounts ? { accounts: signedIn.accounts } : {}),
    ...(signedIn?.readOnlyHarnesses ? { readOnlyHarnesses: signedIn.readOnlyHarnesses } : {}),
    ...(signedIn?.apiConnections ? { apiConnections: signedIn.apiConnections } : {}),
    ...(heatmap ? { heatmap } : {}),
    ...(streaks ? { streaks } : {}),
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

function clampWindow(raw: unknown): UsageRelayWindowV1 | undefined {
  if (!isRecord(raw) || typeof raw.usedPct !== "number" || !Number.isFinite(raw.usedPct)) return undefined;
  return {
    usedPct: Math.max(0, Math.min(100, Math.round(raw.usedPct))),
    ...(typeof raw.resetsAt === "string" && Number.isFinite(Date.parse(raw.resetsAt)) ? { resetsAt: raw.resetsAt.slice(0, 48) } : {}),
  };
}

function clampWindows(raw: { fiveHour?: unknown; sevenDay?: unknown }): { fiveHour?: UsageRelayWindowV1; sevenDay?: UsageRelayWindowV1 } {
  const fiveHour = clampWindow(raw.fiveHour);
  const sevenDay = clampWindow(raw.sevenDay);
  return { ...(fiveHour ? { fiveHour } : {}), ...(sevenDay ? { sevenDay } : {}) };
}

/** An optional label: left out when it's missing or empty. */
function optLabel<K extends string>(key: K, value: unknown, maxLen: number): Partial<Record<K, string>> {
  const text = cleanLabel(value, "", maxLen);
  return text ? ({ [key]: text } as Partial<Record<K, string>>) : {};
}

function clampAccount(a: UsageRelayAccountV1): UsageRelayAccountV1 {
  const groups = Array.isArray(a.groups)
    ? a.groups
        .filter(isRecord)
        .slice(0, USAGE_RELAY_LIMITS.maxAccountGroups)
        .map((g) => ({ name: cleanLabel(g.name, "Models", 48), ...clampWindows(g) }))
    : [];
  return {
    id: cleanLabel(a.id, a.harness, 64),
    harness: a.harness,
    label: cleanLabel(a.label, a.harness, 80),
    ...optLabel("email", a.email, 120),
    ...optLabel("orgName", a.orgName, 80),
    ...optLabel("planTier", a.planTier, 48),
    status: VALID_ACCOUNT_STATUS.has(a.status) ? a.status : "unknown",
    ...(a.isDefault === true ? { isDefault: true } : {}),
    ...clampWindows(a),
    ...(groups.length > 0 ? { groups } : {}),
    ...(nonNegInt(a.fetchedAt) > 0 ? { fetchedAt: nonNegInt(a.fetchedAt) } : {}),
    ...(a.stale === true ? { stale: true } : {}),
    ...(a.rateLimited === true ? { rateLimited: true } : {}),
  };
}

function clampStreaks(raw: unknown): UsageRelayStreaksV1 | undefined {
  if (!isRecord(raw)) return undefined;
  return {
    activeDays: nonNegInt(raw.activeDays),
    current: nonNegInt(raw.current),
    longest: nonNegInt(raw.longest),
    ...(isValidIsoDate(raw.lastActiveDate) ? { lastActiveDate: raw.lastActiveDate } : {}),
  };
}

/** Clamps and sanitizes a usage snapshot to stay strictly bounded for E2EE relay transport. */
export function clampUsageRelaySnapshot(snapshot: UsageRelaySnapshotV1): UsageRelaySnapshotV1 {
  const buckets = snapshot.buckets
    .filter(isRecord)
    .slice(0, USAGE_RELAY_LIMITS.maxBuckets)
    .map((b) => ({
      key: cleanLabel(b.key, cleanLabel(b.label, "0", 32), 32),
      label: cleanLabel(b.label, cleanLabel(b.key, "0", 32), 32),
      ...(typeof b.hourStart === "number" && Number.isFinite(b.hourStart) ? { hourStart: Math.max(0, Math.min(23, Math.trunc(b.hourStart))) } : {}),
      ...(isValidIsoDate(b.date) ? { date: b.date } : {}),
      input: nonNegInt(b.input),
      output: nonNegInt(b.output),
      cacheRead: nonNegInt(b.cacheRead),
      cacheCreate5m: nonNegInt(b.cacheCreate5m),
      cacheCreate1h: nonNegInt(b.cacheCreate1h),
      cost: roundCost(nonNegFloat(b.cost)),
      calls: nonNegInt(b.calls),
    }));

  const models = snapshot.models
    .filter(isRecord)
    .map((m) => ({
      model: cleanLabel(m.model, "unknown", 96),
      input: nonNegInt(m.input),
      output: nonNegInt(m.output),
      cacheRead: nonNegInt(m.cacheRead),
      cacheCreate5m: nonNegInt(m.cacheCreate5m),
      cacheCreate1h: nonNegInt(m.cacheCreate1h),
      cost: roundCost(nonNegFloat(m.cost)),
      calls: nonNegInt(m.calls),
    }))
    .sort((a, b) => b.cost - a.cost || a.model.localeCompare(b.model))
    .slice(0, USAGE_RELAY_LIMITS.maxModels);

  const projects = snapshot.projects
    .filter(isRecord)
    .map((p) => {
      const name = cleanLabel(p.name, "Project", 80);
      return {
        name,
        key: cleanLabel(p.key, name.toLowerCase(), 80),
        input: nonNegInt(p.input),
        output: nonNegInt(p.output),
        cacheRead: nonNegInt(p.cacheRead),
        cacheCreate5m: nonNegInt(p.cacheCreate5m),
        cacheCreate1h: nonNegInt(p.cacheCreate1h),
        cost: roundCost(nonNegFloat(p.cost)),
        calls: nonNegInt(p.calls),
      };
    })
    .sort((a, b) => b.cost - a.cost || a.name.localeCompare(b.name))
    .slice(0, USAGE_RELAY_LIMITS.maxProjects);

  const heatmap = Array.isArray(snapshot.heatmap)
    ? [...snapshot.heatmap]
        .filter((c) => isRecord(c) && isValidIsoDate(c.date))
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(-USAGE_RELAY_LIMITS.maxHeatmapDays)
        .map((c) => ({
          date: c.date,
          tokens: nonNegInt(c.tokens),
          cost: roundCost(nonNegFloat(c.cost)),
        }))
    : undefined;

  const quotas = Array.isArray(snapshot.quotas)
    ? snapshot.quotas
        .filter((q) => isRecord(q) && VALID_QUOTA_PROVIDERS.has(q.provider))
        .slice(0, USAGE_RELAY_LIMITS.maxQuotas)
        .map((q) => ({
          provider: q.provider,
          ...(q.label ? { label: cleanLabel(q.label, q.provider, 48) } : {}),
          ...(typeof q.fiveHourPct === "number" && Number.isFinite(q.fiveHourPct)
            ? { fiveHourPct: Math.max(0, Math.min(100, Math.round(q.fiveHourPct))) }
            : {}),
          ...(typeof q.fiveHourResetsAt === "string" ? { fiveHourResetsAt: q.fiveHourResetsAt.slice(0, 48) } : {}),
          ...(typeof q.sevenDayPct === "number" && Number.isFinite(q.sevenDayPct)
            ? { sevenDayPct: Math.max(0, Math.min(100, Math.round(q.sevenDayPct))) }
            : {}),
          ...(typeof q.sevenDayResetsAt === "string" ? { sevenDayResetsAt: q.sevenDayResetsAt.slice(0, 48) } : {}),
          fetchedAt: nonNegInt(q.fetchedAt),
          ...(q.stale ? { stale: true } : {}),
          ...(q.rateLimited ? { rateLimited: true } : {}),
        }))
    : undefined;

  const accounts = Array.isArray(snapshot.accounts)
    ? snapshot.accounts
        .filter((a) => isRecord(a) && VALID_QUOTA_PROVIDERS.has(a.harness))
        .slice(0, USAGE_RELAY_LIMITS.maxAccounts)
        .map(clampAccount)
    : undefined;
  const readOnlyHarnesses = Array.isArray(snapshot.readOnlyHarnesses)
    ? snapshot.readOnlyHarnesses
        .filter(isRecord)
        .slice(0, USAGE_RELAY_LIMITS.maxReadOnlyHarnesses)
        .map((h) => ({
          harness: cleanLabel(h.harness, "unknown", 32),
          title: cleanLabel(h.title, cleanLabel(h.harness, "Agent", 32), 48),
          ...optLabel("detail", h.detail, 120),
          connected: h.connected === true,
        }))
    : undefined;
  const apiConnections = Array.isArray(snapshot.apiConnections)
    ? snapshot.apiConnections
        .filter(isRecord)
        .slice(0, USAGE_RELAY_LIMITS.maxApiConnections)
        .map((c) => ({
          id: cleanLabel(c.id, "connection", 64),
          name: cleanLabel(c.name, "API connection", 80),
          ...optLabel("presetId", c.presetId, 48),
          ...optLabel("kind", c.kind, 24),
          ...optLabel("defaultModel", c.defaultModel, 96),
        }))
    : undefined;
  const streaks = clampStreaks(snapshot.streaks);

  const input = nonNegInt(snapshot.totals.input);
  const output = nonNegInt(snapshot.totals.output);
  const cacheRead = nonNegInt(snapshot.totals.cacheRead);
  const cacheCreate5m = nonNegInt(snapshot.totals.cacheCreate5m);
  const cacheCreate1h = nonNegInt(snapshot.totals.cacheCreate1h);

  return {
    v: USAGE_RELAY_VERSION,
    hostId: cleanLabel(snapshot.hostId, "unknown-host", USAGE_RELAY_LIMITS.maxHostIdChars),
    hostName: cleanLabel(snapshot.hostName, "Mac", USAGE_RELAY_LIMITS.maxHostNameChars),
    ...(snapshot.channel === "dev" ? { channel: "dev" as const } : {}),
    ...(snapshot.kind && VALID_KINDS.has(snapshot.kind) ? { kind: snapshot.kind } : {}),
    capturedAt: Number.isFinite(Date.parse(snapshot.capturedAt))
      ? snapshot.capturedAt
      : new Date().toISOString(),
    range: {
      period: VALID_PERIODS.has(snapshot.range.period) ? snapshot.range.period : "today",
      startDate: isValidIsoDate(snapshot.range.startDate) ? snapshot.range.startDate : formatLocalDateKey(new Date()),
      endDate: isValidIsoDate(snapshot.range.endDate) ? snapshot.range.endDate : formatLocalDateKey(new Date()),
    },
    totals: {
      sessions: nonNegInt(snapshot.totals.sessions),
      input,
      output,
      cacheRead,
      cacheCreate5m,
      cacheCreate1h,
      totalTokens: computeTotalsTokens({ input, output, cacheRead, cacheCreate5m, cacheCreate1h }),
      cost: roundCost(nonNegFloat(snapshot.totals.cost)),
    },
    buckets,
    models,
    projects,
    ...(heatmap ? { heatmap } : {}),
    ...(quotas ? { quotas } : {}),
    ...(accounts ? { accounts } : {}),
    ...(readOnlyHarnesses ? { readOnlyHarnesses } : {}),
    ...(apiConnections ? { apiConnections } : {}),
    ...(streaks ? { streaks } : {}),
    ...(snapshot.partial === "accounts" ? { partial: "accounts" as const } : {}),
  };
}

/** Validates an untrusted wire payload into a sanitized UsageRelaySnapshotV1 or null. */
export function validateUsageRelaySnapshot(raw: unknown): UsageRelaySnapshotV1 | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const s = raw as Record<string, unknown>;
  if (s.v !== USAGE_RELAY_VERSION) return null;
  if (typeof s.hostId !== "string" || !s.hostId.trim() || s.hostId.length > USAGE_RELAY_LIMITS.maxHostIdChars) {
    return null;
  }
  if (typeof s.hostName !== "string" || !s.hostName.trim()) return null;
  if (s.channel !== undefined && s.channel !== "dev") return null;
  if (typeof s.capturedAt !== "string" || !Number.isFinite(Date.parse(s.capturedAt))) return null;

  const range = s.range as Record<string, unknown> | undefined;
  if (
    !range ||
    typeof range !== "object" ||
    typeof range.period !== "string" ||
    !VALID_PERIODS.has(range.period) ||
    !isValidIsoDate(range.startDate) ||
    !isValidIsoDate(range.endDate)
  ) {
    return null;
  }

  const totals = s.totals as Record<string, unknown> | undefined;
  if (!totals || typeof totals !== "object") return null;
  if (!Array.isArray(s.buckets) || !Array.isArray(s.models) || !Array.isArray(s.projects)) {
    return null;
  }

  return clampUsageRelaySnapshot(s as unknown as UsageRelaySnapshotV1);
}

/**
 * Formats an ISO timestamp into an honest offline/cached badge like "As of 14:02"
 * (or "As of Dec 25, 14:02" when from a previous day).
 */
export function formatAsOfLabel(
  iso: string | null | undefined,
  opts: { now?: Date; timeZone?: string } = {},
): string | null {
  if (!iso) return null;
  const dt = new Date(iso);
  if (!Number.isFinite(dt.getTime())) return null;
  const now = opts.now ?? new Date();
  const tz = opts.timeZone;
  try {
    const timePart = new Intl.DateTimeFormat("en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      ...(tz ? { timeZone: tz } : {}),
    }).format(dt);
    const sameDay =
      new Intl.DateTimeFormat("en-CA", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        ...(tz ? { timeZone: tz } : {}),
      }).format(dt) ===
      new Intl.DateTimeFormat("en-CA", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        ...(tz ? { timeZone: tz } : {}),
      }).format(now);
    if (sameDay) return `As of ${timePart}`;
    const dayPart = new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      ...(tz ? { timeZone: tz } : {}),
    }).format(dt);
    return `As of ${dayPart}, ${timePart}`;
  } catch {
    return `As of ${iso.slice(11, 16)}`;
  }
}

/**
 * Formats the multi-device scope trigger label consistently across Desktop & Mobile.
 */
export function formatUsageDeviceScopeLabel(
  devices: readonly Pick<DeviceUsageSource, "hostId" | "hostName">[],
  selectedHostIds: readonly string[],
): string {
  if (devices.length === 0) return "All devices";
  const validSelected = selectedHostIds.filter((id) => devices.some((d) => d.hostId === id));
  if (validSelected.length === 0 || validSelected.length === devices.length) {
    return devices.length > 1 ? `All devices (${devices.length})` : devices[0].hostName;
  }
  if (validSelected.length === 1) {
    const match = devices.find((d) => d.hostId === validSelected[0]);
    return match?.hostName ?? "1 device";
  }
  return `${validSelected.length} of ${devices.length} devices`;
}

/**
 * Streaks across devices: a day counts if any of them was active. Each device looks back a year but
 * sends only recent days, so its own numbers stand wherever they're higher than what those days show.
 */
function mergeStreaks(
  perDevice: readonly UsageRelayStreaksV1[],
  heatmap: Record<string, { tokens: number; cost: number }>,
  now: Date,
): UsageRelayStreaksV1 | null {
  const active = Object.keys(heatmap).filter((d) => heatmap[d].tokens > 0 || heatmap[d].cost > 0);
  if (perDevice.length === 0 && active.length === 0) return null;
  const today = formatLocalDateKey(now);
  const yesterday = shiftDateKey(today, -1);
  const together = computeWorkdeskStreaks(active, today);
  // A streak read before the day a device went away has ended, unless its last day was yesterday or today.
  const running = perDevice.filter((s) => !s.lastActiveDate || s.lastActiveDate >= yesterday);
  const lastActiveDate = [together.lastActiveDate, ...perDevice.map((s) => s.lastActiveDate)]
    .filter((d): d is string => Boolean(d))
    .sort()
    .pop();
  const current = Math.max(together.current, ...running.map((s) => s.current));
  return {
    activeDays: Math.max(together.activeDays, ...perDevice.map((s) => s.activeDays)),
    current,
    longest: Math.max(together.longest, current, ...perDevice.map((s) => s.longest)),
    ...(lastActiveDate ? { lastActiveDate } : {}),
  };
}

/**
 * Pure, deterministic multi-device usage aggregator.
 *
 * - Deduplicates duplicate `hostId` sources by keeping the newest `capturedAt` (preferring online).
 * - Filters strictly by `selectedHostIds` (empty/undefined means All devices).
 * - Combines totals, buckets, models, projects, heatmap cells, and provider quotas.
 * - Preserves per-device online vs cached `"As of ..."` status without mutating any host.
 */
export function mergeDeviceUsageSnapshots(
  sources: readonly DeviceUsageSource[],
  options: {
    selectedHostIds?: readonly string[];
    now?: Date;
    timeZone?: string;
  } = {},
): MergedDeviceUsageV1 {
  // 1. Deduplicate by hostId deterministically (newest capturedAt wins; tie-breaker: online, then local).
  const deduped = new Map<string, DeviceUsageSource>();
  for (const src of sources) {
    if (!src.hostId) continue;
    const prev = deduped.get(src.hostId);
    if (!prev) {
      deduped.set(src.hostId, src);
      continue;
    }
    const prevTs = prev.snapshot ? Date.parse(prev.snapshot.capturedAt) : -1;
    const nextTs = src.snapshot ? Date.parse(src.snapshot.capturedAt) : -1;
    const prevWins =
      prevTs > nextTs ||
      (prevTs === nextTs && prev.online && !src.online) ||
      (prevTs === nextTs && prev.online === src.online && Boolean(prev.isLocal) && !src.isLocal);
    if (!prevWins) {
      deduped.set(src.hostId, {
        ...prev,
        ...src,
        isLocal: Boolean(prev.isLocal || src.isLocal),
      });
    } else if (src.isLocal && !prev.isLocal) {
      deduped.set(src.hostId, { ...prev, isLocal: true });
    }
  }

  // Deterministic ordering: local host first, then online, then alphabetical hostName, then hostId.
  const orderedAll = [...deduped.values()].sort((a, b) => {
    if (Boolean(a.isLocal) !== Boolean(b.isLocal)) return a.isLocal ? -1 : 1;
    if (a.online !== b.online) return a.online ? -1 : 1;
    const byName = a.hostName.localeCompare(b.hostName);
    return byName !== 0 ? byName : a.hostId.localeCompare(b.hostId);
  });

  const allHostIds = orderedAll.map((d) => d.hostId);
  const requestedSet =
    options.selectedHostIds && options.selectedHostIds.length > 0
      ? new Set(options.selectedHostIds.filter((id) => deduped.has(id)))
      : null;

  const included =
    requestedSet && requestedSet.size > 0
      ? orderedAll.filter((d) => requestedSet.has(d.hostId))
      : orderedAll;

  const selectedHostIds = included.map((d) => d.hostId);
  const isAllDevices = selectedHostIds.length === allHostIds.length;

  const totals: UsageRelayTotalsV1 = {
    sessions: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheCreate5m: 0,
    cacheCreate1h: 0,
    totalTokens: 0,
    cost: 0,
  };

  const bucketMap = new Map<string, UsageRelayBucketV1>();
  const modelMap = new Map<string, UsageRelayModelV1>();
  const projectMap = new Map<string, UsageRelayProjectV1>();
  const heatmap: Record<string, { tokens: number; cost: number }> = {};
  const quotas: MergedDeviceQuotaEntry[] = [];
  const accounts: MergedDeviceAccountEntry[] = [];
  const readOnlyHarnesses: MergedReadOnlyHarnessEntry[] = [];
  const apiConnections: MergedApiConnectionEntry[] = [];
  const deviceStreaks: UsageRelayStreaksV1[] = [];
  const nowDate = options.now ?? new Date();

  let onlineCount = 0;
  let cachedCount = 0;
  let offlineCount = 0;
  let latestCapturedMs = -1;
  let latestCapturedAt: string | null = null;

  const rawDevices: Array<Omit<DeviceUsageBreakdownEntry, "sharePct">> = [];

  for (const dev of included) {
    const snap = dev.snapshot && !dev.snapshot.partial ? clampUsageRelaySnapshot(dev.snapshot) : null;
    const standing = dev.standing ?? standingUsage(dev.snapshot ? [clampUsageRelaySnapshot(dev.snapshot)] : []);
    const awake = dev.awake ?? dev.online;
    const status: DeviceUsageBreakdownEntry["status"] = snap
      ? dev.online
        ? "live"
        : "cached"
      : dev.online
        ? "unavailable"
        : "offline";

    if (status === "live") onlineCount += 1;
    else if (status === "cached") cachedCount += 1;
    else if (status === "offline") offlineCount += 1;

    const capturedAt = snap?.capturedAt ?? null;
    if (capturedAt) {
      const ms = Date.parse(capturedAt);
      if (Number.isFinite(ms) && ms > latestCapturedMs) {
        latestCapturedMs = ms;
        latestCapturedAt = capturedAt;
      }
    }

    const asOfIso = capturedAt ?? dev.lastSeenAt ?? null;
    const asOfLabel =
      status === "live"
        ? null
        : status === "unavailable"
          ? "No data yet"
          : formatAsOfLabel(asOfIso, { now: options.now, timeZone: options.timeZone }) ?? "Offline";

    const devTotals = snap?.totals ?? {
      sessions: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheCreate5m: 0,
      cacheCreate1h: 0,
      totalTokens: 0,
      cost: 0,
    };

    totals.sessions += devTotals.sessions;
    totals.input += devTotals.input;
    totals.output += devTotals.output;
    totals.cacheRead += devTotals.cacheRead;
    totals.cacheCreate5m += devTotals.cacheCreate5m;
    totals.cacheCreate1h += devTotals.cacheCreate1h;
    totals.totalTokens += devTotals.totalTokens;
    totals.cost = roundCost(totals.cost + devTotals.cost);

    if (snap) {
      for (const b of snap.buckets) {
        const cur = bucketMap.get(b.key);
        if (!cur) {
          bucketMap.set(b.key, { ...b });
        } else {
          cur.input += b.input;
          cur.output += b.output;
          cur.cacheRead += b.cacheRead;
          cur.cacheCreate5m += b.cacheCreate5m;
          cur.cacheCreate1h += b.cacheCreate1h;
          cur.cost = roundCost(cur.cost + b.cost);
          cur.calls += b.calls;
        }
      }

      for (const m of snap.models) {
        const cur = modelMap.get(m.model);
        if (!cur) {
          modelMap.set(m.model, { ...m });
        } else {
          cur.input += m.input;
          cur.output += m.output;
          cur.cacheRead += m.cacheRead;
          cur.cacheCreate5m += m.cacheCreate5m;
          cur.cacheCreate1h += m.cacheCreate1h;
          cur.cost = roundCost(cur.cost + m.cost);
          cur.calls += m.calls;
        }
      }

      for (const p of snap.projects) {
        const key = p.key || p.name.toLowerCase();
        const cur = projectMap.get(key);
        if (!cur) {
          projectMap.set(key, { ...p, key });
        } else {
          cur.input += p.input;
          cur.output += p.output;
          cur.cacheRead += p.cacheRead;
          cur.cacheCreate5m += p.cacheCreate5m;
          cur.cacheCreate1h += p.cacheCreate1h;
          cur.cost = roundCost(cur.cost + p.cost);
          cur.calls += p.calls;
        }
      }
    }

    for (const cell of standing.heatmap ?? []) {
      const cur = heatmap[cell.date];
      if (!cur) {
        heatmap[cell.date] = { tokens: cell.tokens, cost: cell.cost };
      } else {
        cur.tokens += cell.tokens;
        cur.cost = roundCost(cur.cost + cell.cost);
      }
    }
    if (standing.streaks) deviceStreaks.push(standing.streaks);

    const host = { hostId: dev.hostId, hostName: dev.hostName };
    for (const q of standing.quotas ?? []) quotas.push({ ...q, ...(awake ? {} : { stale: true }), ...host });
    const fresh = awake && nowDate.getTime() - Date.parse(standing.accountsAt ?? "") < ACCOUNTS_FRESH_MS;
    for (const a of standing.accounts ?? []) {
      accounts.push({ ...a, ...(fresh ? {} : { stale: true }), ...(standing.accountsAt ? { asOf: standing.accountsAt } : {}), ...host });
    }
    for (const h of standing.readOnlyHarnesses ?? []) readOnlyHarnesses.push({ ...h, ...host });
    for (const c of standing.apiConnections ?? []) apiConnections.push({ ...c, ...host });

    rawDevices.push({
      hostId: dev.hostId,
      hostName: dev.hostName,
      ...(dev.channel === "dev" || snap?.channel === "dev" ? { channel: "dev" as const } : {}),
      ...(dev.kind ?? snap?.kind ? { kind: dev.kind ?? snap?.kind } : {}),
      isLocal: Boolean(dev.isLocal),
      online: dev.online,
      status,
      capturedAt,
      asOfLabel,
      sessions: devTotals.sessions,
      totalTokens: devTotals.totalTokens,
      input: devTotals.input,
      output: devTotals.output,
      cacheRead: devTotals.cacheRead,
      cacheCreate5m: devTotals.cacheCreate5m,
      cacheCreate1h: devTotals.cacheCreate1h,
      cost: devTotals.cost,
      quotas: standing.quotas ?? [],
    });
  }

  const devices: DeviceUsageBreakdownEntry[] = rawDevices
    .map((d) => ({
      ...d,
      sharePct:
        totals.cost > 0
          ? Math.round((d.cost / totals.cost) * 100)
          : totals.totalTokens > 0
            ? Math.round((d.totalTokens / totals.totalTokens) * 100)
            : 0,
    }))
    .sort((a, b) => {
      if (b.cost !== a.cost) return b.cost - a.cost;
      if (b.totalTokens !== a.totalTokens) return b.totalTokens - a.totalTokens;
      if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1;
      return a.hostName.localeCompare(b.hostName);
    });

  const buckets = [...bucketMap.values()].sort((a, b) => {
    if (a.hourStart !== undefined && b.hourStart !== undefined) {
      return a.hourStart - b.hourStart;
    }
    if (a.date && b.date) return a.date.localeCompare(b.date);
    return a.key.localeCompare(b.key);
  });

  const models = [...modelMap.values()]
    .sort((a, b) => b.cost - a.cost || b.calls - a.calls || a.model.localeCompare(b.model))
    .slice(0, USAGE_RELAY_LIMITS.maxModels);

  const projects = [...projectMap.values()]
    .sort((a, b) => b.cost - a.cost || b.calls - a.calls || a.name.localeCompare(b.name))
    .slice(0, USAGE_RELAY_LIMITS.maxProjects);

  return {
    v: USAGE_RELAY_VERSION,
    selectedHostIds,
    allHostIds,
    isAllDevices,
    onlineCount,
    cachedCount,
    offlineCount,
    totals,
    buckets,
    models,
    projects,
    heatmap,
    devices,
    quotas,
    accounts,
    readOnlyHarnesses,
    apiConnections,
    streaks: mergeStreaks(deviceStreaks, heatmap, nowDate),
    latestCapturedAt,
  };
}
