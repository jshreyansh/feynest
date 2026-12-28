/**
 * Lossless dual-format transcript codec (plain + zstd) and content-addressed
 * SHA-256 image/attachment deduplication (Featherweight Feynest — Track T9).
 *
 * Uses Node's native `node:zlib` (`zstdCompressSync` / `zstdDecompressSync`)
 * with zero external dependencies.
 *
 * Design guarantees:
 * - Dual-format reading works transparently on BOTH plain `.jsonl`/`.json` and
 *   compressed `.jsonl.zst`/`.json.zst` (detecting zstd magic `0x28 0xB5 0x2F 0xFD`
 *   or `.zst` suffix).
 * - Content-addressed blobs live under `<blobsDir>/sha256/<2-char-prefix>/<sha256>`
 *   written atomically (`tmp` + `rename`, mode `0o600`, dirs `0o700`).
 * - Bijective sentinel escaping guarantees 100% byte-for-byte identical
 *   restoration even if a transcript literally mentions the sentinel syntax.
 * - Missing or corrupt blobs never crash readers by default; they preserve the
 *   sentinel reference and report structured `BlobRestoreIssue` diagnostics
 *   (or throw when `strictBlobs: true` is requested, such as during migration
 *   verification).
 * - Migration (`planTranscriptMigration` / `migrateTranscriptFile`) is strictly
 *   explicit and opt-in: NEVER auto-called on startup. Every migrated file is
 *   written to a temp file and SHA-256 round-trip verified BEFORE replacing the
 *   original.
 */

import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { constants as zlibConstants, zstdCompressSync, zstdDecompressSync } from "node:zlib";

export const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
export const DEFAULT_ZSTD_LEVEL = 3;
export const DEFAULT_MIN_DATA_URL_BASE64_CHARS = 256;
export const DEFAULT_MIN_IMAGE_BLOCK_BASE64_CHARS = 4096;

export const BLOB_SENTINEL_PREFIX = "__feynest_blob_v1:";
const BLOB_DIR_MODE = 0o700;
const BLOB_FILE_MODE = 0o600;
const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Error thrown when decompression or blob restoration exceeds a caller's byte cap. */
export class TranscriptSizeLimitError extends Error {
  readonly code = "TRANSCRIPT_SIZE_LIMIT";
  constructor(
    readonly limitBytes: number,
    message = `Transcript exceeded ${limitBytes}-byte limit`,
  ) {
    super(message);
    this.name = "TranscriptSizeLimitError";
  }
}

export function isTranscriptSizeLimitError(error: unknown): boolean {
  if (error instanceof TranscriptSizeLimitError) return true;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ERR_BUFFER_TOO_LARGE";
}

