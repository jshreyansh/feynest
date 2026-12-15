import type { ChatEvent, UsageWindow } from "../../shared/chat-events";
import { FEYNEST_MCP_SERVER_NAME } from "../../shared/agent-adapters";
import type { AntigravityQuotaFetchResult, AntigravityQuotaGroup } from "../../src/types";
import type { ChatDriver, DriverOptions } from "./drivers";
import { startAcpDriver } from "./acp-driver";
import { acpAllowKey, acpFullAccessAllows, withFullAccessMode } from "./acp-policy";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { classifyFailure } from "../../shared/chat-failure";

/**
 * Antigravity (`agy acp`) chat flavor (T-91, T-95, T-97).
 *
 * Delegates all JSON-RPC, ACP v1/v2 config options, Full access, Always allow,
 * and workspace containment to `startAcpDriver` (`acp-driver.ts`), adding only
 * Antigravity-specific hooks:
 * - Native `_meta.antigravity.systemPrompt.append` when supported by `agy`.
 * - Bounded startup wait for async `feynest` MCP readiness (`antigravity-acp/mcp/*`).
 * - Zero-cost `agy usage --json` quota polling per model group.
 * - `/compact` synthetic `compacted` fallback and `withCardInput` key mapping.
 */

export { withFullAccessMode };
export const antigravityFullAccessAllows = acpFullAccessAllows;
export const antigravityAllowKey = acpAllowKey;

const QUOTA_REFRESH_MS = 5 * 60_000;
const DEFAULT_MCP_READY_TIMEOUT_MS = 3_000;
const QUOTA_ERROR_PATTERN = /quota|rate.?limit|usage limit|exhausted|too many requests|429/i;

/** Optional seams for tests and main-process quota polling. */
export interface AntigravityDriverDeps {
  fetchQuota?: () => Promise<AntigravityQuotaFetchResult>;
  now?: () => number;
  /** Max time to wait when `agy` signals async MCP loading for `feynest`. */
  mcpReadyTimeoutMs?: number;
  /** Reads agy's own log from a byte offset (T-107); the default reads the file. */
  readLog?: LogReader;
}

/** agy's log: its size now, and what was written after a byte offset. */
export interface LogReader {
  size(path: string): number;
  since(path: string, from: number): string;
}

/** At most this much of a turn's log is read: an executor error is logged as the turn fails, near the end. */
const LOG_READ_LIMIT = 256 * 1024;

const readLogFile: LogReader = {
  size: (path) => statSync(path).size,
  since: (path, from) => {
    const size = statSync(path).size;
    // A log that started again (agy truncated it) is read from its start.
    const start = Math.max(size < from ? 0 : from, size - LOG_READ_LIMIT);
    if (size <= start) return "";
    const buffer = Buffer.alloc(size - start);
    const fd = openSync(path, "r");
    try {
      readSync(fd, buffer, 0, buffer.length, start);
    } finally {
      closeSync(fd);
    }
    return buffer.toString("utf8");
  },
};

/** The log file Feynest gave this agy (`--log-file`, shared/agent-adapters.ts), from its arguments. */
export function antigravityLogFile(args: readonly string[]): string | null {
  const at = args.indexOf("--log-file");
  const path = at >= 0 ? args[at + 1] : undefined;
  return path && !path.startsWith("-") ? path : null;
}

const EXECUTOR_ERROR = /(?:agent executor error|failed to construct executor)\s*:?\s*(.*)$/i;

/**
 * What agy's log says broke its executor during a turn, or null. agy ends
 * such a turn with `end_turn` as if it went through (seen 14 Dec 2026:
 * `failed to construct executor: unknown model key …`, and 429s logged as
 * `agent executor error: … RESOURCE_EXHAUSTED`).
 */
export function antigravityTurnFailure(logText: string): string | null {
  const lines = logText.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    const match = EXECUTOR_ERROR.exec(line);
    if (!match) continue;
    const marker = /failed to construct executor/i.test(line) ? "failed to construct executor" : "agent executor error";
    const detail = match[1]?.trim();
    return detail ? `Antigravity ${marker}: ${detail}` : `Antigravity ${marker}.`;
  }
  return null;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** Whether `initialize` advertised native Antigravity `systemPrompt.append` support. */
