import fs from "fs";
import path from "path";
import os from "os";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { FEYNEST_DIR } from "./state-persistence.ts";
import { antigravityConversationFolder } from "./antigravity-transcript.ts";
import type {
  AccountAnalyticsSummary,
  AccountEventRecord,
  AccountModelCell,
  AccountProjectCell,
  AccountUsageBreakdown,
  TimeToLimitForecast,
  UsageAttributionKind,
} from "../shared/accounts.ts";
import {
  buildWeekShareSlices,
  computeBuilderScore,
  computePeakParallel,
  computeQuartileLevels,
  computeWorkdeskStreaks,
  estimateSessionSpans,
  sumSpanDurationMs,
  type TimeSpan,
  type WeekShareCardData,
  type WorkdeskActivityDay,
  type WorkdeskActivitySummary,
} from "../shared/workdesk-activity.ts";
import type { Task } from "../shared/task.ts";

const nodeRequire = createRequire(import.meta.url);

interface Pricing {
  input: number;
  output: number;
  cache_read: number;
  cache_create_5m: number;
  cache_create_1h: number;
  long_context_threshold_tokens?: number;
  long_context_input_multiplier?: number;
  long_context_output_multiplier?: number;
}

function claudePricing(
  input: number,
  output: number,
  cacheRead: number,
  cacheCreate5m: number,
  cacheCreate1h: number,
): Pricing {
  return {
    input,
    output,
    cache_read: cacheRead,
    cache_create_5m: cacheCreate5m,
    cache_create_1h: cacheCreate1h,
  };
}

function openaiPricing(
  input: number,
  cacheRead: number,
  output: number,
  extras: Pick<
    Pricing,
    | "long_context_threshold_tokens"
    | "long_context_input_multiplier"
    | "long_context_output_multiplier"
  > = {},
): Pricing {
  return {
    input,
    output,
    cache_read: cacheRead,
    cache_create_5m: 0,
    cache_create_1h: 0,
    ...extras,
  };
}

const PRICING: Record<string, Pricing> = {
  "claude-opus-5": claudePricing(5.00, 25.00, 0.50, 6.25, 10.00),
  "claude-sonnet-5": claudePricing(3.00, 15.00, 0.30, 3.75, 6.00),
  "claude-opus-4-7": claudePricing(5.00, 25.00, 0.50, 6.25, 10.00),
  "claude-opus-4-6": claudePricing(5.00, 25.00, 0.50, 6.25, 10.00),
  "claude-sonnet-4-6": claudePricing(3.00, 15.00, 0.30, 3.75, 6.00),
  "claude-haiku-4-5": claudePricing(1.00, 5.00, 0.10, 1.25, 2.00),
  "gemini-4-flash": openaiPricing(0.50, 0.05, 3.00),
  "gemini-4": openaiPricing(2.00, 0.20, 12.00, {
    long_context_threshold_tokens: 200_000,
    long_context_input_multiplier: 2,
    long_context_output_multiplier: 1.5,
  }),
  "gemini-3-flash": openaiPricing(0.50, 0.05, 3.00),
  "gemini-3": openaiPricing(2.00, 0.20, 12.00, {
    long_context_threshold_tokens: 200_000,
    long_context_input_multiplier: 2,
    long_context_output_multiplier: 1.5,
  }),
  "gemini-2.5-flash": openaiPricing(0.30, 0.03, 2.50),
  "gemini-2.5-pro": openaiPricing(1.25, 0.125, 10.00, {
    long_context_threshold_tokens: 200_000,
    long_context_input_multiplier: 2,
    long_context_output_multiplier: 1.5,
  }),
  "gpt-6.1-sol": openaiPricing(2.00, 0.10, 10.00),
  "gpt-5.5": openaiPricing(5.00, 0.50, 30.00),
  "gpt-5.4": openaiPricing(2.50, 0.25, 15.00, {
    long_context_threshold_tokens: 272_000,
    long_context_input_multiplier: 2,
    long_context_output_multiplier: 1.5,
  }),
  "gpt-5.4-mini": openaiPricing(0.75, 0.075, 4.50),
  "gpt-5.4-nano": openaiPricing(0.20, 0.02, 1.25),
  "gpt-5.3-codex": openaiPricing(1.75, 0.175, 14.00),
  "gpt-5.2-codex": openaiPricing(1.75, 0.175, 14.00),
  "gpt-5.2": openaiPricing(1.75, 0.175, 14.00),
  "gpt-5.1-codex-mini": openaiPricing(0.25, 0.025, 2.00),
  "gpt-5.1-codex-max": openaiPricing(1.25, 0.125, 10.00),
  "gpt-5.1-codex": openaiPricing(1.25, 0.125, 10.00),
  "gpt-5.1": openaiPricing(1.25, 0.125, 10.00),
  "gpt-5-codex": openaiPricing(1.25, 0.125, 10.00),
  "gpt-5-mini": openaiPricing(0.25, 0.025, 2.00),
  "gpt-5-nano": openaiPricing(0.05, 0.005, 0.40),
  "gpt-5": openaiPricing(1.25, 0.125, 10.00),
  "gpt-4o-mini": openaiPricing(0.15, 0.075, 0.60),
  "gpt-4o": openaiPricing(2.50, 1.25, 10.00),
  "o4-mini": openaiPricing(1.10, 0.275, 4.40),
  o3: openaiPricing(2.00, 0.50, 8.00),
  codex: openaiPricing(1.50, 0.375, 6.00),
  kimi: openaiPricing(0.60, 0.15, 2.50),
  wuu: openaiPricing(0.60, 0.15, 2.50),
  default: claudePricing(5.00, 25.00, 0.50, 6.25, 10.00),
};

export interface UsageRecord {
  ts: string;
  msgId: string;
  /** Harness that ran this turn (e.g. "claude", "codex", "antigravity", "opencode", "kimi", "wuu"). */
  harness?: string;
  /** Resolved accountId or connection:<id> or "unattributed" (T-105 Phase 2). */
  accountId?: string;
  /** Source session ID (Claude filename / Codex rollout ID / OpenCode session ID). */
  sessionId?: string;
  /** Source file path on disk (internal for attribution, never leaked to redacted exports). */
  sourceFile?: string;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate5m: number;
  cacheCreate1h: number;
  projectPath: string;
  /** Explicit per-message cost reported by the harness (e.g. OpenCode `cost` field, 0 for free models). */
  explicitCost?: number;
}

export interface UsageAttribution {
  accountId: string;
  label: string;
  harness: string;
  kind: UsageAttributionKind;
  email?: string;
  orgName?: string;
  planTier?: string;
}

export type UsageAttributionResolver = (input: {
  harness: string;
  filePath: string;
  sessionId?: string;
}) => UsageAttribution;

export interface UsageBucket {
  label: string;
  hourStart: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate5m: number;
  cacheCreate1h: number;
  cost: number;
  calls: number;
}

export interface ProjectUsage {
  path: string;
  name: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate5m: number;
  cacheCreate1h: number;
  cost: number;
  calls: number;
}

export interface ModelUsage {
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate5m: number;
  cacheCreate1h: number;
  cost: number;
  calls: number;
}

/**
 * T-16: one agent session's input on the day. `input` is everything its calls
 * read (uncached, cache reads and cache writes); `cached` is the part read
 * from cache. `largestContext` is the most one call read.
 */
export interface SessionUsage {
  id: string;
  provider: "claude" | "codex" | "kimi" | "wuu" | "antigravity";
  projectPath: string;
  input: number;
  cached: number;
  calls: number;
  largestContext: number;
  lastAt: string;
}

export function summarizeSessionUsage(id: string, provider: SessionUsage["provider"], records: readonly UsageRecord[]): SessionUsage | null {
  if (!records.length) return null;
  const out: SessionUsage = { id, provider, projectPath: records[0].projectPath || "", input: 0, cached: 0, calls: 0, largestContext: 0, lastAt: records[0].ts };
  for (const r of records) {
    const read = r.input + r.cacheRead + r.cacheCreate5m + r.cacheCreate1h;
    out.input += read;
    out.cached += r.cacheRead;
    out.calls++;
    if (read > out.largestContext) out.largestContext = read;
    if (r.ts > out.lastAt) out.lastAt = r.ts;
    if (!out.projectPath && r.projectPath) out.projectPath = r.projectPath;
  }
  return out;
}

const SESSION_USAGE_LIMIT = 30;

export interface UsageSummary {
  date: string;
  sessions: number;
  /** The day's heaviest sessions by input, most first (T-16). */
  sessionUsage: SessionUsage[];
  totalInput: number;
  totalOutput: number;
  totalCacheRead: number;
  totalCacheCreate5m: number;
  totalCacheCreate1h: number;
  totalCost: number;
  buckets: UsageBucket[];
  projects: ProjectUsage[];
  models: ModelUsage[];
  /** Per-account/connection breakdown (T-105 Phase 2). */
  byAccount?: AccountUsageBreakdown[];
}

export interface UsageRangeDay {
  date: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate5m: number;
  cacheCreate1h: number;
  cost: number;
  calls: number;
}

export interface UsageRangeSummary {
  startDate: string;
  endDate: string;
  days: UsageRangeDay[];
  sessions: number;
  totalInput: number;
  totalOutput: number;
  totalCacheRead: number;
  totalCacheCreate5m: number;
  totalCacheCreate1h: number;
  totalCost: number;
  projects: ProjectUsage[];
  models: ModelUsage[];
  /** Per-account/connection breakdown (T-105 Phase 2). */
  byAccount?: AccountUsageBreakdown[];
}

interface CachedUsageSummary {
  summary: UsageSummary;
  cachedAt: number;
}

interface CachedUsageRangeSummary {
  summary: UsageRangeSummary;
  cachedAt: number;
}

interface HeatmapDailyTotal {
  tokens: number;
  cost: number;
  turns: number;
  activeMs: number;
  /** Compact [startMs, endMs] work bursts for accurate parallel-agent peak calculation. */
  spans: Array<[number, number]>;
  models: Record<string, { tokens: number; cost: number }>;
}

interface RichDailyAgentBucket {
  tokens: number;
  cost: number;
  turns: number;
  sessions: number;
  activeMs: number;
  spans: TimeSpan[];
  models: Record<string, { tokens: number; cost: number }>;
}

interface HeatmapFileCacheEntry {
  mtimeMs: number;
  size: number;
  /** Harness name for cross-file `(harness, msgId)` deduplication. */
  harness: string;
  /** Unique message IDs contained in this file within the cached window. */
  msgIds: string[];
  days: Record<string, HeatmapDailyTotal>;
  /** Days left once messages other files also hold are taken out; `sig` names which ones those were. */
  overlap?: { sig: string; days: Record<string, HeatmapDailyTotal> };
}

interface HeatmapDiskCache {
  version: number;
  timeZone?: string;
  files: Record<string, HeatmapFileCacheEntry>;
}

const TODAY_USAGE_CACHE_TTL_MS = 30_000;
const HEATMAP_CACHE_TTL_MS = 5 * 60_000;
const WORKDESK_ACTIVITY_CACHE_TTL_MS = 60_000;
export const USAGE_SUMMARY_CACHE_MAX = 14;
export const USAGE_RANGE_SUMMARY_CACHE_MAX = 6;
/** 5: session files over 512 MB used to count as empty. */
const HEATMAP_DISK_CACHE_VERSION = 5;
const HEATMAP_DISK_CACHE_FILE = path.join(
  FEYNEST_DIR,
  "usage-heatmap-cache.json",
);

const usageSummaryCache = new Map<string, CachedUsageSummary>();
const usageRangeSummaryCache = new Map<string, CachedUsageRangeSummary>();

function getBoundedLru<V>(map: Map<string, V>, key: string): V | undefined {
  const value = map.get(key);
  if (value === undefined) return undefined;
  map.delete(key);
  map.set(key, value);
  return value;
}

function setBoundedLru<V>(
  map: Map<string, V>,
  key: string,
  value: V,
  maxEntries: number,
): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}
let heatmapCache:
  | { data: Record<string, { tokens: number; cost: number }>; cachedAt: number }
  | null = null;
let richAgentActivityCache:
  | { spanDays: number; data: Record<string, RichDailyAgentBucket>; cachedAt: number }
  | null = null;
let workdeskActivityCache:
  | { spanDays: number; data: WorkdeskActivitySummary; cachedAt: number }
  | null = null;
let heatmapDiskCache: HeatmapDiskCache | null = null;

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

const YIELD_EVERY_FILES = 48;
const YIELD_AFTER_MS = 8;

/** Lets the app breathe during a scan: after a batch of files or a few ms of work, not after every file. */
function createYielder(): () => Promise<void> | undefined {
  let files = 0;
  let since = performance.now();
  return () => {
    files += 1;
    if (files < YIELD_EVERY_FILES && performance.now() - since < YIELD_AFTER_MS) return undefined;
    return yieldToEventLoop().then(() => {
      files = 0;
      since = performance.now();
    });
  };
}

// ── Reading session logs ────────────────────────────────────────────────────

export interface ParsedSession {
  records: UsageRecord[];
  projectPath: string;
}

/** Takes a session log one line at a time, so a log of any size can be read in pieces. */
interface SessionScanner {
  line(line: string): void;
  done(): ParsedSession;
}

type SessionScannerFactory = (filePath: string, utcStart: string, utcEnd: string) => SessionScanner;

const READ_CHUNK_BYTES = 2 * 1024 * 1024;
const NEWLINE = 0x0a;

