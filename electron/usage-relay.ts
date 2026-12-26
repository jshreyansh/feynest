/**
 * Host-side usage snapshot serving & Desktop main-process multi-device usage aggregator.
 *
 * - Builds compact, privacy-safe `UsageRelaySnapshotV1` from local `usage-collector.ts`
 *   and cached quota stores (fast, bounded, non-blocking).
 * - Combines local usage with connected remote Feynest hosts over E2EE relay adapters
 *   via a clean `RemoteUsageHostAdapter` interface.
 * - Persists encrypted/read-only last-seen snapshots per `(hostId, rangeKey)` so offline
 *   hosts show honest `"As of ..."` cached data without ever syncing or mutating host state.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AccountQuotaSnapshot, AccountQuotaWindow, AccountView, HarnessReadOnlySummary } from "../shared/accounts";
import type { ModelConnectionView } from "../shared/harness-profiles";
import type { RemoteCommand, RemoteEvent, RemoteHost, RemoteResult } from "../shared/host-protocol";
import {
  USAGE_RELAY_LIMITS,
  USAGE_RELAY_VERSION,
  clampUsageRelaySnapshot,
  computeTotalsTokens,
  mergeDeviceUsageSnapshots,
  normalizeUsageRelayRange,
  snapshotForRange,
  standingUsage,
  usageRangeCacheKey,
  validateUsageRelaySnapshot,
  type DeviceUsageSource,
  type MergedDeviceUsageV1,
  type NormalizedUsageRelayRangeV1,
  type UsageRelayAccountV1,
  type UsageRelayApiConnectionV1,
  type UsageRelayBucketV1,
  type UsageRelayHostKind,
  type UsageRelayModelV1,
  type UsageRelayProjectV1,
  type UsageRelayQuotaProviderId,
  type UsageRelayQuotaProviderV1,
  type UsageRelayRangeV1,
  type UsageRelayReadOnlyHarnessV1,
  type UsageRelaySnapshotV1,
  type UsageRelayWindowV1,
} from "../shared/usage-relay";
import {
  collectHeatmapData,
  collectUsage,
  collectUsageRange,
  type UsageRangeSummary,
  type UsageSummary,
} from "./usage-collector";
import type { WorkdeskStreaks } from "../shared/workdesk-activity";
import type { SecretBox } from "./mobile-bridge/service";

export interface LocalUsageIdentity {
  hostId: () => string;
  hostName: () => string;
  /** Only "dev" on local dev builds; undefined on normal production apps. */
  channel?: () => "dev" | undefined;
  kind?: UsageRelayHostKind;
}

export interface LocalUsageQuotaReader {
  readCachedQuotas: () => UsageRelayQuotaProviderV1[];
}

export interface LocalUsageSnapshotCollectorDeps {
  identity: LocalUsageIdentity;
  collectDay?: (dateStr: string) => Promise<UsageSummary>;
  collectRange?: (startDate: string, endDate: string) => Promise<UsageRangeSummary>;
  collectHeatmap?: () => Promise<Record<string, { tokens: number; cost: number }>>;
  readQuotas?: () => UsageRelayQuotaProviderV1[];
  /** What's signed in and connected, from memory: this is the part that's answered at once. */
  readAccounts?: () => LocalUsageAccounts;
  /** Brings account limits up to date, for another device that asks. Called on every request, so it must limit itself. */
  refreshAccounts?: () => Promise<unknown>;
  readStreaks?: () => Promise<WorkdeskStreaks>;
  now?: () => Date;
}

export interface LocalUsageAccounts {
  accounts: UsageRelayAccountV1[];
  readOnlyHarnesses: UsageRelayReadOnlyHarnessV1[];
  apiConnections: UsageRelayApiConnectionV1[];
}

export interface RemoteUsagePeerInfo {
  hostId: string;
  hostName: string;
  /** Only "dev" on local dev builds; omitted on normal production builds. */
  channel?: "dev";
  kind?: UsageRelayHostKind;
  online: boolean;
  lastSeenAt?: string;
}

/**
 * Clean pluggable adapter for Desktop's paired/remote host clients over E2EE relay
 * (or Always-on Host endpoints). Implementations fetch read-only snapshots per hostId.
 */