export function sha256Hex(data: Buffer | Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

export function isZstdBuffer(data: Uint8Array): boolean {
  return (
    data.length >= 4 &&
    data[0] === ZSTD_MAGIC[0] &&
    data[1] === ZSTD_MAGIC[1] &&
    data[2] === ZSTD_MAGIC[2] &&
    data[3] === ZSTD_MAGIC[3]
  );
}

export function isZstdPath(filePath: string): boolean {
  return filePath.endsWith(".zst");
}

export function stripZstSuffix(filePath: string): string {
  return filePath.endsWith(".zst") ? filePath.slice(0, -4) : filePath;
}

export function toZstPath(filePath: string): string {
  return filePath.endsWith(".zst") ? filePath : `${filePath}.zst`;
}

export function compressZstd(
  input: Buffer | Uint8Array | string,
  options: { level?: number } = {},
): Buffer {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const level = options.level ?? DEFAULT_ZSTD_LEVEL;
  return zstdCompressSync(buf, {
    params: {
      [zlibConstants.ZSTD_c_compressionLevel]: level,
      [zlibConstants.ZSTD_c_checksumFlag]: 1,
    },
  });
}

export function decompressZstd(
  input: Buffer | Uint8Array,
  options: { maxOutputBytes?: number } = {},
): Buffer {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (options.maxOutputBytes !== undefined) {
    if (!Number.isFinite(options.maxOutputBytes) || options.maxOutputBytes < 0) {
      throw new TranscriptSizeLimitError(options.maxOutputBytes);
    }
    if (options.maxOutputBytes === 0) {
      let probe: Buffer;
      try {
        probe = zstdDecompressSync(buf, { maxOutputLength: 1 });
      } catch (error) {
        if (isTranscriptSizeLimitError(error)) {
          throw new TranscriptSizeLimitError(0);
        }
        throw error;
      }
      if (probe.length > 0) {
        throw new TranscriptSizeLimitError(0);
      }
      return probe;
    }
  }
  try {
    return options.maxOutputBytes !== undefined
      ? zstdDecompressSync(buf, { maxOutputLength: options.maxOutputBytes })
      : zstdDecompressSync(buf);
  } catch (error) {
    if (isTranscriptSizeLimitError(error) && options.maxOutputBytes !== undefined) {
      throw new TranscriptSizeLimitError(options.maxOutputBytes);
    }
    throw error;
  }
}

/**
 * Resolves the content-addressed blobs directory (`.../blobs`) for a transcript file.
 * When `blobsDir` is not explicitly provided:
 * 1. If `recordDir` is provided -> `<recordDir>/transcripts/blobs`.
 * 2. Otherwise walk up at most 5 parent directories looking for a `transcripts` folder -> `<transcripts>/blobs`.
 * 3. Fallback -> `<dirname(filePath)>/blobs`.
 */
export function resolveBlobsDir(
  filePath: string,
  options: { blobsDir?: string; recordDir?: string } = {},
): string {
  if (options.blobsDir) return path.resolve(options.blobsDir);
  if (options.recordDir) return path.join(path.resolve(options.recordDir), "transcripts", "blobs");
  let current = path.dirname(path.resolve(filePath));
  for (let depth = 0; depth < 6; depth++) {
    if (path.basename(current) === "transcripts") {
      return path.join(current, "blobs");
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.join(path.dirname(path.resolve(filePath)), "blobs");
}

export function blobPathForHash(blobsDir: string, sha256: string): string {
  if (!SHA256_HEX.test(sha256)) {
    throw new Error(`Invalid transcript blob sha256 digest: ${sha256}`);
  }
  const root = path.resolve(blobsDir);
  const resolved = path.resolve(root, "sha256", sha256.slice(0, 2), sha256);
  if (!resolved.startsWith(root + path.sep)) {
    throw new Error("Refused transcript blob path outside blobs directory");
  }
  return resolved;
}

export interface StoredBlobResult {
  sha256: string;
  blobPath: string;
  bytes: number;
  created: boolean;
}

/**
 * Atomically writes an immutable blob file under `<blobsDir>/sha256/<2-char>/<sha256>`.
 * Reuses existing intact blobs with matching content without rewriting.
 */
export function storeBlobAtomic(blobsDir: string, bytes: Buffer): StoredBlobResult {
  const digest = sha256Hex(bytes);
  const target = blobPathForHash(blobsDir, digest);
  try {
    const stat = fs.lstatSync(target);
    if (stat.isFile() && !stat.isSymbolicLink() && stat.size === bytes.length) {
      const existing = fs.readFileSync(target);
      if (existing.equals(bytes)) {
        return { sha256: digest, blobPath: target, bytes: bytes.length, created: false };
      }
    }
  } catch {
    // Missing or unreadable; write fresh copy atomically below.
  }

  fs.mkdirSync(path.dirname(target), { recursive: true, mode: BLOB_DIR_MODE });
  const temp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(temp, bytes, { mode: BLOB_FILE_MODE });
    fs.renameSync(temp, target);
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      // Best-effort cleanup of temp file.
    }
    throw error;
  }
  return { sha256: digest, blobPath: target, bytes: bytes.length, created: true };
}

/** Detects standard image / binary media magic headers in decoded base64 bytes. */
function hasImageMagicBytes(buf: Buffer): boolean {
  if (buf.length < 4) return false;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return true;
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  // GIF87a / GIF89a
  if (buf.length >= 6 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38 && (buf[4] === 0x37 || buf[4] === 0x39) && buf[5] === 0x61) {
    return true;
  }
  // WebP: RIFF....WEBP
  if (buf.length >= 12 && buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) {
    return true;
  }
  // BMP: BM
  if (buf[0] === 0x42 && buf[1] === 0x4d && buf.length >= 26) return true;
  // TIFF: II*\0 or MM\0*
  if ((buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00) || (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a)) {
    return true;
  }
  // ICO: 00 00 01 00
  if (buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00) return true;
  // AVIF / HEIF / ISOBMFF: ....ftyp
  if (buf.length >= 12 && buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70) return true;
  // SVG text header
  const head = buf.subarray(0, Math.min(64, buf.length)).toString("utf8").trimStart();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) return true;
  return false;
}

const IMAGE_FIELD_BEFORE = /"(?:data|image|base64|bytes|screenshot|thumbnail|preview|media|attachment|content)"\s*:\s*$/;
const IMAGE_CONTEXT_NEARBY = /"media_type"\s*:\s*"image\/|"mimeType"\s*:\s*"image\/|"mime_type"\s*:\s*"image\/|"type"\s*:\s*"base64"|"type"\s*:\s*"image"|"type"\s*:\s*"input_image"/;

function looksLikeBase64ImageContext(text: string, quoteIndex: number, endIndex: number): boolean {
  const beforeStart = Math.max(0, quoteIndex - 256);
  const before = text.slice(beforeStart, quoteIndex);
  if (IMAGE_FIELD_BEFORE.test(before)) {
    const afterEnd = Math.min(text.length, endIndex + 256);
    const contextWindow = `${before}\n${text.slice(endIndex, afterEnd)}`;
    if (IMAGE_CONTEXT_NEARBY.test(contextWindow)) return true;
    // Also match explicit image/screenshot/thumbnail/preview/base64 field keys directly.
    if (/"(?:image|base64|screenshot|thumbnail|preview)"\s*:\s*$/.test(before)) return true;
  }
  return false;
}

