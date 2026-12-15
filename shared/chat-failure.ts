/**
 * Why a chat agent stopped working, in a few kinds every harness shares
 * (T-107). Claude, Codex, OpenCode, Antigravity and any custom ACP agent fail
 * in their own words; the chat shows the same card for each kind, with the
 * same ways out. Pure: the drivers and the engine classify, the chat renders.
 */

import type { ChatEvent, ChatModelOption } from "./chat-events";

export type ChatFailureKind =
  /** Not signed in, or the sign-in ran out (401/403, auth_required). */
  | "signed_out"
  /** The model asked for isn't there (404, unknown model). */
  | "model_unavailable"
  /** Out of quota, or rate limited (429). */
  | "out_of_quota"
  /** The provider's side, or the network (5xx, 529, overloaded, connection reset). */
  | "server_or_network"
  /** The agent's process ended, or broke, without being asked to. */
  | "crashed"
  /** The turn ended with nothing said and nothing done. */
  | "silent_stop";

/** A way out the failure card offers; `restart` is always one. */
export type ChatFailureAction = "restart" | "open_terminal" | "pick_model" | "sign_in" | "copy_diagnostics";

export interface ChatFailure {
  kind: ChatFailureKind;
  /** What the agent itself said, kept for the details and the diagnostics. */
  raw?: string;
  /** The process's exit code, when it ended. */
  code?: number | null;
  /** The agent's process is gone (it ended, or never started), not just one turn. */
  exited?: boolean;
  actions: ChatFailureAction[];
}

export const CHAT_FAILURE_KINDS: readonly ChatFailureKind[] = [
  "signed_out",
  "model_unavailable",
  "out_of_quota",
  "server_or_network",
  "crashed",
  "silent_stop",
];

