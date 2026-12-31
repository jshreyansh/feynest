import electron from "electron";
const { app, net } = electron;
import {
  createWriteStream,
  mkdirSync,
  rmSync,
  renameSync,
  readdirSync,
  existsSync,
  createReadStream,
  writeFileSync,
  readFileSync,
  copyFileSync,
  openSync,
  closeSync,
  accessSync,
  statSync,
  constants,
} from "fs";
import { join, resolve, dirname } from "path";
import { createHash } from "crypto";
import { gunzipSync } from "zlib";
import { execFile } from "child_process";
import type { BrowserWindow } from "electron";
import { emitUpdaterEvent } from "./updater-state";
import type { UpdateCheckOutcome } from "../shared/updater-types";
import { UpdaterLog } from "./updater-log";
import { fetchWithRetries, singleFlight } from "./update-fetch";
import { endStream, orFailure, spawnDetached, watchFailure, writeChunk } from "./stream-safety";
import { buildMacInstallScript } from "./mac-updater-script";

const GITHUB_OWNER = "jshreyansh";
const GITHUB_REPO = "feynest"; // GitHub redirects requests for the old name, jshreyansh/feynest
const MAX_DOWNLOAD_RETRIES = 3;
const INITIAL_RETRY_DELAY_MS = 2000;
const INSTALL_WAIT_TIMEOUT_S = 30;
const RANGE_REQUEST_COOLDOWN_INTERVAL = 100;
const RANGE_REQUEST_COOLDOWN_MS = 1000;

export const DEFAULT_UPDATER_CACHE_MAX_BYTES = 250 * 1024 * 1024;
export const DEFAULT_UPDATER_CACHE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

export interface PruneMacUpdaterCacheOptions {
  userDataDir: string;
  /** Never prune while a download is actively in progress. */
  downloadInProgress?: boolean;
  /** Never prune while an install is actively in progress. */
  installInProgress?: boolean;
  /** Whether to remove abandoned `pending-update-tmp/`. Defaults to `true`; MUST be `false` during an active download. */
  pruneTempDir?: boolean;
  /** Maximum retained bytes in `update-cache/` (default 250 MiB). */
  maxCacheBytes?: number;
  /** Maximum age in ms for cached differential update ZIP/blockmap (default 14 days). */
  maxCacheAgeMs?: number;
  /** Injectable clock for deterministic testing. */
  now?: () => number;
}

export interface PruneMacUpdaterCacheReport {
  skipped: boolean;
  removedFiles: string[];
  removedTempDir: boolean;
  freedBytes: number;
  remainingCacheBytes: number;
}

function directoryByteSize(dir: string): number {
  let total = 0;
  const stack = [dir];
  let budget = 20_000;
  while (stack.length > 0 && budget > 0) {
    const current = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      budget -= 1;
      if (budget <= 0) break;
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else {
        try {
          total += statSync(full).size;
        } catch {
          // Vanished mid-walk.
        }
      }
    }
  }
  return total;
}

/**
 * Safely prunes stale, orphaned, or oversized macOS updater cache artifacts
 * under `<userDataDir>/update-cache` and abandoned `<userDataDir>/pending-update-tmp`.
 *
 * Safety invariants:
 * - No-op when `downloadInProgress` or `installInProgress` is true.
 * - NEVER touches `<userDataDir>/pending-update` (a validated pending update awaiting install).
 * - Removes stray `.tmp`/unknown files and incomplete ZIP/blockmap halves.
 * - Evicts differential cache pairs older than `maxCacheAgeMs` or larger than `maxCacheBytes`.
 */