export interface RemoteUsageHostAdapter {
  readonly id: string;
  listPeers(): Promise<RemoteUsagePeerInfo[]> | RemoteUsagePeerInfo[];
  fetchUsage(hostId: string, range: NormalizedUsageRelayRangeV1): Promise<UsageRelaySnapshotV1 | null>;
}

export interface MultiDeviceHostInfo {
  hostId: string;
  hostName: string;
  channel?: "dev";
  kind?: UsageRelayHostKind;
  isLocal: boolean;
  online: boolean;
  lastSeenAt?: string;
  hasCachedSnapshot: boolean;
}

export interface MultiDeviceUsageQueryInput {
  range?: UsageRelayRangeV1;
  selectedHostIds?: string[];
  forceRefresh?: boolean;
}

const toPct = (u: number | undefined): number | undefined => {
  if (typeof u !== "number" || !Number.isFinite(u)) return undefined;
  const scaled = u <= 1 ? u * 100 : u;
  return Math.max(0, Math.min(100, Math.round(scaled)));
};

/** Converts an `AccountQuotaSnapshot` from `QuotaHub` into a compact wire-safe `UsageRelayQuotaProviderV1`. */
export function toRelayQuotaProvider(
  provider: UsageRelayQuotaProviderId,
  snapshot: AccountQuotaSnapshot | null | undefined,
  label?: string,
): UsageRelayQuotaProviderV1 | null {
  if (!snapshot) return null;
  const fiveHourPct = toPct(snapshot.fiveHour?.utilization);
  const sevenDayPct = toPct(snapshot.sevenDay?.utilization);
  return {
    provider,
    ...(label ? { label } : {}),
    ...(fiveHourPct !== undefined ? { fiveHourPct } : {}),
    ...(snapshot.fiveHour?.resetsAt ? { fiveHourResetsAt: snapshot.fiveHour.resetsAt } : {}),
    ...(sevenDayPct !== undefined ? { sevenDayPct } : {}),
    ...(snapshot.sevenDay?.resetsAt ? { sevenDayResetsAt: snapshot.sevenDay.resetsAt } : {}),
    fetchedAt: snapshot.fetchedAt,
    ...(snapshot.stale ? { stale: true } : {}),
    ...(snapshot.rateLimited ? { rateLimited: true } : {}),
  };
}

function toRelayWindows(q: { fiveHour?: AccountQuotaWindow; sevenDay?: AccountQuotaWindow }): {
  fiveHour?: UsageRelayWindowV1;
  sevenDay?: UsageRelayWindowV1;
} {
  const window = (w: AccountQuotaWindow | undefined): UsageRelayWindowV1 | undefined => {
    const usedPct = toPct(w?.utilization);
    return usedPct === undefined ? undefined : { usedPct, ...(w?.resetsAt ? { resetsAt: w.resetsAt } : {}) };
  };
  const fiveHour = window(q.fiveHour);
  const sevenDay = window(q.sevenDay);
  return { ...(fiveHour ? { fiveHour } : {}), ...(sevenDay ? { sevenDay } : {}) };
}

/** Picks each field by name, so folders, org ids and anything added to an account later stay on this Mac. */
export function toRelayAccount(a: AccountView): UsageRelayAccountV1 {
  const q = a.quota;
  return {
    id: a.id,
    harness: a.harness,
    label: a.label,
    ...(a.email ? { email: a.email } : {}),
    ...(a.orgName ? { orgName: a.orgName } : {}),
    ...(a.planTier ? { planTier: a.planTier } : {}),
    status: a.status,
    ...(a.isDefault ? { isDefault: true } : {}),
    ...(q ? toRelayWindows(q) : {}),
    ...(q?.groups?.length ? { groups: q.groups.map((g) => ({ name: g.name, ...toRelayWindows(g) })) } : {}),
    ...(q ? { fetchedAt: q.fetchedAt } : {}),
    ...(q?.stale ? { stale: true } : {}),
    ...(q?.rateLimited ? { rateLimited: true } : {}),
  };
}

export function toRelayReadOnlyHarness(h: HarnessReadOnlySummary): UsageRelayReadOnlyHarnessV1 {
  return { harness: h.harness, title: h.title, detail: h.detail, connected: h.connected };
}

