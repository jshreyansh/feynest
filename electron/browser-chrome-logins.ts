/**
 * Opt-in, per-site Chrome saved password import
 * (docs/architecture/logins-and-keys.md, Step 1).
 *
 * Never runs automatically.
 * 1. `previewChromeLogins` reads ONLY site + username from a private copy of
 *    Chrome's `Login Data` SQLite database (no Keychain prompt, no password decryption).
 * 2. `importSelectedChromeLogins` decrypts ONLY the sites/usernames the person
 *    explicitly selected using the same `Chrome Safe Storage` key that cookie
 *    sync uses, saves them into `FeynestLoginStore`, and discards the copy.
 */
import { execFile } from "node:child_process";
import { createDecipheriv } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  defaultChromeRoot,
  defaultReadChromeSafeStoragePassword,
  deriveMacChromiumKey,
  discoverChromeProfiles,
  isSafeProfileId,
} from "./browser-profile-import";
import type { FeynestLoginStore } from "./browser-logins";
import {
  extractExactOriginSite,
  isChromeManagedSignInHost,
  type ChromeImportableLoginPreview,
  type ChromeLoginImportResult,
} from "../shared/browser-logins";

const execFileAsync = promisify(execFile);
const MAC_CHROMIUM_IV = Buffer.alloc(16, 0x20);
const SQLITE_TIMEOUT_MS = 15_000;

export interface ChromiumLoginRow {
  origin_url: string;
  username_value: string;
  password_value_hex?: string;
  blacklisted_by_user?: number;
}

export interface ChromeLoginImportDeps {
  chromeRoot?: string;
  readChromeSafeStoragePassword?: () => Promise<string>;
  readLoginRows?: (loginDbPath: string, opts?: { includePasswords?: boolean }) => Promise<ChromiumLoginRow[]>;
}

/**
 * Decrypts a Chromium `Login Data` password blob on macOS (`v10` / `v11` AES-128-CBC).
 * Unlike Chromium's v24+ cookie table, `Login Data` passwords do not carry a
 * SHA-256 host-hash prefix.
 */
export function decryptChromiumPassword(encryptedHex: string, key: Buffer): string | null {
  if (!encryptedHex) return null;
  const encrypted = Buffer.from(encryptedHex, "hex");
  if (encrypted.length < 4) return null;
  const prefix = encrypted.subarray(0, 3).toString("ascii");
  if (prefix !== "v10" && prefix !== "v11") return null;
  try {
    const decipher = createDecipheriv("aes-128-cbc", key, MAC_CHROMIUM_IV);
    const plaintext = Buffer.concat([decipher.update(encrypted.subarray(3)), decipher.final()]);
    return plaintext.toString("utf8");
  } catch {
    return null;
  }
}

async function readChromiumLoginRows(
  loginDbPath: string,
  opts: { includePasswords?: boolean } = {},
): Promise<ChromiumLoginRow[]> {
  const selectCols = opts.includePasswords
    ? "origin_url, username_value, hex(password_value) AS password_value_hex, blacklisted_by_user"
    : "origin_url, username_value, blacklisted_by_user";
  const query = [
    `SELECT ${selectCols}`,
    "FROM logins",
    "WHERE COALESCE(blacklisted_by_user, 0) = 0",
    "  AND length(password_value) > 0",
    "ORDER BY COALESCE(date_password_modified, date_created, 0) DESC, COALESCE(date_last_used, 0) DESC;",
  ].join("\n");
  try {
    const { stdout } = await execFileAsync("/usr/bin/sqlite3", ["-json", loginDbPath, query], {
      maxBuffer: 64 * 1024 * 1024,
      timeout: SQLITE_TIMEOUT_MS,
    });
    const parsed = JSON.parse(stdout || "[]");
    return Array.isArray(parsed) ? (parsed as ChromiumLoginRow[]) : [];
  } catch {
    throw new Error("Chrome's saved logins database could not be read.");
  }
}

async function withCopiedLoginDb<T>(
  chromeProfileId: string,
  deps: ChromeLoginImportDeps,
  fn: (copiedDbPath: string) => Promise<T>,
): Promise<T> {
  const chromeRoot = deps.chromeRoot ?? defaultChromeRoot();
  const profiles = discoverChromeProfiles(chromeRoot);
  const profile = profiles.find((p) => p.profileId === chromeProfileId);
  if (!profile || !isSafeProfileId(chromeProfileId)) {
    throw new Error("That Chrome profile is no longer available.");
  }
  const sourceDb = path.join(chromeRoot, chromeProfileId, "Login Data");
  if (!fs.existsSync(sourceDb)) {
    throw new Error("No saved logins database was found in that Chrome profile.");
  }
  const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-chrome-logins-"));
  try {
    fs.chmodSync(scratchDir, 0o700);
  } catch {
    // Best effort.
  }
  const copiedDb = path.join(scratchDir, "Login Data");
  try {
    fs.copyFileSync(sourceDb, copiedDb);
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      const sidecar = `${sourceDb}${suffix}`;
      if (fs.existsSync(sidecar)) {
        fs.copyFileSync(sidecar, `${copiedDb}${suffix}`);
      }
    }
    return await fn(copiedDb);
  } finally {
    fs.rmSync(scratchDir, { recursive: true, force: true });
  }
}