export function pruneMacUpdaterCache(
  options: PruneMacUpdaterCacheOptions,
): PruneMacUpdaterCacheReport {
  const cacheDir = join(options.userDataDir, "update-cache");
  if (options.downloadInProgress || options.installInProgress) {
    return {
      skipped: true,
      removedFiles: [],
      removedTempDir: false,
      freedBytes: 0,
      remainingCacheBytes: existsSync(cacheDir) ? directoryByteSize(cacheDir) : 0,
    };
  }

  const maxCacheBytes = Math.max(0, options.maxCacheBytes ?? DEFAULT_UPDATER_CACHE_MAX_BYTES);
  const maxCacheAgeMs = Math.max(0, options.maxCacheAgeMs ?? DEFAULT_UPDATER_CACHE_MAX_AGE_MS);
  const nowMs = (options.now ?? Date.now)();

  const removedFiles: string[] = [];
  let removedTempDir = false;
  let freedBytes = 0;

  // 1. Clean abandoned download temp directory left by a crashed/killed download.
  // Never touch pending-update-tmp when pruneTempDir is explicitly false.
  const abandonedTempDir = join(options.userDataDir, "pending-update-tmp");
  if (options.pruneTempDir !== false && existsSync(abandonedTempDir)) {
    const tempBytes = directoryByteSize(abandonedTempDir);
    try {
      rmSync(abandonedTempDir, { recursive: true, force: true });
      removedTempDir = true;
      freedBytes += tempBytes;
    } catch {
      // Best-effort cleanup.
    }
  }

  if (!existsSync(cacheDir)) {
    return {
      skipped: false,
      removedFiles,
      removedTempDir,
      freedBytes,
      remainingCacheBytes: 0,
    };
  }

  const knownNames = new Set(["update.zip", "current.blockmap"]);
  let entries;
  try {
    entries = readdirSync(cacheDir, { withFileTypes: true });
  } catch {
    return {
      skipped: false,
      removedFiles,
      removedTempDir,
      freedBytes,
      remainingCacheBytes: 0,
    };
  }

  // 2. Remove stray/temporary artifacts inside update-cache/.
  for (const entry of entries) {
    if (knownNames.has(entry.name)) continue;
    const full = join(cacheDir, entry.name);
    const bytes = entry.isDirectory()
      ? directoryByteSize(full)
      : (() => {
          try { return statSync(full).size; } catch { return 0; }
        })();
    try {
      rmSync(full, { recursive: true, force: true });
      removedFiles.push(entry.name);
      freedBytes += bytes;
    } catch {
      // Best-effort cleanup.
    }
  }

  const zipPath = join(cacheDir, "update.zip");
  const blockmapPath = join(cacheDir, "current.blockmap");
  const hasZip = existsSync(zipPath);
  const hasBlockmap = existsSync(blockmapPath);

  const removeCachedFile = (name: "update.zip" | "current.blockmap", full: string) => {
    let size = 0;
    try { size = statSync(full).size; } catch { size = 0; }
    try {
      rmSync(full, { force: true });
      removedFiles.push(name);
      freedBytes += size;
    } catch {
      // Best-effort.
    }
  };

  // 3. Incomplete differential pair cannot be reused; remove the orphaned half.
  if (hasZip !== hasBlockmap) {
    if (hasZip) removeCachedFile("update.zip", zipPath);
    if (hasBlockmap) removeCachedFile("current.blockmap", blockmapPath);
  } else if (hasZip && hasBlockmap) {
    let zipStat;
    let mapStat;
    try {
      zipStat = statSync(zipPath);
      mapStat = statSync(blockmapPath);
    } catch {
      zipStat = null;
      mapStat = null;
    }
    if (zipStat && mapStat) {
      const totalPairBytes = zipStat.size + mapStat.size;
      const latestMtimeMs = Math.max(zipStat.mtimeMs, mapStat.mtimeMs);
      const isStale = nowMs - latestMtimeMs > maxCacheAgeMs;
      const isOversized = totalPairBytes > maxCacheBytes;
      if (isStale || isOversized) {
        removeCachedFile("update.zip", zipPath);
        removeCachedFile("current.blockmap", blockmapPath);
      }
    }
  }

  return {
    skipped: false,
    removedFiles,
    removedTempDir,
    freedBytes,
    remainingCacheBytes: directoryByteSize(cacheDir),
  };
}

export interface UpdateMacUpdaterCacheOptions {
  userDataDir: string;
  zipPath: string;
  blockmapData: Buffer;
  maxCacheBytes?: number;
}

/**
 * Atomically refreshes `<userDataDir>/update-cache/{update.zip,current.blockmap}`
 * while an update download is active. If the new ZIP + blockmap exceeds
 * `maxCacheBytes`, clears ONLY stale artifacts inside `update-cache/` and NEVER
 * touches `pending-update-tmp/` (where the active `zipPath` lives) or `pending-update/`.
 */
export function updateMacUpdaterCache(
  options: UpdateMacUpdaterCacheOptions,
): { cached: boolean; clearedStaleCache: boolean } {
  const maxCacheBytes = Math.max(0, options.maxCacheBytes ?? DEFAULT_UPDATER_CACHE_MAX_BYTES);
  const cacheDir = join(options.userDataDir, "update-cache");
  const cachedZipPath = join(cacheDir, "update.zip");
  const cachedBlockmapPath = join(cacheDir, "current.blockmap");
  const tempZip = `${cachedZipPath}.${process.pid}.tmp`;
  const tempBlockmap = `${cachedBlockmapPath}.${process.pid}.tmp`;

  try {
    const zipSize = statSync(options.zipPath).size;
    if (zipSize + options.blockmapData.length > maxCacheBytes) {
      pruneMacUpdaterCache({
        userDataDir: options.userDataDir,
        downloadInProgress: false,
        installInProgress: false,
        pruneTempDir: false,
        maxCacheBytes: 0,
      });
      return { cached: false, clearedStaleCache: true };
    }
    mkdirSync(cacheDir, { recursive: true });
    copyFileSync(options.zipPath, tempZip);
    writeFileSync(tempBlockmap, options.blockmapData);
    renameSync(tempZip, cachedZipPath);
    renameSync(tempBlockmap, cachedBlockmapPath);
    return { cached: true, clearedStaleCache: false };
  } catch {
    try { rmSync(tempZip, { force: true }); } catch { /* ignore */ }
    try { rmSync(tempBlockmap, { force: true }); } catch { /* ignore */ }
    return { cached: false, clearedStaleCache: false };
  }
}