/** Splits on newline bytes before decoding, so a character cut by a chunk's edge stays whole. */
function createLineFeeder(onLine: (line: string) => void): { feed(chunk: Buffer): void; end(): void } {
  let pending: Buffer[] = [];
  const emit = (buf: Buffer) => {
    for (const line of buf.toString("utf8").split("\n")) if (line) onLine(line);
  };
  return {
    feed(chunk) {
      const last = chunk.lastIndexOf(NEWLINE);
      if (last < 0) {
        pending.push(Buffer.from(chunk));
        return;
      }
      const head = chunk.subarray(0, last);
      emit(pending.length ? Buffer.concat([...pending, head]) : head);
      pending = last + 1 < chunk.length ? [Buffer.from(chunk.subarray(last + 1))] : [];
    },
    end() {
      if (pending.length) emit(Buffer.concat(pending));
      pending = [];
    },
  };
}

function scanWholeFile(
  factory: SessionScannerFactory,
  filePath: string,
  utcStart: string,
  utcEnd: string,
): ParsedSession {
  const scanner = factory(filePath, utcStart, utcEnd);
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, "r");
    const feeder = createLineFeeder(scanner.line);
    const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES);
    for (let n = fs.readSync(fd, chunk); n > 0; n = fs.readSync(fd, chunk)) feeder.feed(chunk.subarray(0, n));
    feeder.end();
  } catch {
    return { records: [], projectPath: "" };
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
  return scanner.done();
}

/** The same scan without holding the main thread: each read is awaited. Null when the file can't be read. */
async function scanFileInPieces(factory: SessionScannerFactory, filePath: string): Promise<ParsedSession | null> {
  const scanner = factory(filePath, BEFORE_ANY_TS, AFTER_ANY_TS);
  let handle: fs.promises.FileHandle | null = null;
  try {
    handle = await fs.promises.open(filePath, "r");
    const feeder = createLineFeeder(scanner.line);
    const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES);
    for (;;) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      feeder.feed(chunk.subarray(0, bytesRead));
    }
    feeder.end();
    return scanner.done();
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

// ── Per-file record cache ───────────────────────────────────────────────────

const BEFORE_ANY_TS = "";
const AFTER_ANY_TS = "\uffff";
/** Bounded main-process cache limits to prevent hundreds of MB of V8 heap retention. */
export const PARSED_FILES_MAX = 250;
export const PARSED_RECORDS_MAX = 15_000;
export const USAGE_FILE_CACHE_IDLE_TTL_MS = 5 * 60_000;

interface ParsedFileEntry {
  mtimeMs: number;
  size: number;
  records: UsageRecord[];
  minTs: string;
  maxTs: string;
}

/**
 * Bounded per-file record cache kept while `(mtimeMs, size)` stays the same and
 * automatically swept after an idle TTL so historical UsageRecord arrays are
 * never pinned in V8 heap indefinitely.
 */
const parsedFiles = new Map<string, ParsedFileEntry>();
const parsingFiles = new Map<string, Promise<ParsedFileEntry | null>>();
let parsedRecordCount = 0;
let sessionFileReads = 0;
let parsedFilesLastAccessAt = 0;
let parsedFilesIdleTtlMs = USAGE_FILE_CACHE_IDLE_TTL_MS;
let parsedFilesIdleTimer: ReturnType<typeof setTimeout> | null = null;

function clearParsedFilesIdleTimer(): void {
  if (parsedFilesIdleTimer !== null) {
    clearTimeout(parsedFilesIdleTimer);
    parsedFilesIdleTimer = null;
  }
}

function scheduleParsedFilesIdleSweep(): void {
  clearParsedFilesIdleTimer();
  if (parsedFiles.size === 0) return;
  parsedFilesIdleTimer = setTimeout(() => {
    parsedFilesIdleTimer = null;
    clearUsageFileCache();
  }, parsedFilesIdleTtlMs);
  parsedFilesIdleTimer.unref?.();
}

function touchParsedFilesCache(): void {
  parsedFilesLastAccessAt = Date.now();
  scheduleParsedFilesIdleSweep();
}

function forgetParsedFile(filePath: string): void {
  const entry = parsedFiles.get(filePath);
  if (!entry) return;
  parsedRecordCount -= entry.records.length;
  parsedFiles.delete(filePath);
  if (parsedFiles.size === 0) {
    parsedFilesLastAccessAt = 0;
    clearParsedFilesIdleTimer();
  }
}

function keepParsedFile(filePath: string, entry: ParsedFileEntry): void {
  forgetParsedFile(filePath);
  if (entry.records.length > PARSED_RECORDS_MAX) {
    // A single giant file exceeding the total record budget must not be pinned in RAM.
    return;
  }
  parsedFiles.set(filePath, entry);
  parsedRecordCount += entry.records.length;
  for (const oldest of parsedFiles.keys()) {
    if (parsedFiles.size <= PARSED_FILES_MAX && parsedRecordCount <= PARSED_RECORDS_MAX) break;
    if (oldest !== filePath) forgetParsedFile(oldest);
  }
  touchParsedFilesCache();
}

/** For tests: how many session files were really read, and what's kept. */
export function usageFileCacheStats(): { reads: number; files: number; records: number } {
  return { reads: sessionFileReads, files: parsedFiles.size, records: parsedRecordCount };
}

/** For tests and diagnostics: current cache sizes and heatmap disk cache residency. */
export function usageCacheDiagnostics(): {
  parsedFiles: number;
  parsedRecords: number;
  summaryCacheSize: number;
  rangeSummaryCacheSize: number;
  heatmapDiskCacheLoaded: boolean;
} {
  return {
    parsedFiles: parsedFiles.size,
    parsedRecords: parsedRecordCount,
    summaryCacheSize: usageSummaryCache.size,
    rangeSummaryCacheSize: usageRangeSummaryCache.size,
    heatmapDiskCacheLoaded: heatmapDiskCache !== null,
  };
}

export function clearUsageFileCache(): void {
  parsedFiles.clear();
  parsedRecordCount = 0;
  parsedFilesLastAccessAt = 0;
  clearParsedFilesIdleTimer();
}

/** Sweeps `parsedFiles` if it has been idle for at least the configured TTL. */
export function sweepUsageFileCacheIfIdle(nowMs = Date.now()): boolean {
  if (
    parsedFiles.size > 0 &&
    parsedFilesLastAccessAt > 0 &&
    nowMs - parsedFilesLastAccessAt >= parsedFilesIdleTtlMs
  ) {
    clearUsageFileCache();
    return true;
  }
  return false;
}

/** Test helper to override the idle TTL sweep interval (pass `null` to restore default 5m). */
export function setUsageFileCacheIdleTtlForTests(ttlMs: number | null): void {
  parsedFilesIdleTtlMs = ttlMs ?? USAGE_FILE_CACHE_IDLE_TTL_MS;
  if (parsedFiles.size > 0) {
    scheduleParsedFilesIdleSweep();
  }
}

interface SessionFileSource {
  scanner: SessionScannerFactory;
  sessionIdOf: (filePath: string) => string;
  /** The project comes from another file, which can name it a while after the log was written. */
  projectMayComeLater?: boolean;
}

const PROJECT_LOOKUP_WINDOW_MS = 24 * 60 * 60_000;

async function parseThroughCache(
  source: SessionFileSource,
  filePath: string,
  stat: { mtimeMs: number; size: number },
): Promise<ParsedFileEntry | null> {
  const kept = parsedFiles.get(filePath);
  const projectMissing =
    source.projectMayComeLater === true &&
    kept?.records[0]?.projectPath === "" &&
    Date.now() - stat.mtimeMs < PROJECT_LOOKUP_WINDOW_MS;
  if (kept && !projectMissing && kept.mtimeMs === stat.mtimeMs && kept.size === stat.size) {
    // Most recently used goes last.
    parsedFiles.delete(filePath);
    parsedFiles.set(filePath, kept);
    touchParsedFilesCache();
    return kept;
  }
  const flightKey = `${filePath}\0${stat.mtimeMs}\0${stat.size}`;
  const running = parsingFiles.get(flightKey);
  if (running) return running;
  const flight = (async () => {
    sessionFileReads += 1;
    const parsed = await scanFileInPieces(source.scanner, filePath);
    if (!parsed) return null;
    const records = tagRecords(parsed.records, filePath, source.sessionIdOf(filePath));
    let minTs = AFTER_ANY_TS;
    let maxTs = BEFORE_ANY_TS;
    for (const r of records) {
      if (r.ts < minTs) minTs = r.ts;
      if (r.ts > maxTs) maxTs = r.ts;
    }
    const entry: ParsedFileEntry = { mtimeMs: stat.mtimeMs, size: stat.size, records, minTs, maxTs };
    keepParsedFile(filePath, entry);
    return entry;
  })().finally(() => parsingFiles.delete(flightKey));
  parsingFiles.set(flightKey, flight);
  return flight;
}

/** A session file's records between two UTC timestamps, read from disk only when the file has changed. */
async function readSessionRecords(
  source: SessionFileSource,
  filePath: string,
  utcStart: string,
  utcEnd: string,
  stat: { mtimeMs: number; size: number },
): Promise<UsageRecord[]> {
  const entry = await parseThroughCache(source, filePath, stat);
  if (!entry || entry.records.length === 0 || entry.maxTs < utcStart || entry.minTs >= utcEnd) return [];
  if (entry.minTs >= utcStart && entry.maxTs < utcEnd) return entry.records;
  return entry.records.filter((r) => r.ts >= utcStart && r.ts < utcEnd);
}

/** Callers that ask for the same thing while it's being worked out share one answer. */
const collecting = new Map<string, Promise<unknown>>();
/** Goes up when saved results are thrown away, so work begun before that isn't saved after it. */
let cacheGeneration = 0;

function shareInFlight<T>(key: string, work: () => Promise<T>): Promise<T> {
  const flightKey = `${cacheGeneration}:${key}`;
  const running = collecting.get(flightKey);
  if (running) return running as Promise<T>;
  const flight = work().finally(() => collecting.delete(flightKey));
  collecting.set(flightKey, flight);
  return flight;
}

function getObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function getString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function perfLog(label: string, details: Record<string, unknown>) {
  if (!process.env.VITE_DEV_SERVER_URL) return;
  console.log(`[Perf] ${label}`, details);
}

/**
 * Antigravity runs other makers' models (Claude, Gemini), so its records name
 * the model under this prefix: kept apart from the Claude and Codex CLIs'
 * usage, and priced as the model itself.
 */
export const ANTIGRAVITY_MODEL_PREFIX = "antigravity:";

/**
 * Strips any harness prefix (`antigravity:`, `opencode:`) and provider slash
 * namespace (`anthropic/`, `openrouter/anthropic/`, `openai/`) so pricing
 * always resolves by model family first regardless of harness (T-97).
 */
export function normalizeModelForPricing(rawModel: string): string {
  let model = rawModel.trim().toLowerCase();
  const colonIdx = model.indexOf(":");
  if (colonIdx > 0) model = model.slice(colonIdx + 1);
  const slashIdx = model.lastIndexOf("/");
  if (slashIdx >= 0) model = model.slice(slashIdx + 1);
  return model;
}

/** Resolves the harness that produced a usage record (explicit field or model prefix). */
export function resolveUsageHarness(record: Pick<UsageRecord, "harness" | "model">): string {
  if (record.harness) return record.harness;
  if (record.model.startsWith(ANTIGRAVITY_MODEL_PREFIX)) return "antigravity";
  const m = record.model.toLowerCase();
  if (m === "kimi") return "kimi";
  if (m === "wuu") return "wuu";
  if (m.startsWith("claude")) return "claude";
  if (m.startsWith("gpt") || m.startsWith("o3") || m.startsWith("o4") || m === "codex") return "codex";
  return "other";
}

function matchKnownPricing(model: string) {
  const normalized = normalizeModelForPricing(model);
  if (PRICING[normalized]) return PRICING[normalized];
  for (const key of Object.keys(PRICING)
    .filter((candidate) => candidate !== "default")
    .sort((a, b) => b.length - a.length)) {
    if (normalized.startsWith(key)) return PRICING[key];
  }
  return null;
}

function matchPricing(model: string) {
  return matchKnownPricing(model) ?? PRICING.default;
}

export function computeCost(model: string, input: number, output: number, cacheRead: number, cacheCreate5m: number, cacheCreate1h: number): number {
  const p = matchPricing(model);
  const totalInputTokens = input + cacheRead + cacheCreate5m + cacheCreate1h;
  const useLongContextRate =
    p.long_context_threshold_tokens !== undefined &&
    totalInputTokens > p.long_context_threshold_tokens;
  const inputMultiplier = useLongContextRate
    ? (p.long_context_input_multiplier ?? 1)
    : 1;
  const outputMultiplier = useLongContextRate
    ? (p.long_context_output_multiplier ?? 1)
    : 1;

  return (input / 1e6) * p.input * inputMultiplier
       + (output / 1e6) * p.output * outputMultiplier
       + (cacheRead / 1e6) * p.cache_read * inputMultiplier
       + (cacheCreate5m / 1e6) * p.cache_create_5m * inputMultiplier
       + (cacheCreate1h / 1e6) * p.cache_create_1h * inputMultiplier;
}

/** Computes cost for a UsageRecord, honoring explicit harness-reported cost (e.g. OpenCode free models = 0). */
export function recordCost(record: UsageRecord): number {
  if (typeof record.explicitCost === "number" && Number.isFinite(record.explicitCost) && record.explicitCost >= 0) {
    return record.explicitCost;
  }
  return computeCost(
    record.model,
    record.input,
    record.output,
    record.cacheRead,
    record.cacheCreate5m,
    record.cacheCreate1h,
  );
}

