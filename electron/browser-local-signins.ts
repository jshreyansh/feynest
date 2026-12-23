/**
 * Persisted per-profile "signed in here" store and live sign-in tracker.
 *
 * When a user signs in to a site inside Feynest (or, in Step 1, when Feynest's
 * vault signs in), that `(identityId, site)` pair is recorded here so automatic
 * Sync from Chrome leaves that site's cookies alone until the user signs out or
 * explicitly chooses "Use Chrome's login".
 */

import fs from "node:fs";
import path from "node:path";
import {
  isChromeManagedSignInSite,
  isLoginCookieName,
  isLoginLikeUrl,
  siteKeyForHost,
  siteKeyForUrl,
  type LocalSignInEntry,
  type LocalSignInReason,
} from "../shared/browser-local-signins";

interface PersistedLocalSignIns {
  version: 1;
  byIdentity: Record<string, Record<string, { signedInAt: number; reason: LocalSignInReason }>>;
}

const LOGIN_WINDOW_MS = 2 * 60 * 1000;
/**
 * Chromium delivers `session.cookies.on("changed")` asynchronously over Mojo
 * IPC, so events caused by a Chrome sync can land briefly after `endSync()`.
 */
const POST_SYNC_QUIET_MS = 2_000;

/** Electron 41 / Chromium cookie insertion causes (plus legacy "explicit"). */
const COOKIE_INSERT_CAUSES = new Set([
  "inserted",
  "inserted-no-change-overwrite",
  "inserted-no-value-change-overwrite",
  "explicit",
]);

/** Electron 41 / Chromium cookie removal causes for sign-out / expiry. */
const COOKIE_REMOVE_CAUSES = new Set([
  "explicit",
  "expired",
  "expired-overwrite",
]);

export class BrowserLocalSignInStore {
  private readonly filePath: string;
  private data: PersistedLocalSignIns;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.data = this.load();
  }

  list(identityId: string): LocalSignInEntry[] {
    const sites = this.data.byIdentity[identityId];
    if (!sites) return [];
    return Object.entries(sites)
      .map(([site, meta]) => ({ site, signedInAt: meta.signedInAt, reason: meta.reason }))
      .sort((a, b) => b.signedInAt - a.signedInAt);
  }

  listAll(): Record<string, LocalSignInEntry[]> {
    const out: Record<string, LocalSignInEntry[]> = {};
    for (const identityId of Object.keys(this.data.byIdentity)) {
      const entries = this.list(identityId);
      if (entries.length > 0) out[identityId] = entries;
    }
    return out;
  }

  protectedSitesFor(identityId: string): Set<string> {
    const sites = this.data.byIdentity[identityId];
    return new Set(sites ? Object.keys(sites) : []);
  }

  has(identityId: string, hostOrUrl: string): boolean {
    const site = hostOrUrl.includes("://") ? siteKeyForUrl(hostOrUrl) : siteKeyForHost(hostOrUrl);
    if (!site) return false;
    return Boolean(this.data.byIdentity[identityId]?.[site]);
  }

  mark(
    identityId: string,
    hostOrUrl: string,
    reason: LocalSignInReason = "manual",
    now = Date.now(),
  ): LocalSignInEntry | null {
    if (!identityId || typeof identityId !== "string") return null;
    const site = hostOrUrl.includes("://") ? siteKeyForUrl(hostOrUrl) : siteKeyForHost(hostOrUrl);
    if (!site) return null;
    if (reason === "manual" && isChromeManagedSignInSite(site)) return null;

    const existing = this.data.byIdentity[identityId] ?? {};
    existing[site] = { signedInAt: now, reason };
    this.data.byIdentity[identityId] = existing;
    this.save();
    return { site, signedInAt: now, reason };
  }

  clear(identityId: string, siteOrHost: string): boolean {
    const site = siteOrHost.includes("://") ? siteKeyForUrl(siteOrHost) : siteKeyForHost(siteOrHost);
    if (!site) return false;
    const existing = this.data.byIdentity[identityId];
    if (!existing || !existing[site]) return false;
    delete existing[site];
    if (Object.keys(existing).length === 0) {
      delete this.data.byIdentity[identityId];
    }
    this.save();
    return true;
  }

  clearIdentity(identityId: string): boolean {
    if (!this.data.byIdentity[identityId]) return false;
    delete this.data.byIdentity[identityId];
    this.save();
    return true;
  }

  private load(): PersistedLocalSignIns {
    try {
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedLocalSignIns>;
      if (parsed && parsed.version === 1 && parsed.byIdentity && typeof parsed.byIdentity === "object") {
        const clean: PersistedLocalSignIns["byIdentity"] = {};
        for (const [identityId, siteMap] of Object.entries(parsed.byIdentity)) {
          if (!identityId || !siteMap || typeof siteMap !== "object") continue;
          const entries: Record<string, { signedInAt: number; reason: LocalSignInReason }> = {};
          for (const [siteKey, meta] of Object.entries(siteMap)) {
            const normalized = siteKeyForHost(siteKey);
            if (!normalized || !meta || typeof meta !== "object") continue;
            const m = meta as { signedInAt?: unknown; reason?: unknown };
            entries[normalized] = {
              signedInAt: typeof m.signedInAt === "number" ? m.signedInAt : 0,
              reason: m.reason === "saved_login" ? "saved_login" : "manual",
            };
          }
          if (Object.keys(entries).length > 0) clean[identityId] = entries;
        }
        return { version: 1, byIdentity: clean };
      }
    } catch {
      // Missing or invalid file starts empty.
    }
    return { version: 1, byIdentity: {} };
  }

  private save(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const staging = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(staging, JSON.stringify(this.data, null, 2), { encoding: "utf8", mode: 0o600 });
      fs.chmodSync(staging, 0o600);
      fs.renameSync(staging, this.filePath);
    } catch (error) {
      try {
        fs.unlinkSync(staging);
      } catch {
        // ignore cleanup error
      }
      throw error;
    }
  }
}

