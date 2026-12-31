/**
 * Unified model for internal provider subagents running inside a Chat View
 * conversation (distinct from Feynest Canvas Workers, which have their own
 * tile and chat).
 *
 * Separates execution run identity (`id`) from resumable subagent identity
 * (`subagentId`) so resumed or follow-up runs never collide with prior runs.
 */

export type SubagentProvider = "claude" | "codex" | "antigravity" | "opencode" | "acp";

export type SubagentRunState =
  | "queued"
  | "running"
  | "waiting"
  | "blocked"
  | "completed"
  | "failed"
  | "cancelled"
  | "unknown";

export interface SubagentFileRef {
  path: string;
  action: "read" | "edited" | "created" | "deleted" | "referenced";
  label?: string;
}

export interface SubagentRun {
  /** Opaque Feynest execution run ID (unique per invocation / resume). */
  id: string;
  /** Stable identity across follow-ups and resumes of the same subagent. */
  subagentId: string;
  /** Owning chat / terminal ID. */
  chatId: string;
  provider: SubagentProvider;
  /** Human-readable harness name for ACP Registry / Custom ACP providers (e.g. "Goose", "Kimi"). */
  providerName?: string;
  /** Custom / ACP Registry agent id when owned by a custom ACP chat (e.g. "acp:goose"). */
  customAgentId?: string;
  providerSessionId?: string;
  processGeneration?: string;

  native?: {
    agentId?: string;
    runId?: string;
    taskId?: string;
    childSessionId?: string;
    parentSessionId?: string;
    depth?: number;
    childThreadId?: string;
    spawnCallId?: string;
  };
  parent: {
    turnId?: string;
    messageId?: string;
    toolCallId?: string;
    subagentRunId?: string;
  };
  groupId?: string;
  groupEvidence?: "provider" | "tool_batch";

  title: string;
  role?: string;
  model?: string;
  brief?: string;
  /** `true` = explicitly backgrounded; `false` = foreground; `null` = unknown. */
  background: boolean | null;
  state: SubagentRunState;
  attention?: { kind: "question" | "approval"; askKey: string } | null;

  startedAt?: string;
  endedAt?: string;
  observedAt: string;
  /** Latest specific observed action (e.g., "Reading auth.ts"), never fake progress. */
  headline?: string;
  description?: string;
  lastToolName?: string;
  result?: { text: string; complete: boolean };
  error?: string;
  usage?: {
    tokens?: number;
    toolCalls?: number;
    durationMs?: number;
    scope: "run" | "subagent" | "aggregate";
  };
  files?: readonly SubagentFileRef[];

  observation: {
    source: "stream" | "hook" | "transcript";
    live: boolean;
    trace: "complete" | "partial" | "unavailable";
    reason?: string;
  };
  capabilities: {
    stop: boolean;
    message: boolean;
    fullTrace: boolean;
  };
}

export interface SubagentRunPatch {
  id: string;
  subagentId?: string;
  chatId?: string;
  provider?: SubagentProvider;
  providerName?: string;
  customAgentId?: string;
  providerSessionId?: string;
  processGeneration?: string;
  native?: SubagentRun["native"];
  parent?: SubagentRun["parent"];
  groupId?: string;
  groupEvidence?: "provider" | "tool_batch";
  title?: string;
  role?: string;
  model?: string;
  brief?: string;
  background?: boolean | null;
  state?: SubagentRunState;
  attention?: { kind: "question" | "approval"; askKey: string } | null;
  startedAt?: string;
  endedAt?: string;
  observedAt?: string;
  headline?: string;
  description?: string;
  lastToolName?: string;
  result?: { text: string; complete: boolean };
  error?: string;
  usage?: SubagentRun["usage"];
  files?: readonly SubagentFileRef[];
  observation?: Partial<SubagentRun["observation"]>;
  capabilities?: Partial<SubagentRun["capabilities"]>;
}

export interface SubagentTraceEntry {
  id: string;
  kind: "tool" | "message" | "thinking_summary" | "status" | "error";
  at: string;
  toolCallId?: string;
  toolName?: string;
  subject?: string;
  status?: "running" | "done" | "error";
  inputPreview?: string;
  outputPreview?: string;
  text?: string;
  files?: readonly SubagentFileRef[];
}

export interface SubagentTracePage {
  ok: boolean;
  runId: string;
  completeness: "complete" | "partial" | "unavailable";
  reason?: string;
  entries: SubagentTraceEntry[];
  files?: SubagentFileRef[];
  nextCursor?: string | null;
  truncated?: boolean;
}

const ACTIVE_STATES: ReadonlySet<SubagentRunState> = new Set([
  "queued",
  "running",
  "waiting",
  "blocked",
]);

