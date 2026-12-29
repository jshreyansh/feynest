import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Session } from "electron";

/**
 * Main-process `feynest-paper://` snapshot store & protocol handler
 * (Featherweight Feynest Wave 1 — Track T6).
 *
 * Keeps Living Paper snapshots completely outside V8 / Zustand renderer heap:
 * - Bounded LRU store (`<= 40` entries, max dimensions `<= 1280x960` /
 *   `<= 4,915,200` bytes decoded RGBA, JPEG quality ~82).
 * - Optional disk backing under `<storageDir>/<workdeskHash>/<tileHash>.jpg`
 *   with automatic buffer & file cleanup on LRU eviction or workdesk close.
 * - Custom `feynest-paper://paper/<workdeskId>/<tileId>?v=<version>` protocol
 *   serving raw JPEG bytes with `Cache-Control: no-store` and strict
 *   `workdeskId`, `tileId`, and `version` validation.
 */

export const PAPER_SCHEME = "feynest-paper";
export const PAPER_HOST = "paper";

/** Declared before app ready via `protocol.registerSchemesAsPrivileged`. */
export const PAPER_SCHEME_PRIVILEGES = {
  scheme: PAPER_SCHEME,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    stream: true,
  },
};

/** Hard LRU cap on simultaneously tracked paper snapshots. */
export const PAPER_MAX_ENTRIES = 40;
/** Hard pixel caps ensuring decoded GPU RGBA texture stays <= 4.92 MB (< 7 MB total). */
export const PAPER_MAX_WIDTH = 1280;
export const PAPER_MAX_HEIGHT = 960;
export const PAPER_MAX_DECODED_RGBA_BYTES = PAPER_MAX_WIDTH * PAPER_MAX_HEIGHT * 4; // 4,915,200 bytes (~4.69 MiB / 4.92 MB)
export const PAPER_DEFAULT_JPEG_QUALITY = 82;
export const PAPER_MIN_JPEG_QUALITY = 40;
export const PAPER_MAX_JPEG_QUALITY = 95;
/** Hard per-entry encoded JPEG ceiling (2 MB). */
export const PAPER_MAX_ENCODED_BYTES = 2 * 1024 * 1024;

const WORKDESK_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const TILE_ID_RE = /^[A-Za-z0-9_:-]{1,128}$/;
const VERSION_RE = /^[1-9][0-9]{0,12}$/;

export interface ParsedPaperUrl {
  workdeskId: string;
  tileId: string;
  version: number;
}

export interface PaperDimensions {
  width: number;
  height: number;
  decodedRgbaBytes: number;
}

export interface PaperSnapshotMeta {
  workdeskId: string;
  tileId: string;
  version: number;
  url: string;
  width: number;
  height: number;
  decodedRgbaBytes: number;
  bytes: number;
  capturedAt: number;
}

export interface PaperStorePutInput {
  workdeskId: string;
  tileId: string;
  jpeg: Buffer;
  width: number;
  height: number;
  capturedAt?: number;
}

export interface PaperStoreOptions {
  /** Max LRU entries (clamped to [1, PAPER_MAX_ENTRIES = 40]). */
  maxEntries?: number;
  /** Optional directory for atomic disk-backed JPEG storage. */
  storageDir?: string | null;
  /** Clock override for deterministic tests. */
  now?: () => number;
}

export interface NativeImageLike {
  isEmpty(): boolean;
  getSize(): { width: number; height: number };
  resize(options: { width?: number; height?: number; quality?: "good" | "better" | "best" }): NativeImageLike;
  toBitmap(): Buffer;
  toJPEG(quality: number): Buffer;
}

export interface NativeImageFactory {
  createFromBitmap(buffer: Buffer, size: { width: number; height: number }): NativeImageLike;
}

export function isValidPaperWorkdeskId(workdeskId: unknown): workdeskId is string {
  return typeof workdeskId === "string" && WORKDESK_ID_RE.test(workdeskId);
}