export function supportsAntigravitySystemPromptAppend(initResult: Record<string, unknown>): boolean {
  const caps = asObject(initResult.agentCapabilities);
  const meta = asObject(caps?._meta);
  const agy = asObject(meta?.antigravity);
  const systemPrompt = asObject(agy?.systemPrompt);
  return systemPrompt?.append === true;
}

/** Whether `initialize` advertised async MCP loading that warrants a brief readiness wait. */
function supportsAsyncMcpStatus(initResult: Record<string, unknown>): boolean {
  const caps = asObject(initResult.agentCapabilities);
  const meta = asObject(caps?._meta);
  const agy = asObject(meta?.antigravity);
  return agy?.asyncMcp === true || agy?.mcpStatus === true;
}

/** Extracts `(serverName, status)` from an Antigravity MCP readiness notification/update. */
function parseMcpStatusEvent(
  payload: Record<string, unknown>,
  method?: string,
): { server: string; status: string } | null {
  if (typeof method === "string" && method.startsWith("antigravity-acp/mcp/")) {
    const server = method.slice("antigravity-acp/mcp/".length).trim();
    const params = asObject(payload.params);
    const status = typeof params?.status === "string" ? params.status : typeof params?.state === "string" ? params.state : null;
    if (server && status) return { server, status };
  }
  if (payload.sessionUpdate === "mcp_status_update") {
    const server = typeof payload.server === "string" ? payload.server : typeof payload.name === "string" ? payload.name : null;
    const status = typeof payload.status === "string" ? payload.status : typeof payload.state === "string" ? payload.state : null;
    if (server && status) return { server, status };
  }
  const meta = asObject(payload._meta);
  const mcpMeta = asObject(meta?.["antigravity-acp/mcp"]);
  if (mcpMeta) {
    const server = typeof mcpMeta.server === "string" ? mcpMeta.server : typeof mcpMeta.name === "string" ? mcpMeta.name : null;
    const status = typeof mcpMeta.status === "string" ? mcpMeta.status : typeof mcpMeta.state === "string" ? mcpMeta.state : null;
    if (server && status) return { server, status };
  }
  return null;
}

const TERMINAL_MCP_STATUSES = new Set(["ready", "connected", "error", "failed", "disabled"]);

/** Picks the quota group matching the active model and formats a chat `rate_limit` event. */
export function antigravityRateLimit(
  groups: readonly AntigravityQuotaGroup[],
  model: string | null,
): Extract<ChatEvent, { kind: "rate_limit" }> | null {
  if (groups.length === 0) return null;
  const m = (model ?? "").toLowerCase();
  const byName = (pattern: RegExp) => groups.find((g) => pattern.test(g.name));
  const picked =
    (m.includes("gemini") ? byName(/gemini/i) : undefined) ??
    (m.includes("claude") || m.includes("gpt") || /^o[134]\b/.test(m) ? byName(/claude|gpt/i) : undefined) ??
    [...groups].sort(
      (a, b) =>
        Math.max(b.quota.fiveHour.utilization, b.quota.sevenDay.utilization) -
        Math.max(a.quota.fiveHour.utilization, a.quota.sevenDay.utilization),
    )[0];
  if (!picked) return null;
  const fivePct = Math.round(picked.quota.fiveHour.utilization * 100);
  const weekPct = Math.round(picked.quota.sevenDay.utilization * 100);
  const weeklyFirst = weekPct >= 100 && fivePct < 100;
  const primary = weeklyFirst
    ? { usedPercent: weekPct, resetsAt: picked.quota.sevenDay.resetsAt, window: "seven_day" }
    : { usedPercent: fivePct, resetsAt: picked.quota.fiveHour.resetsAt, window: "five_hour" };
  const secondary = weeklyFirst
    ? { usedPercent: fivePct, resetsAt: picked.quota.fiveHour.resetsAt, window: "five_hour" }
    : { usedPercent: weekPct, resetsAt: picked.quota.sevenDay.resetsAt, window: "seven_day" };
  const maxPct = Math.max(fivePct, weekPct);
  const status = maxPct >= 100 ? "limited" : maxPct >= 80 ? "warning" : "ok";
  const fiveWindow: UsageWindow = {
    kind: "session",
    window: "five_hour",
    usedPercent: fivePct,
    resetsAt: picked.quota.fiveHour.resetsAt,
    modelGroup: picked.name,
  };
  const weekWindow: UsageWindow = {
    kind: "weekly",
    window: "seven_day",
    usedPercent: weekPct,
    resetsAt: picked.quota.sevenDay.resetsAt,
    modelGroup: picked.name,
  };
  return {
    kind: "rate_limit",
    status,
    usedPercent: primary.usedPercent,
    resetsAt: primary.resetsAt,
    window: primary.window,
    group: picked.name,
    secondary,
    windows: weeklyFirst ? [weekWindow, fiveWindow] : [fiveWindow, weekWindow],
  };
}