const TERMINAL_STATES: ReadonlySet<SubagentRunState> = new Set([
  "completed",
  "failed",
  "cancelled",
]);

export function isSubagentActive(state: SubagentRunState): boolean {
  return ACTIVE_STATES.has(state);
}

export function isSubagentTerminal(state: SubagentRunState): boolean {
  return TERMINAL_STATES.has(state);
}

export function isSubagentAttention(run: Pick<SubagentRun, "state" | "attention">): boolean {
  return run.state === "waiting" || run.state === "blocked" || Boolean(run.attention);
}

function defined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as Partial<T>;
}

function mergeFiles(
  prev: readonly SubagentFileRef[] | undefined,
  next: readonly SubagentFileRef[] | undefined,
): readonly SubagentFileRef[] | undefined {
  if (!next || next.length === 0) return prev;
  if (!prev || prev.length === 0) return next;
  const seen = new Map<string, SubagentFileRef>();
  for (const f of prev) seen.set(`${f.path}::${f.action}`, f);
  for (const f of next) seen.set(`${f.path}::${f.action}`, f);
  return Array.from(seen.values());
}

/**
 * Pure, immutable reducer for `subagent_run` events.
 * Preserves identity/parent correlations and never silently turns an unknown or
 * interrupted observation into a fake success.
 */