export interface DedupeTranscriptOptions {
  /** Minimum base64 payload length for `data:image/...;base64,...` URLs (default 256). */
  minDataUrlChars?: number;
  /** Minimum base64 payload length for standalone base64 image blocks (default 4096 = 4 KiB). */
  minBase64BlockChars?: number;
}

export interface DedupeTranscriptResult {
  text: string;
  extractedCount: number;
  createdBlobs: number;
  reusedBlobs: number;
  extractedBytes: number;
  hashes: string[];
}

export function escapeBlobSentinels(text: string): string {
  return text.includes(BLOB_SENTINEL_PREFIX)
    ? text.replaceAll(BLOB_SENTINEL_PREFIX, `${BLOB_SENTINEL_PREFIX}esc:`)
    : text;
}

/**
 * Extracts embedded base64 image data URLs and large base64 image blocks (`>= 4 KiB`)
 * into `<blobsDir>/sha256/<prefix>/<sha256>` and replaces them inline with deterministic
 * sentinels that restore 100% byte-for-byte identical text on decode.
 */
export function dedupeTranscriptText(
  text: string,
  blobsDir: string,
  options: DedupeTranscriptOptions = {},
): DedupeTranscriptResult {
  const minDataUrlChars = options.minDataUrlChars ?? DEFAULT_MIN_DATA_URL_BASE64_CHARS;
  const minBase64BlockChars = options.minBase64BlockChars ?? DEFAULT_MIN_IMAGE_BLOCK_BASE64_CHARS;

  // Step 1: Bijectively escape any literal occurrences of our sentinel prefix so
  // transcripts mentioning the sentinel format still round-trip byte-for-byte.
  let working = escapeBlobSentinels(text);

  let extractedCount = 0;
  let createdBlobs = 0;
  let reusedBlobs = 0;
  let extractedBytes = 0;
  const hashes = new Set<string>();

  const encodePayload = (b64: string, decoded: Buffer): string => {
    const canonical = decoded.length > 0 && decoded.toString("base64") === b64;
    const blobBytes = canonical ? decoded : Buffer.from(b64, "utf8");
    const enc = canonical ? "b64" : "raw";
    const stored = storeBlobAtomic(blobsDir, blobBytes);
    extractedCount += 1;
    extractedBytes += b64.length;
    hashes.add(stored.sha256);
    if (stored.created) createdBlobs += 1;
    else reusedBlobs += 1;
    return `${BLOB_SENTINEL_PREFIX}sha256:${stored.sha256}:${enc}__`;
  };

  // Step 2: Embedded `data:image/<mime>;base64,<payload>` URLs.
  if (working.includes("data:image")) {
    const dataUrlPattern = /(data:image\\?\/[A-Za-z0-9.+-]+;base64,)([A-Za-z0-9+/=]+)/g;
    working = working.replace(dataUrlPattern, (full, prefix: string, payload: string) => {
      if (payload.length < minDataUrlChars) return full;
      const decoded = Buffer.from(payload, "base64");
      return `${prefix}${encodePayload(payload, decoded)}`;
    });
  }

  // Step 3: Large standalone JSON base64 image blocks (`>= 4 KiB` by default).
  if (working.length >= minBase64BlockChars + 2) {
    const blockPattern = new RegExp(`"([A-Za-z0-9+/=]{${Math.max(16, minBase64BlockChars)},})"`, "g");
    working = working.replace(blockPattern, (full, payload: string, offset: number) => {
      const decoded = Buffer.from(payload, "base64");
      const isImageMagic = hasImageMagicBytes(decoded);
      if (!isImageMagic && !looksLikeBase64ImageContext(working, offset, offset + full.length)) {
        return full;
      }
      return `"${encodePayload(payload, decoded)}"`;
    });
  }

  return {
    text: working,
    extractedCount,
    createdBlobs,
    reusedBlobs,
    extractedBytes,
    hashes: [...hashes],
  };
}

export interface BlobRestoreIssue {
  sha256: string;
  code: "missing" | "corrupt" | "unreadable";
  message: string;
}

export interface RestoreTranscriptResult {
  text: string;
  restoredCount: number;
  issues: BlobRestoreIssue[];
}

const SENTINEL_DECODE_PATTERN = /__feynest_blob_v1:(?:(esc:)|(sha256:([0-9a-f]{64}):(b64|raw)__))/g;

/**
 * Restores deduplicated blob sentinels and unescapes literal sentinel prefixes.
 * Missing or corrupt blobs never crash: they preserve the sentinel ref and are
 * reported in `issues` (unless `strictBlobs: true` is passed).
 */
