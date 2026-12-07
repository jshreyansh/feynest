import { randomUUID } from "node:crypto";
import type { ChatAttachment, ChatEvent, ChatModeOption, ChatSettings } from "../../shared/chat-events";
import { acpUsage } from "../../shared/chat-usage";
import { CODEX_TOOLS_REQUIRING_APPROVAL } from "../../shared/agent-adapters";
import { approvalWhat } from "../../shared/chat-stream-codex";
import {
  ACP_PLAN_PREFIX,
  acpCapabilities,
  acpConfigChanges,
  acpPermissionOutcome,
  acpPrompt,
  acpStopOutcome,
  acpTurnEnded,
  createAcpStreamState,
  parseAcpPermission,
  parseAcpUpdate,
} from "../../shared/chat-stream-acp";
import type { AntigravityQuotaFetchResult, AntigravityQuotaGroup } from "../../src/types";
import type { ChatDriver, DriverOptions } from "./drivers";

/**
 * Antigravity (`agy acp`) in chat mode (T-91, T-95): the Agent Client Protocol,
 * as OpenCode's chat speaks it, so the same parser (shared/chat-stream-acp.ts)
 * reads its stream. Verified against agy 1.5.25:
 *
 * - initialize offers loadSession; session/new returns the config options
 *   `model`, `thought_level` and `mode` (default, accept-edits, auto, plan),
 *   and session/load replays the conversation as it opens it.
 * - `agy` `auto` mode still asks for arbitrary shell commands and irreversible
 *   actions via `session/request_permission` (offering allow_once/reject_once).
 *   Feynest adds a client-side `full-access` mode (setting agy to `auto` and
 *   auto-approving non-restricted asks, while keeping always-ask tools such as
 *   `browser_eval` gated) plus a per-session `alwaysAllowed` cache so "Always
 *   allow" stops re-prompting for matching calls.
 * - Quota comes from `agy usage --json` (zero-cost) per model group, emitted as
 *   `rate_limit` events (with both 5h and 7d windows) for the active model.
 * - The session id is agy's conversation id, the one its terminal resumes
 *   with `--conversation`, so tile and chat carry on one conversation. The
 *   adapter's `--log-file` works after `acp` too, so the terminal's log
 *   names the conversation the chat was in.
 * - Its tools' input keys are its own (`CommandLine`, `Path`, `Content`); the
 *   names the cards read are added beside them.
 *
 * Feynest's tools come from agy's own MCP config, as for its terminal (the
 * adapter's entry, told the terminal by its environment), so the session is
 * opened with no MCP servers of its own.
 */

const FULL_ACCESS = "full-access";
const FULL_ACCESS_MODE: ChatModeOption = {
  id: FULL_ACCESS,
  label: "Full access",
  short: "Full",
  description: "Runs edits and commands without asking",
};
const QUOTA_REFRESH_MS = 30_000;
const ALWAYS_ASK_TOOLS: ReadonlySet<string> = new Set([
  ...CODEX_TOOLS_REQUIRING_APPROVAL,
  "ask_question",
  "ask_user",
  "ExitPlanMode",
]);

/** Optional seams for tests and main-process quota polling. */
export interface AntigravityDriverDeps {
  fetchQuota?: () => Promise<AntigravityQuotaFetchResult>;
  now?: () => number;
}

/** Inserts Full access right after Auto (before Plan) when the agent offers modes. */
export function withFullAccessMode(modes: readonly ChatModeOption[]): ChatModeOption[] {
  if (modes.length === 0 || modes.some((m) => m.id === FULL_ACCESS)) return [...modes];
  const out = [...modes];
  const afterAuto = out.findIndex((m) => m.id === "auto");
  if (afterAuto >= 0) {
    out.splice(afterAuto + 1, 0, FULL_ACCESS_MODE);
    return out;
  }
  const beforePlan = out.findIndex((m) => m.id === "plan");
  if (beforePlan >= 0) {
    out.splice(beforePlan, 0, FULL_ACCESS_MODE);
    return out;
  }
  out.push(FULL_ACCESS_MODE);
  return out;
}

/** Strips server/namespace prefixes to get the bare tool name. */
function bareToolName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  const mcp = /^mcp__[^_]+__(.+)$/.exec(trimmed);
  if (mcp) return mcp[1];
  const slash = /[/:\.]([^/:.]+)$/.exec(trimmed);
  return slash ? slash[1] : trimmed;
}

