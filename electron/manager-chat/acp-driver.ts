import { brokenProcess, classifyFailure, isStaleModel, staleModelNotice, unexpectedExit, type ChatFailure } from "../../shared/chat-failure";
import { randomUUID } from "node:crypto";
import type { ChatAnswers, ChatAttachment, ChatEvent, ChatForkCapability, ChatSettings } from "../../shared/chat-events";
import { acpUsage } from "../../shared/chat-usage";
import { approvalWhat } from "../../shared/chat-stream-codex";
import {
  ACP_PLAN_PREFIX,
  ACP_QUESTION_PREFIX,
  acpAsyncQuestionReply,
  acpCapabilities,
  acpConfigChanges,
  acpPermissionOutcome,
  acpPrompt,
  acpQuestionToolOutput,
  acpStopOutcome,
  acpTurnEnded,
  createAcpStreamState,
  parseAcpPermission,
  parseAcpUpdate,
  type AcpLegacySessionState,
  type AcpStreamState,
} from "../../shared/chat-stream-acp";
import type { ChatDriver, DriverOptions } from "./drivers";
import { isDaemonPipeProcess } from "./daemon-pipe-process";
import { returnUnsent } from "./unsent";
import {
  ACP_AUTO_MODES,
  ACP_FULL_ACCESS_ID,
  acpAllowKey,
  acpFullAccessAllows,
  evaluateAcpPermission,
  pickSafeAcpMode,
  withFullAccessMode,
} from "./acp-policy";

/**
 * Unified ACP (Agent Client Protocol) chat driver (Phase 1 / T-97).
 *
 * Powers both Antigravity (`agy acp`) and OpenCode (`opencode acp`), and
 * serves as the base engine for future ACP Registry & custom ACP harnesses.
 * Supports ACP v2 (`configOptions` / `session/set_config_option`) and ACP v1
 * (`modes` / `models` / `session/set_mode` / `session/set_model`), unified
 * permission policy (`acp-policy.ts`), Full access, per-session Always allow,
 * symlink-safe workspace auto-edits, and Plan → ExitPlanMode handoffs.
 */

export type AcpRpcReply = { result?: unknown; error?: { code?: number; message?: string } };

/**
 * Reads ACP `initialize` capabilities to determine if the agent natively
 * supports `session/fork` (v1 `agentCapabilities.sessionCapabilities.fork`
 * or v2 `agentCapabilities.session.fork`). Returns `"latest"` when supported
 * (honest: we fork from the current session tip without claiming turn-level
 * slicing until cursor-anchored forks are tracked).
 */
export function acpForkCapability(initResult: Record<string, unknown>): ChatForkCapability | undefined {
  const agentCaps = asObject(initResult.agentCapabilities) ?? asObject(initResult.capabilities);
  if (!agentCaps) return undefined;
  const sessionCaps = asObject(agentCaps.sessionCapabilities) ?? asObject(agentCaps.session);
  if (!sessionCaps) return undefined;
  const fork = sessionCaps.fork;
  if (fork === true || (fork && typeof fork === "object")) return "latest";
  return undefined;
}

/** Standard ACP stdio MCP server descriptor sent in `session/new` and `session/load`. */
export interface AcpMcpServer {
  name: string;
  command: string;
  args: string[];
  env: Array<{ name: string; value: string }>;
}