// Order matters: a 404 for a model is about the model even when the text also
// says "error"; a quota 429 is about quota even when it says "try again later".
const PATTERNS: ReadonlyArray<[ChatFailureKind, RegExp]> = [
  [
    "signed_out",
    /\b(401|403)\b|unauthori[sz]ed|unauthenticated|forbidden|not (logged|signed) in|log ?in required|sign ?in required|auth(entication)?[_ ]required|invalid (api[_ ]?key|credentials?|token)|(token|credentials?|session) (has )?expired|please (log|sign) ?in|auth(entication)?_?error|-32000\b/i,
  ],
  [
    "model_unavailable",
    /unknown model|model[^.\n]{0,40}(not found|not available|unavailable|does not exist|isn't available|is not supported|not supported)|(no such|invalid|unsupported) model|model_?not_?found|issue with the selected model/i,
  ],
  // Google-style status words are upper case; a plain "not found" is too often a file.
  ["model_unavailable", /\b404\b|\bNOT_FOUND\b/],
  [
    "out_of_quota",
    /\b429\b|quota|rate.?limit|usage limit|too many requests|resource.?exhausted|RESOURCE_EXHAUSTED|credit balance|out of credits|billing/i,
  ],
  [
    "server_or_network",
    /\b(500|502|503|504|529)\b|overloaded|internal server error|bad gateway|service unavailable|gateway time-?out|timed? ?out|ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|EPIPE|socket hang up|network (error|is unreachable)|fetch failed|connection (reset|refused|closed|error)|stream (disconnected|ended unexpectedly)/i,
  ],
];

const ACTIONS: Record<ChatFailureKind, ChatFailureAction[]> = {
  signed_out: ["sign_in", "restart", "open_terminal", "copy_diagnostics"],
  model_unavailable: ["pick_model", "restart", "open_terminal", "copy_diagnostics"],
  out_of_quota: ["sign_in", "pick_model", "restart", "copy_diagnostics"],
  server_or_network: ["restart", "open_terminal", "copy_diagnostics"],
  crashed: ["restart", "open_terminal", "copy_diagnostics"],
  silent_stop: ["restart", "pick_model", "open_terminal", "copy_diagnostics"],
};

export function failureActions(kind: ChatFailureKind): ChatFailureAction[] {
  return [...ACTIONS[kind]];
}

/** The kind its words point to, or null when they point nowhere. */
export function failureKindOf(text: string | null | undefined): ChatFailureKind | null {
  if (!text) return null;
  for (const [kind, pattern] of PATTERNS) if (pattern.test(text)) return kind;
  return null;
}

/** A failure from what the agent said; `fallback` when its words say nothing known. */
export function classifyFailure(
  raw: string | null | undefined,
  fallback: ChatFailureKind = "crashed",
  code?: number | null,
): ChatFailure {
  const text = raw?.trim() ? clip(raw.trim()) : undefined;
  const kind = failureKindOf(text) ?? fallback;
  return { kind, ...(text ? { raw: text } : {}), ...(code !== undefined ? { code } : {}), actions: failureActions(kind) };
}

export function isChatFailure(value: unknown): value is ChatFailure {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v.kind === "string" && (CHAT_FAILURE_KINDS as readonly string[]).includes(v.kind) && Array.isArray(v.actions);
}

/**
 * A model kept from an earlier pick that this agent no longer offers. Only a
 * non-empty list can tell: an agent that lists no models offers whichever it is given.
 */
export function isStaleModel(model: string | null | undefined, models: readonly ChatModelOption[]): boolean {
  if (!model || models.length === 0) return false;
  return !models.some((m) => m.id === model);
}

/**
 * The `exited` event for a process that ended without Feynest asking it to,
 * whatever its code: agy exits 0 when something else signals it, and a chat
 * whose agent is gone must say so (T-107). `stderr`: its last words, if any.
 */
export function unexpectedExit(
  name: string,
  code: number | null,
  signal: string | null | undefined,
  stderr: string,
): Extract<ChatEvent, { kind: "exited" }> {
  const detail = stderr.trim();
  const how = code !== null ? `exited with code ${code}` : signal ? `was stopped by ${signal}` : "stopped";
  const error = detail || `${name} ${how} without being asked to.`;
  return { kind: "exited", code, error, unexpected: true, failure: { ...classifyFailure(error, "crashed", code), exited: true } };
}

/** The `exited` event for a process that couldn't start or broke (spawn's `error`). */
export function brokenProcess(message: string): Extract<ChatEvent, { kind: "exited" }> {
  return { kind: "exited", code: null, error: message, unexpected: true, failure: { ...classifyFailure(message, "crashed"), exited: true } };
}

/** One plain English line for a failure, where the chat's own words (i18n) can't reach: the notch's status line, logs. */
export function failureHeadline(failure: ChatFailure, agentName = "The agent"): string {
  switch (failure.kind) {
    case "signed_out":
      return `${agentName} isn't signed in`;
    case "model_unavailable":
      return `${agentName} can't use the model it was given`;
    case "out_of_quota":
      return `${agentName} is out of quota`;
    case "server_or_network":
      return `${agentName} can't reach its service`;
    case "silent_stop":
      return `${agentName} stopped without answering`;
    case "crashed":
      return failure.exited ? `${agentName} stopped unexpectedly` : `${agentName} couldn't finish the turn`;
  }
}

/** The chat's line for a dropped model; one id per model, so the engine and the driver saying it show it once. */
export function staleModelNotice(model: string, agentName: string): Extract<ChatEvent, { kind: "notice" }> {
  return {
    kind: "notice",
    id: `stale-model:${model}`,
    code: "stale_model",
    model,
    tone: "warn",
    text: `${agentName} no longer offers the model ${model} that this chat had picked, so it uses ${agentName}'s default model. Pick another in the model menu.`,
  };
}

/**
 * Stored fallback preference value meaning "Never switch models automatically".
 * When unset (`null`), Feynest uses Auto (next available offered model).
 */
export const FALLBACK_DISABLED = "__never__";

/**
 * The chat switched to a fallback model (T-107): said inline, never done
 * silently. Its id is per switch, so each one shows.
 */
export function fallbackNotice(
  from: string | null,
  to: string,
  agentName: string,
  at: string,
  auto = false,
): Extract<ChatEvent, { kind: "notice" }> {
  return {
    kind: "notice",
    id: `fallback-model:${to}:${at}`,
    code: "fallback_model",
    model: to,
    ...(from ? { from } : {}),
    ...(auto ? { auto: true } : {}),
    tone: "warn",
    text: auto
      ? `${agentName} couldn't use ${from ?? "its model"}, so this chat switched automatically to ${to}.`
      : `${agentName} couldn't use ${from ?? "its model"}, so this chat switched to ${to}, the fallback you chose.`,
  };
}

/**
 * Picks the best automatic fallback model when the current model is unavailable
 * or out of quota. Never picks the failing model; returns null if no other
 * offered model exists.
 */
export function pickAutoFallbackModel(
  models: readonly ChatModelOption[],
  currentModel: string | null | undefined,
  failureKind: ChatFailureKind,
): string | null {
  const effectiveCurrent = currentModel ?? models.find((m) => m.isDefault)?.id ?? null;
  const candidates = models.filter((m) => m.id && m.id !== effectiveCurrent);
  if (candidates.length === 0) return null;

  if (failureKind === "out_of_quota") {
    // Prefer a lighter/separate-tier model when available so we don't immediately hit the same quota bucket.
    const lighter = candidates.find((m) => /\b(flash|mini|haiku|small|lite|fast|sonnet)\b/i.test(`${m.id} ${m.label}`));
    if (lighter) return lighter.id;
    return candidates[0].id;
  }

  // model_unavailable: prefer the agent's default if a specific non-default model failed; otherwise the first other model.
  if (currentModel) {
    const def = candidates.find((m) => m.isDefault);
    if (def) return def.id;
  }
  return candidates[0].id;
}

/** Failures the fallback model is for: the model itself is the trouble. */
export function wantsFallback(kind: ChatFailureKind): boolean {
  return kind === "model_unavailable" || kind === "out_of_quota";
}

/**
 * Feynest's own retries (T-107 step 3): only for a server or network failure,
 * which a moment's wait often cures. Never a sign-in, a missing model or a
 * quota: trying again can't fix those, and quota would only burn more.
 */
export const RETRY_LIMIT = 3;
const RETRY_BASE_MS = 2_000;
const RETRY_CAP_MS = 30_000;

export function retryable(kind: ChatFailureKind): boolean {
  return kind === "server_or_network";
}

/**
 * The wait before try `attempt` (1-based): doubling from 2s, capped at 30s,
 * with a quarter either way of jitter so chats failing together don't retry
 * together. `random` is in [0, 1).
 */
export function retryDelay(attempt: number, random: number = Math.random()): number {
  const base = Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempt - 1));
  const jitter = 1 + (Math.min(Math.max(random, 0), 1) - 0.5) / 2;
  return Math.round(base * jitter);
}