/**
 * Whether Full access / Always allow may answer a permission ask without
 * prompting the person. Explicit safety-gated tools (`browser_eval`, user
 * questions, plan exits) always stay gated.
 */
export function antigravityFullAccessAllows(toolCall: unknown): boolean {
  if (!toolCall || typeof toolCall !== "object") return true;
  const call = toolCall as Record<string, unknown>;
  const candidates = [call.name, call.title].filter((v): v is string => typeof v === "string" && v.trim() !== "");
  for (const name of candidates) {
    if (ALWAYS_ASK_TOOLS.has(name) || ALWAYS_ASK_TOOLS.has(bareToolName(name))) return false;
  }
  return true;
}

/** What a session-scoped Always allow covers: exact shell command, or any other tool by name. */
export function antigravityAllowKey(toolName: string, input: unknown): string {
  if ((toolName === "Shell" || toolName === "Bash") && input && typeof input === "object" && typeof (input as { command?: unknown }).command === "string") {
    return `${toolName}:${(input as { command: string }).command}`;
  }
  return toolName;
}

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
  return {
    kind: "rate_limit",
    status,
    usedPercent: primary.usedPercent,
    resetsAt: primary.resetsAt,
    window: primary.window,
    group: picked.name,
    secondary,
  };
}

const QUOTA_ERROR_PATTERN = /quota|rate.?limit|usage limit|exhausted|too many requests|429/i;