export function isValidPaperTileId(tileId: unknown): tileId is string {
  return typeof tileId === "string" && TILE_ID_RE.test(tileId);
}

export function isValidPaperVersion(version: unknown): version is number {
  return typeof version === "number" && Number.isSafeInteger(version) && version >= 1 && version <= 9_999_999_999_999;
}

/** Builds a canonical `feynest-paper://paper/<workdeskId>/<tileId>?v=<version>` URL. */
export function buildPaperUrl(workdeskId: string, tileId: string, version: number): string {
  if (!isValidPaperWorkdeskId(workdeskId)) {
    throw new Error(`Invalid paper workdeskId: ${JSON.stringify(workdeskId)}`);
  }
  if (!isValidPaperTileId(tileId)) {
    throw new Error(`Invalid paper tileId: ${JSON.stringify(tileId)}`);
  }
  if (!isValidPaperVersion(version)) {
    throw new Error(`Invalid paper version: ${JSON.stringify(version)}`);
  }
  return `${PAPER_SCHEME}://${PAPER_HOST}/${workdeskId}/${tileId}?v=${version}`;
}

/**
 * Strictly parses and validates a `feynest-paper://` request URL.
 * Rejects path traversal (`..`, encoded dots/slashes/backslashes, NUL bytes),
 * wrong host, unexpected query params or segments, invalid `tileId`, or
 * missing/non-positive integer `v`.
 */
export function parsePaperUrl(rawUrl: string): ParsedPaperUrl | null {
  if (typeof rawUrl !== "string" || rawUrl.length === 0 || rawUrl.length > 512) return null;
  if (rawUrl.includes("\0") || rawUrl.includes("\\") || rawUrl.includes("..")) return null;
  if (/%00|%2e|%2f|%5c/i.test(rawUrl)) return null;

  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  if (u.protocol !== `${PAPER_SCHEME}:`) return null;
  if (u.hostname !== PAPER_HOST) return null;
  if (u.username || u.password || u.port || u.hash) return null;

  // Pathname must be exactly `/<workdeskId>/<tileId>` with no empty or extra segments.
  if (!u.pathname.startsWith("/") || u.pathname.includes("//")) return null;
  const segments = u.pathname.slice(1).split("/");
  if (segments.length !== 2) return null;

  let workdeskId: string;
  let tileId: string;
  try {
    workdeskId = decodeURIComponent(segments[0]);
    tileId = decodeURIComponent(segments[1]);
  } catch {
    return null;
  }
  if (!isValidPaperWorkdeskId(workdeskId) || !isValidPaperTileId(tileId)) return null;

  const vRaw = u.searchParams.get("v");
  if (!vRaw || !VERSION_RE.test(vRaw)) return null;
  // Reject unexpected extra query parameters to prevent cache-key confusion.
  let paramCount = 0;
  for (const [k] of u.searchParams) {
    if (k !== "v") return null;
    paramCount++;
  }
  if (paramCount !== 1) return null;

  const version = Number(vRaw);
  if (!isValidPaperVersion(version)) return null;
  return { workdeskId, tileId, version };
}

/**
 * Computes bounded target dimensions that preserve aspect ratio while staying
 * strictly within `<= 1280x960` and `<= 4,915,200` decoded RGBA bytes.
 */