export function restoreTranscriptText(
  text: string,
  blobsDir: string,
  options: { maxOutputBytes?: number; strictBlobs?: boolean } = {},
): RestoreTranscriptResult {
  if (!text.includes(BLOB_SENTINEL_PREFIX)) {
    if (options.maxOutputBytes !== undefined && Buffer.byteLength(text, "utf8") > options.maxOutputBytes) {
      throw new TranscriptSizeLimitError(options.maxOutputBytes);
    }
    return { text, restoredCount: 0, issues: [] };
  }

  const blobCache = new Map<string, { ok: true; bytes: Buffer } | { ok: false; issue: BlobRestoreIssue }>();
  const issues: BlobRestoreIssue[] = [];
  const reportedIssues = new Set<string>();
  let restoredCount = 0;
  let runningBytes = Buffer.byteLength(text, "utf8");
  let realBlobsDir: string | null | undefined = undefined;

  const getRealBlobsDir = (): string | null => {
    if (realBlobsDir !== undefined) return realBlobsDir;
    try {
      const st = fs.lstatSync(blobsDir);
      if (!st.isDirectory() || st.isSymbolicLink()) {
        realBlobsDir = null;
      } else {
        realBlobsDir = fs.realpathSync(blobsDir);
      }
    } catch {
      realBlobsDir = null;
    }
    return realBlobsDir;
  };

  const loadBlob = (digest: string, enc: string, sentinelBytes: number) => {
    const cached = blobCache.get(digest);
    if (cached) return cached;
    let entry: { ok: true; bytes: Buffer } | { ok: false; issue: BlobRestoreIssue };
    try {
      const target = blobPathForHash(blobsDir, digest);
      const stat = fs.lstatSync(target);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        entry = {
          ok: false,
          issue: { sha256: digest, code: "unreadable", message: `Transcript blob sha256:${digest} is not a regular file` },
        };
      } else {
        const verifiedRoot = getRealBlobsDir();
        const realTarget = fs.realpathSync(target);
        if (!verifiedRoot || !realTarget.startsWith(verifiedRoot + path.sep)) {
          entry = {
            ok: false,
            issue: {
              sha256: digest,
              code: "unreadable",
              message: `Refused transcript blob sha256:${digest} resolving outside blobs directory`,
            },
          };
        } else {
          // Enforce maxOutputBytes BEFORE reading the blob into memory to stop blob-bomb DoS.
          if (options.maxOutputBytes !== undefined) {
            const estimatedReplacementBytes =
              enc === "b64" ? Math.ceil(stat.size / 3) * 4 : stat.size;
            if (runningBytes - sentinelBytes + estimatedReplacementBytes > options.maxOutputBytes) {
              throw new TranscriptSizeLimitError(options.maxOutputBytes);
            }
          }
          const bytes = fs.readFileSync(realTarget);
          const actual = sha256Hex(bytes);
          if (actual !== digest) {
            entry = {
              ok: false,
              issue: {
                sha256: digest,
                code: "corrupt",
                message: `Corrupt transcript blob sha256:${digest} (expected ${digest}, got ${actual})`,
              },
            };
          } else {
            entry = { ok: true, bytes };
          }
        }
      }
    } catch (error) {
      if (error instanceof TranscriptSizeLimitError) throw error;
      const code = (error as NodeJS.ErrnoException)?.code;
      entry = {
        ok: false,
        issue: {
          sha256: digest,
          code: code === "ENOENT" ? "missing" : "unreadable",
          message:
            code === "ENOENT"
              ? `Missing transcript blob sha256:${digest}`
              : `Unreadable transcript blob sha256:${digest}: ${error instanceof Error ? error.message : String(error)}`,
        },
      };
    }
    blobCache.set(digest, entry);
    return entry;
  };

  const restored = text.replace(
    SENTINEL_DECODE_PATTERN,
    (full, escaped: string | undefined, _ref: string | undefined, digest: string | undefined, enc: string | undefined) => {
      if (escaped) {
        runningBytes -= 4; // removed "esc:"
        return BLOB_SENTINEL_PREFIX;
      }
      if (!digest || !enc) return full;
      const sentinelBytes = Buffer.byteLength(full, "utf8");
      const loaded = loadBlob(digest, enc, sentinelBytes);
      if (!loaded.ok) {
        const issueKey = `${loaded.issue.code}:${loaded.issue.sha256}`;
        if (!reportedIssues.has(issueKey)) {
          reportedIssues.add(issueKey);
          issues.push(loaded.issue);
        }
        return full; // Preserve sentinel ref gracefully.
      }
      const estimatedReplacementBytes =
        enc === "b64" ? Math.ceil(loaded.bytes.length / 3) * 4 : loaded.bytes.length;
      if (
        options.maxOutputBytes !== undefined &&
        runningBytes - sentinelBytes + estimatedReplacementBytes > options.maxOutputBytes
      ) {
        throw new TranscriptSizeLimitError(options.maxOutputBytes);
      }
      const replacement = enc === "b64" ? loaded.bytes.toString("base64") : loaded.bytes.toString("utf8");
      runningBytes += Buffer.byteLength(replacement, "utf8") - sentinelBytes;
      if (options.maxOutputBytes !== undefined && runningBytes > options.maxOutputBytes) {
        throw new TranscriptSizeLimitError(options.maxOutputBytes);
      }
      restoredCount += 1;
      return replacement;
    },
  );

  if (options.maxOutputBytes !== undefined && Buffer.byteLength(restored, "utf8") > options.maxOutputBytes) {
    throw new TranscriptSizeLimitError(options.maxOutputBytes);
  }

  if (options.strictBlobs && issues.length > 0) {
    throw new Error(`Failed to restore ${issues.length} transcript blob(s): ${issues.map((i) => i.message).join("; ")}`);
  }

  return { text: restored, restoredCount, issues };
}