export function startAntigravityDriver(options: DriverOptions, deps: AntigravityDriverDeps = {}): ChatDriver {
  const state = createAcpStreamState();
  let nextId = 0;
  let exited = false;
  let stopping = false;
  let ready = false;
  let running = false;
  /** While a session loads, its replay is collected here rather than shown. */
  let replay: ChatEvent[] | null = null;
  let configOptions: unknown = null;
  const knownEfforts = new Map<string, string[]>();
  let settings: ChatSettings = { model: null, effort: null, mode: null };
  let chosen: Partial<ChatSettings> = {};
  let fullAccess = false;
  let beforePlan: string | null = null;
  let planSeq = 0;
  let implementTimer: ReturnType<typeof setTimeout> | null = null;
  let lastContextUsed: number | null = null;
  let sawCompactedInTurn = false;
  /** Pending asks currently shown on screen, for immediate Full-access settlement and Always allow. */
  const asking = new Map<string, { toolCall: unknown; toolName: string; input: unknown; what: string }>();
  /** Tools or exact shell commands allowed for the rest of this chat session. */
  const alwaysAllowed = new Set<string>();
  const queued: Array<{ text: string; attachments: readonly ChatAttachment[] }> = [];
  type Reply = { result?: unknown; error?: { code?: number; message?: string } };
  const pending = new Map<number, (reply: Reply) => void>();
  let stderr = "";

  const now = deps.now ?? (() => Date.now());
  let lastQuotaAt = 0;
  let lastQuotaGroups: AntigravityQuotaGroup[] | null = null;
  let quotaInFlight = false;

  const child = options.spawn(options.command, ["acp", ...options.bridgeArgs], { cwd: options.cwd, env: options.env });

  const writeMessage = (message: Record<string, unknown>) => {
    if (!exited && child.stdin.writable) child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  const request = (method: string, params: unknown): Promise<Reply> =>
    new Promise((resolve) => {
      const id = ++nextId;
      pending.set(id, resolve);
      writeMessage({ id, method, params });
    });

  const emitAll = (events: ChatEvent[]) => {
    if (replay) {
      replay.push(...events);
      return;
    }
    for (const event of events) {
      if (event.kind === "context") lastContextUsed = event.used;
      if (event.kind === "compacted") sawCompactedInTurn = true;
      options.emit(event);
    }
  };
  const fail = (message: string) => options.emit({ kind: "turn_ended", outcome: "error", error: message });

  const emitQuotaForModel = (groups: readonly AntigravityQuotaGroup[]) => {
    const limit = antigravityRateLimit(groups, settings.model);
    if (limit) options.emit(limit);
  };

  const refreshQuota = (force = false) => {
    if (!deps.fetchQuota || exited || stopping || quotaInFlight) return;
    if (!force && lastQuotaAt > 0 && now() - lastQuotaAt < QUOTA_REFRESH_MS) return;
    quotaInFlight = true;
    void deps
      .fetchQuota()
      .then((res) => {
        if (exited || stopping) return;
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

  /** Settles any pending non-restricted asks immediately when Full access is active. */
  const settlePendingForFullAccess = () => {
    if (!fullAccess) return;
    for (const [requestId, info] of [...asking]) {
      if (!antigravityFullAccessAllows(info.toolCall)) continue;
      const ask = state.permissions.get(requestId);
      if (!ask) continue;
      state.permissions.delete(requestId);
      asking.delete(requestId);
      writeMessage({ id: ask.rpcId, result: acpPermissionOutcome(ask.options, "allow_once") });
      options.log?.(`antigravity: allowed ${info.toolName} under Full access`);
      options.emit({ kind: "approval_settled", requestId });
      options.emit({ kind: "auto_allowed", id: `allowed-${requestId}`, what: info.what });
    }
  };

  const announce = () => {
    const prevModel = settings.model;
    const caps = acpCapabilities(configOptions, knownEfforts);
    options.emit({ kind: "capabilities", models: caps.models, modes: withFullAccessMode(caps.modes) });
    // If agy itself switched into plan mode, respect it and remember Full access for exit.
    if (caps.settings.mode === "plan" && fullAccess) {
      beforePlan = FULL_ACCESS;
      fullAccess = false;
    }
    settings = fullAccess ? { ...caps.settings, mode: FULL_ACCESS } : caps.settings;
    options.emit({ kind: "settings", settings });
    if (settings.model && settings.model !== prevModel && lastQuotaGroups) {
      emitQuotaForModel(lastQuotaGroups);
    }
  };

  const applyChosen = async (change: Partial<ChatSettings>) => {
    if (change.mode === "plan" && settings.mode !== "plan") beforePlan = settings.mode;
    for (const key of ["model", "effort", "mode"] as const) {
      if (change[key] === undefined) continue;
      if (key === "mode") {
        if (change.mode === FULL_ACCESS) {
          fullAccess = true;
          settlePendingForFullAccess();
          // Put agy itself in `auto` so edits and safe commands skip permission RPCs natively.
          const caps = acpCapabilities(configOptions, knownEfforts);
          const hasAuto = caps.modes.some((m) => m.id === "auto");
          if (hasAuto && caps.settings.mode !== "auto") {
            for (const { configId, value } of acpConfigChanges(configOptions, { mode: "auto" })) {
              const set = await request("session/set_config_option", { sessionId: state.sessionId, configId, value });
              if (!set.error) {
                const next = (set.result as { configOptions?: unknown } | undefined)?.configOptions;
                if (next) configOptions = next;
              }
            }
          }
          continue;
        }
        fullAccess = false;
      }
      for (const { configId, value } of acpConfigChanges(configOptions, { [key]: change[key] })) {
        const set = await request("session/set_config_option", { sessionId: state.sessionId, configId, value });
        if (set.error) {
          fail(set.error.message ?? `Antigravity didn't change its ${configId}.`);
          continue;
        }
        const next = (set.result as { configOptions?: unknown } | undefined)?.configOptions;
        if (next) configOptions = next;
      }
    }
    announce();
  };

  const implementPlan = async () => {
    if (implementTimer) clearTimeout(implementTimer);
    implementTimer = null;
    if (settings.mode === "plan") await applyChosen({ mode: beforePlan && beforePlan !== "plan" ? beforePlan : "default" });
    const text = "Implement the plan.";
    options.emit({ kind: "user_message", id: randomUUID(), text, at: new Date().toISOString() });
    send(text, []);
  };

  const prompt = async (text: string, attachments: readonly ChatAttachment[]) => {
    running = true;
    state.lastReply = "";
    sawCompactedInTurn = false;
    const compacting = text === "/compact";
    const preTokens = compacting ? lastContextUsed : null;
    const planning = settings.mode === "plan" && !compacting;
    const done = await request("session/prompt", { sessionId: state.sessionId, prompt: acpPrompt(text, attachments) });
    const usage = acpUsage(`${state.sessionId}:${randomUUID()}`, (done.result as { usage?: unknown } | undefined)?.usage);
    if (usage) options.emit({ kind: "usage", usage });
    const stop = done.error
      ? { outcome: "error" as const, error: done.error.message ?? "Antigravity couldn't run the turn." }
      : acpStopOutcome((done.result as { stopReason?: unknown } | undefined)?.stopReason);
    if (compacting && stop.outcome === "success" && !sawCompactedInTurn) {
      emitAll([{ kind: "compacted", ...(preTokens ? { preTokens } : {}) }]);
    }
    if (stop.outcome === "error" && stop.error && QUOTA_ERROR_PATTERN.test(stop.error)) {
      options.emit({ kind: "rate_limit", status: "limited" });
      refreshQuota(true);
    } else {
      refreshQuota();
    }
    emitAll(acpTurnEnded(state, stop.outcome, stop.error));
    // A turn in Plan that ends with a reply is a plan, offered to start on as the other agents' are.
    if (planning && stop.outcome === "success" && state.lastReply.trim() && queued.length === 0) {
      options.emit({ kind: "approval_request", requestId: `${ACP_PLAN_PREFIX}${++planSeq}`, toolName: "ExitPlanMode", input: { plan: state.lastReply.trim() } });
    }
    running = false;
    const next = queued.shift();
    if (next) void prompt(next.text, next.attachments);
  };

  let buffer = "";
  child.stdout.on("data", (chunk: Buffer | string) => {
    buffer += chunk.toString();
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) onLine(line);
      newline = buffer.indexOf("\n");
    }
  });
  function onLine(line: string) {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    if (typeof message.id === "number" && !("method" in message)) {
      const resolve = pending.get(message.id);
      pending.delete(message.id);
      resolve?.(message as Reply);
      return;
    }
    const params = (message.params ?? {}) as Record<string, unknown>;
    if (message.method === "session/update" && params.update && typeof params.update === "object") {
      const update = params.update as Record<string, unknown>;
      if (update.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) {
        configOptions = update.configOptions;
        if (!replay) announce();
        return;
      }
      emitAll(parseAcpUpdate(state, withCardInput(update)));
      return;
    }
    if (message.method === "session/request_permission" && (typeof message.id === "number" || typeof message.id === "string")) {
      const toolCall = params.toolCall && typeof params.toolCall === "object" ? withCardInput(params.toolCall as Record<string, unknown>) : params.toolCall;
      const events = parseAcpPermission(state, message.id, { ...params, toolCall });
      const askEvent = events.find((e): e is Extract<ChatEvent, { kind: "approval_request" }> => e.kind === "approval_request");
      const nonApproval = events.filter((e) => e.kind !== "approval_request");
      if (askEvent) {
        const ask = state.permissions.get(askEvent.requestId);
        const canAuto = antigravityFullAccessAllows(toolCall);
        const what = approvalWhat(askEvent.toolName, askEvent.input);
        const key = antigravityAllowKey(askEvent.toolName, askEvent.input);
        if (ask && canAuto && fullAccess) {
          state.permissions.delete(askEvent.requestId);
          writeMessage({ id: ask.rpcId, result: acpPermissionOutcome(ask.options, "allow_once") });
          options.log?.(`antigravity: allowed ${askEvent.toolName} under Full access`);
          emitAll([...nonApproval, { kind: "auto_allowed", id: `allowed-${askEvent.requestId}`, what }]);
          return;
        }
        if (ask && canAuto && alwaysAllowed.has(key)) {
          state.permissions.delete(askEvent.requestId);
          writeMessage({ id: ask.rpcId, result: acpPermissionOutcome(ask.options, "allow_once") });
          options.log?.(`antigravity: allowed ${askEvent.toolName} via session Always allow`);
          emitAll(nonApproval);
          return;
        }
        const hasNativeAlways = ask?.options.some((o) => o.kind === "allow_always") ?? false;
        const enriched = !hasNativeAlways && askEvent.input && typeof askEvent.input === "object" && !Array.isArray(askEvent.input)
          ? { ...askEvent, input: { ...(askEvent.input as Record<string, unknown>), alwaysScope: "session" } }
          : askEvent;
        asking.set(askEvent.requestId, { toolCall, toolName: askEvent.toolName, input: askEvent.input, what });
        emitAll([...nonApproval, enriched]);
        return;
      }
      emitAll(events);
      return;
    }
    // Anything else agy asks (file access or terminals we didn't offer) is refused, not left hanging.
    if ("method" in message && "id" in message) writeMessage({ id: message.id, error: { code: -32601, message: "Feynest doesn't handle this request." } });
  }
  child.stderr.on("data", (chunk: Buffer | string) => {
    stderr = (stderr + chunk.toString()).slice(-2000);
  });
  const stderrText = () => stderr.trim().split("\n").slice(-3).join("\n");
  child.on("error", (error) => {
    if (exited) return;
    exited = true;
    options.emit({ kind: "exited", code: null, error: error.message });
  });
  child.on("exit", (code) => {
    if (exited) return;
    exited = true;
    for (const resolve of pending.values()) resolve({ error: { message: "Antigravity exited." } });
    pending.clear();
    options.log?.(`antigravity chat exited code=${code} ${stderrText()}`);
    if (stopping) options.emit({ kind: "exited", code: null });
    else options.emit({ kind: "exited", code, ...(code ? { error: stderrText() || `Antigravity exited with code ${code}` } : {}) });
  });

  void (async () => {
    const init = await request("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
    if (init.error) return fail(init.error.message ?? "Antigravity didn't start.");
    let opened: Reply;
    if (options.sessionId) {
      replay = [];
      opened = await request("session/load", { sessionId: options.sessionId, cwd: options.cwd, mcpServers: [] });
      const history = replay;
      replay = null;
      if (opened.error) return fail(`Antigravity couldn't open conversation ${options.sessionId}: ${opened.error.message ?? "unknown error"}`);
      if (state.inTurn || state.user) history.push(...acpTurnEnded(state, "success"));
      state.sessionId = options.sessionId;
      options.emit({ kind: "history", events: history });
    } else {
      opened = await request("session/new", { cwd: options.cwd, mcpServers: [] });
      const id = (opened.result as { sessionId?: unknown } | undefined)?.sessionId;
      if (opened.error || typeof id !== "string") return fail(opened.error?.message ?? "Antigravity didn't open a conversation.");
      state.sessionId = id;
    }
    options.emit({ kind: "session", sessionId: state.sessionId! });
    configOptions = (opened.result as { configOptions?: unknown } | undefined)?.configOptions ?? configOptions;
    announce();
    if (Object.keys(chosen).length > 0) await applyChosen(chosen);
    refreshQuota(true);
    ready = true;
    const next = queued.shift();
    if (next) void prompt(next.text, next.attachments);
  })();

  const send = (text: string, attachments: readonly ChatAttachment[]) => {
    if (!ready || running) {
      queued.push({ text, attachments });
      return;
    }
    void prompt(text, attachments);
  };

  return {
    compact: () => send("/compact", []),
    send: (text, attachments = []) => send(text, attachments),
    interrupt: () => {
      if (!state.sessionId) return;
      writeMessage({ method: "session/cancel", params: { sessionId: state.sessionId } });
      for (const [requestId, ask] of state.permissions) {
        writeMessage({ id: ask.rpcId, result: { outcome: { outcome: "cancelled" } } });
        options.emit({ kind: "approval_settled", requestId });
      }
      state.permissions.clear();
      asking.clear();
      queued.length = 0;
    },
    answer: (requestId, decision, note) => {
      if (requestId.startsWith(ACP_PLAN_PREFIX)) {
        options.emit({ kind: "approval_settled", requestId });
        if (decision !== "deny") implementTimer = setTimeout(() => void implementPlan(), 400);
        else if (note?.trim()) {
          options.emit({ kind: "user_message", id: randomUUID(), text: note.trim(), at: new Date().toISOString() });
          send(note.trim(), []);
        }
        return;
      }
      const info = asking.get(requestId);
      asking.delete(requestId);
      const ask = state.permissions.get(requestId);
      if (!ask) return;
      state.permissions.delete(requestId);
      if (decision === "allow_always" && info && antigravityFullAccessAllows(info.toolCall)) {
        alwaysAllowed.add(antigravityAllowKey(info.toolName, info.input));
      }
      writeMessage({ id: ask.rpcId, result: acpPermissionOutcome(ask.options, decision) });
      options.emit({ kind: "approval_settled", requestId });
    },
    // agy asks nothing but permissions over ACP.
    answerQuestion: () => {},
    configure: (change) => {
      chosen = { ...chosen, ...change };
      if (!ready) {
        if (change.mode === FULL_ACCESS) fullAccess = true;
        else if (change.mode !== undefined) fullAccess = false;
        return;
      }
      // Settle pending permission cards immediately before awaiting config RPC so agy isn't blocked.
      if (change.mode === FULL_ACCESS) {
        fullAccess = true;
        settlePendingForFullAccess();
        settings = { ...settings, mode: FULL_ACCESS };
        options.emit({ kind: "settings", settings });
      }
      const applied = applyChosen(change);
      if (implementTimer && change.mode && change.mode !== "plan") {
        clearTimeout(implementTimer);
        implementTimer = null;
        void applied.then(implementPlan);
      }
    },
    stop: () => {
      if (exited) return;
      stopping = true;
      child.stdin.end();
      child.kill("SIGTERM");
    },
  };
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
