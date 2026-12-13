import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { QuotaData, QuotaFetchResult } from "../src/types/index.ts";

interface CodexRateLimitWindow {
  used_percent?: number;
  window_minutes?: number;
  resets_at?: number;
}

interface CodexRateLimits {
  primary?: CodexRateLimitWindow;
  secondary?: CodexRateLimitWindow;
}

const TAIL_READ_BYTES = 256 * 1024;
const FIVE_HOUR_MINUTES = 300;
const SEVEN_DAY_MINUTES = 10080;

interface CachedFileQuota {
  mtimeMs: number;
  size: number;
  quota: QuotaData | null;
}

const fileQuotaCache = new Map<string, CachedFileQuota>();

function toQuotaWindow(
  window: CodexRateLimitWindow | undefined,
  expireBeforeMs?: number,
): { utilization: number; resetsAt: string } | null {
  if (
    typeof window?.used_percent !== "number" ||
    typeof window.resets_at !== "number"
  ) {
    return null;
  }

  const resetMs = window.resets_at * 1000;
  // When checking live quotas (`expireBeforeMs` provided), a window whose reset
  // timestamp is already in the past has rolled over -> 0% used.
  const utilization =
    expireBeforeMs !== undefined && resetMs <= expireBeforeMs
      ? 0
      : Math.max(0, Math.min(1, window.used_percent / 100));

  return {
    utilization,
    resetsAt: new Date(resetMs).toISOString(),
  };
}

/**
 * Maps Codex primary/secondary windows by `window_minutes` (300 = 5h, 10080 = 7d)
 * rather than assuming primary is always 5h, and supports single-window entries.
 */
export function parseCodexQuotaFromContent(content: string, expireBeforeMs?: number): QuotaData | null {
  const lines = content.split("\n");
  const nowMs = expireBeforeMs ?? Date.now();

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line || !line.includes("rate_limits")) continue;

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }

    if (parsed.type !== "event_msg") continue;
    const payload = parsed.payload as Record<string, unknown> | undefined;
    if (payload?.type !== "token_count") continue;

    const rateLimits = payload.rate_limits as CodexRateLimits | undefined;
    if (!rateLimits) continue;

    const windows = [rateLimits.primary, rateLimits.secondary].filter(
      (w): w is CodexRateLimitWindow => Boolean(w),
    );
    let fiveHourRaw: CodexRateLimitWindow | undefined;
    let sevenDayRaw: CodexRateLimitWindow | undefined;

    for (const w of windows) {
      if (w.window_minutes === FIVE_HOUR_MINUTES) {
        fiveHourRaw = w;
      } else if (w.window_minutes === SEVEN_DAY_MINUTES) {
        sevenDayRaw = w;
      }
    }

    // Fallback to positional mapping when window_minutes isn't populated.
    if (!fiveHourRaw && !sevenDayRaw) {
      fiveHourRaw = rateLimits.primary;
      sevenDayRaw = rateLimits.secondary;
    } else if (!fiveHourRaw) {
      fiveHourRaw = windows.find((w) => w !== sevenDayRaw);
    } else if (!sevenDayRaw) {
      sevenDayRaw = windows.find((w) => w !== fiveHourRaw);
    }

    const fiveHour = toQuotaWindow(fiveHourRaw, expireBeforeMs);
    const sevenDay = toQuotaWindow(sevenDayRaw, expireBeforeMs);
    if (!fiveHour && !sevenDay) continue;

    return {
      fiveHour: fiveHour ?? { utilization: 0, resetsAt: new Date(nowMs).toISOString() },
      sevenDay: sevenDay ?? { utilization: 0, resetsAt: new Date(nowMs).toISOString() },
      fetchedAt: nowMs,
    };
  }

  return null;
}

function readTailUtf8(filePath: string, size: number): string {
  if (size <= TAIL_READ_BYTES) {
    return fs.readFileSync(filePath, "utf-8");
  }
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(TAIL_READ_BYTES);
    const bytesRead = fs.readSync(fd, buf, 0, TAIL_READ_BYTES, size - TAIL_READ_BYTES);
    return buf.subarray(0, bytesRead).toString("utf-8");
  } finally {
    fs.closeSync(fd);
  }
}

interface SessionFileEntry {
  filePath: string;
  mtimeMs: number;
  size: number;
}

function walkCodexSessionFiles(dirPath: string, files: SessionFileEntry[]): void {
  if (!fs.existsSync(dirPath)) return;

  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      walkCodexSessionFiles(fullPath, files);
      continue;
    }
    if (entry.isFile() && fullPath.endsWith(".jsonl")) {
      try {
        const stat = fs.statSync(fullPath);
        files.push({ filePath: fullPath, mtimeMs: stat.mtimeMs, size: stat.size });
      } catch {
        // skip unreadable file
      }
    }
  }
}

function listRecentCodexSessionFiles(codexHome?: string | null): SessionFileEntry[] {
  const codexDir = codexHome?.trim() || path.join(os.homedir(), ".codex");
  const files: SessionFileEntry[] = [];

  walkCodexSessionFiles(path.join(codexDir, "sessions"), files);
  walkCodexSessionFiles(path.join(codexDir, "archived_sessions"), files);

  return files.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export async function fetchCodexQuota(options?: {
  codexHome?: string | null;
  nowMs?: number;
}): Promise<QuotaFetchResult> {
  const nowMs = options?.nowMs ?? Date.now();
  const recentFiles = listRecentCodexSessionFiles(options?.codexHome).slice(0, 25);

  for (const entry of recentFiles) {
    try {
      const cached = fileQuotaCache.get(entry.filePath);
      if (cached && cached.mtimeMs === entry.mtimeMs && cached.size === entry.size) {
        if (cached.quota) {
          // Re-check expired reset windows against current time without re-reading disk.
          const fiveExpired = Date.parse(cached.quota.fiveHour.resetsAt) <= nowMs;
          const sevenExpired = Date.parse(cached.quota.sevenDay.resetsAt) <= nowMs;
          return {
            ok: true,
            data: {
              fiveHour: fiveExpired
                ? { ...cached.quota.fiveHour, utilization: 0 }
                : cached.quota.fiveHour,
              sevenDay: sevenExpired
                ? { ...cached.quota.sevenDay, utilization: 0 }
                : cached.quota.sevenDay,
              fetchedAt: nowMs,
            },
          };
        }
        continue;
      }

      const content = readTailUtf8(entry.filePath, entry.size);
      const quota = parseCodexQuotaFromContent(content, nowMs);
      fileQuotaCache.set(entry.filePath, {
        mtimeMs: entry.mtimeMs,
        size: entry.size,
        quota,
      });
      if (quota) {
        return { ok: true, data: quota };
      }
    } catch {
      // skip unreadable file
    }
  }

  return { ok: false, rateLimited: false };
}

export function clearCodexQuotaCache(): void {
  fileQuotaCache.clear();
}
