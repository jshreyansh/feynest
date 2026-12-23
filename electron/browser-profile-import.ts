import { execFile } from "node:child_process";
import {
  createDecipheriv,
  createHash,
  pbkdf2Sync,
  randomUUID,
} from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { Cookies } from "electron";
import type {
  BrowserProfileCategorySummary,
  BrowserProfileImportBatchResult,
  ImportableBrowserProfile,
} from "../shared/browser-profile-import";
import { partitionForBrowserIdentity } from "../shared/browser-profile-import";
import type { SiteStorageStageResult } from "./browser-site-storage-import";

const execFileAsync = promisify(execFile);
const CHROME_SAFE_STORAGE_SERVICE = "Chrome Safe Storage";
const CHROMIUM_COOKIE_EPOCH_OFFSET_SECONDS = 11_644_473_600;
const MAC_CHROMIUM_IV = Buffer.alloc(16, 0x20);

interface ChromeLocalState {
  profile?: {
    info_cache?: Record<string, {
      name?: unknown;
      user_name?: unknown;
      avatar_icon?: unknown;
    }>;
  };
}

interface ChromiumCookieRow {
  host_key: string;
  name: string;
  path: string;
  value: string;
  encrypted_value_hex: string;
  expires_utc: number;
  is_secure: number;
  is_httponly: number;
  samesite: number;
}

export interface BrowserProfileImportDeps {
  chromeRoot?: string;
  isChromeRunning?: () => Promise<boolean>;
  readChromeSafeStoragePassword?: () => Promise<string>;
  readCookieRows?: (cookieDbPath: string) => Promise<{
    schemaVersion: number;
    rows: ChromiumCookieRow[];
  }>;
  /**
   * Returns a protected site key when a Chrome cookie's host should be skipped
   * (e.g. the user signed in to that site inside Feynest).
   */
  shouldSkipHost?: (hostKey: string) => string | null;
}

export interface CookieImportCounts {
  source: "chrome";
  profileId: string;
  profileName: string;
  importedCookies: number;
  skippedCookies: number;
  failedCookies: number;
  unsupportedCookies: number;
  expiredCookies: number;
  protectedSites?: string[];
}

export interface IdentityImportSession {
  cookies: Pick<Cookies, "set" | "remove"> & { flushStore?: () => Promise<void> };
  flushStorageData: () => void | Promise<void>;
  clearStorageData: () => Promise<void>;
}

export interface BrowserIdentityImportDeps extends BrowserProfileImportDeps {
  fromPartition: (partitionName: string) => IdentityImportSession;
  createIdentityId?: () => string;
  now?: () => number;
  /**
   * Records the partition before it is materialised, so an import that fails
   * afterwards still leaves something that knows the directory exists.
   * `fromPartition` creates the directory whether or not the cookie import
   * throws, and a directory nothing knows about is exactly the orphan this
   * whole registry exists to prevent.
   */
  registerPartition?: (identityId: string, label: string) => void;
  /**
   * Removes the partition directory after a failed import. Returns false when
   * the directory could not go yet — the caller has recorded it for the next
   * start, so the rollback is still complete from the user's side.
   */
  reapPartition?: (identityId: string) => boolean;
  /**
   * Copies the profile's Local Storage into the partition directory. Separate
   * from the cookie path because it moves files rather than records, and it
   * must happen before any session opens the partition — see the call site.
   *
   * Absent, site storage is reported unsupported and only cookies are imported.
   */
  stageSiteStorage?: (input: {
    profileId: string;
    identityId: string;
  }) => SiteStorageStageResult;
  diagnostic?: (event: {
    category: "profile-import" | "rollback";
    profileId: string;
    errorType: string;
  }) => void;
}

export function defaultChromeRoot(): string {
  return path.join(os.homedir(), "Library", "Application Support", "Google", "Chrome");
}

