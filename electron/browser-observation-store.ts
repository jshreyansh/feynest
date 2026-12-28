/**
 * Tier 2 of the record: the per-profile browser activity stream.
 *
 * Append-only JSONL, one file per browser profile, living in userData rather
 * than in the workspace. That location is the point: a workspace snapshot is a
 * file people copy, share, and commit, and the contents of pages you were
 * logged into must never travel that way. Tier 1 (shared/capture.ts) keeps the
 * choice points and *references* these entries; this is where the bulk lives.
 *
 * Two gates run here rather than in the preload, because a guest renderer is
 * the least trustworthy place to enforce anything:
 *
 *  - Every observation is re-validated. The preload builds them, but main is
 *    what writes them, and a malformed one is dropped rather than repaired.
 *  - Redaction is applied to page text. The preload does not know the rules and
 *    must not: a compromised page could otherwise learn which sites the user
 *    considers sensitive by watching what does not get sent.
 */

import fs from "fs";
import path from "path";
import {
  isNearDuplicateText,
  isWellFormedObservation,
  type BrowserObservation,
  type BrowserObservationSummary,
} from "../shared/browser-observation";
import {
  isRedactedUrl,
  type RedactionRule,
} from "../shared/browser-redaction";

export interface BrowserObservationEntry {
  schema_version: 1;
  at: string;
  profile: string;
  observation: BrowserObservation;
  /** Present only when page text was dropped, naming why. */
  redacted?: true;
}

export type ObservationOutcome =
  | { written: true; redacted: boolean }
  | { written: false; reason: "malformed" | "duplicate" | "unknown-profile" };

export const DEFAULT_MAX_OBSERVATION_IN_MEMORY_PROFILES = 32;
export const DEFAULT_MAX_OBSERVATION_IN_MEMORY_BYTES = 2 * 1024 * 1024;
export const DEFAULT_MAX_OBSERVATION_FILE_BYTES = 16 * 1024 * 1024;
export const DEFAULT_MAX_OBSERVATION_TOTAL_BYTES = 64 * 1024 * 1024;

export interface BrowserObservationStoreDeps {
  rootDir: string;
  rules?: readonly RedactionRule[];
  appendFile?: (file: string, line: string) => void;
  now?: () => Date;
  /** Maximum distinct profiles kept in the in-memory `lastText` dedupe LRU (default 32). */
  maxInMemoryProfiles?: number;
  /** Maximum total UTF-8 bytes kept in the in-memory `lastText` dedupe LRU (default 2 MiB). */
  maxInMemoryBytes?: number;
  /** Maximum per-profile JSONL file size on disk before front-trimming oldest lines (default 16 MiB). */
  maxFileBytes?: number;
  /** Maximum total bytes across all profile observation logs during `prune()` (default 64 MiB). */
  maxTotalBytes?: number;
}

export interface BrowserObservationCacheStats {
  profiles: number;
  bytes: number;
  maxProfiles: number;
  maxBytes: number;
}

export interface BrowserObservationPruneOptions {
  maxFileBytes?: number;
  maxTotalBytes?: number;
  maxAgeMs?: number;
}

export interface BrowserObservationPruneReport {
  trimmedFiles: number;
  removedFiles: number;
  freedBytes: number;
}

function defaultAppend(file: string, line: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, line, "utf8");
}

function countNewlinesStreaming(file: string): number {
  const chunk = Buffer.allocUnsafe(64 * 1024);
  const fd = fs.openSync(file, "r");
  let entries = 0;
  try {
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      for (let i = 0; i < bytesRead; i++) {
        if (chunk[i] === 0x0a) entries += 1;
      }
    }
  } finally {
    fs.closeSync(fd);
  }
  return entries;
}

/**
 * Atomically trims the oldest lines from an oversized JSONL file so the tail
 * stays within `targetBytes` on a clean newline boundary.
 */