interface ReleaseFile {
  url: string;
  sha512: string;
  size: number;
}

// ── Blockmap types (matches builder-util-runtime/blockMapApi) ──

interface BlockMapFile {
  name: string;
  offset: number;
  checksums: string[];
  sizes: number[];
}

interface BlockMap {
  version: "1" | "2";
  files: BlockMapFile[];
}

const enum OperationKind {
  COPY = 0,
  DOWNLOAD = 1,
}

interface Operation {
  kind: OperationKind;
  start: number;
  end: number;
}

interface ReleaseInfo {
  version: string;
  files: ReleaseFile[];
  releaseDate: string;
}

interface PendingUpdate {
  version: string;
  appPath: string;
  releaseNotes: string;
  releaseDate: string;
}

/** Serialized to disk so pending updates survive app restarts. */
interface UpdateState extends PendingUpdate {
  downloadedAt: string;
}

function parseLatestYml(content: string): ReleaseInfo {
  const version = content.match(/^version:\s*(.+)$/m)?.[1]?.trim() ?? "";
  const releaseDate =
    content.match(/^releaseDate:\s*'?(.+?)'?$/m)?.[1]?.trim() ?? "";

  const files: ReleaseFile[] = [];
  const parts = content.split(/\n\s+-\s+url:\s*/);
  for (let i = 1; i < parts.length; i++) {
    const block = parts[i];
    const url = block.split("\n")[0].trim();
    const sha512 = block.match(/sha512:\s*(.+)/)?.[1]?.trim() ?? "";
    const size = parseInt(block.match(/size:\s*(\d+)/)?.[1] ?? "0", 10);
    files.push({ url, sha512, size });
  }

  return { version, files, releaseDate };
}

function isNewerVersion(a: string, b: string): boolean {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) > (pb[i] ?? 0)) return true;
    if ((pa[i] ?? 0) < (pb[i] ?? 0)) return false;
  }
  return false;
}

/**
 * How long a check may wait on the network. Without a limit a slow or
 * half-dead connection left "Checking…" up for minutes before Chromium
 * itself gave up.
 */
const FETCH_TIMEOUT_MS = 20_000;

function fetchText(url: string, userAgent?: string, timeoutMs = FETCH_TIMEOUT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    const request = net.request(url);
    if (userAgent) request.setHeader("User-Agent", userAgent);

    let settled = false;
    const finish = (error: Error | null, text = ""): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(text);
    };
    const timer = setTimeout(() => {
      request.abort();
      finish(new Error(`timed out after ${timeoutMs / 1000}s fetching ${url}`));
    }, timeoutMs);

    let data = "";
    request.on("response", (response) => {
      if (response.statusCode !== 200) {
        finish(new Error(`HTTP ${response.statusCode} from ${url}`));
        return;
      }
      response.on("data", (chunk) => {
        data += chunk.toString();
      });
      response.on("end", () => finish(null, data));
      response.on("error", (error) => finish(error));
    });
    request.on("error", (error) => finish(error));
    request.end();
  });
}

function downloadFile(
  url: string,
  destPath: string,
  expectedSize: number,
  onProgress: (percent: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = net.request(url);
    const stream = createWriteStream(destPath);
    let received = 0;
    let settled = false;

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      stream.destroy();
      request.abort();
      reject(err);
    };
    // A file that can't be written fails the download like a network error
    // does, instead of an uncaught exception (electron/stream-safety.ts).
    stream.on("error", fail);

    request.on("response", (response) => {
      if (response.statusCode !== 200) {
        fail(new Error(`HTTP ${response.statusCode} downloading update`));
        return;
      }
      response.on("data", (chunk) => {
        stream.write(chunk);
        received += chunk.length;
        if (expectedSize > 0) {
          onProgress(Math.min(100, (received / expectedSize) * 100));
        }
      });
      response.on("end", () => {
        stream.end(() => {
          if (settled) return;
          settled = true;
          resolve();
        });
      });
      response.on("error", fail);
    });
    request.on("error", fail);
    request.end();
  });
}

async function downloadWithRetry(
  url: string,
  destPath: string,
  expectedSize: number,
  onProgress: (percent: number) => void,
): Promise<void> {
  let lastError: Error | undefined;
  for (let attempt = 0; attempt <= MAX_DOWNLOAD_RETRIES; attempt++) {
    try {
      await downloadFile(url, destPath, expectedSize, onProgress);
      return;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      if (attempt < MAX_DOWNLOAD_RETRIES) {
        const delay = INITIAL_RETRY_DELAY_MS * Math.pow(2, attempt);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }
  throw lastError;
}

function computeSha512(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha512");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("base64")));
    stream.on("error", reject);
  });
}