function toLocalDateString(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function shouldReuseUsageSummary(
  dateStr: string,
  cachedAt: number,
  nowMs = Date.now(),
): boolean {
  if (!Number.isFinite(cachedAt) || cachedAt <= 0) return false;
  const today = toLocalDateString(new Date(nowMs));
  if (dateStr !== today) return true;
  return nowMs - cachedAt < TODAY_USAGE_CACHE_TTL_MS;
}

export function shouldReuseTimedCache(
  cachedAt: number,
  ttlMs: number,
  nowMs = Date.now(),
): boolean {
  if (!Number.isFinite(cachedAt) || cachedAt <= 0) return false;
  return nowMs - cachedAt < ttlMs;
}

export function getLocalTzOffsetHours(): number {
  return -(new Date().getTimezoneOffset() / 60);
}

/** Convert a target date (YYYY-MM-DD, local) to UTC start/end strings for filtering.
 *  new Date("YYYY-MM-DDT00:00:00") already parses as local midnight,
 *  so getTime() returns the correct UTC epoch — no manual tz adjustment needed. */
export function dateToUtcRange(dateStr: string): { utcStart: string; utcEnd: string } {
  const startMs = new Date(`${dateStr}T00:00:00`).getTime();
  const endMs = startMs + 86400_000;
  const fmt = (ms: number) => new Date(ms).toISOString().replace("Z", "").split(".")[0];
  return { utcStart: fmt(startMs), utcEnd: fmt(endMs) };
}

function dateRangeToUtcRange(
  startDate: string,
  endDate: string,
): { utcStart: string; utcEnd: string } {
  const startMs = new Date(`${startDate}T00:00:00`).getTime();
  const endMs = new Date(`${endDate}T00:00:00`).getTime() + 86400_000;
  const fmt = (ms: number) =>
    new Date(ms).toISOString().replace("Z", "").split(".")[0];
  return { utcStart: fmt(startMs), utcEnd: fmt(endMs) };
}

function localDateFromUtcTimestamp(
  tsClean: string,
  tzOffsetHours?: number,
): string {
  const utcMs = new Date(tsClean.endsWith("Z") ? tsClean : `${tsClean}Z`).getTime();
  if (!Number.isFinite(utcMs)) return tsClean.slice(0, 10);
  // Use actual local timezone rules for the historical timestamp so DST transitions are exact.
  if (tzOffsetHours === undefined) {
    return toLocalDateString(new Date(utcMs));
  }
  const localMs = utcMs + tzOffsetHours * 3600_000;
  const localDate = new Date(localMs);
  return `${localDate.getUTCFullYear()}-${String(localDate.getUTCMonth() + 1).padStart(2, "0")}-${String(localDate.getUTCDate()).padStart(2, "0")}`;
}

function getLocalTimeZoneName(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "local";
  } catch {
    return "local";
  }
}

function utcToLocalHour(tsClean: string, tzOffsetHours: number): number {
  const utcMs = new Date(tsClean + "Z").getTime();
  const localMs = utcMs + tzOffsetHours * 3600_000;
  return new Date(localMs).getUTCHours();
}

function loadHeatmapDiskCache(): HeatmapDiskCache {
  const currentTz = getLocalTimeZoneName();
  if (heatmapDiskCache && heatmapDiskCache.timeZone === currentTz) {
    return heatmapDiskCache;
  }

  try {
    const raw = fs.readFileSync(HEATMAP_DISK_CACHE_FILE, "utf-8");
    const parsed = JSON.parse(raw) as HeatmapDiskCache;
    if (
      parsed.version === HEATMAP_DISK_CACHE_VERSION &&
      parsed.timeZone === currentTz &&
      parsed.files
    ) {
      heatmapDiskCache = parsed;
      return parsed;
    }
  } catch {
  }

  heatmapDiskCache = {
    version: HEATMAP_DISK_CACHE_VERSION,
    timeZone: currentTz,
    files: {},
  };
  return heatmapDiskCache;
}

function saveHeatmapDiskCache(cache: HeatmapDiskCache): void {
  const tmp = `${HEATMAP_DISK_CACHE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cache), "utf-8");
  fs.renameSync(tmp, HEATMAP_DISK_CACHE_FILE);
}

function mergeRichAgentDays(
  target: Record<string, RichDailyAgentBucket>,
  days: Record<string, HeatmapDailyTotal>,
  sessionIncrement = 1,
): void {
  for (const [dateStr, entry] of Object.entries(days)) {
    if (!target[dateStr]) {
      target[dateStr] = {
        tokens: 0,
        cost: 0,
        turns: 0,
        sessions: 0,
        activeMs: 0,
        spans: [],
        models: {},
      };
    }
    const bucket = target[dateStr];
    bucket.tokens += entry.tokens;
    bucket.cost += entry.cost;
    bucket.turns += entry.turns ?? 0;
    bucket.activeMs += entry.activeMs ?? 0;
    if (entry.tokens > 0 || (entry.turns ?? 0) > 0) {
      bucket.sessions += sessionIncrement;
    }
    if (Array.isArray(entry.spans)) {
      for (const pair of entry.spans) {
        if (Array.isArray(pair) && pair.length === 2) {
          bucket.spans.push({ startMs: pair[0], endMs: pair[1] });
        }
      }
    }
    if (entry.models) {
      for (const [model, stats] of Object.entries(entry.models)) {
        const cur = bucket.models[model];
        if (cur) {
          cur.tokens += stats.tokens;
          cur.cost += stats.cost;
        } else {
          bucket.models[model] = { tokens: stats.tokens, cost: stats.cost };
        }
      }
    }
  }
}

function buildDaysFromRecords(
  records: readonly UsageRecord[],
): Record<string, HeatmapDailyTotal> {
  const days: Record<string, HeatmapDailyTotal> = {};
  const timestampsByDay = new Map<string, number[]>();
  for (const record of records) {
    const dateStr = localDateFromUtcTimestamp(record.ts);
    const tokens =
      record.input +
      record.output +
      record.cacheRead +
      record.cacheCreate5m +
      record.cacheCreate1h;
    const cost = recordCost(record);
    if (!days[dateStr]) {
      days[dateStr] = {
        tokens: 0,
        cost: 0,
        turns: 0,
        activeMs: 0,
        spans: [],
        models: {},
      };
    }
    const day = days[dateStr];
    day.tokens += tokens;
    day.cost += cost;
    day.turns += 1;
    const m = day.models[record.model];
    if (m) {
      m.tokens += tokens;
      m.cost += cost;
    } else {
      day.models[record.model] = { tokens, cost };
    }
    const tsMs = Date.parse(record.ts.endsWith("Z") ? record.ts : `${record.ts}Z`);
    if (Number.isFinite(tsMs) && tsMs > 0) {
      let arr = timestampsByDay.get(dateStr);
      if (!arr) {
        arr = [];
        timestampsByDay.set(dateStr, arr);
      }
      arr.push(tsMs);
    }
  }
  for (const [dateStr, tsList] of timestampsByDay.entries()) {
    const spans = estimateSessionSpans(tsList);
    days[dateStr].activeMs = sumSpanDurationMs(spans);
    days[dateStr].spans = spans.map((s) => [s.startMs, s.endMs]);
  }
  return days;
}

type SessionParser = (
  filePath: string,
  utcStart: string,
  utcEnd: string,
  stat: { mtimeMs: number; size: number },
) => { records: UsageRecord[] } | Promise<{ records: UsageRecord[] }>;

async function buildHeatmapEntry(
  filePath: string,
  parser: SessionParser,
  utcStart: string,
  utcEnd: string,
  stat: fs.Stats,
): Promise<HeatmapFileCacheEntry> {
  const { records } = await parser(filePath, utcStart, utcEnd, stat);
  const days = buildDaysFromRecords(records);
  const harness = records.length > 0 ? resolveUsageHarness(records[0]) : "other";
  const msgIds = [...new Set(records.map((r) => r.msgId))];
  return {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    harness,
    msgIds,
    days,
  };
}

function collectJsonlRecursive(dir: string, files: string[], depth = 0): void {
  if (depth > 4) return; // guard against deep nesting
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    let isFile = entry.isFile();
    let isDirectory = entry.isDirectory();
    if (entry.isSymbolicLink()) {
      try {
        const stat = fs.statSync(full);
        isFile = stat.isFile();
        isDirectory = stat.isDirectory();
      } catch { continue; }
    }
    if (isFile && entry.name.endsWith(".jsonl")) files.push(full);
    else if (isDirectory) collectJsonlRecursive(full, files, depth + 1);
  }
}

let accountUsageDirsResolver: (() => { claude: string[]; codex: string[] }) | null = null;
let accountAttributionResolver: UsageAttributionResolver | null = null;

/**
 * Registers the AccountHomes resolver (T-105) so usage collection scans all
 * registered Claude and Codex account homes without duplicating paths.
 */
export function setAccountUsageDirsResolver(
  resolver: (() => { claude: string[]; codex: string[] }) | null,
): void {
  accountUsageDirsResolver = resolver;
}

/**
 * Registers the LaunchLedger + AccountHomes attribution resolver (T-105 Phase 2)
 * so every parsed usage record maps accurately to its subscription account or
 * API/proxy ModelConnection without guessing.
 */
export function setAccountAttributionResolver(
  resolver: UsageAttributionResolver | null,
): void {
  accountAttributionResolver = resolver;
}

export function invalidateUsageSummaryCache(): void {
  cacheGeneration += 1;
  usageSummaryCache.clear();
  usageRangeSummaryCache.clear();
  heatmapCache = null;
  richAgentActivityCache = null;
  workdeskActivityCache = null;
  heatmapDiskCache = null;
}

function defaultAttributionFor(harness: string): UsageAttribution {
  const display =
    harness === "claude"
      ? "Claude"
      : harness === "codex"
        ? "Codex"
        : harness === "antigravity"
          ? "Antigravity"
          : harness === "opencode"
            ? "OpenCode"
            : harness;
  return {
    accountId: `system:${harness}`,
    label: display,
    harness,
    kind: "subscription",
  };
}

function attributeRecord(
  record: UsageRecord,
  filePath: string,
  sessionId?: string,
): UsageAttribution {
  const harness = resolveUsageHarness(record);
  if (accountAttributionResolver) {
    return accountAttributionResolver({ harness, filePath, sessionId });
  }
  return defaultAttributionFor(harness);
}

/**
 * Deduplicates usage records globally across all scanned account directories by
 * `(harness, msgId)` so cloned/overlapping folders never double-count tokens or cost.
 */
export function dedupeUsageRecords<T extends UsageRecord>(records: readonly T[]): T[] {
  const byKey = new Map<string, T>();
  for (const r of records) {
    const harness = resolveUsageHarness(r);
    const key = `${harness}:${r.msgId}`;
    byKey.set(key, r);
  }
  return [...byKey.values()];
}

let openCodeReadErrorLogged = false;

function parseOpenCodeModelName(data: Record<string, unknown>, fallbackModel?: unknown): string {
  const fromObject = (obj: Record<string, unknown>): string | null => {
    const id = getString(obj.id) ?? getString(obj.modelID);
    const provider = getString(obj.providerID);
    if (id && provider && provider !== "opencode") return `opencode:${provider}/${id}`;
    if (id) return `opencode:${id}`;
    return null;
  };

  // v2 `session_message`: data.model is `{ id, providerID, variant }` (or string)
  const modelObj = getObject(data.model);
  if (modelObj) {
    const parsed = fromObject(modelObj);
    if (parsed) return parsed;
  }

  // v1 `message`: data.modelID + data.providerID
  const v1Parsed = fromObject(data);
  if (v1Parsed) return v1Parsed;

  // String or JSON-encoded model column fallback
  const rawStr = getString(data.model) ?? getString(fallbackModel);
  if (rawStr?.trim()) {
    const trimmed = rawStr.trim();
    if (trimmed.startsWith("{")) {
      try {
        const parsedJson = JSON.parse(trimmed);
        const obj = getObject(parsedJson);
        if (obj) {
          const parsed = fromObject(obj);
          if (parsed) return parsed;
        }
      } catch {
        // fall through to string handling
      }
    }
    return trimmed.startsWith("opencode:") ? trimmed : `opencode:${trimmed}`;
  }
  return "opencode";
}

function resolveOpenCodeMessageCost(
  data: Record<string, unknown>,
  model: string,
  input: number,
  output: number,
  cacheRead: number,
  cacheWrite: number,
): number {
  const reportedCost = data.cost;
  if (typeof reportedCost === "number" && Number.isFinite(reportedCost) && reportedCost >= 0) {
    return reportedCost;
  }
  // If OpenCode didn't record a cost field, only price recognized models — never fall back to PRICING.default.
  if (matchKnownPricing(model)) {
    return computeCost(model, input, output, cacheRead, cacheWrite, 0);
  }
  return 0;
}

/**
 * Read-only OpenCode usage collector (`~/.local/share/opencode/opencode.db`).
 * Queries ONLY per-message assistant token rows from `session_message` / `message`
 * joined with `session_v2` / `session` for project directory — NEVER touches
 * `credential`, `account`, or `control_account` tables.
 */
export function collectOpenCodeUsageRecords(
  utcStart: string,
  utcEnd: string,
  dbPath = path.join(os.homedir(), ".local", "share", "opencode", "opencode.db"),
): UsageRecord[] {
  if (!fs.existsSync(dbPath)) return [];
  const startMs = Date.parse(`${utcStart}Z`);
  const endMs = Date.parse(`${utcEnd}Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return [];

  let db: { prepare: (sql: string) => { all: (...args: unknown[]) => unknown[] }; close: () => void } | null = null;
  try {
    const sqlite = nodeRequire("node:sqlite") as {
      DatabaseSync: new (
        p: string,
        opts?: { readOnly?: boolean },
      ) => { prepare: (sql: string) => { all: (...args: unknown[]) => unknown[] }; close: () => void };
    };
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('session_message', 'message', 'session_v2', 'session')",
      )
      .all() as Array<{ name: string }>;
    const tableNames = new Set(tables.map((t) => t.name));

    const seenMsgIds = new Set<string>();
    const out: UsageRecord[] = [];
    // Pad SQL window slightly so messages whose JSON time.completed differs from time_updated aren't clipped.
    const sqlStartMs = startMs - 3600_000;
    const sqlEndMs = endMs + 3600_000;

    type RawMsgRow = {
      id: string;
      session_id: string;
      time_created?: number | null;
      time_updated?: number | null;
      data?: string | null;
      directory?: string | null;
      session_model?: string | null;
    };

    const ingestRows = (rows: RawMsgRow[], requireAssistantRole: boolean) => {
      for (const row of rows) {
        if (!row.id || seenMsgIds.has(row.id) || typeof row.data !== "string") continue;
        let data: Record<string, unknown> | null = null;
        try {
          data = getObject(JSON.parse(row.data));
        } catch {
          continue;
        }
        if (!data) continue;
        if (requireAssistantRole && getString(data.role) !== "assistant") continue;

        const tokensObj = getObject(data.tokens);
        if (!tokensObj) continue;
        const cacheObj = getObject(tokensObj.cache);

        const input = Math.max(0, Number(tokensObj.input ?? 0) || 0);
        const output = Math.max(
          0,
          (Number(tokensObj.output ?? 0) || 0) + (Number(tokensObj.reasoning ?? 0) || 0),
        );
        const cacheRead = Math.max(0, Number(cacheObj?.read ?? 0) || 0);
        const cacheWrite = Math.max(0, Number(cacheObj?.write ?? 0) || 0);
        if (input + output + cacheRead + cacheWrite <= 0) continue;

        const timeObj = getObject(data.time);
        const eventMs =
          (typeof timeObj?.completed === "number" && Number.isFinite(timeObj.completed) ? timeObj.completed : null) ??
          (typeof row.time_updated === "number" && Number.isFinite(row.time_updated) ? row.time_updated : null) ??
          (typeof timeObj?.created === "number" && Number.isFinite(timeObj.created) ? timeObj.created : null) ??
          (typeof row.time_created === "number" && Number.isFinite(row.time_created) ? row.time_created : null);
        if (eventMs === null) continue;

        const tsClean = new Date(eventMs).toISOString().replace("Z", "").split(".")[0];
        if (tsClean < utcStart || tsClean >= utcEnd) continue;

        const model = parseOpenCodeModelName(data, row.session_model);
        const explicitCost = resolveOpenCodeMessageCost(data, model, input, output, cacheRead, cacheWrite);
        const pathObj = getObject(data.path);
        const projectPath =
          getString(pathObj?.cwd) ??
          getString(pathObj?.root) ??
          (typeof row.directory === "string" ? row.directory : "");

        seenMsgIds.add(row.id);
        out.push({
          ts: tsClean,
          msgId: `opencode:${row.id}`,
          harness: "opencode",
          sessionId: row.session_id,
          sourceFile: dbPath,
          model,
          input,
          output,
          cacheRead,
          cacheCreate5m: cacheWrite,
          cacheCreate1h: 0,
          projectPath,
          explicitCost,
        });
      }
    };

    if (tableNames.has("session_message")) {
      const joinSql = tableNames.has("session_v2")
        ? "LEFT JOIN session_v2 s ON s.id = m.session_id"
        : tableNames.has("session")
          ? "LEFT JOIN session s ON s.id = m.session_id"
          : "";
      const selectExtra = joinSql ? ", s.directory AS directory, s.model AS session_model" : "";
      const rows = db
        .prepare(
          `SELECT m.id, m.session_id, m.time_created, m.time_updated, m.data${selectExtra} ` +
            `FROM session_message m ${joinSql} ` +
            `WHERE m.type = 'assistant' AND m.time_updated >= ? AND m.time_created < ?`,
        )
        .all(sqlStartMs, sqlEndMs) as RawMsgRow[];
      ingestRows(rows, false);
    }

    if (tableNames.has("message")) {
      const joinSql = tableNames.has("session")
        ? "LEFT JOIN session s ON s.id = m.session_id"
        : tableNames.has("session_v2")
          ? "LEFT JOIN session_v2 s ON s.id = m.session_id"
          : "";
      const selectExtra = joinSql ? ", s.directory AS directory, s.model AS session_model" : "";
      const rows = db
        .prepare(
          `SELECT m.id, m.session_id, m.time_created, m.time_updated, m.data${selectExtra} ` +
            `FROM message m ${joinSql} ` +
            `WHERE m.time_updated >= ? AND m.time_created < ?`,
        )
        .all(sqlStartMs, sqlEndMs) as RawMsgRow[];
      ingestRows(rows, true);
    }

    return out;
  } catch (err) {
    if (!openCodeReadErrorLogged) {
      openCodeReadErrorLogged = true;
      console.warn("[UsageCollector] Failed to read OpenCode SQLite usage:", err);
    }
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close errors
    }
  }
}