function trimJsonlFileTail(file: string, maxBytes: number): number {
  const stat = fs.statSync(file);
  if (stat.size <= maxBytes) return 0;
  const keepBytes = Math.max(1, Math.min(maxBytes, Math.floor(maxBytes * 0.75)));
  const startOffset = Math.max(0, stat.size - keepBytes);
  const readLength = stat.size - startOffset;
  const buf = Buffer.allocUnsafe(readLength);
  const fd = fs.openSync(file, "r");
  let actualRead = 0;
  try {
    while (actualRead < readLength) {
      const n = fs.readSync(fd, buf, actualRead, readLength - actualRead, startOffset + actualRead);
      if (n <= 0) break;
      actualRead += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  let slice = buf.subarray(0, actualRead);
  if (startOffset > 0) {
    const firstNewline = slice.indexOf(0x0a);
    slice = firstNewline >= 0 ? slice.subarray(firstNewline + 1) : Buffer.alloc(0);
  }
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, slice, { mode: 0o600 });
  fs.renameSync(temp, file);
  return Math.max(0, stat.size - slice.length);
}

/**
 * Profile ids are validated before they reach a path. They are app-generated,
 * but this file writes to disk from data that originated in a renderer message,
 * so the check is here rather than assumed upstream.
 */
const SAFE_PROFILE_ID = /^[a-z0-9-]{1,128}$/;

export class BrowserObservationStore {
  private readonly rootDir: string;
  private readonly rules?: readonly RedactionRule[];
  private readonly append: (file: string, line: string) => void;
  private readonly usesDefaultAppend: boolean;
  private readonly now: () => Date;
  private readonly maxInMemoryProfiles: number;
  private readonly maxInMemoryBytes: number;
  private readonly maxFileBytes: number;
  private readonly maxTotalBytes: number;
  /** Bounded LRU of last page text per profile, so a re-render is not a second entry. */
  private readonly lastText = new Map<string, { url: string; text: string; bytes: number }>();
  private lastTextBytes = 0;

  constructor(deps: BrowserObservationStoreDeps) {
    this.rootDir = deps.rootDir;
    this.rules = deps.rules;
    this.usesDefaultAppend = deps.appendFile === undefined;
    this.append = deps.appendFile ?? defaultAppend;
    this.now = deps.now ?? (() => new Date());
    this.maxInMemoryProfiles = Math.max(
      0,
      deps.maxInMemoryProfiles ?? DEFAULT_MAX_OBSERVATION_IN_MEMORY_PROFILES,
    );
    this.maxInMemoryBytes = Math.max(
      0,
      deps.maxInMemoryBytes ?? DEFAULT_MAX_OBSERVATION_IN_MEMORY_BYTES,
    );
    this.maxFileBytes = Math.max(1024, deps.maxFileBytes ?? DEFAULT_MAX_OBSERVATION_FILE_BYTES);
    this.maxTotalBytes = Math.max(1024, deps.maxTotalBytes ?? DEFAULT_MAX_OBSERVATION_TOTAL_BYTES);
  }

  /** Diagnostics for verifying bounded in-memory observation retention. */
  cacheStats(): BrowserObservationCacheStats {
    return {
      profiles: this.lastText.size,
      bytes: this.lastTextBytes,
      maxProfiles: this.maxInMemoryProfiles,
      maxBytes: this.maxInMemoryBytes,
    };
  }

  private setLastText(profileId: string, url: string, text: string): void {
    const existing = this.lastText.get(profileId);
    if (existing) {
      this.lastText.delete(profileId);
      this.lastTextBytes = Math.max(0, this.lastTextBytes - existing.bytes);
    }
    const bytes = Buffer.byteLength(url, "utf8") + Buffer.byteLength(text, "utf8");
    if (this.maxInMemoryProfiles <= 0 || bytes > this.maxInMemoryBytes) {
      return;
    }
    this.lastText.set(profileId, { url, text, bytes });
    this.lastTextBytes += bytes;
    while (
      this.lastText.size > this.maxInMemoryProfiles ||
      this.lastTextBytes > this.maxInMemoryBytes
    ) {
      const oldestKey = this.lastText.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.lastText.get(oldestKey);
      this.lastText.delete(oldestKey);
      if (oldest) {
        this.lastTextBytes = Math.max(0, this.lastTextBytes - oldest.bytes);
      }
    }
  }

  fileFor(profileId: string): string {
    if (!SAFE_PROFILE_ID.test(profileId)) {
      throw new Error("Refused an activity file for an invalid profile id");
    }
    const resolved = path.resolve(this.rootDir, `${profileId}.jsonl`);
    // Re-checked after joining, the same way partition removal is: this path is
    // built from data that arrived in a renderer message and is about to be
    // read or deleted.
    if (path.dirname(resolved) !== path.resolve(this.rootDir)) {
      throw new Error("Refused an activity file outside the observation directory");
    }
    return resolved;
  }

  /**
   * How much has been recorded, per profile.
   *
   * Exists so the user can be shown what they are carrying before deciding to
   * erase it. An app that watches a browser and cannot say how much it wrote is
   * asking for trust it has not earned.
   */
  summary(): BrowserObservationSummary {
    const profiles: BrowserObservationSummary["profiles"] = [];
    let names: string[];
    try {
      names = fs.readdirSync(this.rootDir);
    } catch {
      // No directory yet means nothing has ever been recorded, which is a
      // truthful empty summary rather than a failure.
      return { profiles: [], totalEntries: 0, totalBytes: 0 };
    }
    for (const name of names) {
      if (!name.endsWith(".jsonl")) continue;
      const profileId = name.slice(0, -".jsonl".length);
      if (!SAFE_PROFILE_ID.test(profileId)) continue;
      try {
        const file = this.fileFor(profileId);
        const bytes = fs.statSync(file).size;
        // Newlines counted over fixed 64 KiB chunks so inspecting a large log
        // never pulls the whole file into main-process RAM.
        const entries = countNewlinesStreaming(file);
        profiles.push({ profileId, entries, bytes });
      } catch {
        // A file that vanished or cannot be read contributes nothing; this is a
        // description for a human, not an audit.
      }
    }
    profiles.sort((left, right) => right.bytes - left.bytes);
    return {
      profiles,
      totalEntries: profiles.reduce((sum, entry) => sum + entry.entries, 0),
      totalBytes: profiles.reduce((sum, entry) => sum + entry.bytes, 0),
    };
  }

  /**
   * Erase what was recorded, for one profile or for all of them.
   *
   * Removing the file is the whole operation — the stream is append-only, so
   * there is no index to repair and nothing that outlives the file. The
   * in-memory duplicate guard is dropped alongside it, or the next observation
   * after an erase would be discarded as a repeat of something no longer there.
   */
  clear(profileId?: string): { cleared: number } {
    if (profileId !== undefined) {
      const file = this.fileFor(profileId);
      const existing = this.lastText.get(profileId);
      if (existing) {
        this.lastText.delete(profileId);
        this.lastTextBytes = Math.max(0, this.lastTextBytes - existing.bytes);
      }
      if (!fs.existsSync(file)) return { cleared: 0 };
      fs.rmSync(file, { force: true });
      return { cleared: 1 };
    }
    let cleared = 0;
    for (const entry of this.summary().profiles) {
      try {
        fs.rmSync(this.fileFor(entry.profileId), { force: true });
        cleared += 1;
      } catch {
        // Reported by what remains in the next summary rather than thrown: one
        // stubborn file must not stop the rest of an erase the user asked for.
      }
    }
    this.lastText.clear();
    this.lastTextBytes = 0;
    return { cleared };
  }

  /**
   * Enforces safe upper bounds on on-disk observation logs: trims oversized
   * profile files from the front and prunes stale/excess logs beyond
   * `maxTotalBytes`. Only touches `<rootDir>/<profileId>.jsonl` files.
   */
  prune(options: BrowserObservationPruneOptions = {}): BrowserObservationPruneReport {
    const maxFileBytes = Math.max(1024, options.maxFileBytes ?? this.maxFileBytes);
    const maxTotalBytes = Math.max(1024, options.maxTotalBytes ?? this.maxTotalBytes);
    const maxAgeMs = options.maxAgeMs;
    const nowMs = this.now().getTime();

    let names: string[];
    try {
      names = fs.readdirSync(this.rootDir);
    } catch {
      return { trimmedFiles: 0, removedFiles: 0, freedBytes: 0 };
    }

    let trimmedFiles = 0;
    let removedFiles = 0;
    let freedBytes = 0;
    const activeFiles: Array<{ profileId: string; file: string; size: number; mtimeMs: number }> = [];

    for (const name of names) {
      if (!name.endsWith(".jsonl")) continue;
      const profileId = name.slice(0, -".jsonl".length);
      if (!SAFE_PROFILE_ID.test(profileId)) continue;
      let file: string;
      try {
        file = this.fileFor(profileId);
      } catch {
        continue;
      }
      let stat: fs.Stats;
      try {
        stat = fs.statSync(file);
      } catch {
        continue;
      }
      if (maxAgeMs !== undefined && Number.isFinite(maxAgeMs) && maxAgeMs >= 0 && nowMs - stat.mtimeMs > maxAgeMs) {
        try {
          fs.rmSync(file, { force: true });
          const cached = this.lastText.get(profileId);
          if (cached) {
            this.lastText.delete(profileId);
            this.lastTextBytes = Math.max(0, this.lastTextBytes - cached.bytes);
          }
          removedFiles += 1;
          freedBytes += stat.size;
        } catch {
          // Best-effort.
        }
        continue;
      }
      let size = stat.size;
      if (size > maxFileBytes) {
        try {
          const freed = trimJsonlFileTail(file, maxFileBytes);
          if (freed > 0) {
            trimmedFiles += 1;
            freedBytes += freed;
            size = fs.statSync(file).size;
          }
        } catch {
          // Leave untouched on transient I/O error.
        }
      }
      activeFiles.push({ profileId, file, size, mtimeMs: stat.mtimeMs });
    }

    let totalBytes = activeFiles.reduce((sum, f) => sum + f.size, 0);
    if (totalBytes > maxTotalBytes) {
      for (const item of activeFiles.sort((a, b) => a.mtimeMs - b.mtimeMs || b.size - a.size)) {
        if (totalBytes <= maxTotalBytes) break;
        try {
          fs.rmSync(item.file, { force: true });
          const cached = this.lastText.get(item.profileId);
          if (cached) {
            this.lastText.delete(item.profileId);
            this.lastTextBytes = Math.max(0, this.lastTextBytes - cached.bytes);
          }
          removedFiles += 1;
          freedBytes += item.size;
          totalBytes -= item.size;
        } catch {
          // Best-effort.
        }
      }
    }

    return { trimmedFiles, removedFiles, freedBytes };
  }

  record(profileId: string, observation: unknown): ObservationOutcome {
    if (!SAFE_PROFILE_ID.test(profileId)) {
      return { written: false, reason: "unknown-profile" };
    }
    if (!isWellFormedObservation(observation)) {
      return { written: false, reason: "malformed" };
    }

    let entry: BrowserObservationEntry = {
      schema_version: 1,
      at: this.now().toISOString(),
      profile: profileId,
      observation,
    };

    if (observation.type === "page_text") {
      if (isRedactedUrl(observation.url, this.rules)) {
        // The visit still happened and still belongs in the record; only its
        // contents are withheld. Dropping the entry entirely would make the
        // record quietly lie about where the work went.
        const { text: _dropped, truncated: _t, ...rest } = observation;
        entry = {
          ...entry,
          observation: { ...rest, text: "", truncated: false },
          redacted: true,
        };
      } else {
        // A second line of defence behind the preload's rate limit, and the
        // one that survives a reload: compared by similarity rather than by
        // hash, because a live page is never byte-identical to itself and an
        // exact-match check therefore never fires.
        const previous = this.lastText.get(profileId);
        if (
          previous &&
          previous.url === observation.url &&
          isNearDuplicateText(previous.text, observation.text)
        ) {
          // Touch LRU entry so active profiles stay warm.
          this.lastText.delete(profileId);
          this.lastText.set(profileId, previous);
          return { written: false, reason: "duplicate" };
        }
        this.setLastText(profileId, observation.url, observation.text);
      }
    }

    const file = this.fileFor(profileId);
    this.append(file, `${JSON.stringify(entry)}\n`);
    if (this.usesDefaultAppend) {
      try {
        if (fs.statSync(file).size > this.maxFileBytes) {
          trimJsonlFileTail(file, this.maxFileBytes);
        }
      } catch {
        // Best-effort size bound; never drop a recorded observation on stat failure.
      }
    }
    return { written: true, redacted: entry.redacted === true };
  }
}
