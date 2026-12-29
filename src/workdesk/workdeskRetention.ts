/**
 * Featherweight Feynest Wave 2 — Track T8 (A5 Runtime Retention Diet).
 *
 * Pure LRU retention helpers for `WorkdeskView.tsx`:
 * 1. Caps `parked` Grid tabs to `MAX_PARKED_TABS = 3` (LRU eviction) so old
 *    chat/file/session DOM trees are reclaimed instead of growing unbounded.
 * 2. Caps retained Overview browser preview URLs to `MAX_OVERVIEW_PREVIEWS`
 *    (LRU eviction), drops stale previews when workdesks switch or cards close,
 *    and revokes any `blob:` URLs upon eviction/replacement/clear.
 */

export const MAX_PARKED_TABS = 3;
export const MAX_OVERVIEW_PREVIEWS = 12;

/**
 * Records a parked tab key as most-recently-used and evicts oldest parked tabs
 * beyond `maxParked` (`MAX_PARKED_TABS = 3`).
 */
export function recordParkedTab(
  parked: readonly string[],
  key: string,
  maxParked = MAX_PARKED_TABS,
): string[] {
  const limit = Math.max(0, Math.floor(maxParked));
  if (limit === 0) return [];
  const next = parked.filter((existing) => existing !== key);
  next.push(key);
  return next.length > limit ? next.slice(next.length - limit) : next;
}

/**
 * Reconciles the parked tab list against currently valid cards and currently
 * active keys (open tab / popped panels), dropping closed or active keys while
 * maintaining LRU order and the `maxParked` ceiling.
 */
export function reconcileParkedTabs(
  parked: readonly string[],
  validKeys: ReadonlySet<string>,
  activeKeys: ReadonlySet<string>,
  maxParked = MAX_PARKED_TABS,
): string[] {
  const limit = Math.max(0, Math.floor(maxParked));
  if (limit === 0 || parked.length === 0) return [];
  const filtered: string[] = [];
  for (const key of parked) {
    if (!validKeys.has(key) || activeKeys.has(key)) continue;
    if (!filtered.includes(key)) filtered.push(key);
  }
  return filtered.length > limit
    ? filtered.slice(filtered.length - limit)
    : filtered;
}

export interface OverviewPreviewCacheOptions {
  maxEntries?: number;
  revokeBlobUrl?: (url: string) => void;
}

interface PreviewEntry {
  url: string;
  workdeskId: string;
}

function defaultRevokeBlobUrl(url: string): void {
  if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(url);
  }
}

/**
 * Bounded LRU cache for Overview browser preview images (`data:` / `blob:` /
 * `feynest-paper://`). Automatically drops previews belonging to closed cards
 * or inactive workdesks and revokes any evicted/replaced `blob:` URLs.
 */
export class OverviewPreviewCache {
  private readonly maxEntries: number;
  private readonly revokeBlobUrl: (url: string) => void;
  private readonly entries = new Map<string, PreviewEntry>();

  constructor(options: OverviewPreviewCacheOptions = {}) {
    this.maxEntries = Math.max(
      0,
      Math.floor(options.maxEntries ?? MAX_OVERVIEW_PREVIEWS),
    );
    this.revokeBlobUrl = options.revokeBlobUrl ?? defaultRevokeBlobUrl;
  }

  private maybeRevoke(url: string | undefined): void {
    if (url && url.startsWith("blob:")) {
      try {
        this.revokeBlobUrl(url);
      } catch {
        // Ignore revocation errors for already-revoked object URLs.
      }
    }
  }

  size(): number {
    return this.entries.size;
  }

  get(cardId: string): string | undefined {
    const entry = this.entries.get(cardId);
    if (!entry) return undefined;
    // Touch LRU order.
    this.entries.delete(cardId);
    this.entries.set(cardId, entry);
    return entry.url;
  }

  set(cardId: string, url: string, workdeskId: string): void {
    if (this.maxEntries === 0) {
      this.maybeRevoke(url);
      return;
    }
    const existing = this.entries.get(cardId);
    if (existing) {
      if (existing.url !== url) {
        this.maybeRevoke(existing.url);
      }
      this.entries.delete(cardId);
    }
    this.entries.set(cardId, { url, workdeskId });
    this.evictOverflow();
  }

  delete(cardId: string): boolean {
    const existing = this.entries.get(cardId);
    if (!existing) return false;
    this.entries.delete(cardId);
    this.maybeRevoke(existing.url);
    return true;
  }

  clearWorkdesk(workdeskId: string): void {
    for (const [cardId, entry] of [...this.entries.entries()]) {
      if (entry.workdeskId === workdeskId) {
        this.entries.delete(cardId);
        this.maybeRevoke(entry.url);
      }
    }
  }

  clearAll(): void {
    for (const entry of this.entries.values()) {
      this.maybeRevoke(entry.url);
    }
    this.entries.clear();
  }

  /**
   * Synchronizes cached previews against the current workdesk's live browser IDs
   * and incoming snapshot map, returning a bounded `Record<string, string>`.
   */
  sync(
    incoming: Readonly<Record<string, string>>,
    validIds: ReadonlySet<string>,
    workdeskId: string,
  ): Record<string, string> {
    // Drop entries for other workdesks or closed browser cards first.
    for (const [cardId, entry] of [...this.entries.entries()]) {
      if (entry.workdeskId !== workdeskId || !validIds.has(cardId)) {
        this.entries.delete(cardId);
        this.maybeRevoke(entry.url);
      }
    }

    for (const [cardId, url] of Object.entries(incoming)) {
      if (!url || !validIds.has(cardId)) continue;
      this.set(cardId, url, workdeskId);
    }

    return this.toRecord();
  }

  toRecord(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [cardId, entry] of this.entries.entries()) {
      out[cardId] = entry.url;
    }
    return out;
  }

  private evictOverflow(): void {
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      this.maybeRevoke(oldest?.url);
    }
  }
}
