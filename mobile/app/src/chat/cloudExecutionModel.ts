import type { CloudVendor } from "../../../../shared/execution-target";
import type { MobileThreadExecution } from "../../../../shared/mobile-protocol";

export const CLOUD_STALE_MS = 5 * 60_000;
const MAX_FUTURE_SKEW_MS = 30_000;

export function cloudProviderName(provider: CloudVendor | undefined): string {
  switch (provider) {
    case "claude":
      return "Claude";
    case "codex":
      return "Codex";
    case "antigravity":
      return "Antigravity";
    default:
      return "Cloud";
  }
}

export function cloudProviderFullName(provider: CloudVendor | undefined): string {
  return provider ? `${cloudProviderName(provider)} Cloud` : "Cloud";
}

export function isVendorCloudExecutionMeta(
  execution: MobileThreadExecution | null | undefined,
): execution is MobileThreadExecution & { kind: "vendor_cloud"; provider: CloudVendor } {
  return execution?.kind === "vendor_cloud" && !!execution.provider;
}

/**
 * Formats when a Cloud session's state was last confirmed by the Mac.
 * Returns "Unknown" when never confirmed or if the timestamp is invalid/future.
 */
export function formatLastConfirmed(lastConfirmedAt: number | null | undefined, now = Date.now()): string {
  if (
    typeof lastConfirmedAt !== "number" ||
    !Number.isFinite(lastConfirmedAt) ||
    lastConfirmedAt < 0 ||
    lastConfirmedAt - now > MAX_FUTURE_SKEW_MS
  ) {
    return "Unknown";
  }
  const ageMs = Math.max(0, now - lastConfirmedAt);
  const ageMin = Math.floor(ageMs / 60_000);
  if (ageMin < 1) return "Last confirmed just now";
  if (ageMin < 60) return `Last confirmed ${ageMin} min ago`;
  const hours = Math.floor(ageMin / 60);
  if (hours < 24) return `Last confirmed ${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `Last confirmed ${days}d ago`;
}

export interface MobileCloudSummary {
  isCloud: boolean;
  provider: CloudVendor | null;
  providerLabel: string;
  stateLabel: string;
  stateTone: "ok" | "warn" | "err" | "neutral";
  confirmedLabel: string;
  /** True ONLY when the Mac is online, attached, authoritative, fresh, and reports active work. */
  isConfirmedLiveWorking: boolean;
  /** Compact single-line summary for thread rows and chat headers. */
  detailLine: string;
  stale: boolean;
}

/**
 * Honest phone-side presentation of a thread's Cloud execution metadata.
 * Never claims a Cloud session is working when detached, stale, unconfirmed, or while the Mac is away.
 */
export function describeMobileCloudExecution(
  execution: MobileThreadExecution | null | undefined,
  opts: { macOnline: boolean; now?: number } = { macOnline: true },
): MobileCloudSummary | null {
  if (!isVendorCloudExecutionMeta(execution)) return null;
  const now = opts.now ?? Date.now();
  const provider = execution.provider;
  const providerLabel = cloudProviderFullName(provider);
  const confirmedLabel = formatLastConfirmed(execution.lastConfirmedAt, now);
  const validTimestamp = confirmedLabel !== "Unknown";
  const ageMs = validTimestamp ? Math.max(0, now - (execution.lastConfirmedAt as number)) : Number.POSITIVE_INFINITY;

  // Claude's launch PTY exiting does not mean the Cloud session finished.
  const effectiveRemoteState =
    provider === "claude" && execution.remoteState === "finished" ? "unknown" : execution.remoteState;

  const isFreshWorking =
    effectiveRemoteState === "working" || effectiveRemoteState === "starting"
      ? ageMs <= CLOUD_STALE_MS
      : true;

  const authoritativeLive =
    opts.macOnline &&
    execution.attachment === "attached" &&
    execution.certainty === "authoritative" &&
    validTimestamp &&
    isFreshWorking;

  if (!authoritativeLive) {
    let stateLabel = "Unknown";
    let stateTone: MobileCloudSummary["stateTone"] = "neutral";
    if (effectiveRemoteState === "waiting_human") {
      stateLabel = "Needs you";
      stateTone = "warn";
    } else if (effectiveRemoteState === "finished") {
      stateLabel = "Finished";
      stateTone = "ok";
    } else if (effectiveRemoteState === "failed") {
      stateLabel = "Failed";
      stateTone = "err";
    }
    const detailLine =
      stateLabel === "Unknown"
        ? confirmedLabel === "Unknown"
          ? opts.macOnline
            ? "Unknown"
            : "Unknown · Mac away"
          : confirmedLabel
        : confirmedLabel === "Unknown"
          ? stateLabel
          : `${stateLabel} · ${confirmedLabel}`;
    return {
      isCloud: true,
      provider,
      providerLabel,
      stateLabel,
      stateTone,
      confirmedLabel,
      isConfirmedLiveWorking: false,
      detailLine,
      stale: !validTimestamp || ageMs > CLOUD_STALE_MS || execution.attachment !== "attached" || !opts.macOnline,
    };
  }

  let stateLabel = "Unknown";
  let stateTone: MobileCloudSummary["stateTone"] = "neutral";
  let isConfirmedLiveWorking = false;

  switch (effectiveRemoteState) {
    case "starting":
      stateLabel = "Starting";
      isConfirmedLiveWorking = true;
      break;
    case "working":
      stateLabel = "Working";
      isConfirmedLiveWorking = true;
      break;
    case "waiting_human":
      stateLabel = "Needs you";
      stateTone = "warn";
      break;
    case "finished":
      stateLabel = "Finished";
      stateTone = "ok";
      break;
    case "failed":
      stateLabel = "Failed";
      stateTone = "err";
      break;
    case "idle":
      stateLabel = "Idle";
      break;
    default:
      stateLabel = "Unknown";
      break;
  }

  const detailLine =
    stateLabel === "Unknown" ? confirmedLabel : `${stateLabel} · ${confirmedLabel}`;

  return {
    isCloud: true,
    provider,
    providerLabel,
    stateLabel,
    stateTone,
    confirmedLabel,
    isConfirmedLiveWorking,
    detailLine,
    stale: false,
  };
}