function uniqueRealDirs(dirs: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of dirs) {
    if (!raw?.trim()) continue;
    let key = path.normalize(raw.trim());
    try {
      key = fs.realpathSync(key);
    } catch {
      // keep normalized path when dir doesn't exist yet
    }
    if (!seen.has(key)) {
      seen.add(key);
      out.push(raw.trim());
    }
  }
  return out;
}

export function findClaudeJsonlFiles(extraClaudeDirs: readonly string[] = []): string[] {
  const resolved = accountUsageDirsResolver?.().claude ?? [];
  const claudeDirs = uniqueRealDirs([
    path.join(os.homedir(), ".claude"),
    ...resolved,
    ...extraClaudeDirs,
  ]);
  const files: string[] = [];
  const seenFiles = new Set<string>();

  for (const claudeDir of claudeDirs) {
    const projectsDir = path.join(claudeDir, "projects");
    const found: string[] = [];
    if (fs.existsSync(projectsDir)) {
      collectJsonlRecursive(projectsDir, found);
    }
    try {
      const rootJsonls = fs.readdirSync(claudeDir).filter((f) => f.endsWith(".jsonl"));
      for (const f of rootJsonls) found.push(path.join(claudeDir, f));
    } catch { /* skip */ }

    for (const f of found) {
      if (!seenFiles.has(f)) {
        seenFiles.add(f);
        files.push(f);
      }
    }
  }

  return files;
}

export function findCodexJsonlFiles(extraCodexDirs: readonly string[] = []): string[] {
  const resolved = accountUsageDirsResolver?.().codex ?? [];
  const codexDirs = uniqueRealDirs([
    path.join(os.homedir(), ".codex"),
    ...resolved,
    ...extraCodexDirs,
  ]);
  const files: string[] = [];
  const seenFiles = new Set<string>();
  const addFile = (f: string) => {
    if (!seenFiles.has(f)) {
      seenFiles.add(f);
      files.push(f);
    }
  };

  for (const codexDir of codexDirs) {
    // Active sessions: <codexDir>/sessions/YYYY/MM/DD/*.jsonl
    const sessionsDir = path.join(codexDir, "sessions");
    if (fs.existsSync(sessionsDir)) {
      try {
        const years = fs.readdirSync(sessionsDir);
        for (const y of years) {
          const yDir = path.join(sessionsDir, y);
          try {
            const months = fs.readdirSync(yDir);
            for (const m of months) {
              const mDir = path.join(yDir, m);
              try {
                const days = fs.readdirSync(mDir);
                for (const d of days) {
                  const dDir = path.join(mDir, d);
                  try {
                    const jsonls = fs.readdirSync(dDir).filter((f) => f.endsWith(".jsonl"));
                    for (const f of jsonls) addFile(path.join(dDir, f));
                  } catch { /* skip */ }
                }
              } catch { /* skip */ }
            }
          } catch { /* skip */ }
        }
      } catch { /* skip */ }
    }

    // Archived sessions: <codexDir>/archived_sessions/*.jsonl
    const archivedDir = path.join(codexDir, "archived_sessions");
    if (fs.existsSync(archivedDir)) {
      try {
        const jsonls = fs.readdirSync(archivedDir).filter((f) => f.endsWith(".jsonl"));
        for (const f of jsonls) addFile(path.join(archivedDir, f));
      } catch { /* skip */ }
    }
  }

  return files;
}

export function findKimiSessionFiles(): Array<{ sessionId: string; filePath: string }> {
  const home = os.homedir();
  const sessionsRoot = path.join(home, ".kimi", "sessions");
  const results: Array<{ sessionId: string; filePath: string }> = [];
  if (!fs.existsSync(sessionsRoot)) {
    return results;
  }

  try {
    const hashDirs = fs.readdirSync(sessionsRoot);
    for (const hashDir of hashDirs) {
      const fullHashDir = path.join(sessionsRoot, hashDir);
      try {
        const stat = fs.statSync(fullHashDir);
        if (!stat.isDirectory()) continue;
      } catch { continue; }

      let entries: string[];
      try {
        entries = fs.readdirSync(fullHashDir);
      } catch { continue; }

      for (const entry of entries) {
        const sessionDir = path.join(fullHashDir, entry);
        try {
          const s = fs.statSync(sessionDir);
          if (!s.isDirectory()) continue;
        } catch { continue; }
        const contextFile = path.join(sessionDir, "context.jsonl");
        if (fs.existsSync(contextFile)) {
          results.push({ sessionId: entry, filePath: contextFile });
        }
      }
    }
  } catch { /* skip */ }

  return results;
}

export function findKimiWireFiles(): string[] {
  const home = os.homedir();
  const sessionsRoot = path.join(home, ".kimi", "sessions");
  const files: string[] = [];
  if (!fs.existsSync(sessionsRoot)) {
    return files;
  }

  try {
    const hashDirs = fs.readdirSync(sessionsRoot);
    for (const hashDir of hashDirs) {
      const fullHashDir = path.join(sessionsRoot, hashDir);
      try {
        const stat = fs.statSync(fullHashDir);
        if (!stat.isDirectory()) continue;
      } catch { continue; }

      let entries: string[];
      try {
        entries = fs.readdirSync(fullHashDir);
      } catch { continue; }

      for (const entry of entries) {
        const sessionDir = path.join(fullHashDir, entry);
        try {
          const s = fs.statSync(sessionDir);
          if (!s.isDirectory()) continue;
        } catch { continue; }
        const wireFile = path.join(sessionDir, "wire.jsonl");
        if (fs.existsSync(wireFile)) {
          files.push(wireFile);
        }
      }
    }
  } catch { /* skip */ }

  return files;
}

function kimiScanner(
  filePath: string,
  utcStart: string,
  utcEnd: string,
): SessionScanner {
  const records: UsageRecord[] = [];
  let eventIndex = 0;

  return {
    line(line) {
      if (!line) return;
      // Only these lines carry usage; the rest (tool output, mostly) isn't worth parsing.
      if (!line.includes("StatusUpdate")) return;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line);
      } catch { return; }

      const message = getObject(obj.message);
      if (!message) return;
      if (message.type !== "StatusUpdate") return;

      const payload = getObject(message.payload);
      if (!payload) return;

      const tokenUsage = getObject(payload.token_usage);
      if (!tokenUsage) return;

      const ts = obj.timestamp;
      if (typeof ts !== "number") return;
      const tsClean = new Date(ts * 1000).toISOString().replace("Z", "").split(".")[0];
      if (tsClean < utcStart || tsClean >= utcEnd) return;

      const inputOther = (tokenUsage.input_other as number) ?? 0;
      const output = (tokenUsage.output as number) ?? 0;
      const cacheRead = (tokenUsage.input_cache_read as number) ?? 0;
      const cacheCreate = (tokenUsage.input_cache_creation as number) ?? 0;

      records.push({
        ts: tsClean,
        msgId: `${path.basename(path.dirname(filePath))}:status:${eventIndex}`,
        harness: "kimi",
        model: "kimi",
        input: inputOther,
        output,
        cacheRead,
        cacheCreate5m: cacheCreate,
        cacheCreate1h: 0,
        projectPath: "",
      });
      eventIndex += 1;
    },
    done() {
      return { records, projectPath: "" };
    },
  };
}

export function parseKimiWireFile(filePath: string, utcStart: string, utcEnd: string): ParsedSession {
  return scanWholeFile(kimiScanner, filePath, utcStart, utcEnd);
}

/**
 * agy's step logs: `brain/<conversation>/.system_generated/logs/transcript.jsonl`
 * under ~/.gemini/antigravity-cli, one per conversation (agy 1.5.25).
 */
export function findAntigravityTranscriptFiles(agyDir = path.join(os.homedir(), ".gemini", "antigravity-cli")): string[] {
  const brain = path.join(agyDir, "brain");
  const files: string[] = [];
  let entries: string[];
  try {
    entries = fs.readdirSync(brain);
  } catch {
    return files;
  }
  for (const entry of entries) {
    const filePath = path.join(brain, entry, ".system_generated", "logs", "transcript.jsonl");
    try {
      if (fs.statSync(filePath).isFile()) files.push(filePath);
    } catch { /* no step log for this conversation */ }
  }
  return files;
}

/**
 * Token counts from an agy step log. Each model call's step carries
 * `input_tokens` (uncached), `cache_read_tokens` and `output_tokens`, and
 * usually `model`; a step without one ran on the conversation's last model.
 * The folder comes from agy's summaries database beside `brain/`.
 */