export function computePaperDimensions(
  srcWidth: number,
  srcHeight: number,
  opts: {
    maxWidth?: number;
    maxHeight?: number;
    targetCssWidth?: number;
    targetCssHeight?: number;
    devicePixelRatio?: number;
  } = {},
): PaperDimensions {
  const safeSrcW = Math.max(1, Math.round(Number.isFinite(srcWidth) ? srcWidth : 1));
  const safeSrcH = Math.max(1, Math.round(Number.isFinite(srcHeight) ? srcHeight : 1));

  const dpr = Math.min(1.5, Math.max(1, Number.isFinite(opts.devicePixelRatio ?? 1.5) ? (opts.devicePixelRatio ?? 1.5) : 1.5));
  const cssMaxW =
    opts.targetCssWidth && Number.isFinite(opts.targetCssWidth) && opts.targetCssWidth > 0
      ? Math.round(opts.targetCssWidth * dpr)
      : PAPER_MAX_WIDTH;
  const cssMaxH =
    opts.targetCssHeight && Number.isFinite(opts.targetCssHeight) && opts.targetCssHeight > 0
      ? Math.round(opts.targetCssHeight * dpr)
      : PAPER_MAX_HEIGHT;

  const capW = Math.max(1, Math.min(PAPER_MAX_WIDTH, Math.round(opts.maxWidth ?? PAPER_MAX_WIDTH), cssMaxW));
  const capH = Math.max(1, Math.min(PAPER_MAX_HEIGHT, Math.round(opts.maxHeight ?? PAPER_MAX_HEIGHT), cssMaxH));

  const scale = Math.min(1, capW / safeSrcW, capH / safeSrcH);
  let width = Math.max(1, Math.min(capW, Math.round(safeSrcW * scale)));
  let height = Math.max(1, Math.min(capH, Math.round(safeSrcH * scale)));

  // Final hard guard on decoded RGBA ceiling.
  while (width * height * 4 > PAPER_MAX_DECODED_RGBA_BYTES && (width > 1 || height > 1)) {
    const shrink = Math.sqrt(PAPER_MAX_DECODED_RGBA_BYTES / (width * height * 4)) * 0.99;
    width = Math.max(1, Math.floor(width * shrink));
    height = Math.max(1, Math.floor(height * shrink));
  }

  return { width, height, decodedRgbaBytes: width * height * 4 };
}

export function clampPaperJpegQuality(quality?: number): number {
  if (typeof quality !== "number" || !Number.isFinite(quality)) return PAPER_DEFAULT_JPEG_QUALITY;
  return Math.max(PAPER_MIN_JPEG_QUALITY, Math.min(PAPER_MAX_JPEG_QUALITY, Math.round(quality)));
}

/**
 * Downscales a main-process `NativeImage` to <= 1280x960, alpha-flattens
 * premultiplied BGRA pixels over an opaque backdrop (preventing black halos on
 * transparent pages when encoded to JPEG), and encodes JPEG at quality ~82.
 *
 * Main-process ONLY — never call NativeImage bitmap/JPEG methods in renderer.
 */
export function encodePaperNativeImage(
  image: NativeImageLike,
  factory: NativeImageFactory,
  opts: {
    maxWidth?: number;
    maxHeight?: number;
    targetCssWidth?: number;
    targetCssHeight?: number;
    devicePixelRatio?: number;
    quality?: number;
    backdropRgb?: readonly [number, number, number];
  } = {},
): { jpeg: Buffer; width: number; height: number; decodedRgbaBytes: number; bytes: number } | null {
  if (!image || image.isEmpty()) return null;
  const orig = image.getSize();
  if (orig.width <= 0 || orig.height <= 0) return null;

  const target = computePaperDimensions(orig.width, orig.height, opts);
  const resized =
    orig.width !== target.width || orig.height !== target.height
      ? image.resize({ width: target.width, height: target.height, quality: "good" })
      : image;
  if (resized.isEmpty()) return null;

  const size = resized.getSize();
  const finalW = Math.min(size.width, PAPER_MAX_WIDTH);
  const finalH = Math.min(size.height, PAPER_MAX_HEIGHT);
  const bg = opts.backdropRgb ?? [255, 255, 255];
  const px = Buffer.from(resized.toBitmap());
  // Premultiplied BGRA -> composite over opaque backdrop [R, G, B].
  for (let i = 0; i + 3 < px.length; i += 4) {
    const a = px[i + 3];
    if (a === 255) continue;
    const through = (255 - a) / 255;
    px[i] = Math.min(255, Math.round(px[i] + bg[2] * through)); // B
    px[i + 1] = Math.min(255, Math.round(px[i + 1] + bg[1] * through)); // G
    px[i + 2] = Math.min(255, Math.round(px[i + 2] + bg[0] * through)); // R
    px[i + 3] = 255;
  }

  const flat = factory.createFromBitmap(px, { width: finalW, height: finalH });
  const jpeg = flat.toJPEG(clampPaperJpegQuality(opts.quality));
  if (!jpeg || jpeg.byteLength === 0) return null;

  return {
    jpeg,
    width: finalW,
    height: finalH,
    decodedRgbaBytes: finalW * finalH * 4,
    bytes: jpeg.byteLength,
  };
}

