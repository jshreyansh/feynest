import { create } from "zustand";
import type {
  UsageSummary,
  CloudUsageSummary,
  UsageRangeSummary,
  CloudUsageRangeSummary,
} from "../types";
import type { WorkdeskActivitySummary } from "../../shared/workdesk-activity";
import type {
  MergedDeviceUsageV1,
  UsageRelayHostKind,
  UsageRelayRangeV1,
} from "../../shared/usage-relay";
import {
  NO_REMOTE_SIGN_INS,
  remoteSignInsFrom,
  toggleSelectedHostId,
  type RemoteSignIns,
} from "../components/usage/multi-device-utils";

export interface MultiDeviceUsageHost {
  hostId: string;
  hostName: string;
  channel?: "dev";
  kind?: UsageRelayHostKind;
  isLocal: boolean;
  online: boolean;
  lastSeenAt?: string;
  hasCachedSnapshot: boolean;
}

export interface HeatmapEntry {
  tokens: number;
  cost: number;
}

interface UsageStore {
  summary: UsageSummary | null;
  loading: boolean;
  date: string; // YYYY-MM-DD
  cachedDates: Record<string, boolean>;
  summaryCache: Record<string, UsageSummary>;
  summaryFetchedAt: Record<string, number>;
  /** When a fetch is in-flight, stores the latest requested date so it's fetched next */
  pendingDate: string | null;
  fetch: (dateStr?: string) => Promise<void>;
  rangeSummary: UsageRangeSummary | null;
  rangeLoading: boolean;
  rangeCache: Record<string, UsageRangeSummary>;
  rangeFetchedAt: Record<string, number>;
  fetchRange: (startDate: string, endDate: string) => Promise<void>;

  heatmapData: Record<string, HeatmapEntry>;
  heatmapLoading: boolean;
  heatmapError: boolean;
  heatmapFetchedAt: number;
  fetchHeatmap: () => Promise<void>;

  workdeskActivity: WorkdeskActivitySummary | null;
  workdeskActivityLoading: boolean;
  workdeskActivityError: boolean;
  workdeskActivityFetchedAt: number;
  fetchWorkdeskActivity: (force?: boolean) => Promise<void>;

  cloudSummary: CloudUsageSummary | null;
  cloudRangeSummary: CloudUsageRangeSummary | null;
  cloudHeatmapData: Record<string, { tokens: number; cost: number }> | null;
  cloudSummaryFetchedAt: number;
  cloudRangeFetchedAt: number;
  cloudHeatmapFetchedAt: number;
  fetchCloud: (dateStr?: string) => Promise<void>;
  fetchCloudRange: (startDate: string, endDate: string) => Promise<void>;
  fetchCloudHeatmap: () => Promise<void>;

  /** Unified multi-device E2EE relay usage state (zero Supabase required). */
  relayDevices: MultiDeviceUsageHost[];
  /** Empty array represents "All devices". */
  selectedHostIds: string[];
  multiDeviceDay: MergedDeviceUsageV1 | null;
  multiDeviceRange: MergedDeviceUsageV1 | null;
  /** Sign-ins on the other devices, from the latest answer for any dates. */
  remoteSignIns: RemoteSignIns;
  multiDeviceDayLoading: boolean;
  multiDeviceRangeLoading: boolean;
  fetchRelayDevices: () => Promise<void>;
  fetchMultiDeviceDay: (dateStr?: string, forceRefresh?: boolean) => Promise<void>;
  fetchMultiDeviceRange: (startDate: string, endDate: string, forceRefresh?: boolean) => Promise<void>;
  setSelectedHostIds: (hostIds: string[]) => void;
  toggleHostSelection: (hostId: string) => void;
  selectAllHosts: () => void;
  selectOnlyLocalHost: () => void;
  pruneCaches: () => void;
}

export const MAX_USAGE_SUMMARY_CACHE = 14;
export const MAX_USAGE_RANGE_CACHE = 6;
const TODAY_SUMMARY_STALE_MS = 30_000;
const HEATMAP_STALE_MS = 5 * 60_000;
const CLOUD_SUMMARY_STALE_MS = 60_000;
const CLOUD_HEATMAP_STALE_MS = 5 * 60_000;

function upsertLruPair<T>(
  cache: Record<string, T>,
  fetchedAt: Record<string, number>,
  key: string,
  value: T,
  timestamp: number,
  maxEntries: number,
): { cache: Record<string, T>; fetchedAt: Record<string, number> } {
  const nextCache: Record<string, T> = {};
  const nextFetched: Record<string, number> = {};
  for (const existing of Object.keys(cache)) {
    if (existing !== key) {
      nextCache[existing] = cache[existing];
      if (existing in fetchedAt) nextFetched[existing] = fetchedAt[existing];
    }
  }
  nextCache[key] = value;
  nextFetched[key] = timestamp;
  const keys = Object.keys(nextCache);
  if (keys.length > maxEntries) {
    const overflow = keys.length - maxEntries;
    for (let i = 0; i < overflow; i++) {
      const staleKey = keys[i];
      delete nextCache[staleKey];
      delete nextFetched[staleKey];
    }
  }
  return { cache: nextCache, fetchedAt: nextFetched };
}

