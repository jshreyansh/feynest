import {
  formatAsOfLabel,
  formatUsageDeviceScopeLabel,
  type DeviceUsageBreakdownEntry,
  type MergedDeviceQuotaEntry,
  type MergedDeviceUsageV1,
  type UsageRelayPeriod,
  type UsageRelayQuotaProviderId,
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

export function formatMobileModelName(model: string): string {
  return model
    .replace(/^antigravity:/i, "AGY · ")
    .replace(/^opencode:/i, "OC · ")
    .replace(/^claude-/i, "")
    .replace(/-/g, " ");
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