function extractZip(zipPath: string, destDir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    mkdirSync(destDir, { recursive: true });
    execFile("ditto", ["-xk", zipPath, destDir], (err) => {
      if (!err) {
        resolve();
        return;
      }
      // A full disk is the one failure here a user can actually act on, and
      // ditto reports it as one ENOSPC line followed by several confusing
      // "Couldn't read pkzip signature" lines from the truncated output. Saying
      // so plainly beats forwarding four lines that describe the symptom.
      const message = err.message.includes("No space left on device")
        ? "Not enough disk space to install the update. Free up about 1 GB and try again."
        : `Failed to extract update: ${err.message}`;
      reject(new Error(message));
    });
  });
}

/** Whether the unpacked app is whole: every file its signature seals is there and unchanged. */
function verifyBundle(appPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath], (err) => {
      if (err) reject(new Error(`The update didn't unpack correctly. Check for updates to try again. (${err.message})`));
      else resolve();
    });
  });
}

// ── Blockmap differential download helpers ──

function getCacheDir(): string {
  return join(app.getPath("userData"), "update-cache");
}

function getCachedZipPath(): string {
  return join(getCacheDir(), "update.zip");
}

function getCachedBlockMapPath(): string {
  return join(getCacheDir(), "current.blockmap");
}

function fetchBuffer(url: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const request = net.request(url);
    const chunks: Buffer[] = [];
    request.on("response", (response) => {
      if (response.statusCode !== 200) {
        reject(new Error(`HTTP ${response.statusCode} from ${url}`));
        return;
      }
      response.on("data", (chunk) => chunks.push(chunk as Buffer));
      response.on("end", () => resolve(Buffer.concat(chunks)));
      response.on("error", reject);
    });
    request.on("error", reject);
    request.end();
  });
}

async function fetchBlockMap(url: string): Promise<BlockMap> {
  const data = await fetchBuffer(url);
  if (data.length === 0) throw new Error(`Empty blockmap from ${url}`);
  return JSON.parse(gunzipSync(data).toString()) as BlockMap;
}

/**
 * Download a byte range from a URL. Handles GitHub's 302 redirect to S3.
 * Returns the resolved CDN URL so callers can skip redirects on subsequent requests.
 */
function downloadRange(
  url: string,
  start: number,
  end: number,
): Promise<{ data: Buffer; resolvedUrl: string }> {
  return new Promise((resolve, reject) => {
    const request = net.request({ url, redirect: "manual" });
    request.setHeader("Range", `bytes=${start}-${end - 1}`);

    let resolvedUrl = url;

    request.on("redirect", (_status, _method, redirectUrl) => {
      resolvedUrl = redirectUrl;
      request.followRedirect();
    });

    request.on("response", (response) => {
      if (response.statusCode >= 400) {
        reject(new Error(`HTTP ${response.statusCode} on range request`));
        return;
      }
      const chunks: Buffer[] = [];
      response.on("data", (chunk) => chunks.push(chunk as Buffer));
      response.on("end", () =>
        resolve({ data: Buffer.concat(chunks), resolvedUrl }),
      );
      response.on("error", reject);
    });
    request.on("error", reject);
    request.end();
  });
}

/**
 * Port of electron-updater's downloadPlanBuilder.computeOperations.
 * Compares old and new blockmaps block-by-block, returning a list of
 * COPY (reuse from old file) and DOWNLOAD (fetch from new file) operations.
 */
function computeOperations(
  oldBlockMap: BlockMap,
  newBlockMap: BlockMap,
): Operation[] {
  if (oldBlockMap.version !== newBlockMap.version) {
    throw new Error(
      `Blockmap version mismatch (${oldBlockMap.version} vs ${newBlockMap.version})`,
    );
  }

  const newFile = newBlockMap.files[0];
  const oldFile = oldBlockMap.files.find((f) => f.name === newFile.name);
  if (!oldFile) throw new Error(`No file "${newFile.name}" in old blockmap`);

  // Build checksum → offset/size maps for old file
  const checksumToOldOffset = new Map<string, number>();
  const checksumToOldSize = new Map<string, number>();
  let offset = oldFile.offset;
  for (let i = 0; i < oldFile.checksums.length; i++) {
    const cs = oldFile.checksums[i];
    if (!checksumToOldOffset.has(cs)) {
      checksumToOldOffset.set(cs, offset);
      checksumToOldSize.set(cs, oldFile.sizes[i]);
    }
    offset += oldFile.sizes[i];
  }

  // Walk new file blocks, decide COPY or DOWNLOAD
  const operations: Operation[] = [];
  let last: Operation | null = null;
  let newOffset = newFile.offset;

  for (let i = 0; i < newFile.checksums.length; i++) {
    const blockSize = newFile.sizes[i];
    const checksum = newFile.checksums[i];
    let oldOff = checksumToOldOffset.get(checksum);

    // Checksum match but size mismatch → treat as changed
    if (oldOff != null && checksumToOldSize.get(checksum) !== blockSize) {
      oldOff = undefined;
    }

    if (oldOff === undefined) {
      // DOWNLOAD from new file
      if (last?.kind === OperationKind.DOWNLOAD && last.end === newOffset) {
        last.end += blockSize;
      } else {
        last = { kind: OperationKind.DOWNLOAD, start: newOffset, end: newOffset + blockSize };
        operations.push(last);
      }
    } else {
      // COPY from old file
      if (last?.kind === OperationKind.COPY && last.end === oldOff) {
        last.end += blockSize;
      } else {
        last = { kind: OperationKind.COPY, start: oldOff, end: oldOff + blockSize };
        operations.push(last);
      }
    }

    newOffset += blockSize;
  }

  return operations;
}

