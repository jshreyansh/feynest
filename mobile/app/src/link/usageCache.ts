import {
  standingUsage,
  usageRangeCacheKey,
  validateUsageRelaySnapshot,
  type UsageRelaySnapshotV1,
} from "../../../../shared/usage-relay";

/**
 * The usage each Mac last sent, kept on the phone so Usage opens with something in it. It names
 * accounts, so it's sealed with the same key as everything that Mac sends.
 */
export interface UsageCacheStore {
  read(macId: string): string | null;
  write(macId: string, sealed: string): void;
  clear(macId: string): void;
}

export interface UsageRangeState {
  /** Still waiting for this range's numbers. */
  loading: boolean;
  /** Still waiting for the heatmap and streaks, which can take longer than the numbers. */
  activityLoading?: boolean;
  snapshot: UsageRelaySnapshotV1 | null;
  fetchedAt?: number;
  /** From an earlier launch: true until the Mac answers again. */
  saved?: boolean;
}

export type UsageByRange = Readonly<Record<string, UsageRangeState>>;

/** Where an accounts-only answer goes: it isn't about a range, and mustn't replace one's numbers. */
export const ACCOUNTS_KEY = "accounts";

const MAX_KEPT = 8;
const MAX_SEALED_CHARS = 450_000;

export const usageKeyFor = (s: UsageRelaySnapshotV1): string => (s.partial ? ACCOUNTS_KEY : usageRangeCacheKey(s.range));

export const usageSnapshots = (byRange: UsageByRange): UsageRelaySnapshotV1[] =>
  Object.values(byRange).flatMap((u) => u.snapshot ?? []);

/** Puts an answer in place. One without the heatmap or streaks keeps the newest ones already here. */
export function withUsageSnapshot(byRange: UsageByRange, snapshot: UsageRelaySnapshotV1, state: Omit<UsageRangeState, "snapshot">): UsageByRange {
  const { heatmap, streaks } = standingUsage(usageSnapshots(byRange));
  const kept: UsageRelaySnapshotV1 = snapshot.partial
    ? snapshot
    : { ...(heatmap ? { heatmap } : {}), ...(streaks ? { streaks } : {}), ...snapshot };
  return prune({ ...byRange, [usageKeyFor(snapshot)]: { ...state, snapshot: kept } });
}

function prune(byRange: UsageByRange): UsageByRange {
  const entries = Object.entries(byRange);
  if (entries.length <= MAX_KEPT) return byRange;
  const busy = (u: UsageRangeState) => u.loading || Boolean(u.activityLoading);
  entries.sort(([, a], [, b]) => Number(busy(b)) - Number(busy(a)) || (b.fetchedAt ?? 0) - (a.fetchedAt ?? 0));
  return Object.fromEntries(entries.slice(0, MAX_KEPT));
}

/** Nothing more is coming for this range, or for any of them. */
export function usageSettled(byRange: UsageByRange, key?: string): UsageByRange {
  return Object.fromEntries(
    Object.entries(byRange).map(([k, u]) => [k, key === undefined || k === key ? { ...u, loading: false, activityLoading: false } : u]),
  );
}

interface Sealer {
  seal(macId: string, plaintext: string): { iv: string; ct: string };
  open(macId: string, box: { iv: string; ct: string }): string | null;
}

export function saveUsage(store: UsageCacheStore, keys: Sealer, macId: string, byRange: UsageByRange): void {
  try {
    const kept = Object.values(byRange).flatMap((u) => (u.snapshot ? [{ at: u.fetchedAt ?? 0, snapshot: u.snapshot }] : []));
    const sealed = JSON.stringify(keys.seal(macId, JSON.stringify({ v: 1, kept })));
    if (sealed.length <= MAX_SEALED_CHARS) store.write(macId, sealed);
  } catch {
    // Only a head start for the next launch.
  }
}

export function readSavedUsage(store: UsageCacheStore, keys: Sealer, macId: string): UsageByRange {
  try {
    const sealed = store.read(macId);
    const text = sealed ? keys.open(macId, JSON.parse(sealed) as { iv: string; ct: string }) : null;
    const file = text ? (JSON.parse(text) as { v?: unknown; kept?: unknown }) : null;
    if (file?.v !== 1 || !Array.isArray(file.kept)) return {};
    const out: Record<string, UsageRangeState> = {};
    for (const raw of file.kept.slice(0, MAX_KEPT) as Array<{ at?: unknown; snapshot?: unknown } | null>) {
      const snapshot = validateUsageRelaySnapshot(raw?.snapshot);
      if (!snapshot) continue;
      out[usageKeyFor(snapshot)] = { loading: false, saved: true, snapshot, fetchedAt: typeof raw?.at === "number" ? raw.at : 0 };
    }
    return out;
  } catch {
    return {};
  }
}