interface StoredPaperEntry extends PaperSnapshotMeta {
  storageKey: string;
  jpeg: Buffer | null;
  diskPath: string | null;
}

function hashSegment(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex").slice(0, 24);
}

/**
 * Bounded main-process LRU store for Living Paper JPEG snapshots.
 * Holds at most `PAPER_MAX_ENTRIES` (40) snapshots, enforces <= 1280x960 /
 * <= 4.9 MB decoded RGBA, and cleans up buffers and disk files on eviction and
 * workdesk close.
 */
export class PaperSnapshotStore {
  readonly maxEntries: number;
  private readonly storageDir: string | null;
  private readonly now: () => number;
  /** Map iteration order is LRU (oldest first, most recently used last). */
  private readonly entries = new Map<string, StoredPaperEntry>();
  /** Monotonic per-tile version counter so re-captures never collide with browser img cache. */
  private readonly versions = new Map<string, number>();
  /** Optional listeners notified whenever a snapshot is written via `put()`. */
  private readonly updateListeners = new Set<(meta: PaperSnapshotMeta) => void>();

  constructor(opts: PaperStoreOptions = {}) {
    const requested = opts.maxEntries ?? PAPER_MAX_ENTRIES;
    this.maxEntries = Math.max(1, Math.min(PAPER_MAX_ENTRIES, Math.floor(requested)));
    this.storageDir = opts.storageDir ? path.resolve(opts.storageDir) : null;
    this.now = opts.now ?? Date.now;
  }

  private keyOf(workdeskId: string, tileId: string): string {
    return `${workdeskId}\0${tileId}`;
  }

  private diskPathFor(workdeskId: string, tileId: string): string | null {
    if (!this.storageDir) return null;
    return path.join(this.storageDir, hashSegment(workdeskId), `${hashSegment(tileId)}.jpg`);
  }

  private writeDiskAtomic(filePath: string, data: Buffer): void {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    fs.writeFileSync(tmp, data, { mode: 0o600 });
    fs.renameSync(tmp, filePath);
  }

  private unlinkSafe(filePath: string | null): void {
    if (!filePath) return;
    try {
      fs.unlinkSync(filePath);
    } catch {
      // Already removed or never flushed.
    }
  }

  private releaseEntry(entry: StoredPaperEntry): void {
    entry.jpeg = null;
    this.unlinkSafe(entry.diskPath);
  }

  /**
   * Stores a JPEG snapshot for `(workdeskId, tileId)`, incrementing its
   * monotonic `version` and evicting oldest LRU entries if over `maxEntries`.
   */
  put(input: PaperStorePutInput): PaperSnapshotMeta {
    const { workdeskId, tileId, jpeg } = input;
    if (!isValidPaperWorkdeskId(workdeskId)) {
      throw new Error(`Invalid workdeskId: ${JSON.stringify(workdeskId)}`);
    }
    if (!isValidPaperTileId(tileId)) {
      throw new Error(`Invalid tileId: ${JSON.stringify(tileId)}`);
    }
    if (!Buffer.isBuffer(jpeg) || jpeg.byteLength === 0) {
      throw new Error("Paper snapshot JPEG buffer must be non-empty");
    }
    if (jpeg.byteLength > PAPER_MAX_ENCODED_BYTES) {
      throw new Error(`Paper snapshot JPEG exceeds ceiling (${jpeg.byteLength} > ${PAPER_MAX_ENCODED_BYTES})`);
    }
    const width = Math.round(input.width);
    const height = Math.round(input.height);
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
      throw new Error(`Invalid paper dimensions: ${width}x${height}`);
    }
    if (width > PAPER_MAX_WIDTH || height > PAPER_MAX_HEIGHT) {
      throw new Error(`Paper dimensions exceed ${PAPER_MAX_WIDTH}x${PAPER_MAX_HEIGHT} cap: ${width}x${height}`);
    }
    const decodedRgbaBytes = width * height * 4;
    if (decodedRgbaBytes > PAPER_MAX_DECODED_RGBA_BYTES) {
      throw new Error(`Paper decoded RGBA exceeds ceiling: ${decodedRgbaBytes} > ${PAPER_MAX_DECODED_RGBA_BYTES}`);
    }