function antigravityScanner(
  filePath: string,
  utcStart: string,
  utcEnd: string,
): SessionScanner {
  const conversationId = path.basename(path.resolve(filePath, "..", "..", ".."));
  const records: UsageRecord[] = [];
  let model = "antigravity";

  return {
    line(line) {
      if (!line) return;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line);
      } catch { return; }

      const stepModel = getString(obj.model);
      if (stepModel) model = stepModel;
      if (typeof obj.input_tokens !== "number" && typeof obj.output_tokens !== "number") return;

      const at = getString(obj.created_at);
      if (!at) return;
      const tsClean = at.replace("Z", "").split(".")[0];
      if (tsClean < utcStart || tsClean >= utcEnd) return;

      const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);
      records.push({
        ts: tsClean,
        msgId: `${conversationId}:step:${String(obj.step_index ?? records.length)}`,
        harness: "antigravity",
        model: `${ANTIGRAVITY_MODEL_PREFIX}${model}`,
        input: count(obj.input_tokens),
        output: count(obj.output_tokens),
        cacheRead: count(obj.cache_read_tokens),
        cacheCreate5m: 0,
        cacheCreate1h: 0,
        projectPath: "",
      });
    },
    done() {
      if (!records.length) return { records, projectPath: "" };
      const summariesDb = path.resolve(filePath, "..", "..", "..", "..", "..", "conversation_summaries.db");
      const projectPath = antigravityConversationFolder(summariesDb, conversationId) ?? "";
      for (const record of records) record.projectPath = projectPath;
      return { records, projectPath };
    },
  };
}

export function parseAntigravityTranscript(filePath: string, utcStart: string, utcEnd: string): ParsedSession {
  return scanWholeFile(antigravityScanner, filePath, utcStart, utcEnd);
}

export function findWuuSessionFiles(): string[] {
  const home = os.homedir();
  const sessionsDir = path.join(home, ".wuu", "sessions");
  const files: string[] = [];
  if (!fs.existsSync(sessionsDir)) {
    return files;
  }

  try {
    const entries = fs.readdirSync(sessionsDir);
    for (const entry of entries) {
      if (!entry.endsWith(".jsonl")) continue;
      const filePath = path.join(sessionsDir, entry);
      try {
        const stat = fs.statSync(filePath);
        if (!stat.isFile()) continue;
      } catch { continue; }
      files.push(filePath);
    }
  } catch { /* skip */ }

  return files;
}

function wuuScanner(
  filePath: string,
  utcStart: string,
  utcEnd: string,
): SessionScanner {
  const records: UsageRecord[] = [];
  let eventIndex = 0;

  return {
    line(line) {
      if (!line) return;
      // Only these lines carry usage; the rest (tool output, mostly) isn't worth parsing.
      if (!line.includes("token_usage")) return;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line);
      } catch { return; }

      const role = getString(obj.role);
      const contentType = getString(obj.content);
      if (role !== "meta" || contentType !== "token_usage") return;

      const at = getString(obj.at);
      if (!at) return;
      const tsClean = at.replace("Z", "").split(".")[0];
      if (tsClean < utcStart || tsClean >= utcEnd) return;

      const inputTokens = (obj.input_tokens as number) ?? 0;
      const outputTokens = (obj.output_tokens as number) ?? 0;

      records.push({
        ts: tsClean,
        msgId: `${path.basename(filePath, ".jsonl")}:usage:${eventIndex}`,
        harness: "wuu",
        model: "wuu",
        input: inputTokens,
        output: outputTokens,
        cacheRead: 0,
        cacheCreate5m: 0,
        cacheCreate1h: 0,
        projectPath: "",
      });
      eventIndex += 1;
    },
    done() {
      return { records, projectPath: "" };
    },
  };
}

export function parseWuuSession(filePath: string, utcStart: string, utcEnd: string): ParsedSession {
  return scanWholeFile(wuuScanner, filePath, utcStart, utcEnd);
}

function claudeScanner(
  filePath: string,
  utcStart: string,
  utcEnd: string,
): SessionScanner {
  let projectPath = "";

  // Resolve project directory relative to whichever `<configDir>/projects/` holds `filePath`
  // so isolated CLAUDE_CONFIG_DIR accounts attribute projects accurately (T-105).
  const normalizedParts = path.normalize(filePath).split(path.sep);
  const projectsIdx = normalizedParts.lastIndexOf("projects");
  const topDir = projectsIdx >= 0 ? normalizedParts[projectsIdx + 1] : undefined;
  if (topDir && topDir.startsWith("-")) {
    const cleaned = topDir.replace(/(--worktrees-|-.worktrees-).*$/, "");
    projectPath = cleaned.replace(/-/g, "/");
  }

  // Deduplicate by message ID — keep only the last entry per message
  const byMsgId = new Map<string, UsageRecord>();

  return {
    line(line) {
      if (!line) return;
      // Only these lines carry usage; the rest (tool output, mostly) isn't worth parsing.
      if (!line.includes('"usage"')) return;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line);
      } catch { return; }

      const ts = obj.timestamp;
      if (typeof ts !== "string" || !ts) return;

      const msg = obj.message;
      if (!msg || typeof msg !== "object") return;
      const usage = (msg as Record<string, unknown>).usage;
      if (!usage || typeof usage !== "object") return;

      const tsClean = ts.replace("Z", "").split("+")[0];
      if (tsClean < utcStart || tsClean >= utcEnd) return;

      const u = usage as Record<string, unknown>;
      const model = ((msg as Record<string, unknown>).model as string) ?? "unknown";
      if (model.startsWith("<") || model === "unknown") return;
      const msgId = ((msg as Record<string, unknown>).id as string) ?? tsClean;

      const ccTotal = (u.cache_creation_input_tokens as number) ?? 0;
      const cacheDetail = u.cache_creation as Record<string, number> | undefined;
      const cc1h = cacheDetail?.ephemeral_1h_input_tokens ?? 0;
      // Put remainder into 5m if breakdown doesn't sum to total
      const cc5m = cacheDetail?.ephemeral_5m_input_tokens ?? Math.max(0, ccTotal - cc1h);
      const cc5mFinal = (cc5m + cc1h < ccTotal) ? ccTotal - cc1h : cc5m;

      byMsgId.set(msgId, {
        ts: tsClean,
        msgId,
        harness: "claude",
        model,
        input: (u.input_tokens as number) ?? 0,
        output: (u.output_tokens as number) ?? 0,
        cacheRead: (u.cache_read_input_tokens as number) ?? 0,
        cacheCreate5m: cc5mFinal,
        cacheCreate1h: cc1h,
        projectPath,
      });
    },
    done() {
      return { records: [...byMsgId.values()], projectPath };
    },
  };
}

export function parseClaudeSession(filePath: string, utcStart: string, utcEnd: string): ParsedSession {
  return scanWholeFile(claudeScanner, filePath, utcStart, utcEnd);
}

function codexScanner(
  filePath: string,
  utcStart: string,
  utcEnd: string,
): SessionScanner {
  let projectPath = "";

  const records: UsageRecord[] = [];
  let currentModel = "codex";
  let previousTotals:
    | {
        input: number;
        cached: number;
        output: number;
        reasoning: number;
      }
    | null = null;
  let tokenEventIndex = 0;

  return {
    line(line) {
      if (!line) return;
      // Only these lines carry usage; the rest (tool output, mostly) isn't worth parsing.
      if (!line.includes("token_count") && !line.includes("turn_context") && !line.includes("session_meta")) return;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line);
      } catch { return; }

      if (obj.type === "session_meta") {
        const payload = obj.payload as Record<string, unknown> | undefined;
        if (payload?.cwd) projectPath = payload.cwd as string;
        return;
      }

      if (obj.type === "turn_context") {
        const payload = obj.payload as Record<string, unknown> | undefined;
        if (typeof payload?.model === "string" && payload.model) {
          currentModel = payload.model;
        }
        return;
      }

      if (obj.type !== "event_msg") return;
      const payload = obj.payload as Record<string, unknown> | undefined;
      if (!payload || payload.type !== "token_count") return;

      const ts = obj.timestamp;
      if (typeof ts !== "string" || !ts) return;
      const tsClean = ts.replace("Z", "").split("+")[0];
      if (tsClean < utcStart || tsClean >= utcEnd) return;

      const info = payload.info as Record<string, unknown> | null;
      if (!info) return;

      const lastUsage = info.last_token_usage as Record<string, number> | undefined;
      const totalUsage = info.total_token_usage as Record<string, number> | undefined;
      if (!lastUsage && !totalUsage) return;

      let inputTotal = 0;
      let cachedInput = 0;
      let outputTokens = 0;
      let reasoningOutputTokens = 0;

      if (lastUsage) {
        inputTotal = lastUsage.input_tokens ?? 0;
        cachedInput = lastUsage.cached_input_tokens ?? 0;
        outputTokens = lastUsage.output_tokens ?? 0;
        reasoningOutputTokens = lastUsage.reasoning_output_tokens ?? 0;
      } else if (totalUsage) {
        const nextTotals = {
          input: totalUsage.input_tokens ?? 0,
          cached: totalUsage.cached_input_tokens ?? 0,
          output: totalUsage.output_tokens ?? 0,
          reasoning: totalUsage.reasoning_output_tokens ?? 0,
        };
        if (previousTotals) {
          inputTotal = Math.max(0, nextTotals.input - previousTotals.input);
          cachedInput = Math.max(0, nextTotals.cached - previousTotals.cached);
          outputTokens = Math.max(0, nextTotals.output - previousTotals.output);
          reasoningOutputTokens = Math.max(
            0,
            nextTotals.reasoning - previousTotals.reasoning,
          );
        } else {
          inputTotal = nextTotals.input;
          cachedInput = nextTotals.cached;
          outputTokens = nextTotals.output;
          reasoningOutputTokens = nextTotals.reasoning;
        }
      }

      if (totalUsage) {
        previousTotals = {
          input: totalUsage.input_tokens ?? 0,
          cached: totalUsage.cached_input_tokens ?? 0,
          output: totalUsage.output_tokens ?? 0,
          reasoning: totalUsage.reasoning_output_tokens ?? 0,
        };
      }

      if (tsClean < utcStart || tsClean >= utcEnd) return;

      records.push({
        ts: tsClean,
        msgId: `${path.basename(filePath)}:token:${tokenEventIndex}`,
        harness: "codex",
        model: currentModel,
        input: Math.max(0, inputTotal - cachedInput),
        // Reasoning output is billed as output usage for cost accounting.
        output: outputTokens + reasoningOutputTokens,
        cacheRead: cachedInput,
        cacheCreate5m: 0,
        cacheCreate1h: 0,
        projectPath,
      });
      tokenEventIndex += 1;
    },
    done() {
      return { records, projectPath };
    },
  };
}

export function parseCodexSession(filePath: string, utcStart: string, utcEnd: string): ParsedSession {
  return scanWholeFile(codexScanner, filePath, utcStart, utcEnd);
}

/**
 * Aggregates rich daily agent activity across the provided file sources with
 * global `(harness, msgId)` deduplication so overlapping/cloned/forked session
 * files never double-count tokens, cost, turns, or phantom parallel agents.
 */