/**
 * Resolves a transcript path across plain (`.jsonl`/`.json`) and zstd-compressed
 * (`.jsonl.zst`/`.json.zst`) variants. Returns `null` when neither exists.
 * If both variants exist on disk, prefers the newer mtime (tie-breaking to the
 * exact requested path).
 */
export function resolveTranscriptPath(filePath: string): string | null {
  const plainPath = stripZstSuffix(filePath);
  const zstPath = toZstPath(plainPath);

  let plainStat: fs.Stats | null = null;
  let zstStat: fs.Stats | null = null;
  try {
    plainStat = fs.statSync(plainPath);
  } catch {
    plainStat = null;
  }
  try {
    zstStat = fs.statSync(zstPath);
  } catch {
    zstStat = null;
  }

  if (plainStat && !zstStat) return plainPath;
  if (zstStat && !plainStat) return zstPath;
  if (!plainStat && !zstStat) return null;

  // Both exist: pick whichever was updated most recently; tie goes to exact path requested.
  if (zstStat!.mtimeMs > plainStat!.mtimeMs) return zstPath;
  if (plainStat!.mtimeMs > zstStat!.mtimeMs) return plainPath;
  return isZstdPath(filePath) ? zstPath : plainPath;
}

export interface ReadTranscriptOptions {
  blobsDir?: string;
  recordDir?: string;
  /** Maximum decoded output byte length (protects against huge/decompressed payloads). */
  maxOutputBytes?: number;
  /** Override whether blob sentinels are restored (defaults to `true` for compressed files, `false` for plain). */
  restoreBlobs?: boolean;
  /** Throw on missing/corrupt blobs instead of preserving sentinel refs. */
  strictBlobs?: boolean;
  /** Optional callback invoked for each missing/corrupt blob encountered. */
  onBlobIssue?: (issue: BlobRestoreIssue) => void;
}

export interface ReadTranscriptResult {
  bytes: Buffer;
  resolvedPath: string;
  compressed: boolean;
  restoredBlobs: number;
  blobIssues: BlobRestoreIssue[];
}

export interface ReadTranscriptTextResult {
  text: string;
  resolvedPath: string;
  compressed: boolean;
  restoredBlobs: number;
  blobIssues: BlobRestoreIssue[];
}

export function readTranscriptBytesDetailed(
  filePath: string,
  options: ReadTranscriptOptions = {},
): ReadTranscriptResult {
  const resolvedPath = resolveTranscriptPath(filePath);
  if (!resolvedPath) {
    const err = new Error(`ENOENT: no such transcript file, open '${filePath}'`) as NodeJS.ErrnoException;
    err.code = "ENOENT";
    throw err;
  }

  if (options.maxOutputBytes !== undefined && !isZstdPath(resolvedPath)) {
    const stat = fs.statSync(resolvedPath);
    if (stat.size > options.maxOutputBytes) {
      // Check magic bytes on first 4 bytes in case a zstd file lacks a .zst suffix.
      const head = Buffer.alloc(4);
      const fd = fs.openSync(resolvedPath, "r");
      let read = 0;
      try {
        read = fs.readSync(fd, head, 0, 4, 0);
      } finally {
        fs.closeSync(fd);
      }
      if (!isZstdBuffer(head.subarray(0, read))) {
        throw new TranscriptSizeLimitError(options.maxOutputBytes);
      }
    }
  }

  const raw = fs.readFileSync(resolvedPath);
  const compressed = isZstdPath(resolvedPath) || isZstdBuffer(raw);

  let decoded: Buffer;
  if (compressed) {
    decoded = decompressZstd(raw, { maxOutputBytes: options.maxOutputBytes });
  } else {
    if (options.maxOutputBytes !== undefined && raw.length > options.maxOutputBytes) {
      throw new TranscriptSizeLimitError(options.maxOutputBytes);
    }
    decoded = raw;
  }

  const shouldRestore = options.restoreBlobs ?? compressed;
  if (!shouldRestore) {
    return { bytes: decoded, resolvedPath, compressed, restoredBlobs: 0, blobIssues: [] };
  }

  // Fast check: if the sentinel ASCII prefix doesn't occur anywhere in the buffer,
  // avoid UTF-8 decoding altogether so arbitrary binary inputs stay byte-exact.
  if (!decoded.includes(BLOB_SENTINEL_PREFIX, 0, "utf8")) {
    return { bytes: decoded, resolvedPath, compressed, restoredBlobs: 0, blobIssues: [] };
  }

  const text = decoded.toString("utf8");
  // Guard non-UTF-8 binary buffers from U+FFFD mangling during text restoration.
  if (!Buffer.from(text, "utf8").equals(decoded)) {
    return { bytes: decoded, resolvedPath, compressed, restoredBlobs: 0, blobIssues: [] };
  }

  const blobsDir = resolveBlobsDir(resolvedPath, options);
  const restored = restoreTranscriptText(text, blobsDir, {
    maxOutputBytes: options.maxOutputBytes,
    strictBlobs: options.strictBlobs,
  });
  if (options.onBlobIssue) {
    for (const issue of restored.issues) options.onBlobIssue(issue);
  }
  return {
    bytes: Buffer.from(restored.text, "utf8"),
    resolvedPath,
    compressed,
    restoredBlobs: restored.restoredCount,
    blobIssues: restored.issues,
  };
}