    const storageKey = this.keyOf(workdeskId, tileId);
    const prev = this.entries.get(storageKey);
    if (prev) {
      this.entries.delete(storageKey);
      prev.jpeg = null;
    }

    const version = (this.versions.get(storageKey) ?? 0) + 1;
    this.versions.set(storageKey, version);

    const diskPath = this.diskPathFor(workdeskId, tileId);
    let inMemoryBuffer: Buffer | null = Buffer.from(jpeg);
    if (diskPath) {
      this.writeDiskAtomic(diskPath, inMemoryBuffer);
      // Keep buffer cached in main only if needed; disk is authoritative,
      // and on eviction both buffer and disk file are cleaned up.
    }

    const entry: StoredPaperEntry = {
      storageKey,
      workdeskId,
      tileId,
      version,
      url: buildPaperUrl(workdeskId, tileId, version),
      width,
      height,
      decodedRgbaBytes,
      bytes: inMemoryBuffer.byteLength,
      capturedAt: input.capturedAt ?? this.now(),
      jpeg: inMemoryBuffer,
      diskPath,
    };

    this.entries.set(storageKey, entry);

    // Enforce bounded LRU ceiling.
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const evicted = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (evicted) this.releaseEntry(evicted);
    }

    const meta = toMeta(entry);
    for (const listener of [...this.updateListeners]) {
      try {
        listener(meta);
      } catch {
        // Never allow listener errors to break snapshot persistence.
      }
    }
    return meta;
  }

  /** Subscribes to snapshot updates written into this store. */
  subscribe(listener: (meta: PaperSnapshotMeta) => void): () => void {
    this.updateListeners.add(listener);
    return () => {
      this.updateListeners.delete(listener);
    };
  }

  /** Gets snapshot metadata, touching LRU order. When `version` is passed, requires exact match. */
  get(workdeskId: string, tileId: string, version?: number): PaperSnapshotMeta | null {
    const storageKey = this.keyOf(workdeskId, tileId);
    const entry = this.entries.get(storageKey);
    if (!entry) return null;
    if (version !== undefined && entry.version !== version) return null;
    // Touch LRU: delete and re-insert at MRU tail.
    this.entries.delete(storageKey);
    this.entries.set(storageKey, entry);
    return toMeta(entry);
  }

  /** Reads raw JPEG bytes for an exact `(workdeskId, tileId, version)` tuple. */
  async readBytes(workdeskId: string, tileId: string, version: number): Promise<Buffer | null> {
    const storageKey = this.keyOf(workdeskId, tileId);
    const entry = this.entries.get(storageKey);
    if (!entry || entry.version !== version) return null;
    // Touch LRU.
    this.entries.delete(storageKey);
    this.entries.set(storageKey, entry);

    if (entry.jpeg) return entry.jpeg;
    if (entry.diskPath) {
      try {
        return await fs.promises.readFile(entry.diskPath);
      } catch {
        return null;
      }
    }
    return null;
  }

  delete(workdeskId: string, tileId: string): boolean {
    const storageKey = this.keyOf(workdeskId, tileId);
    const entry = this.entries.get(storageKey);
    if (!entry) return false;
    this.entries.delete(storageKey);
    this.releaseEntry(entry);
    return true;
  }

  /**
   * Evicts and unlinks every snapshot matching `tileId` across all workdesks.
   * Used by `notifySecretLock(tileId)` so no prior snapshot survives a blind sign-in.
   */
  deleteByTile(tileId: string): number {
    if (typeof tileId !== "string" || tileId.length === 0) return 0;
    let removed = 0;
    for (const [key, entry] of [...this.entries.entries()]) {
      if (entry.tileId !== tileId) continue;
      this.entries.delete(key);
      this.releaseEntry(entry);
      removed++;
    }
    return removed;
  }

  /** Evicts all snapshots belonging to `workdeskId` and removes its disk folder if present. */
  clearWorkdesk(workdeskId: string): number {
    let removed = 0;
    for (const [key, entry] of [...this.entries.entries()]) {
      if (entry.workdeskId !== workdeskId) continue;
      this.entries.delete(key);
      this.releaseEntry(entry);
      removed++;
    }
    if (this.storageDir && isValidPaperWorkdeskId(workdeskId)) {
      const wdDir = path.join(this.storageDir, hashSegment(workdeskId));
      try {
        fs.rmSync(wdDir, { recursive: true, force: true });
      } catch {
        // Ignore missing directory.
      }
    }
    return removed;
  }

  clearAll(): void {
    for (const entry of this.entries.values()) {
      this.releaseEntry(entry);
    }
    this.entries.clear();
  }

  list(workdeskId?: string): PaperSnapshotMeta[] {
    const out: PaperSnapshotMeta[] = [];
    for (const entry of this.entries.values()) {
      if (workdeskId !== undefined && entry.workdeskId !== workdeskId) continue;
      out.push(toMeta(entry));
    }
    return out;
  }

  stats(): {
    count: number;
    maxEntries: number;
    totalBytes: number;
    totalDecodedRgbaBytes: number;
  } {
    let totalBytes = 0;
    let totalDecodedRgbaBytes = 0;
    for (const entry of this.entries.values()) {
      totalBytes += entry.bytes;
      totalDecodedRgbaBytes += entry.decodedRgbaBytes;
    }
    return {
      count: this.entries.size,
      maxEntries: this.maxEntries,
      totalBytes,
      totalDecodedRgbaBytes,
    };
  }
}