export function chromeLoginSelectionKey(site: string, username: string): string {
  return `${site}\0${username}`;
}

/**
 * Lists sites and usernames available in a Chrome profile without touching
 * macOS Keychain or decrypting any password.
 */
export async function previewChromeLogins(
  chromeProfileId: string,
  deps: ChromeLoginImportDeps = {},
): Promise<ChromeImportableLoginPreview[]> {
  return withCopiedLoginDb(chromeProfileId, deps, async (copiedDb) => {
    const readRows = deps.readLoginRows ?? readChromiumLoginRows;
    const rows = await readRows(copiedDb, { includePasswords: false });
    const seen = new Map<string, ChromeImportableLoginPreview>();
    for (const row of rows) {
      if (row.blacklisted_by_user) continue;
      const username = typeof row.username_value === "string" ? row.username_value.trim() : "";
      if (!username) continue;
      const origin = extractExactOriginSite(row.origin_url);
      if (!origin || isChromeManagedSignInHost(origin.site)) continue;
      const key = chromeLoginSelectionKey(origin.site, username);
      if (!seen.has(key)) {
        seen.set(key, {
          key,
          site: origin.site,
          username,
        });
      }
    }
    return [...seen.values()].sort((a, b) => a.site.localeCompare(b.site) || a.username.localeCompare(b.username));
  });
}

/**
 * Decrypts and imports ONLY the Chrome logins whose `key` is in `selectedKeys`.
 */
export async function importSelectedChromeLogins(input: {
  chromeProfileId: string;
  targetIdentityId: string;
  selectedKeys: readonly string[];
  store: FeynestLoginStore;
  deps?: ChromeLoginImportDeps;
}): Promise<ChromeLoginImportResult> {
  const deps = input.deps ?? {};
  const wanted = new Set(input.selectedKeys.filter((k) => typeof k === "string" && k.includes("\0")));
  if (wanted.size === 0) {
    return { imported: 0, skipped: 0, unsupported: 0, failed: 0, logins: [] };
  }
  if (!input.store.isAvailable()) {
    throw new Error("Secure storage is unavailable on this Mac; Feynest will not save passwords unencrypted.");
  }
  return withCopiedLoginDb(input.chromeProfileId, deps, async (copiedDb) => {
    const readRows = deps.readLoginRows ?? readChromiumLoginRows;
    const rows = await readRows(copiedDb, { includePasswords: true });
    const matching: Array<{ key: string; site: string; username: string; hex: string }> = [];
    const seen = new Set<string>();
    for (const row of rows) {
      if (row.blacklisted_by_user) continue;
      const username = typeof row.username_value === "string" ? row.username_value.trim() : "";
      if (!username || !row.password_value_hex) continue;
      const origin = extractExactOriginSite(row.origin_url);
      if (!origin || isChromeManagedSignInHost(origin.site)) continue;
      const key = chromeLoginSelectionKey(origin.site, username);
      if (!wanted.has(key) || seen.has(key)) continue;
      seen.add(key);
      matching.push({ key, site: origin.site, username, hex: row.password_value_hex });
    }
    if (matching.length === 0) {
      return { imported: 0, skipped: wanted.size, unsupported: 0, failed: 0, logins: [] };
    }
    const hasDecryptableRow = matching.some((item) => {
      const prefix = Buffer.from(item.hex, "hex").subarray(0, 3).toString("ascii");
      return prefix === "v10" || prefix === "v11";
    });
    let keyBuf: Buffer | null = null;
    if (hasDecryptableRow) {
      const readPassword = deps.readChromeSafeStoragePassword ?? defaultReadChromeSafeStoragePassword;
      try {
        keyBuf = deriveMacChromiumKey(await readPassword());
      } catch {
        throw new Error("macOS did not allow access to Chrome Safe Storage, so chosen logins were not imported.");
      }
    }
    let imported = 0;
    let skipped = 0;
    let unsupported = 0;
    let failed = 0;
    const logins = [];
    for (const item of matching) {
      const prefix = Buffer.from(item.hex, "hex").subarray(0, 3).toString("ascii");
      if (prefix !== "v10" && prefix !== "v11") {
        unsupported += 1;
        continue;
      }
      const password = keyBuf ? decryptChromiumPassword(item.hex, keyBuf) : null;
      if (!password) {
        failed += 1;
        continue;
      }
      try {
        const saved = input.store.save({
          identityId: input.targetIdentityId,
          site: item.site,
          username: item.username,
          password,
          source: "chrome_import",
        });
        imported += 1;
        logins.push(saved);
      } catch {
        failed += 1;
      }
    }
    skipped = Math.max(0, wanted.size - matching.length);
    return { imported, skipped, unsupported, failed, logins };
  });
}