/** Never the key, its hint, or the address, which can hold a private host name. */
export function toRelayApiConnection(c: ModelConnectionView): UsageRelayApiConnectionV1 {
  return {
    id: c.id,
    name: c.name,
    ...(c.presetId ? { presetId: c.presetId } : {}),
    kind: c.kind,
    ...(c.defaultModel ? { defaultModel: c.defaultModel } : {}),
  };
}

function projectNameSafe(name: string, rawPath: string): string {
  const trimmed = (name || "").trim();
  if (trimmed) return trimmed.slice(0, 80);
  const base = rawPath.split(/[\\/]/).filter(Boolean).pop();
  return (base || "Project").slice(0, 80);
}

/**
 * Builds a bounded, privacy-safe `UsageRelaySnapshotV1` for this host using existing
 * `electron/usage-collector.ts` + cached quota stores (non-blocking, no network calls).
 */
export async function buildLocalUsageRelaySnapshot(
  deps: LocalUsageSnapshotCollectorDeps,
  rawRange?: UsageRelayRangeV1,
): Promise<UsageRelaySnapshotV1> {
  const nowDate = deps.now?.() ?? new Date();
  const range = normalizeUsageRelayRange(rawRange, nowDate);
  if (!range) throw new Error("That usage range can't be shown.");

  const collectDayFn = deps.collectDay ?? collectUsage;
  const collectRangeFn = deps.collectRange ?? collectUsageRange;
  const collectHeatmapFn = deps.collectHeatmap ?? collectHeatmapData;

  const isSingleDay = range.startDate === range.endDate;
  const refreshing = range.includeQuotas ? deps.refreshAccounts?.().catch((err: unknown) => {
    console.warn("[usage] couldn't refresh account limits:", err);
  }) : undefined;

  /** Everything that isn't read from logs. */
  const head = () => {
    const quotas = range.includeQuotas && deps.readQuotas ? deps.readQuotas() : undefined;
    const signedIn = range.includeQuotas ? deps.readAccounts?.() : undefined;
    const channel = deps.identity.channel?.();
    return {
      v: USAGE_RELAY_VERSION,
      hostId: deps.identity.hostId(),
      hostName: deps.identity.hostName(),
      ...(channel === "dev" ? { channel: "dev" as const } : {}),
      ...(deps.identity.kind ? { kind: deps.identity.kind } : {}),
      capturedAt: nowDate.toISOString(),
      range: { period: range.period, startDate: range.startDate, endDate: range.endDate },
      ...(quotas && quotas.length > 0 ? { quotas } : {}),
      ...signedIn,
    };
  };

  if (range.detail === "accounts") {
    return clampUsageRelaySnapshot({
      ...head(),
      totals: { sessions: 0, input: 0, output: 0, cacheRead: 0, cacheCreate5m: 0, cacheCreate1h: 0, totalTokens: 0, cost: 0 },
      buckets: [],
      models: [],
      projects: [],
      partial: "accounts",
    });
  }

  const [dayOrRange, heatmapRaw, streaks] = await Promise.all([
    isSingleDay
      ? collectDayFn(range.startDate).then((summary) => ({ kind: "day" as const, summary }))
      : collectRangeFn(range.startDate, range.endDate).then((summary) => ({ kind: "range" as const, summary })),
    range.includeHeatmap
      ? collectHeatmapFn().catch((err: unknown) => {
          console.warn("[usage] couldn't read the heatmap:", err);
          return {} as Record<string, { tokens: number; cost: number }>;
        })
      : Promise.resolve(null),
    range.includeHeatmap && deps.readStreaks
      ? deps.readStreaks().catch((err: unknown) => {
          console.warn("[usage] couldn't work out streaks:", err);
          return null;
        })
      : Promise.resolve(null),
    // Limits being read right now are worth a short wait here, since nothing on screen is waiting for it.
    range.detail === "activity" && refreshing ? withTimeout(refreshing, ACCOUNTS_WAIT_MS).catch(() => undefined) : undefined,
  ]);

  let buckets: UsageRelayBucketV1[];
  let models: UsageRelayModelV1[];
  let projects: UsageRelayProjectV1[];
  let totals: UsageRelaySnapshotV1["totals"];

  if (dayOrRange.kind === "day") {
    const s = dayOrRange.summary;
    buckets = s.buckets.map((b) => ({
      key: `h:${String(b.hourStart).padStart(2, "0")}`,
      label: b.label,
      hourStart: b.hourStart,
      input: b.input,
      output: b.output,
      cacheRead: b.cacheRead,
      cacheCreate5m: b.cacheCreate5m,
      cacheCreate1h: b.cacheCreate1h,
      cost: b.cost,
      calls: b.calls,
    }));
    models = s.models.map((m) => ({
      model: m.model,
      input: m.input,
      output: m.output,
      cacheRead: m.cacheRead,
      cacheCreate5m: m.cacheCreate5m,
      cacheCreate1h: m.cacheCreate1h,
      cost: m.cost,
      calls: m.calls,
    }));
    projects = s.projects.map((p) => {
      const safeName = projectNameSafe(p.name, p.path);
      return {
        name: safeName,
        key: safeName.toLowerCase(),
        input: p.input,
        output: p.output,
        cacheRead: p.cacheRead,
        cacheCreate5m: p.cacheCreate5m,
        cacheCreate1h: p.cacheCreate1h,
        cost: p.cost,
        calls: p.calls,
      };
    });
    totals = {
      sessions: s.sessions,
      input: s.totalInput,
      output: s.totalOutput,
      cacheRead: s.totalCacheRead,
      cacheCreate5m: s.totalCacheCreate5m,
      cacheCreate1h: s.totalCacheCreate1h,
      totalTokens: computeTotalsTokens({
        input: s.totalInput,
        output: s.totalOutput,
        cacheRead: s.totalCacheRead,
        cacheCreate5m: s.totalCacheCreate5m,
        cacheCreate1h: s.totalCacheCreate1h,
      }),
      cost: s.totalCost,
    };
  } else {
    const s = dayOrRange.summary;
    buckets = s.days.map((d) => ({
      key: d.date,
      label: d.date.slice(5),
      date: d.date,
      input: d.input,
      output: d.output,
      cacheRead: d.cacheRead,
      cacheCreate5m: d.cacheCreate5m,
      cacheCreate1h: d.cacheCreate1h,
      cost: d.cost,
      calls: d.calls,
    }));
    models = s.models.map((m) => ({
      model: m.model,
      input: m.input,
      output: m.output,
      cacheRead: m.cacheRead,
      cacheCreate5m: m.cacheCreate5m,
      cacheCreate1h: m.cacheCreate1h,
      cost: m.cost,
      calls: m.calls,
    }));
    projects = s.projects.map((p) => {
      const safeName = projectNameSafe(p.name, p.path);
      return {
        name: safeName,
        key: safeName.toLowerCase(),
        input: p.input,
        output: p.output,
        cacheRead: p.cacheRead,
        cacheCreate5m: p.cacheCreate5m,
        cacheCreate1h: p.cacheCreate1h,
        cost: p.cost,
        calls: p.calls,
      };
    });
    totals = {
      sessions: s.sessions,
      input: s.totalInput,
      output: s.totalOutput,
      cacheRead: s.totalCacheRead,
      cacheCreate5m: s.totalCacheCreate5m,
      cacheCreate1h: s.totalCacheCreate1h,
      totalTokens: computeTotalsTokens({
        input: s.totalInput,
        output: s.totalOutput,
        cacheRead: s.totalCacheRead,
        cacheCreate5m: s.totalCacheCreate5m,
        cacheCreate1h: s.totalCacheCreate1h,
      }),
      cost: s.totalCost,
    };
  }

  const heatmap =
    heatmapRaw
      ? Object.entries(heatmapRaw)
          .sort(([a], [b]) => a.localeCompare(b))
          .slice(-USAGE_RELAY_LIMITS.maxHeatmapDays)
          .map(([date, entry]) => ({ date, tokens: entry.tokens, cost: entry.cost }))
      : undefined;

  return clampUsageRelaySnapshot({
    ...head(),
    totals,
    buckets,
    models,
    projects,
    ...(heatmap ? { heatmap } : {}),
    ...(streaks ? { streaks: { ...streaks, lastActiveDate: streaks.lastActiveDate ?? undefined } } : {}),
  });
}