/**
 * Reconstruct a new ZIP by copying unchanged blocks from the old ZIP
 * and downloading only changed blocks via HTTP Range requests.
 */
async function downloadDifferential(
  oldZipPath: string,
  oldBlockMap: BlockMap,
  newBlockMap: BlockMap,
  newFileUrl: string,
  newFileSize: number,
  onProgress: (percent: number) => void,
  destPath: string,
): Promise<void> {
  const operations = computeOperations(oldBlockMap, newBlockMap);

  let downloadSize = 0;
  let copySize = 0;
  for (const op of operations) {
    const len = op.end - op.start;
    if (op.kind === OperationKind.DOWNLOAD) downloadSize += len;
    else copySize += len;
  }

  if (downloadSize + copySize !== newFileSize) {
    throw new Error(
      `Size mismatch: download=${downloadSize} + copy=${copySize} != expected=${newFileSize}`,
    );
  }

  const oldFd = openSync(oldZipPath, "r");
  const outStream = createWriteStream(destPath);
  // Every wait below also ends if the file can't be written
  // (electron/stream-safety.ts).
  const failure = watchFailure(outStream);
  let downloaded = 0;
  let resolvedUrl = newFileUrl;
  let rangeCount = 0;

  try {
    for (const op of operations) {
      if (op.kind === OperationKind.COPY) {
        // Read from old ZIP and write to output
        await orFailure(
          new Promise<void>((res, rej) => {
            const readStream = createReadStream("", {
              fd: oldFd,
              autoClose: false,
              start: op.start,
              end: op.end - 1,
            });
            readStream.on("error", rej);
            readStream.pipe(outStream, { end: false });
            readStream.once("end", res);
          }),
          failure,
        );
      } else {
        // Download range from remote
        const result = await downloadRange(resolvedUrl, op.start, op.end);
        resolvedUrl = result.resolvedUrl;

        await writeChunk(outStream, result.data, failure);

        downloaded += result.data.length;
        onProgress(
          downloadSize > 0
            ? Math.min(100, (downloaded / downloadSize) * 100)
            : 100,
        );

        // Rate limit: pause after every N range requests
        if (++rangeCount % RANGE_REQUEST_COOLDOWN_INTERVAL === 0) {
          await new Promise((r) => setTimeout(r, RANGE_REQUEST_COOLDOWN_MS));
        }
      }
    }

    await endStream(outStream, failure);
  } finally {
    closeSync(oldFd);
    if (failure.error()) outStream.destroy();
  }
}

function getStagingDir(): string {
  return join(app.getPath("userData"), "pending-update");
}

function getStatePath(): string {
  return join(getStagingDir(), "state.json");
}

function getAppBundlePath(): string {
  return resolve(app.getAppPath(), "../../..");
}