export async function aggregateRichAgentActivityFromSources(params: {
  fileSources: ReadonlyArray<{
    files: string[];
    parser: SessionParser;
  }>;
  utcStart: string;
  utcEnd: string;
  startDateStr: string;
  diskCache?: HeatmapDiskCache;
  livePaths?: Set<string>;
  openCodeRecords?: readonly UsageRecord[];
}): Promise<{
  result: Record<string, RichDailyAgentBucket>;
  reusedFiles: number;
  parsedFiles: number;
  cacheDirty: boolean;
}> {
  const { fileSources, utcStart, utcEnd, startDateStr, diskCache, livePaths, openCodeRecords = [] } = params;
  const result: Record<string, RichDailyAgentBucket> = {};
  const seenRecordKeys = new Set<string>();
  let reusedFiles = 0;
  let parsedFiles = 0;
  let cacheDirty = false;

  const mergeEntryWithDedup = async (
    filePath: string,
    entry: HeatmapFileCacheEntry,
    parser: SessionParser,
  ) => {
    if (!entry.msgIds || entry.msgIds.length === 0) return;
    let overlapCount = 0;
    const overlapHash = createHash("sha1");
    for (const id of entry.msgIds) {
      if (!seenRecordKeys.has(`${entry.harness}:${id}`)) continue;
      overlapCount += 1;
      overlapHash.update(id).update("\0");
    }
    if (overlapCount === entry.msgIds.length) {
      // Entire file was already accounted for (e.g. cloned folder / exact duplicate).
      return;
    }
    if (overlapCount === 0) {
      for (const id of entry.msgIds) {
        seenRecordKeys.add(`${entry.harness}:${id}`);
      }
      mergeRichAgentDays(result, entry.days, 1);
      return;
    }
    // Partial overlap (e.g. a forked or resumed session that copied earlier messages): count only
    // what's new here. Which messages were copied rarely changes, so the answer is kept with the file.
    const sig = overlapHash.digest("hex");
    if (entry.overlap?.sig !== sig) {
      const { records } = await parser(filePath, utcStart, utcEnd, entry);
      const isDuplicate = (r: UsageRecord) => seenRecordKeys.has(`${resolveUsageHarness(r)}:${r.msgId}`);
      const unique = new Map<string, UsageRecord>();
      for (const r of records) if (!isDuplicate(r) && !unique.has(r.msgId)) unique.set(r.msgId, r);
      entry.overlap = { sig, days: buildDaysFromRecords([...unique.values()]) };
      cacheDirty = true;
    }
    for (const id of entry.msgIds) seenRecordKeys.add(`${entry.harness}:${id}`);
    mergeRichAgentDays(result, entry.overlap.days, 1);
  };

  const breathe = createYielder();
  for (const source of fileSources) {
    for (let i = 0; i < source.files.length; i++) {
      await breathe();
      const f = source.files[i];
      let stat: fs.Stats;
      try {
        stat = fs.statSync(f);
        livePaths?.add(f);
        const mtimeDate = toLocalDateString(new Date(stat.mtimeMs));
        if (mtimeDate < startDateStr) continue;
      } catch {
        continue;
      }

      const cached = diskCache?.files[f];
      if (
        cached &&
        cached.mtimeMs === stat.mtimeMs &&
        cached.size === stat.size &&
        Array.isArray(cached.msgIds)
      ) {
        await mergeEntryWithDedup(f, cached, source.parser);
        reusedFiles += 1;
        continue;
      }

      const entry = await buildHeatmapEntry(
        f,
        source.parser,
        utcStart,
        utcEnd,
        stat,
      );
      if (diskCache) {
        diskCache.files[f] = entry;
        cacheDirty = true;
      }
      await mergeEntryWithDedup(f, entry, source.parser);
      parsedFiles += 1;
    }
  }

  // Merge OpenCode read-only SQLite usage (no credential tables touched).
  if (openCodeRecords.length > 0) {
    const ocBySessionDay = new Map<
      string,
      { dateStr: string; tsList: number[]; tokens: number; cost: number; turns: number; models: Record<string, { tokens: number; cost: number }> }
    >();
    for (const r of openCodeRecords) {
      const recKey = `${resolveUsageHarness(r)}:${r.msgId}`;
      if (seenRecordKeys.has(recKey)) continue;
      seenRecordKeys.add(recKey);
      const dateStr = localDateFromUtcTimestamp(r.ts);
      if (dateStr < startDateStr) continue;
      const sid = r.sessionId || r.msgId;
      const key = `${dateStr}::${sid}`;
      let entry = ocBySessionDay.get(key);
      if (!entry) {
        entry = { dateStr, tsList: [], tokens: 0, cost: 0, turns: 0, models: {} };
        ocBySessionDay.set(key, entry);
      }
      const tokens =
        r.input + r.output + r.cacheRead + r.cacheCreate5m + r.cacheCreate1h;
      const cost = recordCost(r);
      entry.tokens += tokens;
      entry.cost += cost;
      entry.turns += 1;
      const m = entry.models[r.model];
      if (m) {
        m.tokens += tokens;
        m.cost += cost;
      } else {
        entry.models[r.model] = { tokens, cost };
      }
      const tsMs = Date.parse(r.ts.endsWith("Z") ? r.ts : `${r.ts}Z`);
      if (Number.isFinite(tsMs) && tsMs > 0) entry.tsList.push(tsMs);
    }
    for (const entry of ocBySessionDay.values()) {
      const spans = estimateSessionSpans(entry.tsList);
      mergeRichAgentDays(
        result,
        {
          [entry.dateStr]: {
            tokens: entry.tokens,
            cost: entry.cost,
            turns: entry.turns,
            activeMs: sumSpanDurationMs(spans),
            spans: spans.map((s) => [s.startMs, s.endMs]),
            models: entry.models,
          },
        },
        1,
      );
    }
  }

  return { result, reusedFiles, parsedFiles, cacheDirty };
}

/**
 * Collect rich daily agent activity across the last `spanDays` (default 365)
 * in a single mtime-cached pass, plus read-only OpenCode usage records.
 */
async function collectRichDailyAgentActivity(
  spanDays = 365,
): Promise<Record<string, RichDailyAgentBucket>> {
  if (
    richAgentActivityCache &&
    richAgentActivityCache.spanDays === spanDays &&
    shouldReuseTimedCache(richAgentActivityCache.cachedAt, HEATMAP_CACHE_TTL_MS)
  ) {
    return richAgentActivityCache.data;
  }
  return shareInFlight(`rich:${spanDays}`, () => scanRichDailyAgentActivity(spanDays));
}

async function scanRichDailyAgentActivity(
  spanDays: number,
): Promise<Record<string, RichDailyAgentBucket>> {
  const generation = cacheGeneration;

  const today = new Date();
  const startLocal = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() - (spanDays - 1),
  );
  const endLocal = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() + 1,
  );
  const fmt = (ms: number) =>
    new Date(ms).toISOString().replace("Z", "").split(".")[0];
  const utcStart = fmt(startLocal.getTime());
  const utcEnd = fmt(endLocal.getTime());
  const startDateStr = toLocalDateString(startLocal);

  const sources = sessionFileSources();
  const diskCache = loadHeatmapDiskCache();
  try {
    const livePaths = new Set<string>();
    const startedAt = Date.now();
    const openCodeRecords = collectOpenCodeUsageRecords(utcStart, utcEnd);

    const fileSources = sources.map((source) => ({
      files: source.files,
      parser: async (filePath: string, us: string, ue: string, stat: { mtimeMs: number; size: number }) => ({
        records: await readSessionRecords(source, filePath, us, ue, stat),
      }),
    }));

    const aggregated = await aggregateRichAgentActivityFromSources({
      fileSources,
      utcStart,
      utcEnd,
      startDateStr,
      diskCache,
      livePaths,
      openCodeRecords,
    });
    const result = aggregated.result;
    let cacheDirty = aggregated.cacheDirty;
    const { reusedFiles, parsedFiles } = aggregated;

    for (const filePath of Object.keys(diskCache.files)) {
      if (!livePaths.has(filePath)) {
        delete diskCache.files[filePath];
        cacheDirty = true;
      }
    }

    if (cacheDirty) {
      try {
        saveHeatmapDiskCache(diskCache);
      } catch (err) {
        // The numbers are right either way; the next launch reads the logs again.
        console.warn("[UsageCollector] couldn't save the heatmap's file cache:", err);
      }
    }

    if (generation === cacheGeneration) richAgentActivityCache = { spanDays, data: result, cachedAt: Date.now() };
    perfLog("usage:heatmap:file-cache", {
      ms: Date.now() - startedAt,
      spanDays,
      files: Object.fromEntries(sources.map((source) => [source.harness, source.files.length])),
      openCodeRecords: openCodeRecords.length,
      reusedFiles,
      parsedFiles,
    });
    return result;
  } finally {
    // Release the parsed heatmap disk cache (which carries msgIds[] across all
    // historical session files) immediately after collection completes.
    heatmapDiskCache = null;
  }
}

/**
 * Collect heatmap data for the last 365 days in a single pass.
 * Preserves the compact `{ tokens, cost }` contract used by TokenHeatmap and cloud sync.
 */
export async function collectHeatmapData(): Promise<Record<string, { tokens: number; cost: number }>> {
  if (
    heatmapCache &&
    shouldReuseTimedCache(heatmapCache.cachedAt, HEATMAP_CACHE_TTL_MS)
  ) {
    return heatmapCache.data;
  }
  const generation = cacheGeneration;
  const rich = await collectRichDailyAgentActivity(365);
  const result: Record<string, { tokens: number; cost: number }> = {};
  for (const [dateStr, bucket] of Object.entries(rich)) {
    result[dateStr] = { tokens: bucket.tokens, cost: bucket.cost };
  }
  if (generation === cacheGeneration) heatmapCache = { data: result, cachedAt: Date.now() };
  return result;
}

function collectLocalNoteAndEpisodeDates(
  feynestDir: string,
  startDateStr: string,
  endDateStr: string,
): Record<string, number> {
  const counts: Record<string, number> = {};
  const addMtime = (mtimeMs: number) => {
    const d = toLocalDateString(new Date(mtimeMs));
    if (d < startDateStr || d > endDateStr) return;
    counts[d] = (counts[d] ?? 0) + 1;
  };

  const scanDir = (dir: string, ext: string, excludeName: string | null, depth: number) => {
    if (depth > 3) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        scanDir(full, ext, excludeName, depth + 1);
      } else if (
        entry.isFile() &&
        entry.name.endsWith(ext) &&
        entry.name !== excludeName
      ) {
        try {
          addMtime(fs.statSync(full).mtimeMs);
        } catch {
          // ignore race
        }
      }
    }
  };

  scanDir(path.join(feynestDir, "memory"), ".md", "MEMORY.md", 0);
  scanDir(path.join(feynestDir, "episodes"), ".json", null, 0);
  return counts;
}

function isoToLocalDate(iso: string | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return toLocalDateString(new Date(ms));
}

/**
 * Aggregates full-year (365-day) Workdesk Momentum activity across:
 *   1. All connected agent sessions, turns, tokens, active time & parallel peaks
 *   2. Workdesk Tasks completed & touched (from TaskStore)
 *   3. Local memory notes & workdesk episodes (read-only fs mtime scan)
 *
 * Zero extra LLM tokens; quartile-normalized across 5 lenses.
 */
export async function collectWorkdeskActivity(opts?: {
  tasks?: readonly Task[];
  feynestDir?: string;
  spanDays?: number;
  skipCache?: boolean;
}): Promise<WorkdeskActivitySummary> {
  const spanDays = opts?.spanDays ?? 365;
  if (
    !opts?.skipCache &&
    workdeskActivityCache &&
    workdeskActivityCache.spanDays === spanDays &&
    shouldReuseTimedCache(workdeskActivityCache.cachedAt, WORKDESK_ACTIVITY_CACHE_TTL_MS)
  ) {
    return workdeskActivityCache.data;
  }

  const today = new Date();
  const endDate = toLocalDateString(today);
  const startLocal = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() - (spanDays - 1),
  );
  const startDate = toLocalDateString(startLocal);

  const richAgent = await collectRichDailyAgentActivity(spanDays);
  const notesByDay = collectLocalNoteAndEpisodeDates(
    opts?.feynestDir ?? FEYNEST_DIR,
    startDate,
    endDate,
  );

  const tasksDoneByDay: Record<string, number> = {};
  const tasksTouchedByDay: Record<string, number> = {};
  if (opts?.tasks) {
    for (const task of opts.tasks) {
      if (task.closed?.as === "done") {
        const d = isoToLocalDate(task.closed.at);
        if (d && d >= startDate && d <= endDate) {
          tasksDoneByDay[d] = (tasksDoneByDay[d] ?? 0) + 1;
        }
      }
      const touchedSet = new Set<string>();
      const createdDay = isoToLocalDate(task.created);
      if (createdDay && createdDay >= startDate && createdDay <= endDate) {
        touchedSet.add(createdDay);
      }
      const reportDay = isoToLocalDate(task.report?.at);
      if (reportDay && reportDay >= startDate && reportDay <= endDate) {
        touchedSet.add(reportDay);
      }
      for (const tr of task.tries ?? []) {
        const tryDay = isoToLocalDate(tr.at);
        if (tryDay && tryDay >= startDate && tryDay <= endDate) {
          touchedSet.add(tryDay);
        }
      }
      for (const d of touchedSet) {
        tasksTouchedByDay[d] = (tasksTouchedByDay[d] ?? 0) + 1;
      }
    }
  }

  const allDateKeys = new Set<string>([
    ...Object.keys(richAgent),
    ...Object.keys(notesByDay),
    ...Object.keys(tasksDoneByDay),
    ...Object.keys(tasksTouchedByDay),
  ]);

  const sortedDates = [...allDateKeys]
    .filter((d) => d >= startDate && d <= endDate)
    .sort();

  const rawDays: WorkdeskActivityDay[] = sortedDates.map((date) => {
    const a = richAgent[date];
    const sessions = a?.sessions ?? 0;
    const turns = a?.turns ?? 0;
    const agentMs = a?.activeMs ?? 0;
    const peakAgents = a ? computePeakParallel(a.spans) : 0;
    const tokens = a?.tokens ?? 0;
    const cost = a?.cost ?? 0;
    const tasksDone = tasksDoneByDay[date] ?? 0;
    const tasksTouched = tasksTouchedByDay[date] ?? 0;
    const notesAndArtifacts = notesByDay[date] ?? 0;
    const score = computeBuilderScore({
      sessions,
      tasksDone,
      tasksTouched,
      notesAndArtifacts,
      agentMs,
      tokens,
    });
    return {
      date,
      sessions,
      turns,
      agentMs,
      peakAgents,
      tasksDone,
      tasksTouched,
      notesAndArtifacts,
      tokens,
      cost,
      score,
      levels: { all: 0, sessions: 0, tasks: 0, tokens: 0, cost: 0 },
    };
  });

  const allLevels = computeQuartileLevels(rawDays.map((d) => d.score));
  const sessionLevels = computeQuartileLevels(rawDays.map((d) => d.sessions));
  const taskLevels = computeQuartileLevels(
    rawDays.map((d) => d.tasksDone * 2 + d.tasksTouched * 0.5 + d.notesAndArtifacts * 0.5),
  );
  const tokenLevels = computeQuartileLevels(rawDays.map((d) => d.tokens));
  const costLevels = computeQuartileLevels(rawDays.map((d) => d.cost));

  const daysMap: Record<string, WorkdeskActivityDay> = {};
  const activeDates: string[] = [];
  const totals = {
    sessions: 0,
    turns: 0,
    agentMs: 0,
    peakAgents: 0,
    tasksDone: 0,
    notesAndArtifacts: 0,
    tokens: 0,
    cost: 0,
  };

  for (let i = 0; i < rawDays.length; i++) {
    const d = rawDays[i];
    d.levels = {
      all: allLevels[i],
      sessions: sessionLevels[i],
      tasks: taskLevels[i],
      tokens: tokenLevels[i],
      cost: costLevels[i],
    };
    daysMap[d.date] = d;
    if (d.score > 0) activeDates.push(d.date);
    totals.sessions += d.sessions;
    totals.turns += d.turns;
    totals.agentMs += d.agentMs;
    if (d.peakAgents > totals.peakAgents) totals.peakAgents = d.peakAgents;
    totals.tasksDone += d.tasksDone;
    totals.notesAndArtifacts += d.notesAndArtifacts;
    totals.tokens += d.tokens;
    totals.cost += d.cost;
  }

  const summary: WorkdeskActivitySummary = {
    spanDays,
    startDate,
    endDate,
    days: daysMap,
    streaks: computeWorkdeskStreaks(activeDates, endDate),
    totals,
  };

  if (!opts?.skipCache) {
    workdeskActivityCache = { spanDays, data: summary, cachedAt: Date.now() };
  }
  return summary;
}