export function discoverChromeProfiles(
  chromeRoot = defaultChromeRoot(),
): ImportableBrowserProfile[] {
  const localStatePath = path.join(chromeRoot, "Local State");
  if (!fs.existsSync(localStatePath)) return [];

  let localState: ChromeLocalState;
  try {
    localState = JSON.parse(fs.readFileSync(localStatePath, "utf8")) as ChromeLocalState;
  } catch {
    throw new Error("Chrome profile information could not be read");
  }

  const infoCache = localState.profile?.info_cache ?? {};
  const candidates = new Set<string>(Object.keys(infoCache));
  // Older/minimal Chrome installs can have a Default directory before it is
  // represented in info_cache. It is still a valid import source.
  if (fs.existsSync(path.join(chromeRoot, "Default", "Preferences"))) {
    candidates.add("Default");
  }

  return [...candidates]
    .filter(isSafeProfileId)
    .filter((profileId) => fs.existsSync(path.join(chromeRoot, profileId, "Preferences")))
    .map((profileId) => ({
      source: "chrome" as const,
      profileId,
      name:
        typeof infoCache[profileId]?.name === "string" && infoCache[profileId]!.name!.trim()
          ? (infoCache[profileId]!.name as string).trim()
          : profileId === "Default"
            ? "Default"
            : profileId,
      ...(typeof infoCache[profileId]?.user_name === "string" && infoCache[profileId]!.user_name!.trim()
        ? { accountHint: (infoCache[profileId]!.user_name as string).trim() }
        : {}),
      ...(typeof infoCache[profileId]?.avatar_icon === "string" && infoCache[profileId]!.avatar_icon!.trim().startsWith("chrome://theme/")
        ? { avatarHint: (infoCache[profileId]!.avatar_icon as string).trim() }
        : {}),
    }))
    .sort((left, right) => {
      if (left.profileId === "Default") return -1;
      if (right.profileId === "Default") return 1;
      return left.name.localeCompare(right.name);
    });
}

export async function importChromeProfileCookies(
  profileId: string,
  targetCookies: Pick<Cookies, "set" | "remove">,
  deps: BrowserProfileImportDeps = {},
): Promise<CookieImportCounts> {
  const chromeRoot = deps.chromeRoot ?? defaultChromeRoot();
  const profiles = discoverChromeProfiles(chromeRoot);
  const profile = profiles.find((candidate) => candidate.profileId === profileId);
  if (!profile || !isSafeProfileId(profileId)) {
    throw new Error("That Chrome profile is no longer available");
  }

  const isRunning = deps.isChromeRunning ?? defaultIsChromeRunning;
  if (await isRunning()) {
    throw new Error("Quit Google Chrome completely, then try the one-time import again");
  }

  const profileRoot = path.join(chromeRoot, profileId);
  const cookieDbCandidates = [
    path.join(profileRoot, "Cookies"),
    path.join(profileRoot, "Network", "Cookies"),
  ];
  const sourceCookieDb = cookieDbCandidates.find((candidate) => fs.existsSync(candidate));
  if (!sourceCookieDb) return {
    source: "chrome", profileId: profile.profileId, profileName: profile.name,
    importedCookies: 0, skippedCookies: 0, failedCookies: 0,
    unsupportedCookies: 0, expiredCookies: 0,
  };

  const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-chrome-import-"));
  const copiedCookieDb = path.join(scratchDir, "Cookies");
  try {
    fs.copyFileSync(sourceCookieDb, copiedCookieDb);
    // A browser that crashed can leave committed cookie changes in SQLite's
    // WAL even after its process exits, and a Chrome that's running may be
    // mid-write: Chrome keeps cookies in rollback-journal mode, so the journal
    // is copied too and SQLite rolls our private copy back to the last
    // committed state. That's what lets a sync read Chrome while it runs.
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      const sidecar = `${sourceCookieDb}${suffix}`;
      if (fs.existsSync(sidecar)) {
        fs.copyFileSync(sidecar, `${copiedCookieDb}${suffix}`);
      }
    }
    const readRows = deps.readCookieRows ?? readChromiumCookieRows;
    const { rows, schemaVersion } = await readRows(copiedCookieDb);
    const portableEncryptedRows = rows.some((row) => {
      const expirationDate = chromiumTimestampToUnixSeconds(row.expires_utc);
      if (expirationDate !== undefined && expirationDate <= Date.now() / 1_000) return false;
      const prefix = Buffer.from(row.encrypted_value_hex, "hex").subarray(0, 3).toString("ascii");
      return prefix === "v10" || prefix === "v11";
    });
    const readPassword =
      deps.readChromeSafeStoragePassword ?? defaultReadChromeSafeStoragePassword;
    const key = portableEncryptedRows
      ? deriveMacChromiumKey(await readPassword())
      : null;

    let importedCookies = 0;
    let skippedCookies = 0;
    let failedCookies = 0;
    let unsupportedCookies = 0;
    let expiredCookies = 0;
    const protectedSiteSet = new Set<string>();
    for (const row of rows) {
      const protectedSite = deps.shouldSkipHost?.(row.host_key) ?? null;
      if (protectedSite) {
        skippedCookies += 1;
        protectedSiteSet.add(protectedSite);
        continue;
      }
      const expirationDate = chromiumTimestampToUnixSeconds(row.expires_utc);
      if (expirationDate !== undefined && expirationDate <= Date.now() / 1_000) {
        skippedCookies += 1;
        expiredCookies += 1;
        continue;
      }
      const encryptedPrefix = Buffer.from(row.encrypted_value_hex, "hex").subarray(0, 3).toString("ascii");
      if (!row.value && row.encrypted_value_hex && encryptedPrefix !== "v10" && encryptedPrefix !== "v11") {
        skippedCookies += 1;
        unsupportedCookies += 1;
        continue;
      }
      // A row with neither a plaintext nor an encrypted value holds an empty
      // cookie value, which Chromium stores by short-circuiting encryption on
      // empty plaintext. There is nothing to decrypt, so this must not be
      // counted as a decryption failure: doing so hard-fails an otherwise
      // importable profile whose remaining cookies are all app-bound.
      const value = row.value || (!row.encrypted_value_hex
        ? ""
        : key
          ? decryptChromiumCookie(row.encrypted_value_hex, key, row.host_key, schemaVersion)
          : null);
      if (value === null) {
        failedCookies += 1;
        continue;
      }
      try {
        const host = row.host_key.replace(/^\./, "");
        if (!host || !row.name) {
          skippedCookies += 1;
          continue;
        }
        const cookieUrl = `${row.is_secure ? "https" : "http"}://${host}${normalizeCookiePath(row.path)}`;
        // Remove an older equivalent first. Besides making repeated imports
        // deterministic, this cleans up cookies imported by 0.39.12, which
        // incorrectly turned host-only cookies into domain cookies.
        try {
          await targetCookies.remove(cookieUrl, row.name);
        } catch {
          // Absence/removal failure must not prevent the source cookie from
          // being written. Electron's set call below remains authoritative.
        }
        await targetCookies.set({
          url: cookieUrl,
          name: row.name,
          value,
          // A host key without a leading dot is deliberately host-only.
          // Supplying Electron's `domain` field would broaden it to
          // subdomains and makes `__Host-` authentication cookies invalid.
          ...(row.host_key.startsWith(".") ? { domain: row.host_key } : {}),
          path: normalizeCookiePath(row.path),
          secure: Boolean(row.is_secure),
          httpOnly: Boolean(row.is_httponly),
          sameSite: chromiumSameSite(row.samesite),
          ...(expirationDate === undefined ? {} : { expirationDate }),
        });
        importedCookies += 1;
      } catch {
        // Cookie values and domains are intentionally never included in the
        // result or logs. A malformed/unsupported individual cookie should
        // not abort all otherwise-valid sessions.
        failedCookies += 1;
      }
    }

    if (importedCookies === 0 && failedCookies > 0) {
      throw new Error(
        "Chrome's cookies could not be decrypted. No browser data was changed.",
      );
    }
    return {
      source: "chrome",
      profileId: profile.profileId,
      profileName: profile.name,
      importedCookies,
      skippedCookies,
      failedCookies,
      unsupportedCookies,
      expiredCookies,
      ...(protectedSiteSet.size > 0 ? { protectedSites: [...protectedSiteSet].sort() } : {}),
    };
  } finally {
    // Exact mkdtemp-owned path only; no user profile files are ever changed.
    fs.rmSync(scratchDir, { recursive: true, force: true });
  }
}

