/**
 * One-time pre-migration backup of unencrypted Chromium Cookies databases
 * before enabling Electron's `EnableCookieEncryption` fuse, with automatic
 * expiry cleanup.
 *
 * Enabling `EnableCookieEncryption` is one-way in Chromium: existing plaintext
 * cookies are automatically re-encrypted on write, and cannot be read again if
 * the fuse were ever turned back off. Copying each profile's Cookies database
 * (plus SQLite sidecars) into an owner-only `pre-encryption-backup/` folder
 * before Chromium opens any partition gives a safe rollback window. After
 * `COOKIE_BACKUP_RETENTION_MS` (7 days) of encrypted operation, those plaintext
 * backup files are automatically purged so old session cookies do not sit
 * unencrypted on disk indefinitely.
 */

import fs from "node:fs";
import path from "node:path";

export const COOKIE_BACKUP_SENTINEL = ".cookie-encryption-backup-v1.json";
export const COOKIE_BACKUP_DIR_NAME = "pre-encryption-backup";
/** Keep rollback copies for 7 days, then purge plaintext backups automatically. */
export const COOKIE_BACKUP_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export interface CookieBackupResult {
  alreadyDone: boolean;
  backedUp: string[];
  cleanedExpired: boolean;
}

interface SentinelPayload {
  version: 1;
  createdAt: number;
  backedUpCount: number;
  paths: string[];
  cleanedAt?: number;
}

const SQLITE_SIDECARS = ["", "-wal", "-shm", "-journal"] as const;

function copyCookieDbIfPresent(profileDir: string, backedUp: string[]): void {
  const candidates = [
    { rel: path.join("Network", "Cookies"), flat: "Network-Cookies" },
    { rel: "Cookies", flat: "Cookies" },
  ];
  const backupDir = path.join(profileDir, COOKIE_BACKUP_DIR_NAME);

  for (const candidate of candidates) {
    const src = path.join(profileDir, candidate.rel);
    if (!fs.existsSync(src)) continue;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(src);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;

    fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(backupDir, 0o700);
    for (const suffix of SQLITE_SIDECARS) {
      const sidecarSrc = `${src}${suffix}`;
      if (!fs.existsSync(sidecarSrc)) continue;
      const dest = path.join(backupDir, `${candidate.flat}${suffix}`);
      if (fs.existsSync(dest)) continue;
      fs.copyFileSync(sidecarSrc, dest);
      fs.chmodSync(dest, 0o600);
    }
    backedUp.push(path.join(backupDir, candidate.flat));
  }
}

function writeSentinel(sentinelPath: string, payload: SentinelPayload, now: number): void {
  const staging = `${sentinelPath}.${process.pid}.${now}.tmp`;
  try {
    fs.writeFileSync(staging, JSON.stringify(payload, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.chmodSync(staging, 0o600);
    fs.renameSync(staging, sentinelPath);
  } catch {
    try {
      fs.unlinkSync(staging);
    } catch {
      // ignore cleanup failure
    }
  }
}

function purgeBackupDirs(userDataDir: string): void {
  const targets = [path.join(userDataDir, COOKIE_BACKUP_DIR_NAME)];
  const partitionsDir = path.join(userDataDir, "Partitions");
  if (fs.existsSync(partitionsDir)) {
    try {
      for (const entry of fs.readdirSync(partitionsDir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          targets.push(path.join(partitionsDir, entry.name, COOKIE_BACKUP_DIR_NAME));
        }
      }
    } catch {
      // ignore read errors
    }
  }
  for (const dir of targets) {
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

/**
 * Runs synchronously before Chromium initializes any session or partition.
 * - First run: copies existing unencrypted Cookies DBs into owner-only
 *   `pre-encryption-backup/` directories and records the sentinel.
 * - Subsequent runs: once `retentionMs` has elapsed since backup creation,
 *   purges all plaintext backup directories and records `cleanedAt`.
 */
export function backupUnencryptedCookiesBeforeEncryption(
  userDataDir: string,
  now = Date.now(),
  retentionMs = COOKIE_BACKUP_RETENTION_MS,
): CookieBackupResult {
  if (!userDataDir || !fs.existsSync(userDataDir)) {
    return { alreadyDone: false, backedUp: [], cleanedExpired: false };
  }

  const sentinelPath = path.join(userDataDir, COOKIE_BACKUP_SENTINEL);
  if (fs.existsSync(sentinelPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(sentinelPath, "utf8")) as Partial<SentinelPayload>;
      if (
        existing &&
        existing.version === 1 &&
        !existing.cleanedAt &&
        typeof existing.createdAt === "number" &&
        now - existing.createdAt >= retentionMs
      ) {
        purgeBackupDirs(userDataDir);
        writeSentinel(
          sentinelPath,
          {
            version: 1,
            createdAt: existing.createdAt,
            backedUpCount: existing.backedUpCount ?? 0,
            paths: [],
            cleanedAt: now,
          },
          now,
        );
        return { alreadyDone: true, backedUp: [], cleanedExpired: true };
      }
    } catch {
      // Ignore corrupt sentinel; leave existing state untouched.
    }
    return { alreadyDone: true, backedUp: [], cleanedExpired: false };
  }

  const backedUp: string[] = [];
  copyCookieDbIfPresent(userDataDir, backedUp);

  const partitionsDir = path.join(userDataDir, "Partitions");
  if (fs.existsSync(partitionsDir)) {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(partitionsDir, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      copyCookieDbIfPresent(path.join(partitionsDir, entry.name), backedUp);
    }
  }

  writeSentinel(
    sentinelPath,
    {
      version: 1,
      createdAt: now,
      backedUpCount: backedUp.length,
      paths: backedUp,
      ...(backedUp.length === 0 ? { cleanedAt: now } : {}),
    },
    now,
  );

  return { alreadyDone: false, backedUp, cleanedExpired: false };
}