const SHORT_MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

function formatRangeHuman(startDate: string, endDate: string): string {
  const [, sm, sd] = startDate.split("-").map(Number);
  const [, em, ed] = endDate.split("-").map(Number);
  if (sm === em) {
    return `${SHORT_MONTHS[sm - 1]} ${sd} – ${ed}`;
  }
  return `${SHORT_MONTHS[sm - 1]} ${sd} – ${SHORT_MONTHS[em - 1]} ${ed}`;
}

/**
 * Builds privacy-safe 7-day builder summary data for the "Share your week" PNG card.
 * Contains zero emails, zero project paths, and zero prompt text.
 */
export async function collectWeekShareCard(opts?: {
  tasks?: readonly Task[];
  feynestDir?: string;
  days?: number;
}): Promise<WeekShareCardData> {
  const daysInWindow = Math.max(1, Math.min(30, opts?.days ?? 7));
  const activity = await collectWorkdeskActivity({
    tasks: opts?.tasks,
    feynestDir: opts?.feynestDir,
    spanDays: 365,
  });
  const richAgent = await collectRichDailyAgentActivity(365);

  const today = new Date();
  const dates: string[] = [];
  for (let i = daysInWindow - 1; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    dates.push(toLocalDateString(d));
  }
  const startDate = dates[0];
  const endDate = dates[dates.length - 1];

  let activeDaysInWeek = 0;
  let sessions = 0;
  let turns = 0;
  let tasksDone = 0;
  let notesAndArtifacts = 0;
  let agentMs = 0;
  let peakAgents = 0;
  let tokens = 0;
  let cost = 0;
  const modelTotals = new Map<string, { tokens: number; cost: number }>();

  const dailyDots = dates.map((date) => {
    const day = activity.days[date];
    if (day && day.score > 0) {
      activeDaysInWeek += 1;
      sessions += day.sessions;
      turns += day.turns;
      tasksDone += day.tasksDone;
      notesAndArtifacts += day.notesAndArtifacts;
      agentMs += day.agentMs;
      if (day.peakAgents > peakAgents) peakAgents = day.peakAgents;
      tokens += day.tokens;
      cost += day.cost;
    }
    const richDay = richAgent[date];
    if (richDay) {
      for (const [model, stats] of Object.entries(richDay.models)) {
        const cur = modelTotals.get(model);
        if (cur) {
          cur.tokens += stats.tokens;
          cur.cost += stats.cost;
        } else {
          modelTotals.set(model, { tokens: stats.tokens, cost: stats.cost });
        }
      }
    }
    return {
      date,
      level: day?.levels.all ?? 0,
      score: day?.score ?? 0,
    };
  });

  const slices = buildWeekShareSlices(
    [...modelTotals.entries()].map(([model, s]) => ({
      model,
      tokens: s.tokens,
      cost: s.cost,
    })),
  );

  return {
    startDate,
    endDate,
    rangeLabel: formatRangeHuman(startDate, endDate),
    daysInWindow,
    activeDaysInWeek,
    streaks: activity.streaks,
    sessions,
    turns,
    tasksDone,
    notesAndArtifacts,
    agentMs,
    peakAgents,
    tokens,
    cost,
    slices,
    dailyDots,
  };
}

function tagRecords(
  records: UsageRecord[],
  filePath: string,
  sessionId: string,
): UsageRecord[] {
  for (const r of records) {
    r.sourceFile = filePath;
    if (!r.sessionId) r.sessionId = sessionId;
  }
  return records;
}

function accumulateAccountBreakdown(
  records: readonly UsageRecord[],
): AccountUsageBreakdown[] {
  const byAccount = new Map<
    string,
    { breakdown: AccountUsageBreakdown; sessionKeys: Set<string> }
  >();
  for (const r of records) {
    const attr = attributeRecord(r, r.sourceFile ?? "", r.sessionId);
    const cost = recordCost(r);
    const totalTokens =
      r.input + r.output + r.cacheRead + r.cacheCreate5m + r.cacheCreate1h;
    let entry = byAccount.get(attr.accountId);
    if (!entry) {
      entry = {
        breakdown: {
          accountId: attr.accountId,
          label: attr.label,
          harness: attr.harness,
          kind: attr.kind,
          ...(attr.email ? { email: attr.email } : {}),
          ...(attr.orgName ? { orgName: attr.orgName } : {}),
          ...(attr.planTier ? { planTier: attr.planTier } : {}),
          sessions: 0,
          calls: 0,
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheCreate5m: 0,
          cacheCreate1h: 0,
          totalTokens: 0,
          cost: 0,
        },
        sessionKeys: new Set<string>(),
      };
      byAccount.set(attr.accountId, entry);
    }
    entry.breakdown.calls += 1;
    entry.breakdown.input += r.input;
    entry.breakdown.output += r.output;
    entry.breakdown.cacheRead += r.cacheRead;
    entry.breakdown.cacheCreate5m += r.cacheCreate5m;
    entry.breakdown.cacheCreate1h += r.cacheCreate1h;
    entry.breakdown.totalTokens += totalTokens;
    entry.breakdown.cost += cost;
    entry.sessionKeys.add(r.sessionId || r.sourceFile || r.msgId);
  }
  return [...byAccount.values()]
    .map(({ breakdown, sessionKeys }) => ({
      ...breakdown,
      sessions: sessionKeys.size,
    }))
    .sort((a, b) => b.cost - a.cost);
}

const fileNameId = (filePath: string) => path.basename(filePath).replace(/\.[^.]+$/, "");

/** Every session log on this Mac, by the agent that wrote it. */
function sessionFileSources(): Array<SessionFileSource & { harness: SessionUsage["provider"]; files: string[] }> {
  return [
    { harness: "claude", files: findClaudeJsonlFiles(), scanner: claudeScanner, sessionIdOf: fileNameId },
    { harness: "codex", files: findCodexJsonlFiles(), scanner: codexScanner, sessionIdOf: fileNameId },
    { harness: "kimi", files: findKimiWireFiles(), scanner: kimiScanner, sessionIdOf: fileNameId },
    { harness: "wuu", files: findWuuSessionFiles(), scanner: wuuScanner, sessionIdOf: fileNameId },
    {
      harness: "antigravity",
      files: findAntigravityTranscriptFiles(),
      scanner: antigravityScanner,
      projectMayComeLater: true,
      // The conversation id is the folder three levels up, not the file's name.
      sessionIdOf: (filePath) => path.basename(path.resolve(filePath, "..", "..", "..")),
    },
  ];
}

/** Whether a saved summary still holds: one taken while its last day was running goes stale like today's. */
function summaryStillHolds(endDate: string, cachedAt: number): boolean {
  if (!shouldReuseUsageSummary(endDate, cachedAt)) return false;
  return (
    toLocalDateString(new Date(cachedAt)) > endDate ||
    shouldReuseTimedCache(cachedAt, TODAY_USAGE_CACHE_TTL_MS)
  );
}

/**
 * Collect usage data for a given date (local timezone).
 * Uses the machine's local timezone by default.
 * Uses setImmediate chunking to avoid blocking the main thread.
 * @param dateStr YYYY-MM-DD in local timezone
 * @param intervalHours Bucket interval in hours (default 2)
 */
export async function collectUsage(
  dateStr: string,
  intervalHours = 2,
): Promise<UsageSummary> {
  const cacheKey = `${dateStr}:${intervalHours}`;
  const cached = getBoundedLru(usageSummaryCache, cacheKey);
  if (cached && summaryStillHolds(dateStr, cached.cachedAt)) {
    return cached.summary;
  }
  return shareInFlight(`day:${cacheKey}`, () => summarizeDay(dateStr, intervalHours, cacheKey));
}

async function summarizeDay(dateStr: string, intervalHours: number, cacheKey: string): Promise<UsageSummary> {
  const generation = cacheGeneration;
  const tzOffsetHours = getLocalTzOffsetHours();
  const { utcStart, utcEnd } = dateToUtcRange(dateStr);
  const { records: allRecords, sessionPaths, perFile } = await collectUsageRecordsBetween(utcStart, utcEnd, dateStr);
  const sessionUsage: SessionUsage[] = [];
  for (const { harness, sessionId, records } of perFile) {
    const session = summarizeSessionUsage(sessionId, harness, records);
    if (session) sessionUsage.push(session);
  }

  let totalInput = 0, totalOutput = 0, totalCacheRead = 0, totalCacheCreate5m = 0, totalCacheCreate1h = 0, totalCost = 0;

  const bucketCount = 24 / intervalHours;
  const buckets: UsageBucket[] = Array.from({ length: bucketCount }, (_, i) => {
    const h = i * intervalHours;
    return {
      label: `${String(h).padStart(2, "0")}:00-${String(h + intervalHours).padStart(2, "0")}:00`,
      hourStart: h,
      input: 0, output: 0, cacheRead: 0, cacheCreate5m: 0, cacheCreate1h: 0, cost: 0, calls: 0,
    };
  });

  const projectMap = new Map<string, ProjectUsage>();
  const modelMap = new Map<string, ModelUsage>();

  for (const r of allRecords) {
    const cost = recordCost(r);

    totalInput += r.input;
    totalOutput += r.output;
    totalCacheRead += r.cacheRead;
    totalCacheCreate5m += r.cacheCreate5m;
    totalCacheCreate1h += r.cacheCreate1h;
    totalCost += cost;

    const localHour = utcToLocalHour(r.ts, tzOffsetHours);
    const bucketIdx = Math.floor(localHour / intervalHours);
    if (bucketIdx >= 0 && bucketIdx < bucketCount) {
      const b = buckets[bucketIdx];
      b.input += r.input;
      b.output += r.output;
      b.cacheRead += r.cacheRead;
      b.cacheCreate5m += r.cacheCreate5m;
      b.cacheCreate1h += r.cacheCreate1h;
      b.cost += cost;
      b.calls++;
    }

    const pKey = r.projectPath || "unknown";
    if (!projectMap.has(pKey)) {
      const name = pKey === "unknown" ? "Other" : path.basename(pKey);
      projectMap.set(pKey, { path: pKey, name, input: 0, output: 0, cacheRead: 0, cacheCreate5m: 0, cacheCreate1h: 0, cost: 0, calls: 0 });
    }
    const proj = projectMap.get(pKey)!;
    proj.input += r.input;
    proj.output += r.output;
    proj.cacheRead += r.cacheRead;
    proj.cacheCreate5m += r.cacheCreate5m;
    proj.cacheCreate1h += r.cacheCreate1h;
    proj.cost += cost;
    proj.calls++;

    if (!modelMap.has(r.model)) {
      modelMap.set(r.model, { model: r.model, input: 0, output: 0, cacheRead: 0, cacheCreate5m: 0, cacheCreate1h: 0, cost: 0, calls: 0 });
    }
    const mod = modelMap.get(r.model)!;
    mod.input += r.input;
    mod.output += r.output;
    mod.cacheRead += r.cacheRead;
    mod.cacheCreate5m += r.cacheCreate5m;
    mod.cacheCreate1h += r.cacheCreate1h;
    mod.cost += cost;
    mod.calls++;
  }

  const projects = [...projectMap.values()].sort((a, b) => b.cost - a.cost);
  const models = [...modelMap.values()].sort((a, b) => b.cost - a.cost);
  const byAccount = accumulateAccountBreakdown(allRecords);

  const summary: UsageSummary = {
    date: dateStr,
    sessions: sessionPaths.size,
    sessionUsage: sessionUsage.sort((a, b) => b.input - a.input).slice(0, SESSION_USAGE_LIMIT),
    totalInput,
    totalOutput,
    totalCacheRead,
    totalCacheCreate5m,
    totalCacheCreate1h,
    totalCost,
    buckets,
    projects,
    models,
    byAccount,
  };
  if (generation === cacheGeneration) {
    setBoundedLru(
      usageSummaryCache,
      cacheKey,
      { summary, cachedAt: Date.now() },
      USAGE_SUMMARY_CACHE_MAX,
    );
  }
  return summary;
}

interface CollectedRecords {
  records: UsageRecord[];
  sessionPaths: Set<string>;
  perFile: Array<{ harness: SessionUsage["provider"]; sessionId: string; records: UsageRecord[] }>;
}

async function collectUsageRecordsBetween(
  utcStart: string,
  utcEnd: string,
  startDate: string,
): Promise<CollectedRecords> {
  const rawRecords: UsageRecord[] = [];
  const sessionPaths = new Set<string>();
  const perFile: CollectedRecords["perFile"] = [];
  const breathe = createYielder();

  for (const source of sessionFileSources()) {
    for (const filePath of source.files) {
      await breathe();
      let stat: fs.Stats;
      try {
        stat = fs.statSync(filePath);
      } catch { continue; }
      // Last written before the range began, so nothing in it can count.
      if (toLocalDateString(new Date(stat.mtimeMs)) < startDate) continue;

      const records = await readSessionRecords(source, filePath, utcStart, utcEnd, stat);
      if (records.length === 0) continue;
      for (const r of records) rawRecords.push(r);
      sessionPaths.add(filePath);
      perFile.push({ harness: source.harness, sessionId: source.sessionIdOf(filePath), records });
    }
  }

  for (const r of collectOpenCodeUsageRecords(utcStart, utcEnd)) {
    rawRecords.push(r);
    sessionPaths.add(`opencode:${r.sessionId ?? r.msgId}`);
  }

  // Global cross-folder deduplication on (harness, msgId) (T-105 Phase 2)
  return { records: dedupeUsageRecords(rawRecords), sessionPaths, perFile };
}