function isAppLocationWritable(): boolean {
  try {
    accessSync(dirname(getAppBundlePath()), constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Custom macOS updater that bypasses Squirrel.Mac's code signature
 * verification. Downloads the ZIP from GitHub releases, verifies SHA-512,
 * extracts, and replaces the .app bundle via a detached shell script.
 *
 * Features beyond the basic electron-updater flow:
 * - Persists pending update state so downloads survive app restarts
 * - Auto-installs on quit (like electron-updater's autoInstallOnAppQuit)
 * - Retries failed downloads with exponential backoff
 * - Backs up old .app before replacing (recoverable on failure)
 * - Skips updates when running from a read-only location (e.g. DMG)
 */
export class MacCustomUpdater {
  private window: BrowserWindow;
  private pendingUpdate: PendingUpdate | null = null;
  private downloading = false;
  /** What's downloading, to say again to a check made meanwhile. */
  private downloadingInfo: { version: string; releaseNotes: string; releaseDate: string } | null = null;
  private installing = false;
  private locationWarningSent = false;
  private readonly log: UpdaterLog;

  constructor(window: BrowserWindow) {
    this.window = window;
    this.log = new UpdaterLog(app.getPath("userData"));
    this.restorePendingUpdate();
    try {
      pruneMacUpdaterCache({
        userDataDir: app.getPath("userData"),
        downloadInProgress: this.downloading,
        installInProgress: this.installing,
      });
    } catch {
      // Non-critical cache hygiene must never block startup.
    }
  }

  /** Where the decision record lives, for the UI to point at. */
  get logPath(): string {
    return this.log.path;
  }

  /**
   * Register a before-quit handler that silently replaces the .app
   * when the user quits normally and an update is pending.
   * Unlike explicit quitAndInstall, this does NOT relaunch the app.
   */
  registerAutoInstallOnQuit(): void {
    app.on("before-quit", () => {
      if (this.pendingUpdate && !this.installing) {
        this.installing = true;
        this.runInstallScript(false);
      }
    });
  }

  async checkForUpdates(): Promise<UpdateCheckOutcome> {
    const currentVersion = app.getVersion();
    // A check you make while one is downloading: it's under way, so say so,
    // not "couldn't check".
    if (this.downloading) {
      this.log.record({ outcome: "newer", reason: "already-downloading", currentVersion });
      if (this.downloadingInfo) emitUpdaterEvent(this.window, "updater:update-available", this.downloadingInfo);
      return "newer";
    }
    // Before the download starts there are seconds of network waits (more when
    // it's slow), so a second check joins the first rather than racing it.
    return this.runCheck();
  }

  private readonly runCheck = singleFlight(() => this.checkAndDownload());

  private async checkAndDownload(): Promise<UpdateCheckOutcome> {
    const currentVersion = app.getVersion();

    // Skip updates when the .app is on a read-only volume (e.g. mounted DMG)
    // or in a TCC-restricted location like ~/Downloads. Notify the UI once so
    // the user knows why auto-update is silently unavailable.
    if (!isAppLocationWritable()) {
      if (!this.locationWarningSent) {
        this.locationWarningSent = true;
        emitUpdaterEvent(this.window, "updater:location-warning", {
          bundlePath: getAppBundlePath(),
        });
      }
      this.log.record({
        outcome: "skipped",
        reason: "location-not-writable",
        currentVersion,
        detail: getAppBundlePath(),
      });
      return "not-in-applications";
    }

    // Only a download that fails is an error worth showing. Not reaching
    // GitHub to ask (offline, a timeout, GitHub's own 504s) is logged and
    // returned as "skipped": a check you started says it couldn't connect,
    // and the half-hourly one stays quiet instead of raising "Update error".
    let downloadStarted = false;
    try {
      const ymlUrl = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest/download/latest-mac.yml`;
      const yml = await fetchWithRetries(ymlUrl, fetchText, (attempt, error) =>
        this.log.record({ outcome: "skipped", reason: "check-retrying", currentVersion, detail: `attempt ${attempt}: ${error.message}` }),
      );
      const release = parseLatestYml(yml);

      if (!release.version) {
        this.log.record({ outcome: "skipped", reason: "manifest-has-no-version", currentVersion });
        return "skipped";
      }
      if (!isNewerVersion(release.version, currentVersion)) {
        this.log.record({
          outcome: "up-to-date",
          reason: "not-newer",
          currentVersion,
          remoteVersion: release.version,
        });
        return "up-to-date";
      }

      // If a pending update already matches the latest, just re-notify the UI
      if (
        this.pendingUpdate &&
        this.pendingUpdate.version === release.version
      ) {
        emitUpdaterEvent(this.window, "updater:update-downloaded", {
          version: this.pendingUpdate.version,
          releaseNotes: this.pendingUpdate.releaseNotes,
          releaseDate: this.pendingUpdate.releaseDate,
        });
        this.log.record({
          outcome: "newer",
          reason: "already-downloaded-awaiting-install",
          currentVersion,
          remoteVersion: release.version,
        });
        return "newer";
      }

      let releaseNotes = "";
      try {
        const ua = `Feynest/${app.getVersion()}`;
        const apiUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/tags/v${release.version}`;
        const json = await fetchText(apiUrl, ua);
        const data = JSON.parse(json) as { body?: string };
        releaseNotes = data.body ?? "";
      } catch {
        // Non-critical — proceed without release notes
      }

      downloadStarted = true;
      this.downloadingInfo = { version: release.version, releaseNotes, releaseDate: release.releaseDate };
      emitUpdaterEvent(this.window, "updater:update-available", this.downloadingInfo);

      this.log.record({
        outcome: "newer",
        reason: "download-started",
        currentVersion,
        remoteVersion: release.version,
      });
      await this.downloadUpdate(release, releaseNotes);
      this.log.record({
        outcome: "newer",
        reason: "download-finished",
        currentVersion,
        remoteVersion: release.version,
      });
      return "newer";
    } catch (error) {
      this.log.record({
        outcome: "skipped",
        reason: downloadStarted ? "download-failed" : "check-failed",
        currentVersion,
        detail: error instanceof Error ? error.message : String(error),
      });
      // If we already have a valid pending update (e.g. offline), surface it
      // instead of showing an error so users can still install it
      if (this.pendingUpdate) {
        emitUpdaterEvent(this.window, "updater:update-downloaded", {
          version: this.pendingUpdate.version,
          releaseNotes: this.pendingUpdate.releaseNotes,
          releaseDate: this.pendingUpdate.releaseDate,
        });
        return "newer";
      }
      if (downloadStarted) {
        emitUpdaterEvent(this.window, "updater:error", {
          message: error instanceof Error ? error.message : String(error),
        });
      }
      return "skipped";
    }
  }

  quitAndInstall(): void {
    if (!this.pendingUpdate) return;
    if (this.installing) {
      // Never spawn a second concurrent install.sh — two scripts racing on the
      // same .app bundle can nest and corrupt /Applications/Feynest.app. Just
      // nudge app.quit() in case the previous quit request was still unwinding.
      this.log.record({
        outcome: "newer",
        reason: "install-already-in-progress",
        currentVersion: app.getVersion(),
        remoteVersion: this.pendingUpdate.version,
      });
      app.quit();
      return;
    }
    this.installing = true;
    this.runInstallScript(true);
    this.log.record({
      outcome: "newer",
      reason: "install-requested",
      currentVersion: app.getVersion(),
      remoteVersion: this.pendingUpdate.version,
    });
    // If the app is still running once the installer's own deadline has passed,
    // the installer has given up. `installing` must not stay set: it also gates
    // the before-quit fallback, so leaving it latched disabled *both* ways of
    // applying the update for the rest of the session — which is exactly how a
    // failed "Restart & Update" made a later ⌘Q do nothing either.
    setTimeout(() => {
      if (!this.installing) return;
      this.installing = false;
      this.log.record({
        outcome: "skipped",
        reason: "install-did-not-run",
        currentVersion: app.getVersion(),
        detail: "app still running past the installer deadline; will retry on quit",
      });
    }, (INSTALL_WAIT_TIMEOUT_S + 5) * 1000);
    app.quit();
  }

  private async downloadUpdate(
    release: ReleaseInfo,
    releaseNotes: string,
  ): Promise<void> {
    this.downloading = true;
    const tempDir = getStagingDir() + "-tmp";
    try {
      const isArm64 = process.arch === "arm64";
      const zipFile = release.files.find(
        (f) =>
          f.url.endsWith(".zip") &&
          (isArm64 ? f.url.includes("arm64") : !f.url.includes("arm64")),
      );

      if (!zipFile) {
        throw new Error("No matching ZIP found for this architecture");
      }

      const downloadUrl = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/download/v${release.version}/${zipFile.url}`;
      const blockmapUrl = `${downloadUrl}.blockmap`;

      // Download into a temp dir so the existing pending update survives
      // if this download fails (network error, hash mismatch, etc.)
      if (existsSync(tempDir)) {
        rmSync(tempDir, { recursive: true, force: true });
      }
      mkdirSync(tempDir, { recursive: true });

      const zipPath = join(tempDir, zipFile.url);
      let usedDifferential = false;

      // Try differential download if we have a cached ZIP + blockmap
      const cachedZip = getCachedZipPath();
      const cachedBlockMap = getCachedBlockMapPath();
      if (existsSync(cachedZip) && existsSync(cachedBlockMap)) {
        try {
          const oldBlockMap = JSON.parse(
            gunzipSync(readFileSync(cachedBlockMap)).toString(),
          ) as BlockMap;
          const newBlockMapBuf = await fetchBuffer(blockmapUrl);
          const newBlockMap = JSON.parse(
            gunzipSync(newBlockMapBuf).toString(),
          ) as BlockMap;

          await downloadDifferential(
            cachedZip,
            oldBlockMap,
            newBlockMap,
            downloadUrl,
            zipFile.size,
            (percent) => {
              emitUpdaterEvent(this.window, "updater:download-progress", {
                percent,
              });
            },
            zipPath,
          );

          usedDifferential = true;
        } catch {
          // Differential failed — fall through to full download
          if (existsSync(zipPath)) rmSync(zipPath, { force: true });
        }
      }

      if (!usedDifferential) {
        await downloadWithRetry(
          downloadUrl,
          zipPath,
          zipFile.size,
          (percent) => {
            emitUpdaterEvent(this.window, "updater:download-progress", { percent });
          },
        );
      }

      const hash = await computeSha512(zipPath);
      if (hash !== zipFile.sha512) {
        throw new Error("SHA-512 verification failed — update is corrupted");
      }

      // Cache the verified ZIP + its blockmap for next differential update
      await this.updateCache(zipPath, blockmapUrl);

      const extractDir = join(tempDir, "extracted");
      await extractZip(zipPath, extractDir);

      const appName = readdirSync(extractDir).find((f) => f.endsWith(".app"));
      if (!appName) {
        throw new Error("No .app bundle found in update package");
      }

      await verifyBundle(join(extractDir, appName));

      rmSync(zipPath, { force: true });

      // Download succeeded — replace the old staging dir atomically
      const stagingDir = getStagingDir();
      if (existsSync(stagingDir)) {
        rmSync(stagingDir, { recursive: true, force: true });
      }
      renameSync(tempDir, stagingDir);

      this.pendingUpdate = {
        version: release.version,
        appPath: join(stagingDir, "extracted", appName),
        releaseNotes,
        releaseDate: release.releaseDate,
      };

      this.savePendingState();

      emitUpdaterEvent(this.window, "updater:update-downloaded", {
        version: release.version,
        releaseNotes,
        releaseDate: release.releaseDate,
      });
    } catch (error) {
      // Clean up temp dir on failure; existing pending update is untouched
      if (existsSync(tempDir)) {
        try {
          rmSync(tempDir, { recursive: true, force: true });
        } catch {
          // Ignore cleanup errors
        }
      }
      // Said and logged by checkForUpdates, which must not call this finished.
      throw error;
    } finally {
      this.downloading = false;
      this.downloadingInfo = null;
    }
  }

  /**
   * Cache the verified ZIP and its blockmap so the next update can use
   * differential downloads. Runs best-effort — failures don't block the update.
   * Writes both files atomically and respects the updater cache size ceiling.
   */
  private async updateCache(
    zipPath: string,
    blockmapUrl: string,
  ): Promise<void> {
    try {
      const blockmapData = await fetchBuffer(blockmapUrl);
      updateMacUpdaterCache({
        userDataDir: app.getPath("userData"),
        zipPath,
        blockmapData,
      });
    } catch {
      // Non-critical — next update will fall back to full download.
    }
  }

  /**
   * Spawn a detached shell script that waits for the app to exit,
   * then replaces the .app bundle.
   *
   * @param relaunch Whether to reopen the app after replacement.
   *   true  → explicit "Restart & Update" flow
   *   false → silent auto-install on quit (don't relaunch)
   */
  private runInstallScript(relaunch: boolean): void {
    if (!this.pendingUpdate) return;

    const currentAppPath = getAppBundlePath();
    const { appPath: newAppPath } = this.pendingUpdate;
    const stagingDir = getStagingDir();
    const pid = process.pid;

    const script = buildMacInstallScript({
      pid,
      currentAppPath,
      newAppPath,
      stagingDir,
      logPath: this.log.path,
      relaunch,
      waitTimeoutSeconds: INSTALL_WAIT_TIMEOUT_S,
    });
    const scriptPath = join(stagingDir, "install.sh");
    writeFileSync(scriptPath, script, { mode: 0o755 });

    // An installer that can't start is reported, not thrown as an uncaught
    // exception (electron/stream-safety.ts); the app stays on this version.
    spawnDetached("bash", [scriptPath], (err) => {
      this.installing = false;
      this.log.record({
        outcome: "newer",
        reason: "installer-did-not-start",
        currentVersion: app.getVersion(),
        ...(this.pendingUpdate ? { remoteVersion: this.pendingUpdate.version } : {}),
        detail: err.message,
      });
      emitUpdaterEvent(this.window, "updater:error", { message: `The update's installer couldn't start: ${err.message}` });
    });
  }

  /** Persist pending update state so downloads survive app restarts. */
  private savePendingState(): void {
    if (!this.pendingUpdate) return;
    const state: UpdateState = {
      ...this.pendingUpdate,
      downloadedAt: new Date().toISOString(),
    };
    writeFileSync(getStatePath(), JSON.stringify(state));
  }

  /**
   * Restore a pending update from a previous session.
   * Validates that the extracted .app still exists and the version is
   * still newer than current before accepting.
   */
  private restorePendingUpdate(): void {
    const statePath = getStatePath();
    if (!existsSync(statePath)) return;

    try {
      const raw = readFileSync(statePath, "utf-8");
      const state = JSON.parse(raw) as UpdateState;

      if (!existsSync(state.appPath)) {
        this.cleanStagingDir();
        return;
      }

      if (!isNewerVersion(state.version, app.getVersion())) {
        this.cleanStagingDir();
        return;
      }

      this.pendingUpdate = {
        version: state.version,
        appPath: state.appPath,
        releaseNotes: state.releaseNotes,
        releaseDate: state.releaseDate,
      };
    } catch {
      this.cleanStagingDir();
    }
  }

  private cleanStagingDir(): void {
    const dir = getStagingDir();
    if (existsSync(dir)) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}
