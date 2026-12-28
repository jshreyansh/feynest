import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { zstdDecompressSync } from "node:zlib";
import {
  maskCaptureSecrets,
  normalizeCaptureEntry,
  transcriptPath,
  type CaptureEntry,
  type CaptureNodeRef,
  type LegacyCaptureEntry,
} from "./capture";

/**
 * The record, exported for reading outside the app (SHR-46): the entries of
 * one run or a span of days, as JSON Lines, so jq, a notebook or SQLite can
 * sort, count and diff them without a viewer being built first.
 *
 * The record is already JSON Lines; what an export adds is the scope, one
 * schema (v1 entries normalised to v2), secrets masked as the writer masks
 * them now (entries from before it did included), private entries left out,
 * references to events outside the export marked, and the agents'
 * transcript copies listed. Pure: the CLI reads the files and writes the
 * result.
 */

export const RECORD_EXPORT_VERSION = 1;

/** One run (its `task_id`), or the days from `from` to `to`, as the record's file names (`YYYY-MM-DD`). */
export type RecordExportScope = { run: string } | { from: string; to: string };

/** A day file of the record, by name (`2026-10-19.jsonl` or `2026-10-19.jsonl.zst`). */
export interface RecordFile {
  name: string;
  text: string;
  /** Optional raw bytes (plain UTF-8 or zstd-compressed); decoded transparently when provided. */
  bytes?: Uint8Array;
}

/** An exported entry: the record's own, plus the event references it holds that the export doesn't. */
export type ExportedEntry = CaptureEntry & {
  /** `event:<id>` references (inputs, outputs, evidence) to entries outside this export. */
  outside_refs?: string[];
};

export interface ExportedTranscript {
  provider: string;
  session_id: string;
  node: CaptureNodeRef;
  /** Relative to the record directory. */
  path: string;
}

export interface RecordExportManifest {
  export_version: typeof RECORD_EXPORT_VERSION;
  scope: RecordExportScope;
  /** The day files read. */
  files: string[];
  entries: number;
  by_kind: Record<string, number>;
  /** v1 entries normalised to v2 on the way out. */
  normalised_v1: number;
  /** Entries whose privacy scope is `private`: not exported. */
  omitted_private: number;
  /** Lines that weren't a whole entry: a tail still being written, or a hard kill's. */
  unreadable_lines: number;
  /** References to entries outside the export, as also marked on each entry. */
  outside_refs: number;
  /** The agent sessions the entries name, and where their transcript copies are kept. */
  transcripts: ExportedTranscript[];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl(?:\.zst)?$/;
const EXPORT_BLOB_PREFIX = "__feynest_blob_v1:";
const EXPORT_SENTINEL_RE = /__feynest_blob_v1:(?:(esc:)|(sha256:([0-9a-f]{64}):(b64|raw)__))/g;
export const DEFAULT_EXPORT_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

function hasZstdMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd;
}

function stripZst(value: string): string {
  return value.endsWith(".zst") ? value.slice(0, -4) : value;
}

function decompressExportZstd(buf: Buffer, maxOutputBytes: number): Buffer {
  if (!Number.isFinite(maxOutputBytes) || maxOutputBytes < 0) {
    throw new Error(`Export payload exceeded ${maxOutputBytes}-byte limit`);
  }
  if (maxOutputBytes === 0) {
    let probe: Buffer;
    try {
      probe = zstdDecompressSync(buf, { maxOutputLength: 1 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ERR_BUFFER_TOO_LARGE") {
        throw new Error("Export payload exceeded 0-byte limit");
      }
      throw error;
    }
    if (probe.length > 0) {
      throw new Error("Export payload exceeded 0-byte limit");
    }
    return probe;
  }
  try {
    return zstdDecompressSync(buf, { maxOutputLength: maxOutputBytes });
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ERR_BUFFER_TOO_LARGE") {
      throw new Error(`Export payload exceeded ${maxOutputBytes}-byte limit`);
    }
    throw error;
  }
}