const RAW_LIMIT = 2_000;

function clip(text: string): string {
  return text.length > RAW_LIMIT ? `${text.slice(0, RAW_LIMIT)}…` : text;
}

/** What "Copy diagnostics" puts on the clipboard: plain text a person can paste into an issue. */
export function failureDiagnostics(input: {
  agent: string;
  failure: ChatFailure;
  sessionId?: string | null;
  model?: string | null;
  settings?: { model: string | null; effort: string | null; mode: string | null };
  at?: string;
  appVersion?: string;
}): string {
  const lines = [
    `Feynest chat failure`,
    `agent: ${input.agent}`,
    `kind: ${input.failure.kind}`,
    ...(input.failure.code !== undefined ? [`exit code: ${input.failure.code}`] : []),
    ...(input.sessionId ? [`session: ${input.sessionId}`] : []),
    ...(input.settings ? [`model: ${input.settings.model ?? input.model ?? "default"}`, `effort: ${input.settings.effort ?? "default"}`, `mode: ${input.settings.mode ?? "default"}`] : input.model ? [`model: ${input.model}`] : []),
    ...(input.appVersion ? [`app: ${input.appVersion}`] : []),
    `at: ${input.at ?? new Date().toISOString()}`,
    ``,
    input.failure.raw ?? "(the agent gave no message)",
  ];
  return lines.join("\n");
}