// ── Encrypted / Read-Only Offline Snapshot Cache ────────────────────────────

interface CachedHostEntry {
  hostId: string;
  hostName: string;
  channel?: "dev";
  kind?: UsageRelayHostKind;
  lastSeenAt: string;
  /** Snapshots keyed by usageRangeCacheKey(range). */
  snapshots: Record<string, UsageRelaySnapshotV1>;
}

interface CacheFileEnvelope {
  v: 1;
  sealed: boolean;
  payload: string; // base64 encrypted or utf8 JSON
}

interface CachePayload {
  hosts: Record<string, CachedHostEntry>;
}

const MAX_CACHED_RANGES_PER_HOST = 12;
const REMOTE_FETCH_TIMEOUT_MS = 6_000;
const ACCOUNTS_WAIT_MS = 5_000;

export interface MultiDeviceUsageAggregatorOptions {
  dataDir: string;
  secrets?: SecretBox | null;
  local: LocalUsageSnapshotCollectorDeps;
  adapters?: RemoteUsageHostAdapter[];
  now?: () => Date;
  remoteTimeoutMs?: number;
}

/**
 * Main-process multi-device usage aggregator for Desktop.
 *
 * Combines local usage with connected remote Feynest hosts over pluggable E2EE relay
 * adapters and persists read-only last-seen snapshots per `hostId` for offline hosts.
 */