export async function importChromeProfilesAsIdentities(
  profileIds: string[],
  existingIdentityNames: string[],
  deps: BrowserIdentityImportDeps,
): Promise<BrowserProfileImportBatchResult> {
  if (!Array.isArray(profileIds) || profileIds.length === 0 || profileIds.length > 100) {
    throw new Error("Select at least one Chrome profile");
  }
  if (new Set(profileIds).size !== profileIds.length || profileIds.some((id) => !isSafeProfileId(id))) {
    throw new Error("Invalid Chrome profile selection");
  }
  const profiles = discoverChromeProfiles(deps.chromeRoot ?? defaultChromeRoot());
  const byId = new Map(profiles.map((profile) => [profile.profileId, profile]));
  if (profileIds.some((id) => !byId.has(id))) throw new Error("A Chrome profile is no longer available");
  const isRunning = deps.isChromeRunning ?? defaultIsChromeRunning;
  if (await isRunning()) throw new Error("Quit Google Chrome completely, then try the import again");

  const takenNames = new Set(existingIdentityNames.filter((name) => typeof name === "string").map((name) => name.trim().toLocaleLowerCase()));
  const results: BrowserProfileImportBatchResult["results"] = [];
  for (const profileId of profileIds) {
    const profile = byId.get(profileId)!;
    const identityId = `identity-${(deps.createIdentityId ?? randomUUID)()}`;
    const partitionName = partitionForBrowserIdentity(identityId);
    const createdAt = (deps.now ?? Date.now)();
    let identityName = profile.name.trim() || profile.profileId;
    for (let suffix = 2; takenNames.has(identityName.toLocaleLowerCase()); suffix += 1) {
      identityName = `${profile.name.trim() || profile.profileId} ${suffix}`;
    }
    // Registration comes first, and the name is settled before it, so the
    // record of this directory carries something a user can recognise even if
    // nothing else about the import survives.
    deps.registerPartition?.(identityId, identityName);
    // Staged before the session exists, deliberately. Chromium opens a
    // partition's Local Storage database lazily and then holds it for the life
    // of the process, so a copy made after `fromPartition` would either be
    // ignored or land underneath a live writer.
    //
    // A failure here is not a failed import: site storage is what makes Google
    // and Gmail work, but cookies are what make everything else work, and
    // losing the former is not a reason to discard the latter. The reason is
    // recorded on the identity's provenance instead.
    let siteStorage: SiteStorageStageResult | null = null;
    if (deps.stageSiteStorage) {
      try {
        siteStorage = deps.stageSiteStorage({ profileId, identityId });
      } catch (error) {
        siteStorage = {
          status: "failed",
          origins: 0,
          files: 0,
          bytes: 0,
          detail: `Site storage could not be staged (${error instanceof Error ? error.name : "UnknownError"})`,
        };
      }
    }
    const targetSession = deps.fromPartition(partitionName);
    try {
      const cookieResult = await importChromeProfileCookies(profileId, targetSession.cookies, {
        ...deps,
        isChromeRunning: async () => false,
      });
      await targetSession.cookies.flushStore?.();
      await targetSession.flushStorageData();
      const cookieStatus = cookieResult.importedCookies === 0
        ? cookieResult.unsupportedCookies > 0 ? "unsupported" : "empty"
        : cookieResult.failedCookies > 0 || cookieResult.skippedCookies > 0 ? "partial" : "imported";
      const unsupported = (detail: string) => ({ status: "unsupported" as const, count: 0, detail });
      const categories: BrowserProfileCategorySummary = {
        profileMetadata: { status: "imported", count: 1 },
        cookies: { status: cookieStatus, count: cookieResult.importedCookies, ...(cookieResult.skippedCookies + cookieResult.failedCookies > 0 ? { detail: `${cookieResult.unsupportedCookies} unsupported; ${cookieResult.expiredCookies} expired; ${cookieResult.failedCookies} failed` } : {}) },
        siteStorage: siteStorage
          ? {
              status: siteStorage.status,
              count: siteStorage.origins,
              ...(siteStorage.detail ? { detail: siteStorage.detail } : {}),
            }
          : unsupported("Portable staged storage adapter is not available yet"),
        history: unsupported("Feynest browsing metadata import is not available yet"),
        bookmarks: unsupported("Feynest bookmark import is not available yet"),
        savedPasswords: unsupported("Secure vault and explicit autofill are not available; passwords were not read"),
        openTabs: unsupported("Open-tab recreation is an optional follow-up"),
        cacheAndWorkers: unsupported("Caches and service workers rebuild after navigation"),
        protectedState: unsupported("Passkeys, payments, extensions, and device-bound tokens are never copied"),
      };
      results.push({
        status: "completed",
        profileId,
        identity: {
          id: identityId,
          name: identityName,
          createdAt,
          provenance: { source: "chrome", sourceProfileId: profileId, sourceProfileName: profile.name, importedAt: createdAt, categories },
        },
      });
      takenNames.add(identityName.toLocaleLowerCase());
    } catch (error) {
      deps.diagnostic?.({ category: "profile-import", profileId, errorType: error instanceof Error ? error.name : "UnknownError" });
      let cleanup: "completed" | "failed" = "completed";
      try {
        await targetSession.clearStorageData();
        // Clearing empties the partition but leaves its directory. Removing it
        // is what makes a failed import leave nothing behind; a directory that
        // cannot go yet is recorded by the caller and collected at next start.
        deps.reapPartition?.(identityId);
      } catch (error) {
        cleanup = "failed";
        deps.diagnostic?.({ category: "rollback", profileId, errorType: error instanceof Error ? error.name : "UnknownError" });
      }
      results.push(cleanup === "completed"
        ? {
            status: "failed",
            profileId,
            errorCode: "profile_import_failed",
            error: "Chrome profile import failed. The incomplete identity was removed.",
            cleanup,
          }
        : {
            status: "failed",
            profileId,
            errorCode: "cleanup_failed",
            error: "Chrome profile import failed. Automatic rollback was not completed because private-data cleanup failed. Restart Feynest and retry cleanup.",
            cleanup,
          });
    }
  }
  return { source: "chrome", results };
}