function restoreExportBlobsInText(
  text: string,
  blobsDir: string | null,
  options: { maxOutputBytes: number; strictBlobs?: boolean },
): { text: string; restoredBlobs: number; blobIssues: ExportBlobRestoreIssue[] } {
  if (!text.includes(EXPORT_BLOB_PREFIX)) {
    if (Buffer.byteLength(text, "utf8") > options.maxOutputBytes) {
      throw new Error(`Export payload exceeded ${options.maxOutputBytes}-byte limit`);
    }
    return { text, restoredBlobs: 0, blobIssues: [] };
  }

  let runningBytes = Buffer.byteLength(text, "utf8");
  if (runningBytes > options.maxOutputBytes) {
    throw new Error(`Export payload exceeded ${options.maxOutputBytes}-byte limit`);
  }

  let realBlobsDir: string | null | undefined = blobsDir ? undefined : null;
  const getRealBlobsDir = (): string | null => {
    if (realBlobsDir !== undefined) return realBlobsDir;
    try {
      const st = fs.lstatSync(blobsDir!);
      realBlobsDir = st.isDirectory() && !st.isSymbolicLink() ? fs.realpathSync(blobsDir!) : null;
    } catch {
      realBlobsDir = null;
    }
    return realBlobsDir;
  };

  const cache = new Map<string, { ok: true; bytes: Buffer } | { ok: false; issue: ExportBlobRestoreIssue }>();
  const seenIssues = new Set<string>();
  const blobIssues: ExportBlobRestoreIssue[] = [];
  let restoredBlobs = 0;

  const restored = text.replace(
    EXPORT_SENTINEL_RE,
    (full, escaped: string | undefined, _ref: string | undefined, digest: string | undefined, enc: string | undefined) => {
      if (escaped) {
        runningBytes -= 4;
        return EXPORT_BLOB_PREFIX;
      }
      if (!digest || !enc || !blobsDir) return full;
      const sentinelBytes = Buffer.byteLength(full, "utf8");
      let entry = cache.get(digest);
      if (!entry) {
        try {
          const blobPath = path.resolve(blobsDir, "sha256", digest.slice(0, 2), digest);
          if (!blobPath.startsWith(path.resolve(blobsDir) + path.sep)) {
            entry = { ok: false, issue: { sha256: digest, code: "unreadable", message: `Invalid blob path for sha256:${digest}` } };
          } else {
            const stat = fs.lstatSync(blobPath);
            if (!stat.isFile() || stat.isSymbolicLink()) {
              entry = { ok: false, issue: { sha256: digest, code: "unreadable", message: `Blob sha256:${digest} is not a regular file` } };
            } else {
              const verifiedRoot = getRealBlobsDir();
              const realBlobPath = fs.realpathSync(blobPath);
              if (!verifiedRoot || !realBlobPath.startsWith(verifiedRoot + path.sep)) {
                entry = {
                  ok: false,
                  issue: { sha256: digest, code: "unreadable", message: `Refused blob sha256:${digest} resolving outside blobs directory` },
                };
              } else {
                const estimated = enc === "b64" ? Math.ceil(stat.size / 3) * 4 : stat.size;
                if (runningBytes - sentinelBytes + estimated > options.maxOutputBytes) {
                  throw new Error(`Export payload exceeded ${options.maxOutputBytes}-byte limit`);
                }
                const bytes = fs.readFileSync(realBlobPath);
                const actual = createHash("sha256").update(bytes).digest("hex");
                if (actual !== digest) {
                  entry = { ok: false, issue: { sha256: digest, code: "corrupt", message: `Corrupt blob sha256:${digest} (got ${actual})` } };
                } else {
                  entry = { ok: true, bytes };
                }
              }
            }
          }
        } catch (error) {
          if (error instanceof Error && error.message.includes("Export payload exceeded")) throw error;
          const code = (error as NodeJS.ErrnoException)?.code;
          entry = {
            ok: false,
            issue: {
              sha256: digest,
              code: code === "ENOENT" ? "missing" : "unreadable",
              message: code === "ENOENT" ? `Missing blob sha256:${digest}` : `Unreadable blob sha256:${digest}`,
            },
          };
        }
        cache.set(digest, entry);
      }
      if (!entry.ok) {
        const k = `${entry.issue.code}:${entry.issue.sha256}`;
        if (!seenIssues.has(k)) {
          seenIssues.add(k);
          blobIssues.push(entry.issue);
        }
        return full;
      }
      const estimated = enc === "b64" ? Math.ceil(entry.bytes.length / 3) * 4 : entry.bytes.length;
      if (runningBytes - sentinelBytes + estimated > options.maxOutputBytes) {
        throw new Error(`Export payload exceeded ${options.maxOutputBytes}-byte limit`);
      }
      const replacement = enc === "b64" ? entry.bytes.toString("base64") : entry.bytes.toString("utf8");
      runningBytes += Buffer.byteLength(replacement, "utf8") - sentinelBytes;
      if (runningBytes > options.maxOutputBytes) {
        throw new Error(`Export payload exceeded ${options.maxOutputBytes}-byte limit`);
      }
      restoredBlobs += 1;
      return replacement;
    },
  );

  if (options.strictBlobs && blobIssues.length > 0) {
    throw new Error(`Failed to restore ${blobIssues.length} blob(s): ${blobIssues.map((i) => i.message).join("; ")}`);
  }

  return { text: restored, restoredBlobs, blobIssues };
}

