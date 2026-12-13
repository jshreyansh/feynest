import type { AccountHarnessId, AccountQuotaSnapshot } from "../../shared/accounts";
import type { AntigravityQuotaFetchResult } from "../../src/types";
import { fetchAntigravityQuota } from "../antigravity-quota-fetcher";
import { fetchQuota, type QuotaFetchResult } from "../quota-fetcher";
import { fetchCodexQuota } from "../codex-quota-fetcher";

/**
 * Centralized main-process QuotaHub (T-105).
 *
 * Replaces duplicate un-backed-off quota polling from Renderer + Notch Island with
 * one coordinator that provides:
 * - Per-account TTL caching (default 5 min)
 * - Per-account exponential backoff with jitter on 429 / transient failures (5m -> 40m)
 * - In-flight request deduplication + serialized polling for Claude OAuth endpoint
 * - Live stream quota updates from ChatEngine (Claude stream / Codex app-server)
 *   taking precedence without extra network calls.
 */

export interface QuotaHubTarget {
  accountId: string;
  harness: AccountHarnessId;
  isSystemDefault: boolean;
  configDir?: string;
  /** For active-slot harnesses (Antigravity): true when this account is currently loaded in live `~/.gemini`. */
  useLiveHome?: boolean;
}

interface AccountQuotaEntry {
  snapshot: AccountQuotaSnapshot | null;
  lastAttemptAt: number;
  backoffUntil: number;
  consecutiveFailures: number;
  lastFailureRateLimited: boolean;
}

export interface QuotaHubOptions {
  ttlMs?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  minRefreshIntervalMs?: number;
  now?: () => number;
  fetchClaude?: (configDir?: string | null) => Promise<QuotaFetchResult>;
  fetchCodex?: (codexHome?: string | null) => Promise<QuotaFetchResult>;
  fetchAntigravity?: (vaultHomeDir?: string | null) => Promise<AntigravityQuotaFetchResult>;
}

const DEFAULT_TTL_MS = 5 * 60 * 1000;
const DEFAULT_BASE_BACKOFF_MS = 5 * 60 * 1000;
const DEFAULT_MAX_BACKOFF_MS = 40 * 60 * 1000;
const DEFAULT_MIN_REFRESH_MS = 15 * 1000;

export class QuotaHub {
  private readonly entries = new Map<string, AccountQuotaEntry>();
  private readonly inFlight = new Map<string, Promise<AccountQuotaSnapshot | null>>();
  private readonly listeners = new Set<(accountId: string, snapshot: AccountQuotaSnapshot | null) => void>();
  private claudeSerialTail: Promise<void> = Promise.resolve();

  private readonly ttlMs: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly minRefreshIntervalMs: number;
  private readonly now: () => number;
  private readonly fetchClaude: (configDir?: string | null) => Promise<QuotaFetchResult>;
  private readonly fetchCodex: (codexHome?: string | null) => Promise<QuotaFetchResult>;
  private readonly fetchAntigravity: (vaultHomeDir?: string | null) => Promise<AntigravityQuotaFetchResult>;

  constructor(options?: QuotaHubOptions) {
    this.ttlMs = options?.ttlMs ?? DEFAULT_TTL_MS;
    this.baseBackoffMs = options?.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
    this.maxBackoffMs = options?.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    this.minRefreshIntervalMs = options?.minRefreshIntervalMs ?? DEFAULT_MIN_REFRESH_MS;
    this.now = options?.now ?? (() => Date.now());
    this.fetchClaude = options?.fetchClaude ?? ((configDir) => fetchQuota({ configDir }));
    this.fetchCodex = options?.fetchCodex ?? ((codexHome) => fetchCodexQuota({ codexHome }));
    this.fetchAntigravity =
      options?.fetchAntigravity ??
      ((vaultHomeDir) => fetchAntigravityQuota("agy", vaultHomeDir ? { homeDir: vaultHomeDir } : undefined));
  }