export const ANTIGRAVITY_WATCH_GUIDANCE =
  "Feynest worker coordination: when waiting on another agent or terminal, call `watch_node` (or pass `watch: true` to `spawn_terminal`) and end your turn — NEVER call `schedule` or sleep timers to poll workers, because an open `schedule` timer blocks this chat until it fires. Feynest wakes you automatically as soon as the worker settles.";

/** Combines Feynest's memory brief with Antigravity's watch guidance for ACP system-prompt append. */
export function antigravitySystemPromptAppend(memoryBrief?: string | null): string {
  const brief = memoryBrief?.trim();
  return brief ? `${brief}\n\n${ANTIGRAVITY_WATCH_GUIDANCE}` : ANTIGRAVITY_WATCH_GUIDANCE;
}

export function startAntigravityDriver(options: DriverOptions, deps: AntigravityDriverDeps = {}): ChatDriver {
  const now = deps.now ?? (() => Date.now());
  const mcpTimeoutMs = deps.mcpReadyTimeoutMs ?? DEFAULT_MCP_READY_TIMEOUT_MS;
  let disposed = false;
  let currentModel: string | null = null;
  let lastQuotaAt = 0;
  let lastQuotaGroups: AntigravityQuotaGroup[] | null = null;
  let quotaInFlight = false;

  let feynestMcpStatus: string | null = null;
  let resolveMcpWait: (() => void) | null = null;
  const noteMcpStatus = (server: string, status: string) => {
    if (server !== FEYNEST_MCP_SERVER_NAME) return;
    feynestMcpStatus = status;
    if (TERMINAL_MCP_STATUSES.has(status) && resolveMcpWait) {
      const done = resolveMcpWait;
      resolveMcpWait = null;
      done();
    }
  };

  const emitQuotaForModel = (groups: readonly AntigravityQuotaGroup[]) => {
    const limit = antigravityRateLimit(groups, currentModel);
    if (limit) options.emit(limit);
  };

  const refreshQuota = (force = false) => {
    if (!deps.fetchQuota || disposed || quotaInFlight) return;
    if (!force && lastQuotaAt > 0 && now() - lastQuotaAt < QUOTA_REFRESH_MS) return;
    quotaInFlight = true;
    void deps
      .fetchQuota()
      .then((res) => {
        if (disposed) return;
        lastQuotaAt = now();
        if (res.ok && res.groups.length > 0) {
          lastQuotaGroups = res.groups;
          emitQuotaForModel(res.groups);
        }
      })
      .catch((error) => {
        options.log?.(`antigravity quota check failed: ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => {
        quotaInFlight = false;
      });
  };

  // agy's own log, read from where each turn began: what broke a turn it ended as a success.
  const logPath = antigravityLogFile(options.bridgeArgs);
  const readLog = deps.readLog ?? readLogFile;
  let logOffset = 0;
  const logSize = (): number => {
    if (!logPath) return 0;
    try {
      return readLog.size(logPath);
    } catch {
      return 0;
    }
  };
  const executorFailure = (): string | null => {
    if (!logPath) return null;
    try {
      return antigravityTurnFailure(readLog.since(logPath, logOffset));
    } catch (error) {
      options.log?.(`antigravity: log ${logPath} unreadable: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  };

  return startAcpDriver(options, {
    name: "Antigravity",
    logPrefix: "antigravity",
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    underlyingModeForFullAccess: ["auto", "default"],
    defaultExitPlanMode: "default",
    normalizePayload: withCardInput,
    sessionNewExtras: (initResult, opts) => {
      const brief = opts.memoryBrief?.trim();
      if (!brief || !supportsAntigravitySystemPromptAppend(initResult)) return null;
      return { _meta: { antigravity: { systemPrompt: { append: brief } } } };
    },
    sessionLoadExtras: (initResult, opts) => {
      const brief = opts.memoryBrief?.trim();
      if (!brief || !supportsAntigravitySystemPromptAppend(initResult)) return null;
      return { _meta: { antigravity: { systemPrompt: { append: brief } } } };
    },
    onSessionUpdate: (update) => {
      const status = parseMcpStatusEvent(update);
      if (status) {
        noteMcpStatus(status.server, status.status);
        return update.sessionUpdate === "mcp_status_update";
      }
      return false;
    },
    onAgentMessage: (message) => {
      const method = typeof message.method === "string" ? message.method : undefined;
      const status = parseMcpStatusEvent(message, method);
      if (status) {
        noteMcpStatus(status.server, status.status);
        return true;
      }
      return false;
    },
    onSessionReady: async ({ initResult, settings }) => {
      currentModel = settings.model;
      refreshQuota(true);
      const shouldWaitForMcp =
        (feynestMcpStatus === "loading" || feynestMcpStatus === "connecting") ||
        (supportsAsyncMcpStatus(initResult) && feynestMcpStatus === null);
      if (shouldWaitForMcp && mcpTimeoutMs > 0) {
        await new Promise<void>((resolve) => {
          if (disposed || (feynestMcpStatus && TERMINAL_MCP_STATUSES.has(feynestMcpStatus))) {
            resolve();
            return;
          }
          const timer = setTimeout(() => {
            if (resolveMcpWait) {
              resolveMcpWait = null;
              resolve();
            }
          }, mcpTimeoutMs);
          timer.unref?.();
          resolveMcpWait = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
    },
    onSettingsChanged: (settings, prevModel) => {
      currentModel = settings.model;
      if (settings.model && settings.model !== prevModel && lastQuotaGroups) {
        emitQuotaForModel(lastQuotaGroups);
      }
    },
    stderrNoise: /not logged in(to)? antigravity/i,
    onTurnStart: () => {
      logOffset = logSize();
    },
    onTurnDone: ({ text, stop, sawCompacted, preTokens, emit }) => {
      if (text === "/compact" && stop.outcome === "success" && !sawCompacted) {
        emit({ kind: "compacted", ...(preTokens ? { preTokens } : {}) });
      }
      const hidden = stop.outcome === "success" ? executorFailure() : null;
      const error = hidden ?? (stop.outcome === "error" ? stop.error : undefined);
      if (error && QUOTA_ERROR_PATTERN.test(error)) {
        options.emit({ kind: "rate_limit", status: "limited" });
        refreshQuota(true);
      } else {
        refreshQuota();
      }
      return hidden ? { error: hidden, failure: classifyFailure(hidden) } : undefined;
    },
    onDispose: () => {
      disposed = true;
      if (resolveMcpWait) {
        const done = resolveMcpWait;
        resolveMcpWait = null;
        done();
      }
    },
  });
}

/** agy's names for a tool's input, beside them the ones the chat's cards read. */
const CARD_KEYS: Record<string, string> = {
  CommandLine: "command",
  Path: "file_path",
  AbsolutePath: "file_path",
  TargetFile: "file_path",
  Content: "content",
};

/** A tool call or update whose input also has the keys the cards read (`command`, `file_path`). */
export function withCardInput(update: Record<string, unknown>): Record<string, unknown> {
  const raw = update.rawInput;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return update;
  const input = raw as Record<string, unknown>;
  const added: Record<string, unknown> = {};
  for (const [from, to] of Object.entries(CARD_KEYS)) {
    if (input[from] !== undefined && input[to] === undefined && added[to] === undefined) added[to] = input[from];
  }
  return Object.keys(added).length ? { ...update, rawInput: { ...input, ...added } } : update;
}