export function deriveMacChromiumKey(password: string): Buffer {
  return pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1");
}

export function decryptChromiumCookie(
  encryptedHex: string,
  key: Buffer,
  host: string,
  schemaVersion: number,
): string | null {
  if (!encryptedHex) return "";
  const encrypted = Buffer.from(encryptedHex, "hex");
  const prefix = encrypted.subarray(0, 3).toString("ascii");
  // v20 is Chromium app-bound encryption. It deliberately cannot be moved
  // between applications, so skip it instead of weakening that boundary.
  if (prefix !== "v10" && prefix !== "v11") return null;
  try {
    const decipher = createDecipheriv("aes-128-cbc", key, MAC_CHROMIUM_IV);
    let plaintext = Buffer.concat([
      decipher.update(encrypted.subarray(3)),
      decipher.final(),
    ]);
    // Cookie DB schema 24+ authenticates the host by prefixing its SHA-256
    // digest before encryption. Strip it only when it actually matches.
    if (schemaVersion >= 24 && plaintext.length >= 32) {
      const expectedHostHash = createHash("sha256").update(host).digest();
      if (plaintext.subarray(0, 32).equals(expectedHostHash)) {
        plaintext = plaintext.subarray(32);
      }
    }
    return plaintext.toString("utf8");
  } catch {
    return null;
  }
}

