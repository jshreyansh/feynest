import { execFile } from "node:child_process";
import os from "node:os";
import { promisify } from "node:util";

import type { AntigravityQuotaFetchResult, AntigravityQuotaGroup } from "../src/types/index.ts";
import { hasAntigravityAuthFiles } from "./accounts/account-inspector.ts";

/**
 * Antigravity's quota, from `agy usage --json` (agy 1.5.25). It is not a
 * model turn and spends nothing. agy reports groups of models that share
 * limits ("Gemini Models", "Claude and GPT models"), each with a 5-hour and
 * a weekly bucket giving the fraction *remaining*; Feynest's bars show the
 * fraction used, as for Claude and Codex.
 */

const AGY_TIMEOUT_MS = 15_000;
const execFileAsync = promisify(execFile);

interface AgyBucket {
  window?: unknown;
  remaining_fraction?: unknown;
  reset_time?: unknown;
}

function toWindow(bucket: AgyBucket | undefined): { utilization: number; resetsAt: string } | null {
  if (typeof bucket?.remaining_fraction !== "number" || !Number.isFinite(bucket.remaining_fraction)) return null;
  const utilization = Math.max(0, Math.min(1, 1 - bucket.remaining_fraction));
  if (typeof bucket.reset_time === "string" && !Number.isNaN(Date.parse(bucket.reset_time))) {
    return { utilization, resetsAt: bucket.reset_time };
  }
  // When a rolling window is 100% remaining (0% used), `agy usage --json` omits `reset_time`.
  if (utilization === 0) {
    return { utilization: 0, resetsAt: "" };
  }
  return null;
}

/** The groups in agy's `usage --json` reply that have both a 5-hour and a weekly bucket. */
export function parseAntigravityUsage(stdout: string, now = Date.now()): AntigravityQuotaGroup[] | null {
  let reply: unknown;
  try {
    reply = JSON.parse(stdout.trim());
  } catch {
    return null;
  }
  const command = (reply as { status?: unknown; command?: { name?: unknown; data?: { groups?: unknown } } } | null);
  if (command?.status !== "SUCCESS" || command.command?.name !== "usage") return null;
  const groups = command.command.data?.groups;
  if (!Array.isArray(groups)) return null;
  const result: AntigravityQuotaGroup[] = [];
  for (const group of groups as Array<{ name?: unknown; buckets?: unknown }>) {
    if (typeof group?.name !== "string" || !Array.isArray(group.buckets)) continue;
    const buckets = group.buckets as AgyBucket[];
    const fiveHour = toWindow(buckets.find((b) => b?.window === "5h"));
    const sevenDay = toWindow(buckets.find((b) => b?.window === "weekly"));
    if (!fiveHour || !sevenDay) continue;
    result.push({ name: group.name, quota: { fiveHour, sevenDay, fetchedAt: now } });
  }
  return result.length > 0 ? result : null;
}

export interface FetchAntigravityQuotaOptions {
  /** Isolated vault HOME for checking an inactive Antigravity slot without touching live `~/.gemini`. */
  homeDir?: string;
  baseEnv?: Record<string, string | undefined>;
}

export async function fetchAntigravityQuota(
  command = "agy",
  options?: FetchAntigravityQuotaOptions,
): Promise<AntigravityQuotaFetchResult> {
  try {
    // agy is usually in ~/.local/bin, which only the login shell's PATH has.
    const baseEnv =
      options?.baseEnv ??
      (await (await import("./pty-launch.ts")).getLoginShellEnv());
    const env = Object.fromEntries(
      Object.entries(baseEnv).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    );
    if (options?.homeDir?.trim()) {
      env.HOME = options.homeDir.trim();
      // Vault slots have no macOS Login Keychain; force file-backed token storage so
      // `agy usage --json` reads strictly from `<vaultHome>/.gemini/antigravity-cli/`.
      env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = "1";
    } else {
      const liveHome = env.HOME || os.homedir();
      if (hasAntigravityAuthFiles(liveHome)) {
        env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = "1";
      }
    }
    const { stdout } = await execFileAsync(command, ["usage", "--json"], {
      encoding: "utf-8",
      env,
      timeout: AGY_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    const groups = parseAntigravityUsage(stdout);
    return groups ? { ok: true, groups } : { ok: false, rateLimited: false };
  } catch {
    // Not installed, not signed in, or offline: the panel says it's unavailable.
    return { ok: false, rateLimited: false };
  }
}