export interface ObservedCookieChange {
  domain?: string;
  name: string;
  httpOnly?: boolean;
  session?: boolean;
}

/**
 * Connects live browser navigations and cookie changes in Feynest partitions to
 * BrowserLocalSignInStore, ignoring cookies written while Chrome sync runs.
 */
export class LocalSignInTracker {
  private readonly syncingCounts = new Map<string, number>();
  /** `identityId` -> timestamp until which post-sync async cookie events are ignored. */
  private readonly syncQuietUntil = new Map<string, number>();
  /** `${identityId}\0${site}` -> expiry timestamp of active login window */
  private readonly loginWindows = new Map<string, number>();

  constructor(private readonly store: BrowserLocalSignInStore) {}

  beginSync(identityId: string): void {
    this.syncingCounts.set(identityId, (this.syncingCounts.get(identityId) ?? 0) + 1);
  }

  endSync(identityId: string, now = Date.now()): void {
    const next = (this.syncingCounts.get(identityId) ?? 0) - 1;
    if (next <= 0) {
      this.syncingCounts.delete(identityId);
      this.syncQuietUntil.set(identityId, now + POST_SYNC_QUIET_MS);
    } else {
      this.syncingCounts.set(identityId, next);
    }
  }

  isSyncing(identityId: string, now = Date.now()): boolean {
    if ((this.syncingCounts.get(identityId) ?? 0) > 0) return true;
    const until = this.syncQuietUntil.get(identityId);
    if (until === undefined) return false;
    if (now < until) return true;
    this.syncQuietUntil.delete(identityId);
    return false;
  }

  /**
   * Call when a guest browser page in `identityId` visits a URL. If the URL
   * looks like a login/auth/OAuth page, opens a short window so login cookies
   * set for that site right afterward mark it as "signed in here".
   */
  noteNavigation(identityId: string, url: string, now = Date.now()): void {
    if (!identityId || !isLoginLikeUrl(url)) return;
    const site = siteKeyForUrl(url);
    if (!site || isChromeManagedSignInSite(site)) return;
    this.loginWindows.set(`${identityId}\0${site}`, now + LOGIN_WINDOW_MS);
  }

  /** Explicitly open a login window for a site (e.g. password form interaction). */
  noteLoginPage(identityId: string, url: string, now = Date.now()): void {
    const site = siteKeyForUrl(url);
    if (!site || isChromeManagedSignInSite(site)) return;
    this.loginWindows.set(`${identityId}\0${site}`, now + LOGIN_WINDOW_MS);
  }

  private hasActiveLoginWindow(identityId: string, site: string, now: number): boolean {
    const key = `${identityId}\0${site}`;
    const until = this.loginWindows.get(key);
    if (until === undefined) return false;
    if (until < now) {
      this.loginWindows.delete(key);
      return false;
    }
    return true;
  }

  /**
   * Processes a session cookie change event.
   * Returns `"marked"`, `"cleared"`, or `null`.
   */
  handleCookieChange(
    identityId: string,
    cookie: ObservedCookieChange,
    cause: string,
    removed: boolean,
    opts: { now?: number; remainingLoginCookiesForSite?: number } = {},
  ): "marked" | "cleared" | null {
    const now = opts.now ?? Date.now();
    if (!identityId || this.isSyncing(identityId, now)) return null;
    const site = cookie.domain ? siteKeyForHost(cookie.domain) : null;
    if (!site || isChromeManagedSignInSite(site)) return null;

    if (!removed) {
      if (!COOKIE_INSERT_CAUSES.has(cause)) return null;
      if (!this.hasActiveLoginWindow(identityId, site, now)) return null;
      // Symmetric with removal detection: only login-like cookies mark a site,
      // preventing bot-protection / CSRF cookies on unsubmitted login pages
      // from falsely locking out Chrome sync.
      if (!isLoginCookieName(cookie.name)) return null;
      const entry = this.store.mark(identityId, site, "manual", now);
      return entry ? "marked" : null;
    }

    // Cookie removed: if the site was signed in here and no login cookies remain,
    // treat it as a sign-out and let Chrome sync resume for this site.
    if (!COOKIE_REMOVE_CAUSES.has(cause)) return null;
    if (
      this.store.has(identityId, site) &&
      isLoginCookieName(cookie.name) &&
      opts.remainingLoginCookiesForSite === 0
    ) {
      return this.store.clear(identityId, site) ? "cleared" : null;
    }
    return null;
  }
}
