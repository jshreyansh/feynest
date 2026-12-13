import type { ChatEvent, UsageWindow } from "../../shared/chat-events";
import { FEYNEST_MCP_SERVER_NAME } from "../../shared/agent-adapters";
import type { AntigravityQuotaFetchResult, AntigravityQuotaGroup } from "../../src/types";
import type { ChatDriver, DriverOptions } from "./drivers";
import { startAcpDriver } from "./acp-driver";
import { acpAllowKey, acpFullAccessAllows, withFullAccessMode } from "./acp-policy";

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
    onTurnDone: ({ text, stop, sawCompacted, preTokens, emit }) => {
      if (text === "/compact" && stop.outcome === "success" && !sawCompacted) {
        emit({ kind: "compacted", ...(preTokens ? { preTokens } : {}) });
      }
      if (stop.outcome === "error" && stop.error && QUOTA_ERROR_PATTERN.test(stop.error)) {
        options.emit({ kind: "rate_limit", status: "limited" });
        refreshQuota(true);
      } else {
        refreshQuota();
      }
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