function recordFileText(file: RecordFile, maxOutputBytes = DEFAULT_EXPORT_MAX_OUTPUT_BYTES): string {
  if (file.bytes) {
    const buf = Buffer.isBuffer(file.bytes)
      ? file.bytes
      : Buffer.from(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength);
    if (file.name.endsWith(".zst") || hasZstdMagic(buf)) {
      const decoded = decompressExportZstd(buf, maxOutputBytes);
      const text = decoded.toString("utf8");
      if (decoded.includes(EXPORT_BLOB_PREFIX, 0, "utf8") && Buffer.from(text, "utf8").equals(decoded)) {
        return restoreExportBlobsInText(text, null, { maxOutputBytes }).text;
      }
      return text;
    }
    if (buf.length > maxOutputBytes) {
      throw new Error(`Export payload exceeded ${maxOutputBytes}-byte limit`);
    }
    return buf.toString("utf8");
  }
  return file.text;
}

export function isRecordDay(value: string): boolean {
  return DAY.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

/** The day files a scope reads, in order: a run may span days, so it reads them all (plain or `.zst`). */
export function filesForScope(names: readonly string[], scope: RecordExportScope): string[] {
  const byDay = new Map<string, string>();
  for (const name of [...names].sort()) {
    const day = DAY_FILE.exec(name)?.[1];
    if (!day) continue;
    if (!("run" in scope) && (day < scope.from || day > scope.to)) continue;
    // If both `.jsonl` and `.jsonl.zst` exist for the same day, avoid double-reading.
    if (!byDay.has(day)) {
      byDay.set(day, name);
    }
  }
  return [...byDay.values()].sort();
}

function inScope(entry: CaptureEntry, scope: RecordExportScope): boolean {
  if (!("run" in scope)) return true;
  if (entry.task_id === scope.run) return true;
  // A run's own start, naming and end say which run in `run_id`.
  return "run_id" in entry && entry.run_id === scope.run;
}

function eventRefs(entry: CaptureEntry): string[] {
  return [...entry.input_refs, ...entry.output_refs, ...entry.evidence].filter((r) => r.kind === "event").map((r) => r.ref);
}

export function exportRecord(files: readonly RecordFile[], scope: RecordExportScope): { entries: ExportedEntry[]; manifest: RecordExportManifest } {
  const read = files.filter((f) => filesForScope([f.name], scope).length > 0).sort((a, b) => a.name.localeCompare(b.name));
  const entries: ExportedEntry[] = [];
  let unreadable = 0;
  let normalised = 0;
  let omittedPrivate = 0;
  for (const file of read) {
    for (const line of recordFileText(file).split("\n")) {
      if (!line.trim()) continue;
      let raw: CaptureEntry | LegacyCaptureEntry;
      try {
        raw = JSON.parse(line) as CaptureEntry | LegacyCaptureEntry;
      } catch {
        unreadable++;
        continue;
      }
      if (!raw || typeof raw !== "object" || typeof raw.kind !== "string") {
        unreadable++;
        continue;
      }
      const entry = normalizeCaptureEntry(raw);
      if (!inScope(entry, scope)) continue;
      // The hatch is not a way round privacy: what's private stays in the app.
      if (entry.privacy_scope === "private") {
        omittedPrivate++;
        continue;
      }
      if (raw.schema_version !== entry.schema_version) normalised++;
      entries.push(maskCaptureSecrets(entry));
    }
  }

  const ids = new Set(entries.map((e) => `event:${e.event_id}`));
  let outside = 0;
  const marked = entries.map((entry): ExportedEntry => {
    const missing = eventRefs(entry).filter((ref) => !ids.has(ref));
    if (missing.length === 0) return entry;
    outside += missing.length;
    return { ...entry, outside_refs: missing };
  });

  const byKind: Record<string, number> = {};
  for (const e of marked) byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;

  // Each session once: from the sessions the entries name, and the runs' own list of them.
  const transcripts = new Map<string, ExportedTranscript>();
  const addTranscript = (provider: string, sessionId: string, node: CaptureNodeRef) => {
    const where = transcriptPath(provider, sessionId);
    const key = `${provider}/${sessionId}`;
    if (where && !transcripts.has(key)) transcripts.set(key, { provider, session_id: sessionId, node, path: where });
  };
  for (const e of marked) {
    if (e.kind === "session") addTranscript(e.provider, e.session_id, e.node);
    if (e.kind === "run_ended") for (const t of e.transcripts ?? []) addTranscript(t.provider, t.session_id, t.node);
  }

  return {
    entries: marked,
    manifest: {
      export_version: RECORD_EXPORT_VERSION,
      scope,
      files: read.map((f) => f.name),
      entries: marked.length,
      by_kind: byKind,
      normalised_v1: normalised,
      omitted_private: omittedPrivate,
      unreadable_lines: unreadable,
      outside_refs: outside,
      transcripts: [...transcripts.values()],
    },
  };
}

/** Entries as JSON Lines: one entry a line, a newline after each (nothing at all when empty). */
export function toJsonLines(entries: readonly ExportedEntry[]): string {
  return entries.map((e) => `${JSON.stringify(e)}\n`).join("");
}

export interface RecordRun {
  run_id: string;
  goal: string | null;
  started_at: string | null;
  ended_at: string | null;
  /** Entries in the run, its own start and end included. */
  entries: number;
}

/** The runs the files hold, oldest first, so a run's id can be found to export it. */
export function listRuns(files: readonly RecordFile[]): RecordRun[] {
  const runs = new Map<string, RecordRun>();
  const run = (id: string) => {
    let r = runs.get(id);
    if (!r) runs.set(id, (r = { run_id: id, goal: null, started_at: null, ended_at: null, entries: 0 }));
    return r;
  };
  for (const file of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
    if (!DAY_FILE.test(file.name)) continue;
    for (const line of recordFileText(file).split("\n")) {
      if (!line.trim()) continue;
      let entry: CaptureEntry;
      try {
        entry = normalizeCaptureEntry(JSON.parse(line) as CaptureEntry | LegacyCaptureEntry);
      } catch {
        continue;
      }
      const id = "run_id" in entry && typeof entry.run_id === "string" ? entry.run_id : entry.task_id;
      if (!id) continue;
      const r = run(id);
      r.entries++;
      if (entry.kind === "run_started") {
        r.started_at = entry.at;
        r.goal = maskCaptureSecrets(entry).goal;
      } else if (entry.kind === "run_named") {
        r.goal = maskCaptureSecrets(entry).goal;
      } else if (entry.kind === "run_ended") {
        r.ended_at = entry.idle_since ?? entry.at;
      }
    }
  }
  return [...runs.values()].sort((a, b) => (a.started_at ?? "").localeCompare(b.started_at ?? ""));
}

export interface ExportBlobRestoreIssue {
  sha256: string;
  code: "missing" | "corrupt" | "unreadable";
  message: string;
}

export interface ExportReadTranscriptResult {
  text: string;
  resolvedPath: string;
  compressed: boolean;
  restoredBlobs: number;
  blobIssues: ExportBlobRestoreIssue[];
}

function verifiedRegularFileInside(rootDir: string, candidate: string): fs.Stats | null {
  try {
    const stat = fs.lstatSync(candidate);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const realRoot = fs.realpathSync(rootDir);
    const realCandidate = fs.realpathSync(candidate);
    if (!realCandidate.startsWith(realRoot + path.sep)) return null;
    return stat;
  } catch {
    return null;
  }
}

/**
 * Resolves a transcript relative path inside `recordDir` across plain `.jsonl`
 * and compressed `.jsonl.zst`, refusing path traversal and symlinks escaping `recordDir`.
 */
export function resolveExportTranscriptPath(recordDir: string, transcriptRelPath: string): string | null {
  const root = path.resolve(recordDir);
  const plainRel = stripZst(transcriptRelPath);
  const plainAbs = path.resolve(root, plainRel);
  if (!plainAbs.startsWith(root + path.sep)) return null;
  const zstAbs = `${plainAbs}.zst`;

  const plainStat = verifiedRegularFileInside(root, plainAbs);
  const zstStat = verifiedRegularFileInside(root, zstAbs);

  if (plainStat && !zstStat) return plainAbs;
  if (zstStat && !plainStat) return zstAbs;
  if (!plainStat && !zstStat) return null;
  return zstStat!.mtimeMs > plainStat!.mtimeMs ? zstAbs : plainAbs;
}

/**
 * Transparently reads a transcript from `recordDir` (plain or `.zst`) and
 * restores any deduplicated SHA-256 image blobs under `transcripts/blobs/sha256/...`
 * with bounded decompression/restoration limits so exports match the original byte-for-byte.
 */
export function readExportTranscript(
  recordDir: string,
  transcriptRelPath: string,
  options: { strictBlobs?: boolean; maxOutputBytes?: number } = {},
): ExportReadTranscriptResult | null {
  const resolvedPath = resolveExportTranscriptPath(recordDir, transcriptRelPath);
  if (!resolvedPath) return null;

  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_EXPORT_MAX_OUTPUT_BYTES;
  const raw = fs.readFileSync(resolvedPath);
  const compressed = resolvedPath.endsWith(".zst") || hasZstdMagic(raw);
  const decoded = compressed ? decompressExportZstd(raw, maxOutputBytes) : raw;
  if (!compressed && decoded.length > maxOutputBytes) {
    throw new Error(`Export payload exceeded ${maxOutputBytes}-byte limit`);
  }

  let text = decoded.toString("utf8");
  let restoredBlobs = 0;
  let blobIssues: ExportBlobRestoreIssue[] = [];

  if (compressed && decoded.includes(EXPORT_BLOB_PREFIX, 0, "utf8") && Buffer.from(text, "utf8").equals(decoded)) {
    const blobsDir = path.resolve(recordDir, "transcripts", "blobs");
    const restored = restoreExportBlobsInText(text, blobsDir, {
      maxOutputBytes,
      strictBlobs: options.strictBlobs,
    });
    text = restored.text;
    restoredBlobs = restored.restoredBlobs;
    blobIssues = restored.blobIssues;
  }

  return { text, resolvedPath, compressed, restoredBlobs, blobIssues };
}

/**
 * Exports one transcript (plain or `.zst` + deduped blobs) into `outDir` as a
 * portable plain `.jsonl` file, written atomically.
 */
export function exportTranscriptToDir(
  recordDir: string,
  outDir: string,
  transcriptRelPath: string,
  options: { strictBlobs?: boolean; maxOutputBytes?: number } = {},
): {
  exported: boolean;
  targetPath: string;
  sourcePath: string | null;
  compressed: boolean;
  restoredBlobs: number;
  blobIssues: ExportBlobRestoreIssue[];
} {
  const plainRel = stripZst(transcriptRelPath);
  const outRoot = path.resolve(outDir);
  const targetPath = path.resolve(outRoot, plainRel);
  if (!targetPath.startsWith(outRoot + path.sep)) {
    throw new Error(`Refused to export transcript outside output directory: ${transcriptRelPath}`);
  }
  const read = readExportTranscript(recordDir, plainRel, options);
  if (!read) {
    return { exported: false, targetPath, sourcePath: null, compressed: false, restoredBlobs: 0, blobIssues: [] };
  }
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const temp = `${targetPath}.${process.pid}.tmp`;
  fs.writeFileSync(temp, read.text, "utf8");
  fs.renameSync(temp, targetPath);
  return {
    exported: true,
    targetPath,
    sourcePath: read.resolvedPath,
    compressed: read.compressed,
    restoredBlobs: read.restoredBlobs,
    blobIssues: read.blobIssues,
  };
}

/**
 * Reads day files from a record directory across both `.jsonl` and `.jsonl.zst`,
 * transparently decompressing `.jsonl.zst` (with sentinel unescaping & symlink
 * containment checks) so `exportRecord` / `listRuns` work identically.
 */
export function readRecordFilesFromDir(
  recordDir: string,
  scope: RecordExportScope | null = null,
  options: { maxOutputBytes?: number } = {},
): RecordFile[] {
  const root = path.resolve(recordDir);
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_EXPORT_MAX_OUTPUT_BYTES;
  const blobsDir = path.resolve(root, "transcripts", "blobs");
  const names = fs.readdirSync(root);
  const wanted = scope ? filesForScope(names, scope) : filesForScope(names, { run: "" });
  const result: RecordFile[] = [];
  for (const name of wanted) {
    const abs = path.resolve(root, name);
    if (!abs.startsWith(root + path.sep)) continue;
    const stat = verifiedRegularFileInside(root, abs);
    if (!stat) continue;
    const raw = fs.readFileSync(abs);
    const compressed = name.endsWith(".zst") || hasZstdMagic(raw);
    const decoded = compressed ? decompressExportZstd(raw, maxOutputBytes) : raw;
    if (!compressed && decoded.length > maxOutputBytes) {
      throw new Error(`Export payload exceeded ${maxOutputBytes}-byte limit`);
    }
    let text = decoded.toString("utf8");
    if (compressed && decoded.includes(EXPORT_BLOB_PREFIX, 0, "utf8") && Buffer.from(text, "utf8").equals(decoded)) {
      text = restoreExportBlobsInText(text, blobsDir, { maxOutputBytes }).text;
    }
    result.push({ name, text });
  }
  return result;
}