function capLruPair<T>(
  cache: Record<string, T>,
  fetchedAt: Record<string, number>,
  maxEntries: number,
): { cache: Record<string, T>; fetchedAt: Record<string, number>; changed: boolean } {
  const keys = Object.keys(cache);
  if (keys.length <= maxEntries) {
    return { cache, fetchedAt, changed: false };
  }
  const keepKeys = keys.slice(keys.length - maxEntries);
  const nextCache: Record<string, T> = {};
  const nextFetched: Record<string, number> = {};
  for (const key of keepKeys) {
    nextCache[key] = cache[key];
    if (key in fetchedAt) nextFetched[key] = fetchedAt[key];
  }
  return { cache: nextCache, fetchedAt: nextFetched, changed: true };
}

function todayStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** The latest question asked for each view: only its answer is shown. */
const relayAsked = {
  multiDeviceDay: { key: "", n: 0 },
  multiDeviceRange: { key: "", n: 0 },
};

async function queryRelay(
  slot: "multiDeviceDay" | "multiDeviceRange",
  loading: "multiDeviceDayLoading" | "multiDeviceRangeLoading",
  dates: string,
  range: UsageRelayRangeV1,
  forceRefresh: boolean,
): Promise<void> {
  const api = window.feynest?.usage?.queryMultiDevice;
  if (!api) return;
  const { getState, setState } = useUsageStore;
  const { selectedHostIds } = getState();
  const asked = relayAsked[slot];
  const key = `${dates}|${selectedHostIds.join(",")}`;
  const n = ++asked.n;
  // Other dates or devices: the last answer isn't about them.
  if (asked.key !== key) setState({ [slot]: null });
  asked.key = key;
  setState({ [loading]: true });
  try {
    const merged = await api({
      range,
      selectedHostIds: selectedHostIds.length > 0 ? selectedHostIds : undefined,
      forceRefresh,
    });
    if (asked.n !== n) return;
    setState({ [slot]: merged, [loading]: false, remoteSignIns: remoteSignInsFrom(merged) });
    void getState().fetchRelayDevices();
  } catch (err) {
    console.warn("[usage] couldn't read usage across devices:", err);
    if (asked.n === n) setState({ [loading]: false });
  }
}