export function readTranscriptBytes(
  filePath: string,
  options: ReadTranscriptOptions = {},
): Buffer {
  return readTranscriptBytesDetailed(filePath, options).bytes;
}

export function readTranscriptTextDetailed(
  filePath: string,
  options: ReadTranscriptOptions = {},
): ReadTranscriptTextResult {
  const result = readTranscriptBytesDetailed(filePath, options);
  return {
    text: result.bytes.toString("utf8"),
    resolvedPath: result.resolvedPath,
    compressed: result.compressed,
    restoredBlobs: result.restoredBlobs,
    blobIssues: result.blobIssues,
  };
}

export function readTranscriptText(
  filePath: string,
  options: ReadTranscriptOptions = {},
): string {
  return readTranscriptTextDetailed(filePath, options).text;
}

export interface WriteTranscriptOptions {
  compress?: boolean;
  dedupe?: boolean;
  compressionLevel?: number;
  blobsDir?: string;
  recordDir?: string;
  fileMode?: number;
  dirMode?: number;
  minDataUrlChars?: number;
  minBase64BlockChars?: number;
  /** Remove stale sibling format (`.jsonl` when writing `.jsonl.zst` or vice versa). Default `true`. */
  removeSiblingFormat?: boolean;
}

export interface WriteTranscriptResult {
  targetPath: string;
  compressed: boolean;
  originalBytes: number;
  writtenBytes: number;
  blobsExtracted: number;
  blobsCreated: number;
  blobsReused: number;
}

/**
 * Atomically writes a transcript in plain or compressed+deduplicated `.zst` format.
 */