function collectUsageRecordsInRange(startDate: string, endDate: string): Promise<CollectedRecords> {
  const { utcStart, utcEnd } = dateRangeToUtcRange(startDate, endDate);
  return shareInFlight(`records:${startDate}:${endDate}`, () =>
    collectUsageRecordsBetween(utcStart, utcEnd, startDate),
  );
}

function makeEmptyRangeDay(date: string): UsageRangeDay {
  return {
    date,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheCreate5m: 0,
    cacheCreate1h: 0,
    cost: 0,
    calls: 0,
  };
}

function enumerateLocalDates(startDate: string, endDate: string): string[] {
  const start = new Date(`${startDate}T00:00:00`);
  const end = new Date(`${endDate}T00:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return [];
  const dates: string[] = [];
  for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    dates.push(toLocalDateString(d));
  }
  return dates;
}

export async function collectUsageRange(
  startDate: string,
  endDate: string,
): Promise<UsageRangeSummary> {
  const cacheKey = `${startDate}:${endDate}`;
  const cached = getBoundedLru(usageRangeSummaryCache, cacheKey);
  if (cached && summaryStillHolds(endDate, cached.cachedAt)) {
    return cached.summary;
  }
  return shareInFlight(`range:${cacheKey}`, () => summarizeRange(startDate, endDate, cacheKey));
}

async function summarizeRange(startDate: string, endDate: string, cacheKey: string): Promise<UsageRangeSummary> {
  const generation = cacheGeneration;

  const dates = enumerateLocalDates(startDate, endDate);
  if (dates.length === 0 || startDate > endDate) {
    return {
      startDate,
      endDate,
      days: [],
      sessions: 0,
      totalInput: 0,
      totalOutput: 0,
      totalCacheRead: 0,
      totalCacheCreate5m: 0,
      totalCacheCreate1h: 0,
      totalCost: 0,
      projects: [],
      models: [],
      byAccount: [],
    };
  }

  const tzOffsetHours = getLocalTzOffsetHours();
  const { records, sessionPaths } = await collectUsageRecordsInRange(
    startDate,
    endDate,
  );
  const dayMap = new Map(dates.map((date) => [date, makeEmptyRangeDay(date)]));
  const projectMap = new Map<string, ProjectUsage>();
  const modelMap = new Map<string, ModelUsage>();
  let totalInput = 0;
  let totalOutput = 0;
  let totalCacheRead = 0;
  let totalCacheCreate5m = 0;
  let totalCacheCreate1h = 0;
  let totalCost = 0;

  for (const record of records) {
    const cost = recordCost(record);
    const date = localDateFromUtcTimestamp(record.ts);
    const day = dayMap.get(date);
    if (day) {
      day.input += record.input;
      day.output += record.output;
      day.cacheRead += record.cacheRead;
      day.cacheCreate5m += record.cacheCreate5m;
      day.cacheCreate1h += record.cacheCreate1h;
      day.cost += cost;
      day.calls += 1;
    }

    totalInput += record.input;
    totalOutput += record.output;
    totalCacheRead += record.cacheRead;
    totalCacheCreate5m += record.cacheCreate5m;
    totalCacheCreate1h += record.cacheCreate1h;
    totalCost += cost;

    const projectKey = record.projectPath || "unknown";
    if (!projectMap.has(projectKey)) {
      projectMap.set(projectKey, {
        path: projectKey,
        name: projectKey === "unknown" ? "Other" : path.basename(projectKey),
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheCreate5m: 0,
        cacheCreate1h: 0,
        cost: 0,
        calls: 0,
      });
    }
    const project = projectMap.get(projectKey)!;
    project.input += record.input;
    project.output += record.output;
    project.cacheRead += record.cacheRead;
    project.cacheCreate5m += record.cacheCreate5m;
    project.cacheCreate1h += record.cacheCreate1h;
    project.cost += cost;
    project.calls += 1;

    if (!modelMap.has(record.model)) {
      modelMap.set(record.model, {
        model: record.model,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheCreate5m: 0,
        cacheCreate1h: 0,
        cost: 0,
        calls: 0,
      });
    }
    const model = modelMap.get(record.model)!;
    model.input += record.input;
    model.output += record.output;
    model.cacheRead += record.cacheRead;
    model.cacheCreate5m += record.cacheCreate5m;
    model.cacheCreate1h += record.cacheCreate1h;
    model.cost += cost;
    model.calls += 1;
  }

  const summary: UsageRangeSummary = {
    startDate,
    endDate,
    days: [...dayMap.values()],
    sessions: sessionPaths.size,
    totalInput,
    totalOutput,
    totalCacheRead,
    totalCacheCreate5m,
    totalCacheCreate1h,
    totalCost,
    projects: [...projectMap.values()].sort((a, b) => b.cost - a.cost),
    models: [...modelMap.values()].sort((a, b) => b.cost - a.cost),
    byAccount: accumulateAccountBreakdown(records),
  };
  if (generation === cacheGeneration) {
    setBoundedLru(
      usageRangeSummaryCache,
      cacheKey,
      { summary, cachedAt: Date.now() },
      USAGE_RANGE_SUMMARY_CACHE_MAX,
    );
  }
  return summary;
}

/**
 * Builds rich multi-account analytics (Account breakdown, Account x Project,
 * Account x Model, daily series by account, subscription API-equivalent vs
 * real API spend) with optional in-memory accountId and projectPath filters.
 */
export async function collectAccountAnalytics(input: {
  startDate: string;
  endDate: string;
  accountId?: string | null;
  projectPath?: string | null;
  forecasts?: TimeToLimitForecast[];
  throttleEvents?: AccountEventRecord[];
  /** Optional injected records for deterministic unit testing. */
  recordsOverride?: readonly UsageRecord[];
}): Promise<AccountAnalyticsSummary> {
  const { startDate, endDate } = input;
  const filterAccountId = input.accountId?.trim() || null;
  const filterProjectPath = input.projectPath?.trim() || null;
  const dates = enumerateLocalDates(startDate, endDate);
  const tzOffsetHours = getLocalTzOffsetHours();

  const allRecords = input.recordsOverride
    ? dedupeUsageRecords(input.recordsOverride)
    : (await collectUsageRecordsInRange(startDate, endDate)).records;

  const accountMap = new Map<
    string,
    { breakdown: AccountUsageBreakdown; sessionKeys: Set<string> }
  >();
  const projectCellMap = new Map<string, AccountProjectCell>();
  const modelCellMap = new Map<string, AccountModelCell>();
  const dailyMap = new Map<
    string,
    {
      date: string;
      totalTokens: number;
      totalCost: number;
      byAccount: Record<string, { tokens: number; cost: number; calls: number }>;
    }
  >(
    dates.map((date) => [
      date,
      { date, totalTokens: 0, totalCost: 0, byAccount: {} },
    ]),
  );

  const totalSessions = new Set<string>();
  const sessionTimestamps = new Map<string, number[]>();
  let totalCalls = 0;
  let totalTokens = 0;
  let subscriptionApiEquivalentUsd = 0;
  let apiRealSpendUsd = 0;
  let unattributedApiEquivalentUsd = 0;

  for (const record of allRecords) {
    const attr = attributeRecord(record, record.sourceFile ?? "", record.sessionId);
    if (filterAccountId && attr.accountId !== filterAccountId) continue;
    const projectKey = record.projectPath || "unknown";
    if (filterProjectPath && projectKey !== filterProjectPath) continue;

    const cost = recordCost(record);
    const recTokens =
      record.input +
      record.output +
      record.cacheRead +
      record.cacheCreate5m +
      record.cacheCreate1h;
    const sessionKey = `${attr.accountId}:${record.sessionId || record.sourceFile || record.msgId}`;

    totalSessions.add(sessionKey);
    const tsMs = Date.parse(record.ts.endsWith("Z") ? record.ts : `${record.ts}Z`);
    if (Number.isFinite(tsMs) && tsMs > 0) {
      let arr = sessionTimestamps.get(sessionKey);
      if (!arr) {
        arr = [];
        sessionTimestamps.set(sessionKey, arr);
      }
      arr.push(tsMs);
    }
    totalCalls += 1;
    totalTokens += recTokens;
    if (attr.kind === "api_connection") {
      apiRealSpendUsd += cost;
    } else if (attr.kind === "subscription") {
      subscriptionApiEquivalentUsd += cost;
    } else {
      unattributedApiEquivalentUsd += cost;
    }

    let acctEntry = accountMap.get(attr.accountId);
    if (!acctEntry) {
      acctEntry = {
        breakdown: {
          accountId: attr.accountId,
          label: attr.label,
          harness: attr.harness,
          kind: attr.kind,
          ...(attr.email ? { email: attr.email } : {}),
          ...(attr.orgName ? { orgName: attr.orgName } : {}),
          ...(attr.planTier ? { planTier: attr.planTier } : {}),
          sessions: 0,
          calls: 0,
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheCreate5m: 0,
          cacheCreate1h: 0,
          totalTokens: 0,
          cost: 0,
        },
        sessionKeys: new Set<string>(),
      };
      accountMap.set(attr.accountId, acctEntry);
    }
    acctEntry.breakdown.calls += 1;
    acctEntry.breakdown.input += record.input;
    acctEntry.breakdown.output += record.output;
    acctEntry.breakdown.cacheRead += record.cacheRead;
    acctEntry.breakdown.cacheCreate5m += record.cacheCreate5m;
    acctEntry.breakdown.cacheCreate1h += record.cacheCreate1h;
    acctEntry.breakdown.totalTokens += recTokens;
    acctEntry.breakdown.cost += cost;
    acctEntry.sessionKeys.add(sessionKey);

    const apKey = `${attr.accountId}::${projectKey}`;
    let projCell = projectCellMap.get(apKey);
    if (!projCell) {
      projCell = {
        accountId: attr.accountId,
        accountLabel: attr.label,
        harness: attr.harness,
        kind: attr.kind,
        projectPath: projectKey,
        projectName: projectKey === "unknown" ? "Other" : path.basename(projectKey),
        calls: 0,
        totalTokens: 0,
        cost: 0,
      };
      projectCellMap.set(apKey, projCell);
    }
    projCell.calls += 1;
    projCell.totalTokens += recTokens;
    projCell.cost += cost;

    const amKey = `${attr.accountId}::${record.model}`;
    let modelCell = modelCellMap.get(amKey);
    if (!modelCell) {
      modelCell = {
        accountId: attr.accountId,
        accountLabel: attr.label,
        harness: attr.harness,
        kind: attr.kind,
        model: record.model,
        calls: 0,
        totalTokens: 0,
        cost: 0,
      };
      modelCellMap.set(amKey, modelCell);
    }
    modelCell.calls += 1;
    modelCell.totalTokens += recTokens;
    modelCell.cost += cost;

    const localDate = localDateFromUtcTimestamp(record.ts, tzOffsetHours);
    const dayBucket = dailyMap.get(localDate);
    if (dayBucket) {
      dayBucket.totalTokens += recTokens;
      dayBucket.totalCost += cost;
      const cell = dayBucket.byAccount[attr.accountId] ?? {
        tokens: 0,
        cost: 0,
        calls: 0,
      };
      cell.tokens += recTokens;
      cell.cost += cost;
      cell.calls += 1;
      dayBucket.byAccount[attr.accountId] = cell;
    }
  }

  const accounts = [...accountMap.values()]
    .map(({ breakdown, sessionKeys }) => ({
      ...breakdown,
      sessions: sessionKeys.size,
    }))
    .sort((a, b) => b.cost - a.cost);

  const allSessionSpans: TimeSpan[] = [];
  for (const tsList of sessionTimestamps.values()) {
    allSessionSpans.push(...estimateSessionSpans(tsList));
  }
  const activeAgentMs = sumSpanDurationMs(allSessionSpans);
  const peakParallelAgents = computePeakParallel(allSessionSpans);

  return {
    startDate,
    endDate,
    filterAccountId,
    filterProjectPath,
    totalSessions: totalSessions.size,
    totalCalls,
    totalTokens,
    activeAgentMs,
    peakParallelAgents,
    subscriptionApiEquivalentUsd,
    apiRealSpendUsd,
    unattributedApiEquivalentUsd,
    accounts,
    accountProjects: [...projectCellMap.values()].sort((a, b) => b.cost - a.cost),
    accountModels: [...modelCellMap.values()].sort((a, b) => b.cost - a.cost),
    forecasts: input.forecasts ?? [],
    throttleEvents: input.throttleEvents ?? [],
    dailyByAccount: [...dailyMap.values()],
  };
}

/**
 * Lightweight boot prewarm: computes only today's usage summary and immediately
 * releases temporary per-file UsageRecord arrays so startup never pins 365 days
 * of parsed logs in main-process V8 heap.
 */
export async function prewarmUsage(now: Date = new Date()): Promise<void> {
  const startedAt = Date.now();
  const today = toLocalDateString(now);
  try {
    await collectUsage(today);
  } catch (err) {
    console.warn("[UsageCollector] couldn't read usage ahead of time:", err);
  } finally {
    clearUsageFileCache();
  }
  perfLog("usage:prewarm", { ms: Date.now() - startedAt, ...usageFileCacheStats() });
}