export function chromiumTimestampToUnixSeconds(value: number): number | undefined {
  if (!Number.isFinite(value) || value <= 0) return undefined;
  return value / 1_000_000 - CHROMIUM_COOKIE_EPOCH_OFFSET_SECONDS;
}

export function isSafeProfileId(profileId: string): boolean {
  return (
    profileId === path.basename(profileId) &&
    (profileId === "Default" || /^Profile \d+$/.test(profileId))
  );
}

function normalizeCookiePath(value: string): string {
  return value.startsWith("/") ? value : "/";
}

function chromiumSameSite(value: number): "unspecified" | "no_restriction" | "lax" | "strict" {
  if (value === 0) return "no_restriction";
  if (value === 1) return "lax";
  if (value === 2) return "strict";
  return "unspecified";
}

export async function defaultIsChromeRunning(): Promise<boolean> {
  try {
    await execFileAsync("/usr/bin/pgrep", ["-x", "Google Chrome"]);
    return true;
  } catch {
    return false;
  }
}

export async function defaultReadChromeSafeStoragePassword(): Promise<string> {
  try {
    const { stdout } = await execFileAsync("/usr/bin/security", [
      "find-generic-password",
      "-w",
      "-s",
      CHROME_SAFE_STORAGE_SERVICE,
    ], { maxBuffer: 1024 * 1024 });
    const password = stdout.trim();
    if (!password) throw new Error("empty keychain result");
    return password;
  } catch {
    throw new Error(
      "macOS did not allow access to Chrome Safe Storage, so signed-in sessions were not imported",
    );
  }
}

async function readChromiumCookieRows(cookieDbPath: string): Promise<{
  schemaVersion: number;
  rows: ChromiumCookieRow[];
}> {
  const schemaQuery = "SELECT value FROM meta WHERE key = 'version' LIMIT 1;";
  const cookieQuery = [
    "SELECT host_key, name, path, value, hex(encrypted_value) AS encrypted_value_hex,",
    "       expires_utc, is_secure, is_httponly, samesite",
    "FROM cookies;",
  ].join("\n");
  try {
    // Not -readonly: this is always our scratch copy, and a copy taken while
    // Chrome was writing carries a hot journal SQLite must roll back. One
    // after the other, so two processes don't race for that rollback.
    const { stdout: versionOutput } = await execFileAsync("/usr/bin/sqlite3", [cookieDbPath, schemaQuery], {
      maxBuffer: 1024 * 1024,
    });
    const { stdout: rowsOutput } = await execFileAsync("/usr/bin/sqlite3", ["-json", cookieDbPath, cookieQuery], {
      maxBuffer: 128 * 1024 * 1024,
    });
    const schemaVersion = Number.parseInt(versionOutput.trim(), 10) || 0;
    const rows = JSON.parse(rowsOutput || "[]") as ChromiumCookieRow[];
    return { schemaVersion, rows };
  } catch {
    throw new Error("Chrome's cookie database could not be read");
  }
}