export function patchSubagentRun(
  runs: Record<string, SubagentRun>,
  patch: SubagentRunPatch,
  at: string,
): Record<string, SubagentRun> {
  const existing = runs[patch.id];
  const observedAt = patch.observedAt ?? at;

  if (!existing) {
    const state: SubagentRunState = patch.state ?? "running";
    const created: SubagentRun = {
      id: patch.id,
      subagentId: patch.subagentId ?? patch.id,
      chatId: patch.chatId ?? "",
      provider: patch.provider ?? "claude",
      ...(patch.providerName ? { providerName: patch.providerName } : {}),
      ...(patch.customAgentId ? { customAgentId: patch.customAgentId } : {}),
      ...(patch.providerSessionId ? { providerSessionId: patch.providerSessionId } : {}),
      ...(patch.processGeneration ? { processGeneration: patch.processGeneration } : {}),
      ...(patch.native ? { native: { ...patch.native } } : {}),
      parent: { ...(patch.parent ?? {}) },
      ...(patch.groupId ? { groupId: patch.groupId } : {}),
      ...(patch.groupEvidence ? { groupEvidence: patch.groupEvidence } : {}),
      title: patch.title?.trim() || "Subagent",
      ...(patch.role ? { role: patch.role } : {}),
      ...(patch.model ? { model: patch.model } : {}),
      ...(patch.brief ? { brief: patch.brief } : {}),
      background: patch.background ?? null,
      state,
      ...(patch.attention !== undefined ? { attention: patch.attention } : {}),
      startedAt: patch.startedAt ?? observedAt,
      ...(patch.endedAt ? { endedAt: patch.endedAt } : isSubagentTerminal(state) ? { endedAt: observedAt } : {}),
      observedAt,
      ...(patch.headline ? { headline: patch.headline } : {}),
      ...(patch.description ? { description: patch.description } : {}),
      ...(patch.lastToolName ? { lastToolName: patch.lastToolName } : {}),
      ...(patch.result ? { result: patch.result } : {}),
      ...(patch.error ? { error: patch.error } : {}),
      ...(patch.usage ? { usage: patch.usage } : {}),
      ...(patch.files?.length ? { files: patch.files } : {}),
      observation: {
        source: patch.observation?.source ?? "stream",
        live: !isSubagentTerminal(state) && state !== "unknown" && (patch.observation?.live ?? true),
        trace: patch.observation?.trace ?? "partial",
        ...(patch.observation?.reason ? { reason: patch.observation.reason } : {}),
      },
      capabilities: {
        stop: patch.capabilities?.stop ?? false,
        message: patch.capabilities?.message ?? false,
        fullTrace: patch.capabilities?.fullTrace ?? false,
      },
    };
    return { ...runs, [patch.id]: created };
  }

  // Once a run reaches a confirmed terminal outcome, ignore stale non-terminal
  // progress updates (resumes create a distinct run id).
  const nextState: SubagentRunState =
    isSubagentTerminal(existing.state) && patch.state && !isSubagentTerminal(patch.state)
      ? existing.state
      : (patch.state ?? existing.state);

  const endedAt =
    patch.endedAt ??
    existing.endedAt ??
    (isSubagentTerminal(nextState) ? observedAt : undefined);

  const merged: SubagentRun = {
    ...existing,
    subagentId: patch.subagentId ?? existing.subagentId,
    chatId: patch.chatId || existing.chatId,
    provider: patch.provider ?? existing.provider,
    ...(patch.providerName || existing.providerName
      ? { providerName: patch.providerName ?? existing.providerName }
      : {}),
    ...(patch.customAgentId || existing.customAgentId
      ? { customAgentId: patch.customAgentId ?? existing.customAgentId }
      : {}),
    ...(patch.providerSessionId || existing.providerSessionId
      ? { providerSessionId: patch.providerSessionId ?? existing.providerSessionId }
      : {}),
    ...(patch.processGeneration || existing.processGeneration
      ? { processGeneration: patch.processGeneration ?? existing.processGeneration }
      : {}),
    ...(existing.native || patch.native
      ? { native: { ...existing.native, ...defined(patch.native ?? {}) } }
      : {}),
    parent: { ...existing.parent, ...defined(patch.parent ?? {}) },
    ...(patch.groupId || existing.groupId ? { groupId: patch.groupId ?? existing.groupId } : {}),
    ...(patch.groupEvidence || existing.groupEvidence
      ? { groupEvidence: patch.groupEvidence ?? existing.groupEvidence }
      : {}),
    title: patch.title?.trim() || existing.title,
    ...(patch.role || existing.role ? { role: patch.role ?? existing.role } : {}),
    ...(patch.model || existing.model ? { model: patch.model ?? existing.model } : {}),
    ...(patch.brief || existing.brief ? { brief: patch.brief ?? existing.brief } : {}),
    background: patch.background !== undefined ? patch.background : existing.background,
    state: nextState,
    attention:
      patch.attention !== undefined
        ? patch.attention
        : isSubagentTerminal(nextState)
          ? null
          : existing.attention,
    startedAt: existing.startedAt ?? patch.startedAt ?? observedAt,
    ...(endedAt ? { endedAt } : {}),
    observedAt,
    ...(patch.headline !== undefined
      ? { headline: patch.headline }
      : existing.headline
        ? { headline: existing.headline }
        : {}),
    ...(patch.description !== undefined ? { description: patch.description } : {}),
    ...(patch.lastToolName !== undefined ? { lastToolName: patch.lastToolName } : {}),
    ...(patch.result !== undefined
      ? { result: patch.result }
      : existing.result
        ? { result: existing.result }
        : {}),
    ...(patch.error !== undefined
      ? { error: patch.error }
      : existing.error
        ? { error: existing.error }
        : {}),
    ...(patch.usage !== undefined
      ? { usage: { ...existing.usage, ...Object.fromEntries(Object.entries(patch.usage ?? {}).filter(([, v]) => v !== undefined)) } as SubagentRun["usage"] }
      : existing.usage
        ? { usage: existing.usage }
        : {}),
    ...(mergeFiles(existing.files, patch.files)
      ? { files: mergeFiles(existing.files, patch.files) }
      : {}),
    observation: {
      source: patch.observation?.source ?? existing.observation.source,
      live: isSubagentTerminal(nextState) || nextState === "unknown"
        ? false
        : patch.observation?.live ?? existing.observation.live,
      trace: patch.observation?.trace ?? existing.observation.trace,
      ...(patch.observation?.reason !== undefined
        ? { reason: patch.observation.reason }
        : existing.observation.reason
          ? { reason: existing.observation.reason }
          : {}),
    },
    capabilities: {
      stop: patch.capabilities?.stop ?? existing.capabilities.stop,
      message: patch.capabilities?.message ?? existing.capabilities.message,
      fullTrace: patch.capabilities?.fullTrace ?? existing.capabilities.fullTrace,
    },
  };

  return { ...runs, [patch.id]: merged };
}

/**
 * When the parent process disconnects or exits unexpectedly, active subagent
 * runs become `"unknown"` (observation lost) rather than falsely completed.
 */
export function markSubagentsUncertain(
  runs: Record<string, SubagentRun>,
  at: string,
  reason = "Parent session ended before subagent outcome was confirmed",
): Record<string, SubagentRun> {
  let changed = false;
  const next: Record<string, SubagentRun> = {};
  for (const [id, run] of Object.entries(runs)) {
    if (isSubagentActive(run.state)) {
      changed = true;
      next[id] = {
        ...run,
        state: "unknown",
        observedAt: at,
        observation: {
          ...run.observation,
          live: false,
          reason: run.observation.reason ?? reason,
        },
        capabilities: {
          ...run.capabilities,
          stop: false,
        },
      };
    } else {
      next[id] = run;
    }
  }
  return changed ? next : runs;
}