  subscribe(listener: (accountId: string, snapshot: AccountQuotaSnapshot | null) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(accountId: string, snapshot: AccountQuotaSnapshot | null): void {
    for (const listener of this.listeners) {
      try {
        listener(accountId, snapshot);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  getCached(accountId: string): AccountQuotaSnapshot | null {
    return this.entries.get(accountId)?.snapshot ?? null;
  }

  /**
   * Records a live quota reading received directly from ChatEngine (Claude stream
   * `rate_limit` event or Codex app-server `account/rateLimits/read`), updating the
   * cache immediately with zero extra network calls.
   */
  recordLiveQuota(accountId: string, snapshot: AccountQuotaSnapshot): void {
    this.entries.set(accountId, {
      snapshot: { ...snapshot, stale: false },
      lastAttemptAt: this.now(),
      backoffUntil: 0,
      consecutiveFailures: 0,
      lastFailureRateLimited: Boolean(snapshot.rateLimited),
    });
    this.emit(accountId, { ...snapshot, stale: false });
  }

  clearAccount(accountId: string): void {
    this.entries.delete(accountId);
    this.inFlight.delete(accountId);
  }

  /**
   * Fetches quota for one account respecting TTL, backoff, and in-flight deduplication.
   * When `force` is true (user clicked "Refresh"), respects a short debounce floor
   * (`minRefreshIntervalMs`) and still honors active 429 rate-limit backoff.
   */
  async getQuota(
    target: QuotaHubTarget,
    options?: { force?: boolean },
  ): Promise<{ ok: boolean; data?: AccountQuotaSnapshot; rateLimited: boolean }> {
    const nowMs = this.now();
    const existing = this.entries.get(target.accountId);

    // Honor active backoff window (protects Anthropic OAuth endpoint from 429 storms).
    if (existing && nowMs < existing.backoffUntil) {
      if (existing.snapshot) {
        return {
          ok: true,
          data: { ...existing.snapshot, stale: true },
          rateLimited: existing.lastFailureRateLimited || Boolean(existing.snapshot.rateLimited),
        };
      }
      return { ok: false, rateLimited: existing.lastFailureRateLimited };
    }

    // Fresh cache hit.
    if (existing?.snapshot) {
      const age = nowMs - existing.snapshot.fetchedAt;
      const withinTtl = age < this.ttlMs;
      const withinDebounce = nowMs - existing.lastAttemptAt < this.minRefreshIntervalMs;
      if ((!options?.force && withinTtl) || (options?.force && withinDebounce)) {
        return { ok: true, data: existing.snapshot, rateLimited: false };
      }
    }

    // Deduplicate concurrent callers (Renderer + Notch Island asking simultaneously).
    const pending = this.inFlight.get(target.accountId);
    if (pending) {
      const snap = await pending;
      return snap
        ? { ok: true, data: snap, rateLimited: Boolean(snap.rateLimited) }
        : { ok: false, rateLimited: false };
    }

    let lastRateLimited = false;
    const run = async (): Promise<AccountQuotaSnapshot | null> => {
      const fetchNow = this.now();
      let res: QuotaFetchResult;
      let agyGroups: AccountQuotaSnapshot["groups"];
      if (target.harness === "claude") {
        // Serialize Claude OAuth quota fetches to avoid burst 429s across N accounts.
        res = await this.runSerializedClaude(() =>
          this.fetchClaude(target.isSystemDefault ? undefined : target.configDir),
        );
      } else if (target.harness === "antigravity") {
        const vaultHome = target.useLiveHome ? undefined : target.configDir;
        const agy = await this.fetchAntigravity(vaultHome);
        if (agy.ok && agy.groups.length > 0) {
          agyGroups = agy.groups.map((g) => ({
            name: g.name,
            fiveHour: g.quota.fiveHour,
            sevenDay: g.quota.sevenDay,
          }));
          const tightest5h = [...agy.groups].sort(
            (a, b) => b.quota.fiveHour.utilization - a.quota.fiveHour.utilization,
          )[0];
          const tightest7d = [...agy.groups].sort(
            (a, b) => b.quota.sevenDay.utilization - a.quota.sevenDay.utilization,
          )[0];
          res = {
            ok: true,
            data: {
              fiveHour: tightest5h.quota.fiveHour,
              sevenDay: tightest7d.quota.sevenDay,
              fetchedAt: tightest5h.quota.fetchedAt || fetchNow,
            },
          };
        } else {
          res = { ok: false, rateLimited: Boolean(!agy.ok && agy.rateLimited) };
        }
      } else {
        res = await this.fetchCodex(target.isSystemDefault ? undefined : target.configDir);
      }

      if (res.ok) {
        const snapshot: AccountQuotaSnapshot = {
          fiveHour: res.data.fiveHour,
          sevenDay: res.data.sevenDay,
          fetchedAt: res.data.fetchedAt || fetchNow,
          source:
            target.harness === "claude"
              ? "oauth-api"
              : target.harness === "antigravity"
                ? "agy-cli"
                : "jsonl",
          stale: false,
          rateLimited: false,
          ...(agyGroups ? { groups: agyGroups } : {}),
        };
          this.entries.set(target.accountId, {
          snapshot,
          lastAttemptAt: fetchNow,
          backoffUntil: 0,
          consecutiveFailures: 0,
          lastFailureRateLimited: false,
        });
        this.emit(target.accountId, snapshot);
        return snapshot;
      }

      lastRateLimited = res.rateLimited;
      // Re-read current entry after await so a live quota event that arrived mid-fetch is never clobbered.
      const latest = this.entries.get(target.accountId);
      if (latest && latest.lastAttemptAt > fetchNow && latest.snapshot) {
        return latest.snapshot;
      }
      const baseEntry = latest ?? existing;
      const prevFailures = baseEntry?.consecutiveFailures ?? 0;
      const nextFailures = prevFailures + 1;
      const rawDelay = Math.min(
        this.maxBackoffMs,
        this.baseBackoffMs * Math.pow(2, nextFailures - 1),
      );
      // Deterministic-bounded +/- 15% jitter so N accounts don't wake up in lockstep.
      const jitterFactor = 0.85 + Math.random() * 0.3;
      const backoffMs = res.rateLimited ? Math.round(rawDelay * jitterFactor) : Math.min(this.ttlMs, rawDelay);

      const staleSnapshot = baseEntry?.snapshot
        ? { ...baseEntry.snapshot, stale: true, rateLimited: res.rateLimited || baseEntry.snapshot.rateLimited }
        : null;

      this.entries.set(target.accountId, {
        snapshot: staleSnapshot,
        lastAttemptAt: fetchNow,
        backoffUntil: fetchNow + backoffMs,
        consecutiveFailures: nextFailures,
        lastFailureRateLimited: res.rateLimited,
      });
      this.emit(target.accountId, staleSnapshot);
      return staleSnapshot;
    };

    const promise = run().finally(() => {
      this.inFlight.delete(target.accountId);
    });
    this.inFlight.set(target.accountId, promise);

    const snapshot = await promise;
    if (snapshot) {
      return { ok: true, data: snapshot, rateLimited: lastRateLimited };
    }
    return { ok: false, rateLimited: lastRateLimited };
  }

  private runSerializedClaude<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.claudeSerialTail.then(fn, fn);
    this.claudeSerialTail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /**
   * Refreshes a batch of accounts (staggered/serialized for Claude).
   */
  async refreshAll(
    targets: readonly QuotaHubTarget[],
    options?: { force?: boolean },
  ): Promise<Map<string, AccountQuotaSnapshot | null>> {
    const results = new Map<string, AccountQuotaSnapshot | null>();
    await Promise.all(
      targets.map(async (target) => {
        const res = await this.getQuota(target, options);
        results.set(target.accountId, res.data ?? this.getCached(target.accountId));
      }),
    );
    return results;
  }
}