export const useUsageStore = create<UsageStore>((set, get) => ({
  summary: null,
  loading: false,
  date: todayStr(),
  cachedDates: {},
  summaryCache: {},
  summaryFetchedAt: {},
  pendingDate: null,
  rangeSummary: null,
  rangeLoading: false,
  rangeCache: {},
  rangeFetchedAt: {},

  fetch: async (dateStr?: string) => {
    const target = dateStr ?? get().date;

    // Serve from cache for non-today dates (historical data doesn't change)
    const isToday = target === todayStr();
    const cached = get().summaryCache[target];
    const fetchedAt = get().summaryFetchedAt[target] ?? 0;
    const isFreshToday = isToday && Date.now() - fetchedAt < TODAY_SUMMARY_STALE_MS;
    if (cached && (!isToday || isFreshToday)) {
      set((state) => {
        const touched = upsertLruPair(
          state.summaryCache,
          state.summaryFetchedAt,
          target,
          cached,
          fetchedAt,
          MAX_USAGE_SUMMARY_CACHE,
        );
        return {
          date: target,
          summary: cached,
          summaryCache: touched.cache,
          summaryFetchedAt: touched.fetchedAt,
        };
      });
      return;
    }

    if (get().loading) {
      set({ pendingDate: target });
      return;
    }

    // Another day's numbers never stand under this date: its own last ones do, or none.
    set((state) => ({
      loading: true,
      date: target,
      pendingDate: null,
      summary: cached ?? (state.summary?.date === target ? state.summary : null),
    }));

    if (!window.feynest?.usage) {
      set({ loading: false });
      return;
    }

    try {
      const summary = await window.feynest.usage.query(target);
      const hasData = summary.sessions > 0 || summary.totalCost > 0;
      const now = Date.now();
      set((state) => {
        const updated = upsertLruPair(
          state.summaryCache,
          state.summaryFetchedAt,
          target,
          summary,
          now,
          MAX_USAGE_SUMMARY_CACHE,
        );
        const nextCachedDates: Record<string, boolean> = {};
        for (const k of Object.keys(updated.cache)) {
          if (k === target) nextCachedDates[k] = hasData;
          else if (k in state.cachedDates) nextCachedDates[k] = state.cachedDates[k];
        }
        return {
          summary: state.date === target ? summary : state.summary,
          loading: false,
          cachedDates: nextCachedDates,
          summaryCache: updated.cache,
          summaryFetchedAt: updated.fetchedAt,
        };
      });
    } catch {
      set({ loading: false });
    }

    const pending = get().pendingDate;
    if (pending) {
      set({ pendingDate: null });
      get().fetch(pending);
    }
  },

  fetchRange: async (startDate: string, endDate: string) => {
    const key = `${startDate}:${endDate}`;
    const cached = get().rangeCache[key];
    const fetchedAt = get().rangeFetchedAt[key] ?? 0;
    if (cached && Date.now() - fetchedAt < HEATMAP_STALE_MS) {
      set((state) => {
        const touched = upsertLruPair(
          state.rangeCache,
          state.rangeFetchedAt,
          key,
          cached,
          fetchedAt,
          MAX_USAGE_RANGE_CACHE,
        );
        return {
          rangeSummary: cached,
          rangeCache: touched.cache,
          rangeFetchedAt: touched.fetchedAt,
        };
      });
      return;
    }

    if (!window.feynest?.usage?.queryRange) {
      set({ rangeSummary: null });
      return;
    }

    // The last answer for these dates shows while it's read again.
    set({ rangeLoading: true, ...(cached ? { rangeSummary: cached } : {}) });
    try {
      const rangeSummary = await window.feynest.usage.queryRange(
        startDate,
        endDate,
      );
      const now = Date.now();
      set((state) => {
        const updated = upsertLruPair(
          state.rangeCache,
          state.rangeFetchedAt,
          key,
          rangeSummary,
          now,
          MAX_USAGE_RANGE_CACHE,
        );
        return {
          rangeSummary,
          rangeLoading: false,
          rangeCache: updated.cache,
          rangeFetchedAt: updated.fetchedAt,
        };
      });
    } catch {
      set({ rangeLoading: false });
    }
  },

  heatmapData: {},
  heatmapLoading: false,
  heatmapError: false,
  heatmapFetchedAt: 0,

  fetchHeatmap: async () => {
    if (get().heatmapLoading) return;
    if (
      Object.keys(get().heatmapData).length > 0 &&
      Date.now() - get().heatmapFetchedAt < HEATMAP_STALE_MS
    ) {
      return;
    }

    if (!window.feynest?.usage?.heatmap) {
      set({ heatmapError: true });
      return;
    }

    set({ heatmapLoading: true, heatmapError: false });

    try {
      const data = await window.feynest.usage.heatmap();
      set({ heatmapData: data, heatmapLoading: false, heatmapFetchedAt: Date.now() });
    } catch {
      set({ heatmapLoading: false, heatmapError: true });
    }
  },

  workdeskActivity: null,
  workdeskActivityLoading: false,
  workdeskActivityError: false,
  workdeskActivityFetchedAt: 0,

  fetchWorkdeskActivity: async (force = false) => {
    if (get().workdeskActivityLoading) return;
    if (
      !force &&
      get().workdeskActivity &&
      Date.now() - get().workdeskActivityFetchedAt < 60_000
    ) {
      return;
    }
    const api = window.feynest?.usage?.workdeskActivity;
    if (!api) {
      set({ workdeskActivityError: true });
      return;
    }
    set({ workdeskActivityLoading: true, workdeskActivityError: false });
    try {
      const data = await api();
      set({
        workdeskActivity: data,
        workdeskActivityLoading: false,
        workdeskActivityFetchedAt: Date.now(),
      });
    } catch {
      set({ workdeskActivityLoading: false, workdeskActivityError: true });
    }
  },

  cloudSummary: null,
  cloudRangeSummary: null,
  cloudHeatmapData: null,
  cloudSummaryFetchedAt: 0,
  cloudRangeFetchedAt: 0,
  cloudHeatmapFetchedAt: 0,

  fetchCloud: async (dateStr?: string) => {
    const target = dateStr ?? get().date;
    if (
      !dateStr &&
      get().cloudSummary &&
      Date.now() - get().cloudSummaryFetchedAt < CLOUD_SUMMARY_STALE_MS
    ) {
      return;
    }
    if (!window.feynest?.usage?.queryCloud) {
      set({ cloudSummary: null });
      return;
    }
    try {
      const data = await window.feynest.usage.queryCloud(target);
      set({ cloudSummary: data ?? null, cloudSummaryFetchedAt: Date.now() });
    } catch {
      set({ cloudSummary: null });
    }
  },

  fetchCloudRange: async (startDate: string, endDate: string) => {
    if (
      get().cloudRangeSummary?.startDate === startDate &&
      get().cloudRangeSummary?.endDate === endDate &&
      Date.now() - get().cloudRangeFetchedAt < CLOUD_SUMMARY_STALE_MS
    ) {
      return;
    }
    if (!window.feynest?.usage?.queryRangeCloud) {
      set({ cloudRangeSummary: null });
      return;
    }
    try {
      const data = await window.feynest.usage.queryRangeCloud(
        startDate,
        endDate,
      );
      set({
        cloudRangeSummary: data ?? null,
        cloudRangeFetchedAt: Date.now(),
      });
    } catch {
      set({ cloudRangeSummary: null });
    }
  },

  fetchCloudHeatmap: async () => {
    if (
      get().cloudHeatmapData &&
      Date.now() - get().cloudHeatmapFetchedAt < CLOUD_HEATMAP_STALE_MS
    ) {
      return;
    }
    if (!window.feynest?.usage?.heatmapCloud) {
      set({ cloudHeatmapData: null });
      return;
    }
    try {
      const data = await window.feynest.usage.heatmapCloud();
      set({ cloudHeatmapData: data ?? null, cloudHeatmapFetchedAt: Date.now() });
    } catch {
      set({ cloudHeatmapData: null });
    }
  },

  relayDevices: [],
  selectedHostIds: [],
  multiDeviceDay: null,
  multiDeviceRange: null,
  remoteSignIns: NO_REMOTE_SIGN_INS,
  multiDeviceDayLoading: false,
  multiDeviceRangeLoading: false,

  fetchRelayDevices: async () => {
    const api = window.feynest?.usage?.listDevices;
    if (!api) return;
    try {
      const devices = await api();
      // A host that was disconnected can't stay chosen: nothing would be left to show.
      const chosen = get().selectedHostIds;
      const kept = chosen.filter((id) => devices.some((d) => d.hostId === id));
      set({ relayDevices: devices, ...(kept.length < chosen.length ? { selectedHostIds: kept } : {}) });
    } catch (err) {
      // The last list stays.
      console.warn("[usage] couldn't list devices:", err);
    }
  },

  fetchMultiDeviceDay: async (dateStr?: string, forceRefresh = false) => {
    const target = dateStr ?? get().date;
    const range: UsageRelayRangeV1 =
      target === todayStr()
        ? { period: "today", date: target, includeHeatmap: true, includeQuotas: true }
        : { period: "custom", date: target, startDate: target, endDate: target, includeHeatmap: true, includeQuotas: true };
    await queryRelay("multiDeviceDay", "multiDeviceDayLoading", target, range, forceRefresh);
  },

  fetchMultiDeviceRange: async (startDate: string, endDate: string, forceRefresh = false) => {
    const range: UsageRelayRangeV1 = { period: "custom", startDate, endDate, includeHeatmap: true, includeQuotas: true };
    await queryRelay("multiDeviceRange", "multiDeviceRangeLoading", `${startDate}:${endDate}`, range, forceRefresh);
  },

  setSelectedHostIds: (hostIds: string[]) => {
    set({ selectedHostIds: hostIds });
  },

  toggleHostSelection: (hostId: string) => {
    const allIds = get().relayDevices.map((d) => d.hostId);
    const next = toggleSelectedHostId(allIds, get().selectedHostIds, hostId);
    set({ selectedHostIds: next });
  },

  selectAllHosts: () => {
    set({ selectedHostIds: [] });
  },

  selectOnlyLocalHost: () => {
    const local = get().relayDevices.find((d) => d.isLocal);
    if (local) set({ selectedHostIds: [local.hostId] });
  },

  pruneCaches: () => {
    set((state) => {
      const summaries = capLruPair(
        state.summaryCache,
        state.summaryFetchedAt,
        MAX_USAGE_SUMMARY_CACHE,
      );
      const ranges = capLruPair(
        state.rangeCache,
        state.rangeFetchedAt,
        MAX_USAGE_RANGE_CACHE,
      );
      if (!summaries.changed && !ranges.changed) return state;
      const nextCachedDates: Record<string, boolean> = {};
      for (const k of Object.keys(summaries.cache)) {
        if (k in state.cachedDates) nextCachedDates[k] = state.cachedDates[k];
      }
      return {
        summaryCache: summaries.cache,
        summaryFetchedAt: summaries.fetchedAt,
        cachedDates: summaries.changed ? nextCachedDates : state.cachedDates,
        rangeCache: ranges.cache,
        rangeFetchedAt: ranges.fetchedAt,
      };
    });
  },
}));