export class MultiDeviceUsageAggregator {
  private readonly cacheFile: string;
  private readonly adapters = new Map<string, RemoteUsageHostAdapter>();
  private cache: CachePayload;
  private readonly now: () => Date;
  private readonly remoteTimeoutMs: number;

  constructor(private readonly opts: MultiDeviceUsageAggregatorOptions) {
    this.cacheFile = path.join(opts.dataDir, "usage-relay-cache.json");
    this.now = opts.now ?? (() => new Date());
    this.remoteTimeoutMs = opts.remoteTimeoutMs ?? REMOTE_FETCH_TIMEOUT_MS;
    this.cache = this.loadCache();
    for (const adapter of opts.adapters ?? []) {
      this.adapters.set(adapter.id, adapter);
    }
  }

  registerAdapter(adapter: RemoteUsageHostAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  unregisterAdapter(adapterId: string): void {
    this.adapters.delete(adapterId);
  }

  /** Build a local snapshot for serving `get_usage` over MobileBridge. */
  async getLocalSnapshot(
    rawRange?: UsageRelayRangeV1,
    extra: Pick<LocalUsageSnapshotCollectorDeps, "refreshAccounts"> = {},
  ): Promise<UsageRelaySnapshotV1> {
    return buildLocalUsageRelaySnapshot(
      { ...this.opts.local, ...extra, now: this.opts.local.now ?? this.now },
      rawRange,
    );
  }

  /**
   * Stores a validated read-only snapshot from a remote host into the encrypted cache.
   * Never mutates local usage or merges back to any remote host.
   */
  ingestRemoteSnapshot(raw: UsageRelaySnapshotV1): UsageRelaySnapshotV1 | null {
    const valid = validateUsageRelaySnapshot(raw);
    // Accounts alone have no numbers to keep for this range.
    if (!valid || valid.partial) return null;
    if (valid.hostId === this.opts.local.identity.hostId()) return valid;
    const rangeKey = usageRangeCacheKey(valid.range);
    const existing = this.cache.hosts[valid.hostId];
    const snapshots = { ...(existing?.snapshots ?? {}), [rangeKey]: valid };
    // Prune oldest cached range keys beyond cap
    const keys = Object.keys(snapshots);
    if (keys.length > MAX_CACHED_RANGES_PER_HOST) {
      keys
        .sort((a, b) => Date.parse(snapshots[a].capturedAt) - Date.parse(snapshots[b].capturedAt))
        .slice(0, keys.length - MAX_CACHED_RANGES_PER_HOST)
        .forEach((k) => delete snapshots[k]);
    }
    this.cache.hosts[valid.hostId] = {
      hostId: valid.hostId,
      hostName: valid.hostName,
      ...(valid.channel === "dev" ? { channel: "dev" as const } : {}),
      ...(valid.kind ? { kind: valid.kind } : {}),
      lastSeenAt: valid.capturedAt,
      snapshots,
    };
    this.saveCache();
    return valid;
  }

  clearCachedHost(hostId: string): void {
    if (this.cache.hosts[hostId]) {
      delete this.cache.hosts[hostId];
      this.saveCache();
    }
  }

  private async discoverPeers(): Promise<Map<string, { peer: RemoteUsagePeerInfo; adapter: RemoteUsageHostAdapter }>> {
    const localId = this.opts.local.identity.hostId();
    const peers = new Map<string, { peer: RemoteUsagePeerInfo; adapter: RemoteUsageHostAdapter }>();
    for (const adapter of this.adapters.values()) {
      try {
        const list = await Promise.resolve(adapter.listPeers());
        for (const peer of list) {
          if (!peer.hostId || peer.hostId === localId) continue;
          const prev = peers.get(peer.hostId);
          if (!prev || (peer.online && !prev.peer.online)) {
            peers.set(peer.hostId, { peer, adapter });
          }
        }
      } catch (err) {
        // This Mac's and saved devices' usage still shows.
        console.warn(`[usage] ${adapter.id} couldn't list its hosts:`, err);
      }
    }
    return peers;
  }

  async listDevices(): Promise<MultiDeviceHostInfo[]> {
    const localId = this.opts.local.identity.hostId();
    const localChannel = this.opts.local.identity.channel?.();
    const list: MultiDeviceHostInfo[] = [
      {
        hostId: localId,
        hostName: this.opts.local.identity.hostName(),
        ...(localChannel === "dev" ? { channel: "dev" as const } : {}),
        ...(this.opts.local.identity.kind ? { kind: this.opts.local.identity.kind } : { kind: "laptop" }),
        isLocal: true,
        online: true,
        lastSeenAt: this.now().toISOString(),
        hasCachedSnapshot: true,
      },
    ];

    const livePeers = await this.discoverPeers();
    const seen = new Set<string>([localId]);

    for (const [hostId, { peer }] of livePeers.entries()) {
      seen.add(hostId);
      const cached = this.cache.hosts[hostId];
      list.push({
        hostId,
        hostName: peer.hostName || cached?.hostName || hostId,
        ...(peer.channel === "dev" || cached?.channel === "dev" ? { channel: "dev" as const } : {}),
        ...(peer.kind ?? cached?.kind ? { kind: peer.kind ?? cached?.kind } : {}),
        isLocal: false,
        online: peer.online,
        lastSeenAt: peer.lastSeenAt ?? cached?.lastSeenAt,
        hasCachedSnapshot: Boolean(cached && Object.keys(cached.snapshots).length > 0),
      });
    }

    // Include previously seen offline hosts that have read-only cached snapshots
    for (const [hostId, cached] of Object.entries(this.cache.hosts)) {
      if (seen.has(hostId)) continue;
      list.push({
        hostId,
        hostName: cached.hostName,
        ...(cached.channel === "dev" ? { channel: "dev" as const } : {}),
        ...(cached.kind ? { kind: cached.kind } : {}),
        isLocal: false,
        online: false,
        lastSeenAt: cached.lastSeenAt,
        hasCachedSnapshot: Object.keys(cached.snapshots).length > 0,
      });
    }

    return list;
  }

  async queryUnified(input: MultiDeviceUsageQueryInput = {}): Promise<MergedDeviceUsageV1> {
    const nowDate = this.now();
    const range = normalizeUsageRelayRange(input.range, nowDate);
    if (!range) throw new Error("That usage range can't be shown.");

    const [localSnap, livePeers] = await Promise.all([
      this.getLocalSnapshot(range),
      this.discoverPeers(),
    ]);

    const localId = localSnap.hostId;
    const sources: DeviceUsageSource[] = [
      {
        hostId: localId,
        hostName: localSnap.hostName,
        ...(localSnap.channel === "dev" ? { channel: "dev" as const } : {}),
        ...(localSnap.kind ? { kind: localSnap.kind } : { kind: "laptop" }),
        isLocal: true,
        online: true,
        lastSeenAt: localSnap.capturedAt,
        snapshot: localSnap,
      },
    ];

    const seen = new Set<string>([localId]);

    // Fetch live remote peers in parallel with strict timeout; fall back to read-only cache on offline/error.
    const remoteResults = await Promise.all(
      [...livePeers.entries()].map(async ([hostId, { peer, adapter }]) => {
        seen.add(hostId);
        let snap: UsageRelaySnapshotV1 | null = null;
        let online = peer.online;
        if (peer.online) {
          try {
            const fetched = await withTimeout(
              adapter.fetchUsage(hostId, range),
              this.remoteTimeoutMs,
            );
            const validated = fetched ? validateUsageRelaySnapshot(fetched) : null;
            if (validated && validated.hostId === hostId) {
              const saved = this.ingestRemoteSnapshot(validated);
              if (saved && saved.range.startDate === range.startDate && saved.range.endDate === range.endDate) snap = saved;
            }
          } catch (err) {
            console.warn("[usage] another host didn't send its usage:", err);
          }
        }
        const cached = this.cache.hosts[hostId];
        if (!snap && cached) {
          snap = snapshotForRange(Object.values(cached.snapshots), range);
          if (snap) online = false;
        }
        return {
          hostId,
          hostName: peer.hostName || snap?.hostName || cached?.hostName || hostId,
          ...(peer.channel === "dev" || snap?.channel === "dev" || cached?.channel === "dev"
            ? { channel: "dev" as const }
            : {}),
          ...(peer.kind ?? snap?.kind ?? cached?.kind ? { kind: peer.kind ?? snap?.kind ?? cached?.kind } : {}),
          isLocal: false,
          online,
          lastSeenAt: snap?.capturedAt ?? peer.lastSeenAt ?? cached?.lastSeenAt,
          snapshot: snap,
          standing: standingUsage([...(snap ? [snap] : []), ...Object.values(this.cache.hosts[hostId]?.snapshots ?? {})]),
        } satisfies DeviceUsageSource;
      }),
    );

    sources.push(...remoteResults);

    // Append offline hosts that exist only in the read-only cache
    for (const [hostId, cached] of Object.entries(this.cache.hosts)) {
      if (seen.has(hostId)) continue;
      const snap = snapshotForRange(Object.values(cached.snapshots), range);
      sources.push({
        hostId,
        hostName: cached.hostName,
        ...(cached.channel === "dev" ? { channel: "dev" as const } : {}),
        ...(cached.kind ? { kind: cached.kind } : {}),
        isLocal: false,
        online: false,
        lastSeenAt: snap?.capturedAt ?? cached.lastSeenAt,
        snapshot: snap,
        standing: standingUsage(Object.values(cached.snapshots)),
      });
    }

    return mergeDeviceUsageSnapshots(sources, {
      selectedHostIds: input.selectedHostIds,
      now: nowDate,
    });
  }

  private loadCache(): CachePayload {
    try {
      const raw = fs.readFileSync(this.cacheFile, "utf8");
      const env = JSON.parse(raw) as CacheFileEnvelope;
      if (env?.v !== 1 || typeof env.payload !== "string") return { hosts: {} };
      const json = env.sealed
        ? this.opts.secrets?.available()
          ? this.opts.secrets.decrypt(Buffer.from(env.payload, "base64"))
          : null
        : Buffer.from(env.payload, "base64").toString("utf8");
      if (!json) return { hosts: {} };
      const parsed = JSON.parse(json) as CachePayload;
      if (!parsed || typeof parsed.hosts !== "object") return { hosts: {} };
      const hosts: Record<string, CachedHostEntry> = {};
      for (const [hostId, entry] of Object.entries(parsed.hosts)) {
        if (!entry || typeof entry !== "object" || typeof entry.hostName !== "string") continue;
        const validSnaps: Record<string, UsageRelaySnapshotV1> = {};
        if (entry.snapshots && typeof entry.snapshots === "object") {
          for (const [rk, snap] of Object.entries(entry.snapshots)) {
            const v = validateUsageRelaySnapshot(snap);
            if (v && v.hostId === hostId) validSnaps[rk] = v;
          }
        }
        hosts[hostId] = {
          hostId,
          hostName: entry.hostName,
          ...(entry.channel === "dev" ? { channel: "dev" as const } : {}),
          ...(entry.kind ? { kind: entry.kind } : {}),
          lastSeenAt: typeof entry.lastSeenAt === "string" ? entry.lastSeenAt : new Date().toISOString(),
          snapshots: validSnaps,
        };
      }
      return { hosts };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[usage] couldn't read other hosts' saved usage:", err);
      return { hosts: {} };
    }
  }

  private saveCache(): void {
    try {
      fs.mkdirSync(this.opts.dataDir, { recursive: true });
      const json = JSON.stringify(this.cache);
      const sealed = Boolean(this.opts.secrets?.available());
      const payload = sealed
        ? this.opts.secrets!.encrypt(json).toString("base64")
        : Buffer.from(json, "utf8").toString("base64");
      const env: CacheFileEnvelope = { v: 1, sealed, payload };
      const tmp = `${this.cacheFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(env), { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tmp, this.cacheFile);
    } catch (err) {
      // What's live still shows; only the saved copy is lost.
      console.warn("[usage] couldn't save other hosts' usage:", err);
    }
  }
}

export interface RemoteHostsUsageAdapter extends RemoteUsageHostAdapter {
  /** Feed incoming `RemoteEvent` frames from `FeynestHostClient` / `MobileService`. */
  handleRemoteEvent(hostId: string, event: RemoteEvent): void;
}

export interface RemoteHostsUsageAdapterDeps {
  remoteHosts: () => RemoteHost[];
  remoteCommand: (hostId: string, cmd: RemoteCommand) => Promise<RemoteResult>;
  onSnapshot?: (hostId: string, snapshot: UsageRelaySnapshotV1) => void;
  timeoutMs?: number;
}

/**
 * Bridges Desktop's E2EE `FeynestHostClient` (`MobileService.remoteHosts` / `remoteCommand`)
 * into `MultiDeviceUsageAggregator` so Desktop pulls live usage snapshots from introduced
 * remote Macs and Always-on Hosts over the existing pairwise E2EE relay.
 */
export function createRemoteHostsUsageAdapter(deps: RemoteHostsUsageAdapterDeps): RemoteHostsUsageAdapter {
  const timeoutMs = deps.timeoutMs ?? REMOTE_FETCH_TIMEOUT_MS;
  const pending = new Map<
    string,
    {
      hostId: string;
      resolve: (snap: UsageRelaySnapshotV1 | null) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  const settle = (key: string, snap: UsageRelaySnapshotV1 | null) => {
    const entry = pending.get(key);
    if (!entry) return;
    pending.delete(key);
    clearTimeout(entry.timer);
    entry.resolve(snap);
  };

  return {
    id: "feynest-remote-hosts",
    listPeers(): RemoteUsagePeerInfo[] {
      return deps.remoteHosts().map((h) => ({
        hostId: h.hostId,
        hostName: h.name,
        ...(h.channel === "dev" ? { channel: "dev" as const } : {}),
        online: h.state === "online" && h.grants.includes("view"),
        ...(h.lastSeenAt ? { lastSeenAt: h.lastSeenAt } : {}),
      }));
    },
    fetchUsage(hostId: string, range: NormalizedUsageRelayRangeV1): Promise<UsageRelaySnapshotV1 | null> {
      const requestId = crypto.randomUUID();
      return new Promise((resolve) => {
        const timer = setTimeout(() => settle(requestId, null), timeoutMs);
        timer.unref?.();
        pending.set(requestId, { hostId, resolve, timer });
        void deps
          .remoteCommand(hostId, { type: "get_usage", requestId, range })
          .then((result) => {
            if (!result.ok) settle(requestId, null);
          })
          .catch(() => settle(requestId, null));
      });
    },
    handleRemoteEvent(hostId: string, event: RemoteEvent): void {
      if (event.type !== "usage_snapshot") return;
      const valid = validateUsageRelaySnapshot(event.snapshot);
      // Security invariant: a peer host may only report usage for its own hostId.
      if (!valid || valid.hostId !== hostId) return;
      deps.onSnapshot?.(hostId, valid);
      if (event.requestId && pending.get(event.requestId)?.hostId === hostId) settle(event.requestId, valid);
    },
  };
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Remote usage request timed out")), ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