export interface AcpFlavorHooks {
  /** Human-readable harness name for error messages (e.g. "Antigravity", "OpenCode"). */
  name: string;
  /** Lowercase prefix for debug log lines (e.g. "antigravity", "opencode"). */
  logPrefix: string;
  /** Provider key attributed to normalized subagent runs (defaults to "acp"). */
  provider?: import("../../shared/chat-subagents").SubagentProvider;
  /** Custom / ACP Registry agent id when owned by a custom ACP chat. */
  customAgentId?: string;
  /** Extra CLI arguments ahead of `options.bridgeArgs` (defaults to `["acp"]`). */
  acpArgs?: readonly string[];
  /** MCP servers passed natively in `session/new` and `session/load` `mcpServers`. */
  mcpServers?: readonly AcpMcpServer[];
  /** Client capabilities advertised during `initialize`. */
  clientCapabilities?: Record<string, unknown>;
  /** Underlying agent modes to prefer when UI activates client-side `full-access` (in priority order). */
  underlyingModeForFullAccess?: readonly string[];
  /** Fallback mode when exiting Plan mode if no prior non-plan mode was recorded. */
  defaultExitPlanMode: string;
  /** Whether to inject synthetic `Full access` into offered modes (default: true). */
  offerFullAccess?: boolean;
  /** Normalizes incoming `session/update` and `toolCall` payloads before parsing. */
  normalizePayload?: (payload: Record<string, unknown>) => Record<string, unknown>;
  /** Extra fields merged into `session/new` params (e.g. `_meta.antigravity.systemPrompt.append`). */
  sessionNewExtras?: (initResult: Record<string, unknown>, options: DriverOptions) => Record<string, unknown> | null;
  /** Extra fields merged into `session/load` params (e.g. `_meta.antigravity.systemPrompt.append` on resume). */
  sessionLoadExtras?: (initResult: Record<string, unknown>, options: DriverOptions) => Record<string, unknown> | null;
  /** Called on incoming `session/update` notifications before standard parsing; return true if consumed. */
  onSessionUpdate?: (update: Record<string, unknown>) => boolean;
  /** Called on incoming non-standard JSON-RPC notifications/requests; return true if handled. */
  onAgentMessage?: (
    message: Record<string, unknown>,
    writeMessage: (message: Record<string, unknown>) => void,
    state: AcpStreamState,
  ) => boolean;
  /** Optional flavor handler for native mid-turn questions (e.g. Antigravity `elicitation/create`). Return null to fall through. */
  answerQuestion?: (requestId: string, answers: ChatAnswers | null, state: AcpStreamState) => "sent" | "gone" | null;
  /** Cancels any flavor-owned open questions on Stop / interrupt / exit. */
  cancelQuestions?: (state: AcpStreamState) => void;
  /** Called after an `ask_question` call is answered so the flavor can persist structured answers for reload replay. */
  onQuestionAnswered?: (sessionId: string | null, toolCallId: string, output: string, hasSecret: boolean) => void;
  /** Post-processes replayed `session/load` history events (e.g. hydrating persisted `ask_question` answers). */
  onHydrateReplay?: (history: ChatEvent[], sessionId: string, state: AcpStreamState) => ChatEvent[];
  /** Called after `session/new` or `session/load` succeeds, before releasing queued prompts. */
  onSessionReady?: (ctx: {
    initResult: Record<string, unknown>;
    sessionId: string;
    settings: ChatSettings;
  }) => Promise<void> | void;
  /** Transforms or filters outgoing chat events; returning null drops the event. */
  onEmitEvent?: (event: ChatEvent, isReplay: boolean, state: AcpStreamState) => ChatEvent | null;
  /** Called whenever settings are announced (e.g. to refresh model-scoped quota). */
  onSettingsChanged?: (settings: ChatSettings, prevModel: string | null) => void;
  /** Called as a `session/prompt` turn is sent. */
  onTurnStart?: () => void;
  /**
   * Called after a `session/prompt` turn completes, before emitting
   * `turn_ended`. Returns a failure the agent's own records show for a turn
   * it ended as a success (T-107: agy ends a turn normally when its executor
   * failed); the turn then ends as that failure.
   */
  onTurnDone?: (ctx: {
    text: string;
    stop: { outcome: "success" | "error" | "interrupted"; error?: string };
    sawCompacted: boolean;
    preTokens: number | null;
    state: AcpStreamState;
    emit: (event: ChatEvent) => void;
  }) => { error: string; failure?: ChatFailure } | void;
  /** Lines of stderr that are noise, left out of what an unexpected exit says. */
  stderrNoise?: RegExp;
  /** Called when the driver stops, detaches, exits, or errors so flavor resources can clean up. */
  onDispose?: (reason: "stop" | "detach" | "exit" | "error") => void;
  /** Optional background job controls (e.g. OpenCode's ACP terminals). */
  stopJob?: (jobId: string) => void;
  jobOutput?: (jobId: string) => string | null;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function startAcpDriver(options: DriverOptions, flavor: AcpFlavorHooks): ChatDriver {
  const state = createAcpStreamState({
    provider: flavor.provider ?? "acp",
    providerName: flavor.name,
    customAgentId: flavor.customAgentId,
  });
  let nextId = 0;
  let exited = false;
  let resolveExited!: () => void;
  const waitForExit = new Promise<void>((resolve) => {
    resolveExited = resolve;
  });
  let stopping = false;
  let detaching = false;
  let ready = Boolean(options.reattached);
  if (options.reattached && options.sessionId) {
    state.sessionId = options.sessionId;
  }
  const windowIsOpen = () => options.isWindowOpen?.() ?? true;
  let running = Boolean(options.reattached && options.initialInTurn);
  let forkCapability: ChatForkCapability | undefined;
  let replay: ChatEvent[] | null = null;
  let configOptions: unknown = null;
  let legacySession: AcpLegacySessionState | null = null;
  const knownEfforts = new Map<string, string[]>();
  let settings: ChatSettings = { model: null, effort: null, mode: null };
  let chosen: Partial<ChatSettings> = {};
  let fullAccess = false;
  let appliedAgentMode: string | null = null;
  let beforePlan: string | null = null;
  let planSeq = 0;
  let implementTimer: ReturnType<typeof setTimeout> | null = null;
  let lastContextUsed: number | null = null;
  let sawCompactedInTurn = false;
  const asking = new Map<string, { toolCall: unknown; toolName: string; input: unknown; what: string }>();
  const alwaysAllowed = new Set<string>();
  const queued: Array<{ text: string; attachments: readonly ChatAttachment[]; id?: string }> = [];
  const pending = new Map<number, (reply: AcpRpcReply) => void>();
  let stderr = "";

  const workspaceRoots = [...new Set([options.cwd, ...(options.extraRoots ?? [])].filter((r) => typeof r === "string" && r.length > 0))];
  const acpArgs = flavor.acpArgs ?? ["acp"];
  const child = options.spawn(options.command, [...acpArgs, ...options.bridgeArgs], { cwd: options.cwd, env: options.env });

  const writeMessage = (message: Record<string, unknown>) => {
    if (!exited && !detaching && child.stdin.writable) child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  const request = (method: string, params: unknown): Promise<AcpRpcReply> =>
    new Promise((resolve) => {
      const id = ++nextId;
      pending.set(id, resolve);
      writeMessage({ id, method, params });
    });

  const emitOne = (event: ChatEvent) => {
    const isReplay = replay !== null;
    const mapped = flavor.onEmitEvent ? flavor.onEmitEvent(event, isReplay, state) : event;
    if (!mapped) return;
    if (replay) {
      replay.push(mapped);
      return;
    }
    if (mapped.kind === "context") lastContextUsed = mapped.used;
    if (mapped.kind === "compacted") sawCompactedInTurn = true;
    options.emit(mapped);
  };

  const emitAll = (events: ChatEvent[]) => {
    for (const event of events) emitOne(event);
  };

  const fail = (message: string) => options.emit({ kind: "turn_ended", outcome: "error", error: message });

  const settlePendingForPolicy = () => {
    const activeMode = fullAccess ? ACP_FULL_ACCESS_ID : settings.mode;
    for (const [requestId, info] of [...asking]) {
      const verdict = evaluateAcpPermission({
        mode: activeMode,
        toolCall: info.toolCall,
        toolName: info.toolName,
        input: info.input,
        alwaysAllowed,
        workspaceRoots,
        cwd: options.cwd,
        windowOpen: windowIsOpen(),
      });
      if (verdict.decision !== "allow") continue;
      const ask = state.permissions.get(requestId);
      if (!ask) continue;
      state.permissions.delete(requestId);
      asking.delete(requestId);
      writeMessage({ id: ask.rpcId, result: acpPermissionOutcome(ask.options, "allow_once") });
      options.log?.(`${flavor.logPrefix}: allowed ${info.toolName} (${verdict.reason})`);
      options.emit({ kind: "approval_settled", requestId });
      if (verdict.notify) options.emit({ kind: "auto_allowed", id: `allowed-${requestId}`, what: info.what });
    }
  };

  const announce = () => {
    const prevModel = settings.model;
    const caps = acpCapabilities(configOptions, knownEfforts, legacySession);
    if (caps.settings.mode) appliedAgentMode = caps.settings.mode;
    const modes = flavor.offerFullAccess === false ? caps.modes : withFullAccessMode(caps.modes);
    options.emit({ kind: "capabilities", models: caps.models, modes, ...(forkCapability ? { fork: forkCapability } : {}) });
    // If the agent itself switched into plan mode, respect it and remember Full access for exit.
    if (caps.settings.mode === "plan" && fullAccess) {
      beforePlan = ACP_FULL_ACCESS_ID;
      fullAccess = false;
    }
    settings = fullAccess ? { ...caps.settings, mode: ACP_FULL_ACCESS_ID } : caps.settings;
    options.emit({ kind: "settings", settings });
    flavor.onSettingsChanged?.(settings, prevModel);
  };

  const setAgentSetting = async (key: "model" | "effort" | "mode", value: string | null) => {
    const v2Changes = acpConfigChanges(configOptions, { [key]: value });
    if (v2Changes.length > 0) {
      for (const { configId, value: nextVal } of v2Changes) {
        const set = await request("session/set_config_option", { sessionId: state.sessionId, configId, value: nextVal });
        if (set.error) {
          fail(set.error.message ?? `${flavor.name} didn't change its ${configId}.`);
          continue;
        }
        const next = asObject(set.result)?.configOptions;
        if (next) configOptions = next;
        if (key === "mode" && typeof nextVal === "string") appliedAgentMode = nextVal;
      }
      return;
    }
    // ACP v1 fallback when the agent exposes legacy `modes` / `models` instead of `configOptions`.
    if (key === "mode" && value && legacySession?.modes) {
      const set = await request("session/set_mode", { sessionId: state.sessionId, modeId: value });
      if (set.error) {
        fail(set.error.message ?? `${flavor.name} didn't change its mode.`);
      } else {
        legacySession = { ...legacySession, modes: { ...legacySession.modes, currentModeId: value } };
        appliedAgentMode = value;
      }
    } else if (key === "model" && value && legacySession?.models) {
      const set = await request("session/set_model", { sessionId: state.sessionId, modelId: value });
      if (set.error) {
        fail(set.error.message ?? `${flavor.name} didn't change its model.`);
      } else {
        legacySession = { ...legacySession, models: { ...legacySession.models, currentModelId: value } };
      }
    }
  };

  /** B1: Downgrades any permissive CLI-native ACP auto mode to a safe mode whenever `!windowIsOpen()`. */
  const enforceSafeAgentModeWhenClosed = async () => {
    if (windowIsOpen() || !state.sessionId) return;
    const caps = acpCapabilities(configOptions, knownEfforts, legacySession);
    const currentMode = appliedAgentMode ?? caps.settings.mode;
    if (currentMode && !ACP_AUTO_MODES.has(currentMode)) return;
    const safeMode = pickSafeAcpMode(caps.modes);
    if (safeMode && safeMode !== currentMode) {
      await setAgentSetting("mode", safeMode);
    }
  };

  const applyChosen = async (change: Partial<ChatSettings>, opts?: { settlePending?: boolean }) => {
    const settlePending = opts?.settlePending !== false;
    if (change.mode === "plan" && settings.mode !== "plan") beforePlan = settings.mode;
    for (const key of ["model", "effort", "mode"] as const) {
      if (change[key] === undefined) continue;
      if (key === "mode") {
        const closed = !windowIsOpen();
        const caps = acpCapabilities(configOptions, knownEfforts, legacySession);
        if (change.mode === ACP_FULL_ACCESS_ID) {
          fullAccess = true;
          if (closed) {
            // B1: NEVER push bypassPermissions/dontAsk/yolo/auto when window is closed!
            await enforceSafeAgentModeWhenClosed();
            continue;
          }
          if (settlePending) settlePendingForPolicy();
          const preferred = flavor.underlyingModeForFullAccess ?? ["auto", "build", "default"];
          const target = preferred.find((candidate) => caps.modes.some((m) => m.id === candidate));
          if (target && caps.settings.mode !== target) {
            await setAgentSetting("mode", target);
          }
          continue;
        }
        fullAccess = false;
        if (closed && change.mode && ACP_AUTO_MODES.has(change.mode)) {
          // B1: Never send any mode in ACP_AUTO_MODES to the agent while window is closed.
          const safeMode = pickSafeAcpMode(caps.modes);
          if (safeMode && safeMode !== (appliedAgentMode ?? caps.settings.mode)) {
            await setAgentSetting("mode", safeMode);
          }
          continue;
        }
      }
      await setAgentSetting(key, change[key] ?? null);
    }
    announce();
    if (settlePending) settlePendingForPolicy();
  };

  const implementPlan = async () => {
    if (implementTimer) clearTimeout(implementTimer);
    implementTimer = null;
    if (settings.mode === "plan") {
      await applyChosen({ mode: beforePlan && beforePlan !== "plan" ? beforePlan : flavor.defaultExitPlanMode });
    }
    const text = "Implement the plan.";
    const id = randomUUID();
    options.emit({ kind: "user_message", id, text, at: new Date().toISOString() });
    send(text, [], id);
  };

  const prompt = async (text: string, attachments: readonly ChatAttachment[]) => {
    running = true;
    state.lastReply = "";
    // B1: Ensure the agent is NOT left in a permissive auto mode before starting a turn while window is closed.
    if (!windowIsOpen()) {
      await enforceSafeAgentModeWhenClosed();
    }
    // Any remaining fallback async questions are superseded by the new prompt (never wipe state.askedCalls!).
    if (state.asyncQuestions.size > 0) {
      for (const [requestId, asked] of state.asyncQuestions) {
        const call = state.askedCalls.get(asked.toolCallId);
        if (call) call.settled = true;
        options.emit({ kind: "question_settled", requestId, outcome: "answered" });
      }
      state.asyncQuestions.clear();
    }
    sawCompactedInTurn = false;
    const compacting = text === "/compact";
    const preTokens = compacting ? lastContextUsed : null;
    const planning = settings.mode === "plan" && !compacting;
    flavor.onTurnStart?.();
    const done = await request("session/prompt", { sessionId: state.sessionId, prompt: acpPrompt(text, attachments) });
    const usage = acpUsage(`${state.sessionId}:${randomUUID()}`, asObject(done.result)?.usage);
    if (usage) options.emit({ kind: "usage", usage });
    const reported = done.error
      ? { outcome: "error" as const, error: done.error.message ?? `${flavor.name} couldn't run the turn.` }
      : acpStopOutcome(asObject(done.result)?.stopReason);
    const found = flavor.onTurnDone?.({
      text,
      stop: reported,
      sawCompacted: sawCompactedInTurn,
      preTokens,
      state,
      emit: (event) => emitOne(event),
    });
    const hidden = found && reported.outcome === "success" ? found : null;
    if (hidden) options.log?.(`${flavor.logPrefix}: turn ended as success but failed: ${hidden.error.slice(0, 300)}`);
    const stop = hidden ? { outcome: "error" as const, error: hidden.error } : reported;
    const failure = hidden ? (hidden.failure ?? classifyFailure(hidden.error)) : stop.outcome === "error" ? classifyFailure(stop.error) : undefined;
    emitAll(acpTurnEnded(state, stop.outcome, stop.error).map((event) => (failure && event.kind === "turn_ended" ? { ...event, failure } : event)));
    // A turn in Plan that ends with a reply is a plan, offered to start on as the other agents' are.
    if (planning && stop.outcome === "success" && state.lastReply.trim() && queued.length === 0) {
      options.emit({
        kind: "approval_request",
        requestId: `${ACP_PLAN_PREFIX}${++planSeq}`,
        toolName: "ExitPlanMode",
        input: { plan: state.lastReply.trim() },
      });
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
      if (resolve) {
        pending.delete(message.id);
        resolve(message as AcpRpcReply);
        return;
      }
      // Reattached mid-turn: a `session/prompt` sent before Electron quit just resolved!
      // Emit its usage & turn_ended so ChatEngine transitions cleanly back to idle.
      if (options.reattached) {
        const res = asObject(message.result);
        const errObj = asObject(message.error);
        if (res && typeof res.stopReason === "string") {
          const usage = acpUsage(`${state.sessionId}:${randomUUID()}`, res.usage);
          if (usage) options.emit({ kind: "usage", usage });
          const stop = acpStopOutcome(res.stopReason);
          emitAll(acpTurnEnded(state, stop.outcome, stop.error));
          running = false;
          const next = queued.shift();
          if (next) void prompt(next.text, next.attachments);
        } else if (state.inTurn && errObj) {
          const msg = typeof errObj.message === "string" ? errObj.message : `${flavor.name} couldn't run the turn.`;
          emitAll(acpTurnEnded(state, "error", msg).map((e) => (e.kind === "turn_ended" ? { ...e, failure: classifyFailure(msg) } : e)));
          running = false;
          const next = queued.shift();
          if (next) void prompt(next.text, next.attachments);
        }
      }
      return;
    }
    const params = asObject(message.params) ?? {};
    if (message.method === "session/update" && asObject(params.update)) {
      const rawUpdate: Record<string, unknown> = { ...(params.update as Record<string, unknown>), sessionId: params.sessionId ?? asObject(params.update)?.sessionId, _meta: { ...asObject(message._meta), ...asObject(params._meta), ...asObject(asObject(params.update)?._meta) } };
      if (flavor.onSessionUpdate?.(rawUpdate)) return;
      if (rawUpdate.sessionUpdate === "config_option_update" && Array.isArray(rawUpdate.configOptions)) {
        configOptions = rawUpdate.configOptions;
        if (!replay) announce();
        return;
      }
      if (rawUpdate.sessionUpdate === "current_mode_update" && typeof rawUpdate.currentModeId === "string") {
        if (legacySession?.modes) {
          legacySession = { ...legacySession, modes: { ...legacySession.modes, currentModeId: rawUpdate.currentModeId } };
        }
        if (!replay) announce();
        return;
      }
      const update = flavor.normalizePayload ? flavor.normalizePayload(rawUpdate) : rawUpdate;
      if (
        options.reattached &&
        (update.sessionUpdate === "agent_message_chunk" ||
          update.sessionUpdate === "agent_thought_chunk" ||
          update.sessionUpdate === "tool_call")
      ) {
        running = true;
      }
      emitAll(parseAcpUpdate(state, update));
      return;
    }
    if (message.method === "session/request_permission" && (typeof message.id === "number" || typeof message.id === "string")) {
      const rawToolCall = asObject(params.toolCall);
      // Forward top-level `_meta` (e.g. Antigravity's `autoReview.trigger.detail`) onto toolCall for policy evaluation.
      const toolCallWithMeta =
        rawToolCall && params._meta && !rawToolCall._meta ? { ...rawToolCall, _meta: params._meta } : rawToolCall;
      const toolCall = toolCallWithMeta && flavor.normalizePayload ? flavor.normalizePayload(toolCallWithMeta) : (toolCallWithMeta ?? params.toolCall);
      const events = parseAcpPermission(state, message.id, { ...params, toolCall });
      const askEvent = events.find((e): e is Extract<ChatEvent, { kind: "approval_request" }> => e.kind === "approval_request");
      const nonApproval = events.filter((e) => e.kind !== "approval_request");
      if (askEvent) {
        const ask = state.permissions.get(askEvent.requestId);
        const what = approvalWhat(askEvent.toolName, askEvent.input);
        const activeMode = fullAccess ? ACP_FULL_ACCESS_ID : settings.mode;
        const verdict = evaluateAcpPermission({
          mode: activeMode,
          toolCall,
          toolName: askEvent.toolName,
          input: askEvent.input,
          alwaysAllowed,
          workspaceRoots,
          cwd: options.cwd,
          windowOpen: windowIsOpen(),
        });
        if (ask && verdict.decision === "allow") {
          state.permissions.delete(askEvent.requestId);
          writeMessage({ id: ask.rpcId, result: acpPermissionOutcome(ask.options, "allow_once") });
          options.log?.(`${flavor.logPrefix}: allowed ${askEvent.toolName} (${verdict.reason})`);
          emitAll(verdict.notify ? [...nonApproval, { kind: "auto_allowed", id: `allowed-${askEvent.requestId}`, what }] : nonApproval);
          return;
        }
        const hasNativeAlways = ask?.options.some((o) => o.kind === "allow_always") ?? false;
        const enriched =
          !hasNativeAlways && askEvent.input && typeof askEvent.input === "object" && !Array.isArray(askEvent.input)
            ? { ...askEvent, input: { ...(askEvent.input as Record<string, unknown>), alwaysScope: "session" } }
            : askEvent;
        asking.set(askEvent.requestId, { toolCall, toolName: askEvent.toolName, input: askEvent.input, what });
        emitAll([...nonApproval, enriched]);
        return;
      }
      emitAll(events);
      return;
    }
    if (flavor.onAgentMessage?.(message, writeMessage, state)) return;
    // Anything else the agent asks that we didn't offer is refused, not left hanging.
    if ("method" in message && "id" in message) {
      writeMessage({ id: message.id, error: { code: -32601, message: "Feynest doesn't handle this request." } });
    }
  }

  child.stderr.on("data", (chunk: Buffer | string) => {
    stderr = (stderr + chunk.toString()).slice(-2000);
  });
  // Its last words, without the lines the flavor knows are noise (agy's "not logged in" before its keyring answers).
  const stderrText = () => stderr.trim().split("\n").filter((line) => !flavor.stderrNoise?.test(line)).slice(-3).join("\n");

  child.on("error", (error) => {
    if (exited || detaching) return;
    exited = true;
    resolveExited();
    flavor.cancelQuestions?.(state);
    flavor.onDispose?.("error");
    options.emit(stopping ? { kind: "exited", code: null, error: error.message } : brokenProcess(error.message));
  });
  child.on("exit", (code, signal) => {
    if (exited || detaching) return;
    exited = true;
    resolveExited();
    flavor.cancelQuestions?.(state);
    flavor.onDispose?.("exit");
    for (const resolve of pending.values()) resolve({ error: { message: `${flavor.name} exited.` } });
    pending.clear();
    options.log?.(`${flavor.logPrefix} chat exited code=${code} signal=${signal ?? ""} ${stopping ? "(asked)" : "(unexpected)"} ${stderrText()}`);
    if (stopping) options.emit({ kind: "exited", code: null });
    else options.emit(unexpectedExit(flavor.name, code, signal, stderrText()));
  });

  if (!options.reattached) {
    void (async () => {
      const init = await request("initialize", {
        protocolVersion: 1,
        clientCapabilities: flavor.clientCapabilities ?? { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      });
      if (init.error) return fail(init.error.message ?? `${flavor.name} didn't start.`);
      const initResult = asObject(init.result) ?? {};
      forkCapability = acpForkCapability(initResult);
      const mcpServers = flavor.mcpServers ?? [];
      let opened: AcpRpcReply;
      if (options.sessionId) {
        replay = [];
        state.replaying = true;
        const loadExtras = flavor.sessionLoadExtras?.(initResult, options);
        opened = await request("session/load", { sessionId: options.sessionId, cwd: options.cwd, mcpServers, ...(loadExtras ?? {}) });
        const history = replay;
        replay = null;
        if (opened.error) {
          state.replaying = false;
          return fail(`${flavor.name} couldn't open session ${options.sessionId}: ${opened.error.message ?? "unknown error"}`);
        }
        if (state.inTurn || state.user) history.push(...acpTurnEnded(state, "success"));
        state.replaying = false;
        state.sessionId = options.sessionId;
        const hydrated = flavor.onHydrateReplay ? flavor.onHydrateReplay(history, options.sessionId, state) : history;
        options.emit({ kind: "history", events: hydrated });
      } else {
        const extras = flavor.sessionNewExtras?.(initResult, options);
        opened = await request("session/new", { cwd: options.cwd, mcpServers, ...(extras ?? {}) });
        const id = asObject(opened.result)?.sessionId;
        if (opened.error || typeof id !== "string") {
          const rawErr = opened.error?.message ?? `${flavor.name} didn't open a session.`;
          const hasAuthMethods = Array.isArray(initResult.authMethods) && initResult.authMethods.length > 0;
          const looksAuth = /auth|login|sign\s*in|token|api.?key|credential|unauthorized|401/i.test(rawErr);
          const hint = hasAuthMethods && looksAuth
            ? `${rawErr} Sign in to ${flavor.name} in a terminal or configure its API key in Settings → Agent.`
            : rawErr;
          return fail(hint);
        }
        state.sessionId = id;
      }
      options.emit({ kind: "session", sessionId: state.sessionId! });
      const openedResult = asObject(opened.result);
      configOptions = openedResult?.configOptions ?? configOptions;
      const legacyModes = asObject(openedResult?.modes);
      const legacyModels = asObject(openedResult?.models);
      if (legacyModes || legacyModels) {
        legacySession = {
          ...(legacyModes ? { modes: legacyModes } : {}),
          ...(legacyModels ? { models: legacyModels } : {}),
        };
      }
      announce();
      // A model kept from an earlier pick (or a profile) that this agent no longer offers: set, it fails every turn.
      const offered = acpCapabilities(configOptions, knownEfforts, legacySession).models;
      if (chosen.model && isStaleModel(chosen.model, offered)) {
        options.log?.(`${flavor.logPrefix}: model ${chosen.model} isn't offered (${offered.length} offered); using the default`);
        options.emit(staleModelNotice(chosen.model, flavor.name));
        const { model: _stale, ...rest } = chosen;
        chosen = rest;
      }
      if (Object.keys(chosen).length > 0) await applyChosen(chosen);
      // B1: Ensure an agent that defaulted to an auto mode is downgraded before its first turn when closed.
      if (!windowIsOpen()) await enforceSafeAgentModeWhenClosed();
      await flavor.onSessionReady?.({ initResult, sessionId: state.sessionId!, settings });
      if (exited || stopping || detaching) return;
      ready = true;
      const next = queued.shift();
      if (next) void prompt(next.text, next.attachments);
    })();
  }

  const send = (text: string, attachments: readonly ChatAttachment[], id?: string) => {
    if (!ready || running) {
      queued.push({ text, attachments, id });
      return;
    }
    void prompt(text, attachments);
  };

  const cancelPendingPermissions = () => {
    for (const [requestId, ask] of state.permissions) {
      writeMessage({ id: ask.rpcId, result: { outcome: { outcome: "cancelled" } } });
      options.emit({ kind: "approval_settled", requestId, outcome: "cancelled" });
    }
    state.permissions.clear();
    asking.clear();
    flavor.cancelQuestions?.(state);
  };

  const interrupt = () => {
    returnUnsent(queued, options.emit);
    if (!state.sessionId) return;
    writeMessage({ method: "session/cancel", params: { sessionId: state.sessionId } });
    cancelPendingPermissions();
  };

  // This message goes first; what else was accepted stays in line behind it.
  const interruptAndSend = (text: string, attachments: readonly ChatAttachment[]) => {
    if (!ready) {
      queued.unshift({ text, attachments });
      return;
    }
    if (!running) {
      void prompt(text, attachments);
      return;
    }
    // Cancel the open prompt and place this message first so it fires immediately
    // when the cancelled `session/prompt` resolves.
    if (state.sessionId) {
      writeMessage({ method: "session/cancel", params: { sessionId: state.sessionId } });
    }
    cancelPendingPermissions();
    queued.unshift({ text, attachments });
  };

  return {
    compact: () => send("/compact", []),
    oneAtATime: true,
    send: (text, attachments = [], id) => send(text, attachments, id),
    interruptAndSend: (text, attachments = []) => interruptAndSend(text, attachments),
    interrupt,
    answer: (requestId, decision, note) => {
      if (requestId.startsWith(ACP_PLAN_PREFIX)) {
        options.emit({ kind: "approval_settled", requestId, outcome: "answered" });
        if (decision !== "deny") implementTimer = setTimeout(() => void implementPlan(), 400);
        else if (note?.trim()) {
          const id = randomUUID();
          options.emit({ kind: "user_message", id, text: note.trim(), at: new Date().toISOString() });
          send(note.trim(), [], id);
        }
        return "sent";
      }
      const info = asking.get(requestId);
      asking.delete(requestId);
      const ask = state.permissions.get(requestId);
      if (!ask) return "gone";
      state.permissions.delete(requestId);
      const hasNativeAlways = ask.options.some((o) => o.kind === "allow_always");
      if (decision === "allow_always" && !hasNativeAlways && info && acpFullAccessAllows(info.toolCall, info.toolName)) {
        alwaysAllowed.add(acpAllowKey(info.toolName, info.input));
      }
      writeMessage({ id: ask.rpcId, result: acpPermissionOutcome(ask.options, decision) });
      options.emit({ kind: "approval_settled", requestId, outcome: "answered" });
      return "sent";
    },
    getPendingApprovalRpcMeta: (requestId) => {
      const ask = state.permissions.get(requestId);
      if (!ask) return null;
      return {
        protocol: "acp",
        rpcId: ask.rpcId,
        options: ask.options.map((o) => ({ optionId: o.optionId, kind: o.kind })),
      };
    },
    restorePendingApproval: ({ requestId, toolName, rpcMeta }) => {
      if (rpcMeta?.protocol !== "acp" || rpcMeta.rpcId === undefined || !Array.isArray(rpcMeta.options)) return;
      if (!state.permissions.has(requestId)) {
        state.permissions.set(requestId, {
          rpcId: rpcMeta.rpcId,
          options: rpcMeta.options.map((o) => ({ optionId: o.optionId, kind: o.kind })),
        });
        asking.set(requestId, { toolCall: null, toolName, input: null, what: toolName });
      }
    },
    syncWindowOpen: (open) => {
      if (!ready) return;
      if (!open) {
        void enforceSafeAgentModeWhenClosed();
      } else {
        const desiredMode = fullAccess ? ACP_FULL_ACCESS_ID : chosen.mode;
        if (desiredMode && desiredMode !== appliedAgentMode) {
          void applyChosen({ mode: desiredMode }, { settlePending: false });
        }
      }
    },
    answerQuestion: (requestId, answers) => {
      const handled = flavor.answerQuestion?.(requestId, answers, state);
      if (handled !== null && handled !== undefined) return handled;
      if (!requestId.startsWith(ACP_QUESTION_PREFIX)) return "gone";
      const asked = state.asyncQuestions.get(requestId);
      if (!asked) return "gone";
      // Never queue a fallback answer behind a running turn: it could hijack a later question.
      if (running || !ready) return "gone";
      state.asyncQuestions.delete(requestId);
      const output = JSON.stringify(acpQuestionToolOutput(asked.questions, answers));
      const call = state.askedCalls.get(asked.toolCallId);
      if (call) {
        call.settled = true;
        call.answeredOutput = output;
      }
      flavor.onQuestionAnswered?.(state.sessionId, asked.toolCallId, output, asked.questions.some((q) => q.secret));
      options.emit({ kind: "question_settled", requestId, outcome: answers === null ? "skipped" : "answered" });
      options.emit({ kind: "tool_result", toolCallId: asked.toolCallId, isError: false, output });
      const reply = acpAsyncQuestionReply(asked.questions, answers);
      if (reply) {
        options.emit({ kind: "user_message", id: randomUUID(), text: reply, at: new Date().toISOString(), answersAsk: requestId });
        void prompt(reply, []);
      }
      return "sent";
    },
    configure: (change) => {
      chosen = { ...chosen, ...change };
      if (!ready) {
        if (change.mode === ACP_FULL_ACCESS_ID) fullAccess = true;
        else if (change.mode !== undefined) fullAccess = false;
        return;
      }
      // Settle pending permission cards immediately before awaiting config RPC so the agent isn't blocked.
      if (change.mode === ACP_FULL_ACCESS_ID) {
        fullAccess = true;
        settlePendingForPolicy();
        settings = { ...settings, mode: ACP_FULL_ACCESS_ID };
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
      if (exited || detaching) return;
      stopping = true;
      if (implementTimer) clearTimeout(implementTimer);
      implementTimer = null;
      flavor.onDispose?.("stop");
      child.stdin.end();
      child.kill("SIGTERM");
    },
    detach: () => {
      if (detaching) return;
      detaching = true;
      exited = true;
      resolveExited();
      if (implementTimer) clearTimeout(implementTimer);
      implementTimer = null;
      pending.clear();
      flavor.onDispose?.("detach");
      if (isDaemonPipeProcess(child)) child.detach();
    },
    forceKill: () => {
      if (exited || detaching) return;
      try {
        child.kill("SIGKILL");
      } catch {
        // already dead
      }
    },
    fork: async () => {
      if (!forkCapability || !ready || exited || !state.sessionId) {
        return { ok: false, error: `${flavor.name} doesn't support forking this session.` };
      }
      const mcpServers = flavor.mcpServers ?? [];
      const reply = await request("session/fork", { sessionId: state.sessionId, cwd: options.cwd, mcpServers });
      if (reply.error) {
        return { ok: false, error: reply.error.message ?? `${flavor.name} couldn't fork this session.` };
      }
      const res = asObject(reply.result);
      const nested = asObject(res?.session);
      const newId = typeof res?.sessionId === "string"
        ? res.sessionId
        : typeof nested?.id === "string"
          ? nested.id
          : null;
      if (!newId) {
        return { ok: false, error: `${flavor.name} returned no forked session id.` };
      }
      return { ok: true, sessionId: newId };
    },
    waitForExit,
    ...(flavor.stopJob ? { stopJob: flavor.stopJob } : {}),
    ...(flavor.jobOutput ? { jobOutput: flavor.jobOutput } : {}),
  };
}