export function writeTranscriptText(
  basePath: string,
  text: string,
  options: WriteTranscriptOptions = {},
): WriteTranscriptResult {
  const compress = options.compress === true;
  const dedupe = options.dedupe ?? compress;
  const plainPath = stripZstSuffix(basePath);
  const targetPath = compress ? toZstPath(plainPath) : plainPath;
  const siblingPath = compress ? plainPath : toZstPath(plainPath);
  const dirMode = options.dirMode ?? BLOB_DIR_MODE;
  const fileMode = options.fileMode ?? BLOB_FILE_MODE;

  fs.mkdirSync(path.dirname(targetPath), { recursive: true, mode: dirMode });

  const originalBytes = Buffer.byteLength(text, "utf8");
  let payloadText = text;
  let blobsExtracted = 0;
  let blobsCreated = 0;
  let blobsReused = 0;

  if (compress) {
    if (dedupe) {
      const blobsDir = resolveBlobsDir(targetPath, options);
      const deduped = dedupeTranscriptText(text, blobsDir, {
        minDataUrlChars: options.minDataUrlChars,
        minBase64BlockChars: options.minBase64BlockChars,
      });
      payloadText = deduped.text;
      blobsExtracted = deduped.extractedCount;
      blobsCreated = deduped.createdBlobs;
      blobsReused = deduped.reusedBlobs;
    } else {
      // Always escape literal sentinel prefixes in compressed UTF-8 streams so
      // dual-format readers never corrupt text when dedupe is disabled.
      payloadText = escapeBlobSentinels(text);
    }
  }

  const outBuf = compress
    ? compressZstd(payloadText, { level: options.compressionLevel })
    : Buffer.from(payloadText, "utf8");

  const temp = `${targetPath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(temp, outBuf, { mode: fileMode });
    fs.renameSync(temp, targetPath);
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      // Ignore cleanup errors.
    }
    throw error;
  }

  if (options.removeSiblingFormat !== false && siblingPath !== targetPath) {
    try {
      fs.rmSync(siblingPath, { force: true });
    } catch {
      // Best-effort removal of superseded format sibling.
    }
  }

  return {
    targetPath,
    compressed: compress,
    originalBytes,
    writtenBytes: outBuf.length,
    blobsExtracted,
    blobsCreated,
    blobsReused,
  };
}

// ── Explicit, opt-in transcript migration helpers (NEVER auto-called on startup) ──

export interface TranscriptMigrationCandidate {
  filePath: string;
  relativePath: string;
  targetPath: string;
  sizeBytes: number;
  hasExistingCompressedSibling: boolean;
}

export interface TranscriptMigrationPlan {
  rootDir: string;
  blobsDir: string;
  candidates: TranscriptMigrationCandidate[];
  alreadyCompressedCount: number;
  alreadyCompressedBytes: number;
  totalPlainBytes: number;
}

export interface PlanTranscriptMigrationOptions {
  blobsDir?: string;
}

/**
 * Dry-run migration planner. Scans a transcript directory without modifying or
 * deleting any files. Skips `blobs/`, hidden files, `.tmp` files, and symlinks.
 */
export function planTranscriptMigration(
  dir: string,
  options: PlanTranscriptMigrationOptions = {},
): TranscriptMigrationPlan {
  const rootDir = path.resolve(dir);
  const blobsDir = options.blobsDir
    ? path.resolve(options.blobsDir)
    : path.basename(rootDir) === "transcripts"
      ? path.join(rootDir, "blobs")
      : path.join(rootDir, "blobs");

  const candidates: TranscriptMigrationCandidate[] = [];
  let alreadyCompressedCount = 0;
  let alreadyCompressedBytes = 0;
  let totalPlainBytes = 0;

  if (!fs.existsSync(rootDir)) {
    return {
      rootDir,
      blobsDir,
      candidates,
      alreadyCompressedCount,
      alreadyCompressedBytes,
      totalPlainBytes,
    };
  }

  const walk = (current: string) => {
    const entries = fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const fullPath = path.join(current, entry.name);
      if (fullPath === blobsDir) continue;
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(fullPath);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        if (entry.name === "blobs" && current === rootDir) continue;
        walk(fullPath);
        continue;
      }
      if (!stat.isFile()) continue;
      if (/\.(jsonl|json)\.zst$/.test(entry.name)) {
        alreadyCompressedCount += 1;
        alreadyCompressedBytes += stat.size;
        continue;
      }
      if (!/\.(jsonl|json)$/.test(entry.name)) continue;
      const targetPath = toZstPath(fullPath);
      candidates.push({
        filePath: fullPath,
        relativePath: path.relative(rootDir, fullPath),
        targetPath,
        sizeBytes: stat.size,
        hasExistingCompressedSibling: fs.existsSync(targetPath),
      });
      totalPlainBytes += stat.size;
    }
  };

  walk(rootDir);
  return {
    rootDir,
    blobsDir,
    candidates,
    alreadyCompressedCount,
    alreadyCompressedBytes,
    totalPlainBytes,
  };
}

export interface MigrateTranscriptFileOptions {
  blobsDir?: string;
  recordDir?: string;
  dedupe?: boolean;
  compressionLevel?: number;
  minDataUrlChars?: number;
  minBase64BlockChars?: number;
  /** When true, computes verified compression stats without writing or deleting any files. */
  dryRun?: boolean;
  /** When true, leaves the original plain file alongside the new `.zst` copy. Default `false` (replaces only after verified atomic rename). */
  keepOriginal?: boolean;
  /** Optional internal/test hook invoked immediately before the final TOCTOU stat + atomic rename. */
  beforeCommit?: () => void;
}

export interface MigrateTranscriptFileResult {
  status: "migrated" | "skipped" | "dry-run";
  reason?: string;
  sourcePath: string;
  targetPath: string;
  originalBytes: number;
  compressedBytes: number;
  blobsExtracted: number;
  blobsCreated: number;
  blobsReused: number;
  originalSha256: string;
  verifiedSha256: string;
  originalRemoved: boolean;
}

/**
 * Explicit, opt-in migration of one plain transcript file to `.zst` (+ SHA-256
 * image blob dedupe). Writes to a temporary file, decompresses and restores
 * strictly with SHA-256 round-trip verification BEFORE atomically renaming to
 * `.zst` and optionally removing the plain original.
 */
export function migrateTranscriptFile(
  filePath: string,
  options: MigrateTranscriptFileOptions = {},
): MigrateTranscriptFileResult {
  const sourcePath = path.resolve(filePath);
  const stat = fs.lstatSync(sourcePath);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`Refused to migrate non-regular file: ${sourcePath}`);
  }

  const originalBuf = fs.readFileSync(sourcePath);
  const originalSha256 = sha256Hex(originalBuf);

  if (isZstdPath(sourcePath) || isZstdBuffer(originalBuf)) {
    return {
      status: "skipped",
      reason: "already-compressed",
      sourcePath,
      targetPath: sourcePath,
      originalBytes: originalBuf.length,
      compressedBytes: originalBuf.length,
      blobsExtracted: 0,
      blobsCreated: 0,
      blobsReused: 0,
      originalSha256,
      verifiedSha256: originalSha256,
      originalRemoved: false,
    };
  }

  const targetPath = toZstPath(sourcePath);
  const blobsDir = resolveBlobsDir(sourcePath, options);
  const dedupeEnabled = options.dedupe !== false;

  // Verify exact UTF-8 round-trip before applying text-level escaping/dedupe;
  // refuse non-UTF-8 files containing literal sentinel bytes to guarantee byte identity.
  const asText = originalBuf.toString("utf8");
  const isLosslessUtf8 = Buffer.from(asText, "utf8").equals(originalBuf);
  if (!isLosslessUtf8 && originalBuf.includes(BLOB_SENTINEL_PREFIX, 0, "utf8")) {
    return {
      status: "skipped",
      reason: "non-utf8-contains-sentinel",
      sourcePath,
      targetPath: sourcePath,
      originalBytes: originalBuf.length,
      compressedBytes: originalBuf.length,
      blobsExtracted: 0,
      blobsCreated: 0,
      blobsReused: 0,
      originalSha256,
      verifiedSha256: originalSha256,
      originalRemoved: false,
    };
  }

  if (options.dryRun) {
    const dryPayload = isLosslessUtf8 ? Buffer.from(escapeBlobSentinels(asText), "utf8") : originalBuf;
    const compressedBuf = compressZstd(dryPayload, { level: options.compressionLevel });
    const roundTrippedRaw = decompressZstd(compressedBuf);
    const roundTripped = isLosslessUtf8
      ? Buffer.from(restoreTranscriptText(roundTrippedRaw.toString("utf8"), blobsDir, { strictBlobs: true }).text, "utf8")
      : roundTrippedRaw;
    const verifiedSha256 = sha256Hex(roundTripped);
    if (verifiedSha256 !== originalSha256 || !roundTripped.equals(originalBuf)) {
      throw new Error(`Dry-run SHA-256 verification failed for ${sourcePath}`);
    }
    return {
      status: "dry-run",
      sourcePath,
      targetPath,
      originalBytes: originalBuf.length,
      compressedBytes: compressedBuf.length,
      blobsExtracted: 0,
      blobsCreated: 0,
      blobsReused: 0,
      originalSha256,
      verifiedSha256,
      originalRemoved: false,
    };
  }

  let payloadToCompress: Buffer;
  let blobsExtracted = 0;
  let blobsCreated = 0;
  let blobsReused = 0;

  if (isLosslessUtf8) {
    if (dedupeEnabled) {
      const deduped = dedupeTranscriptText(asText, blobsDir, {
        minDataUrlChars: options.minDataUrlChars,
        minBase64BlockChars: options.minBase64BlockChars,
      });
      payloadToCompress = Buffer.from(deduped.text, "utf8");
      blobsExtracted = deduped.extractedCount;
      blobsCreated = deduped.createdBlobs;
      blobsReused = deduped.reusedBlobs;
    } else {
      // Always escape literal sentinel prefixes so the real reader restores byte-exact text.
      payloadToCompress = Buffer.from(escapeBlobSentinels(asText), "utf8");
    }
  } else {
    payloadToCompress = originalBuf;
  }

  const compressedBuf = compressZstd(payloadToCompress, { level: options.compressionLevel });
  const tempPath = `${targetPath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;

  try {
    fs.writeFileSync(tempPath, compressedBuf, { mode: BLOB_FILE_MODE });

    // Mandatory disk round-trip verification via the actual dual-format reader
    // BEFORE replacing or unlinking anything!
    const readBack = readTranscriptBytesDetailed(tempPath, {
      blobsDir,
      strictBlobs: true,
    });
    const verifiedBuf = readBack.bytes;
    const verifiedSha256 = sha256Hex(verifiedBuf);
    if (verifiedSha256 !== originalSha256 || !verifiedBuf.equals(originalBuf)) {
      throw new Error(
        `Migration round-trip SHA-256 verification failed for ${sourcePath} (expected ${originalSha256}, got ${verifiedSha256})`,
      );
    }

    options.beforeCommit?.();

    // TOCTOU guard: re-stat source immediately before replacing so concurrent appends
    // or inode rotation abort safely with zero data loss.
    const latestStat = fs.lstatSync(sourcePath);
    if (
      !latestStat.isFile() ||
      latestStat.isSymbolicLink() ||
      latestStat.ino !== stat.ino ||
      latestStat.size !== stat.size ||
      latestStat.mtimeMs !== stat.mtimeMs
    ) {
      throw new Error(
        `Source transcript changed during migration (${sourcePath}); aborted to prevent data loss`,
      );
    }

    fs.renameSync(tempPath, targetPath);

    let originalRemoved = false;
    if (!options.keepOriginal) {
      fs.unlinkSync(sourcePath);
      originalRemoved = true;
    }

    return {
      status: "migrated",
      sourcePath,
      targetPath,
      originalBytes: originalBuf.length,
      compressedBytes: compressedBuf.length,
      blobsExtracted,
      blobsCreated,
      blobsReused,
      originalSha256,
      verifiedSha256,
      originalRemoved,
    };
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Best-effort cleanup of unverified temp file; original remains untouched.
    }
    throw error;
  }
}