function toMeta(entry: StoredPaperEntry): PaperSnapshotMeta {
  return {
    workdeskId: entry.workdeskId,
    tileId: entry.tileId,
    version: entry.version,
    url: entry.url,
    width: entry.width,
    height: entry.height,
    decodedRgbaBytes: entry.decodedRgbaBytes,
    bytes: entry.bytes,
    capturedAt: entry.capturedAt,
  };
}

function textResponse(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

/**
 * Serves a `feynest-paper://` request directly from `PaperSnapshotStore` with
 * `Cache-Control: no-store` and strict `workdeskId`, `tileId`, and `version`
 * validation.
 */
export async function handlePaperProtocolRequest(
  request: { url: string; method?: string },
  store: PaperSnapshotStore,
): Promise<Response> {
  const method = (request.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    return textResponse(405, "Method not allowed");
  }

  const parsed = parsePaperUrl(request.url);
  if (!parsed) {
    return textResponse(400, "Invalid paper snapshot URL");
  }

  const bytes = await store.readBytes(parsed.workdeskId, parsed.tileId, parsed.version);
  if (!bytes) {
    return textResponse(404, "Paper snapshot not found");
  }

  const headers = {
    "content-type": "image/jpeg",
    "content-length": String(bytes.byteLength),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  };
  return new Response(method === "HEAD" ? null : new Uint8Array(bytes), {
    status: 200,
    headers,
  });
}

/** Installs the `feynest-paper://` protocol handler on the app window's session. */
export function installPaperProtocol(ses: Session, store: PaperSnapshotStore): void {
  ses.protocol.handle(PAPER_SCHEME, (request) =>
    handlePaperProtocolRequest(request, store).catch((err) => {
      console.warn("[paper-protocol] serving snapshot failed:", err);
      return textResponse(500, "Paper snapshot error");
    }),
  );
}
