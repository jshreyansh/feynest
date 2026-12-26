import type { MergedDeviceUsageV1 } from "../../../shared/usage-relay";
import type { UsageRangeSummary, UsageSummary } from "../../types";
import type { HeatmapEntry } from "../../stores/usageStore";

/**
 * Converts a `MergedDeviceUsageV1` (single-day query) into Desktop's `UsageSummary`
 * shape so all existing UsagePanel / UsageOverlay charts, models, projects, and totals
 * work seamlessly across multiple E2EE relay devices without requiring Supabase login.
 */
export function mergedUsageToDaySummary(
  merged: MergedDeviceUsageV1,
  dateStr: string,
  localSummary?: UsageSummary | null,
): UsageSummary {
  const localOnly =
    merged.devices.length === 1 && merged.devices[0].isLocal && merged.isAllDevices;

  return {
    date: dateStr,
    sessions: merged.totals.sessions,
    sessionUsage: localOnly && localSummary ? localSummary.sessionUsage : [],
    totalInput: merged.totals.input,
    totalOutput: merged.totals.output,
    totalCacheRead: merged.totals.cacheRead,
    totalCacheCreate5m: merged.totals.cacheCreate5m,
    totalCacheCreate1h: merged.totals.cacheCreate1h,
    totalCost: merged.totals.cost,
    buckets: merged.buckets.map((b, idx) => ({
      label: b.label,
      hourStart: b.hourStart ?? idx,
      input: b.input,
      output: b.output,
      cacheRead: b.cacheRead,
      cacheCreate5m: b.cacheCreate5m,
      cacheCreate1h: b.cacheCreate1h,
      cost: b.cost,
      calls: b.calls,
    })),
    projects: merged.projects.map((p) => ({
      path: p.key || p.name,
      name: p.name,
      input: p.input,
      output: p.output,
      cacheRead: p.cacheRead,
      cacheCreate5m: p.cacheCreate5m,
      cacheCreate1h: p.cacheCreate1h,
      cost: p.cost,
      calls: p.calls,
    })),
    models: merged.models.map((m) => ({
      model: m.model,
      input: m.input,
      output: m.output,
      cacheRead: m.cacheRead,
      cacheCreate5m: m.cacheCreate5m,
      cacheCreate1h: m.cacheCreate1h,
      cost: m.cost,
      calls: m.calls,
    })),
    ...(localOnly && localSummary?.byAccount ? { byAccount: localSummary.byAccount } : {}),
  };
}

/**
 * Converts a `MergedDeviceUsageV1` (multi-day range query) into Desktop's `UsageRangeSummary`.
 */
export function mergedUsageToRangeSummary(
  merged: MergedDeviceUsageV1,
  startDate: string,
  endDate: string,
  localRange?: UsageRangeSummary | null,
): UsageRangeSummary {
  const localOnly =
    merged.devices.length === 1 && merged.devices[0].isLocal && merged.isAllDevices;

  return {
    startDate,
    endDate,
    days: merged.buckets.map((b) => ({
      date: b.date ?? b.key,
      input: b.input,
      output: b.output,
      cacheRead: b.cacheRead,
      cacheCreate5m: b.cacheCreate5m,
      cacheCreate1h: b.cacheCreate1h,
      cost: b.cost,
      calls: b.calls,
    })),
    sessions: merged.totals.sessions,
    totalInput: merged.totals.input,
    totalOutput: merged.totals.output,
    totalCacheRead: merged.totals.cacheRead,
    totalCacheCreate5m: merged.totals.cacheCreate5m,
    totalCacheCreate1h: merged.totals.cacheCreate1h,
    totalCost: merged.totals.cost,
    projects: merged.projects.map((p) => ({
      path: p.key || p.name,
      name: p.name,
      input: p.input,
      output: p.output,
      cacheRead: p.cacheRead,
      cacheCreate5m: p.cacheCreate5m,
      cacheCreate1h: p.cacheCreate1h,
      cost: p.cost,
      calls: p.calls,
    })),
    models: merged.models.map((m) => ({
      model: m.model,
      input: m.input,
      output: m.output,
      cacheRead: m.cacheRead,
      cacheCreate5m: m.cacheCreate5m,
      cacheCreate1h: m.cacheCreate1h,
      cost: m.cost,
      calls: m.calls,
    })),
    ...(localOnly && localRange?.byAccount ? { byAccount: localRange.byAccount } : {}),
  };
}

/**
 * Returns true when the E2EE multi-device aggregator has cross-device data or an active
 * subset device filter that should drive the Usage dashboard directly (zero Supabase needed).
 */
export function shouldUseRelayMultiDevice(
  merged: MergedDeviceUsageV1 | null,
  selectedHostIds: readonly string[],
): boolean {
  if (!merged) return false;
  if (merged.allHostIds.length > 1) return true;
  if (selectedHostIds.length > 0 && merged.devices.length > 0) return true;
  return false;
}

/**
 * True while this Mac's own numbers would be wrong to show: other devices are being asked,
 * or the person chose devices and there's no answer for them.
 */
export function awaitingRelayUsage(
  merged: MergedDeviceUsageV1 | null,
  loading: boolean,
  deviceCount: number,
  selectedHostIds: readonly string[],
): boolean {
  if (merged) return false;
  return selectedHostIds.length > 0 || (loading && deviceCount > 1);
}

/**
 * Toggles one host inside the multi-select device filter (`[]` represents All devices).
 */
export function toggleSelectedHostId(
  allHostIds: readonly string[],
  currentSelected: readonly string[],
  hostId: string,
): string[] {
  if (allHostIds.length === 0) return [];
  // Empty array means "all selected". Toggling one off starts an explicit subset with all others.
  const effective =
    currentSelected.length === 0 ? new Set(allHostIds) : new Set(currentSelected);
  if (effective.has(hostId)) {
    effective.delete(hostId);
  } else {
    effective.add(hostId);
  }
  // Never leave an empty 0-device selection; collapse full selection back to [] (All devices).
  if (effective.size === 0 || effective.size === allHostIds.length) {
    return [];
  }
  return allHostIds.filter((id) => effective.has(id));
}

/**
 * Every device's days. The relay carries the last 90, so for all devices the days before that
 * still come from this Mac's (or the account's) own history.
 */
export function extractRelayHeatmap(
  merged: MergedDeviceUsageV1 | null,
  base: Record<string, HeatmapEntry> | null = null,
): Record<string, HeatmapEntry> | null {
  if (!merged) return null;
  const first = Object.keys(merged.heatmap).sort()[0];
  if (!first) return null;
  if (!merged.isAllDevices || !base) return merged.heatmap;
  const older = Object.entries(base).filter(([date]) => date < first);
  return { ...Object.fromEntries(older), ...merged.heatmap };
}
