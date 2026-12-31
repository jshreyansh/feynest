import type { ChatUsage } from "./chat-usage";
import { DEFAULT_CONTEXT_POLICY, type ContextPolicy, type ContextControls, type Compaction } from "./chat-context";
import { cutOffAll, patchJob, settleRunning, type ChatJob } from "./chat-jobs";
import { isSubagentActive, markSubagentsUncertain, patchSubagentRun, type SubagentRun } from "./chat-subagents";
import { EMPTY_QUEUE, type ChatQueue } from "./chat-outbox";
import { withReaction, type ChatReactions } from "./chat-reactions";
import { classifyFailure, type ChatFailure, type ChatFailureKind } from "./chat-failure";
import type { AskStamp, ChatAttachment, ChatEvent, ChatForkCapability, ChatModeOption, ChatModelOption, ChatQuestion, ChatSettings, PlanStep, UsageWindow } from "./chat-events";

/**
 * The conversation on screen, built from chat events alone (T6.2).
 *
 * Everything the agent does between two of the person's messages is one
 * assistant message whose parts are its text, thinking and tool calls in
 * order, the way Codex and Claude's own apps show a turn. Pure and
 * immutable, so the renderer can keep it in a store and tests can replay
 * recorded sessions through it.
 */

/** Maximum characters retained for a single tool_result output in memory (full output stays on disk). */
export const MAX_TOOL_OUTPUT_CHARS = 64 * 1024;
const TOOL_OUTPUT_TRUNCATION_MARKER = "\n… [truncated for memory budget]";

/** Caps an oversized tool result string while keeping a clean truncation marker and valid UTF-16 boundary. */
export function truncateToolOutput(output: string): string {
  if (output.length <= MAX_TOOL_OUTPUT_CHARS) return output;
  let keep = Math.max(0, MAX_TOOL_OUTPUT_CHARS - TOOL_OUTPUT_TRUNCATION_MARKER.length);
  if (keep > 0 && output.charCodeAt(keep - 1) >= 0xd800 && output.charCodeAt(keep - 1) <= 0xdbff) {
    keep -= 1;
  }
  return output.slice(0, keep) + TOOL_OUTPUT_TRUNCATION_MARKER;
}

const partBytesCache = new WeakMap<ChatPart, number>();
const messageBytesCache = new WeakMap<ChatMessage, number>();

function estimateValueBytes(value: unknown, depth = 0): number {
  if (value == null) return 4;
  if (typeof value === "string") return value.length;
  if (typeof value === "number" || typeof value === "boolean") return 8;
  if (depth > 8) return 32;
  if (Array.isArray(value)) {
    let total = 32;
    for (let i = 0; i < value.length; i++) total += estimateValueBytes(value[i], depth + 1);
    return total;
  }
  if (typeof value === "object") {
    let total = 48;
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      total += k.length + estimateValueBytes(v, depth + 1);
    }
    return total;
  }
  return 16;
}

/** Fast, WeakMap-cached estimate of a single immutable ChatPart's retained bytes. */
export function estimatePartBytes(part: ChatPart): number {
  const cached = partBytesCache.get(part);
  if (cached !== undefined) return cached;
  let bytes: number;
  if (part.type === "tool") {
    bytes =
      128 +
      part.key.length +
      part.callId.length +
      part.name.length +
      part.inputJson.length +
      (part.output?.length ?? 0) +
      (part.input !== undefined ? estimateValueBytes(part.input) : 0);
  } else {
    bytes = 96 + part.key.length + part.text.length;
  }
  partBytesCache.set(part, bytes);
  return bytes;
}

/** Fast, WeakMap-cached estimate of a single immutable ChatMessage's retained bytes. */
export function estimateMessageBytes(message: ChatMessage): number {
  const cached = messageBytesCache.get(message);
  if (cached !== undefined) return cached;
  let bytes = 128 + message.id.length;
  if (message.role === "user") {
    bytes += message.text.length + message.at.length;
    if (message.attachments) {
      for (const att of message.attachments) {
        bytes += 64 + att.name.length + att.path.length + (att.id?.length ?? 0) + (att.preview?.length ?? 0);
      }
    }
  } else if (message.role === "note") {
    bytes += (message.text?.length ?? 0) + (message.model?.length ?? 0) + (message.from?.length ?? 0);
  } else {
    bytes += message.error?.length ?? 0;
    for (const part of message.parts) bytes += estimatePartBytes(part);
  }
  messageBytesCache.set(message, bytes);
  return bytes;
}

/** Fast estimate of a ChatTranscript's retained message bytes (no JSON.stringify allocations). */
export function estimateTranscriptBytes(transcript: Pick<ChatTranscript, "messages">): number {
  let total = 256;
  for (const m of transcript.messages) total += estimateMessageBytes(m);
  return total;
}

export type ChatPart =
  | { type: "text"; key: string; text: string; done: boolean }
  | { type: "thinking"; key: string; text: string; done: boolean }
  | {
      type: "tool";
      key: string;
      callId: string;
      name: string;
      /** Raw input JSON as it streamed, until the final input is known. */
      inputJson: string;
      input?: unknown;
      status: "running" | "done" | "error";
      output?: string;
      /** Steps a subagent this call started has taken. */
      subagentSteps: number;
    };

export interface ChatUserMessage {
  role: "user";
  id: string;
  text: string;
  at: string;
  /** Sent while a turn ran: it steered that turn rather than starting one. */
  steered?: boolean;
  attachments?: ChatAttachment[];
  /** Request id of the ask this message answers; thread hides the duplicate bubble. */
  answersAsk?: string;
  reactions?: ChatReactions;
}

/** A line in the conversation that isn't anyone's message: earlier turns summarized. */
export interface ChatNoteMessage {
  role: "note";
  id: string;
  /**
   * `briefing`: the role briefing Feynest sent the agent, shown as a line.
   * `background`: a background job reported and the agent took a turn on
   * its own; `text` is what it reported, when known.
   * `notice`: Feynest telling the person about the chat itself (T-107).
   */
  kind: "compacted" | "briefing" | "background" | "allowed" | "notice";
  preTokens?: number;
  text?: string;
  tone?: "info" | "warn";
  /** A notice's subject and the model it names; for a fallback, `from` is the model it left (T-107). */
  code?: "stale_model" | "fallback_model";
  model?: string;
  from?: string;
  auto?: boolean;
}

export interface ChatAssistantMessage {
  role: "assistant";
  id: string;
  parts: ChatPart[];
  done: boolean;
  outcome?: "success" | "error" | "interrupted";
  error?: string;
  /** Why the turn failed, in the shared kinds (T-107). */
  failure?: ChatFailure;
  durationMs?: number;
  reactions?: ChatReactions;
}

export type ChatMessage = ChatUserMessage | ChatAssistantMessage | ChatNoteMessage;

export interface PendingApproval {
  requestId: string;
  toolName: string;
  input: unknown;
  toolCallId?: string;
  ask?: AskStamp;
}

export interface ChatTranscript {
  usage: Record<string, ChatUsage>;
  contextPolicy: ContextPolicy;
  contextControls: ContextControls | null;
  contextStale: boolean;
  compaction: Compaction | null;
  sessionId: string | null;
  model: string | null;
  messages: ChatMessage[];
  /** A turn is in progress. */
  running: boolean;
  approvals: PendingApproval[];
  /** Set when the agent process ended unexpectedly. */
  failure: string | null;
  /**
   * What went wrong last, in the kinds every agent shares (T-107): a turn
   * that failed or stopped silently, or a process that ended unasked. The
   * failure card and the tile, notch and tab status read it. Cleared by the
   * next message, a new session or a turn that goes through.
   */
  problem: ChatFailure | null;
  /**
   * A retry or reconnect in progress: either Feynest retrying a failed turn
   * or the agent retrying mid-turn (OpenCode, Codex, Claude). Null when none.
   */
  retry: {
    status: "waiting" | "sending";
    attempt: number;
    max?: number;
    dueAt?: string;
    source?: "feynest" | "agent";
    error?: string;
    failureKind?: ChatFailureKind;
  } | null;
  /** Fallback preference for this agent's chats: null = Auto (next available), FALLBACK_DISABLED = never, or a model id. */
  fallbackModel: string | null;
  /** How full the context window is. */
  context: { used: number; window: number | null } | null;
  /** The plan of the running or last turn. */
  plan: PlanStep[] | null;
  /** Where the account stands against its usage limit, once the agent has said. */
  limit: {
    status: "ok" | "warning" | "limited";
    resetsAt?: string;
    usedPercent?: number;
    window?: string;
    group?: string;
    secondary?: { resetsAt?: string; usedPercent?: number; window?: string };
    windows?: UsageWindow[];
  } | null;
  /** Questions the agent waits on the person to answer. */
  questions: PendingQuestion[];
  /** The models, modes, and fork capability this agent offers, once it has said. */
  capabilities: { models: ChatModelOption[]; modes: ChatModeOption[]; fork?: ChatForkCapability } | null;
  settings: ChatSettings;
  /** What the agent runs in the background (T-3), oldest first. */
  jobs: ChatJob[];
  /** Internal provider subagent runs keyed by opaque Feynest run ID. */
  subagentRuns: Record<string, SubagentRun>;
  /** Messages saved for this chat and not yet with the agent (T-147), next first. */
  queue: ChatQueue;
  /** Oldest messages dropped from renderer memory to stay within per-chat budget. */
  evictedCount?: number;
}

export interface PendingQuestion {
  requestId: string;
  questions: ChatQuestion[];
  /** Waits past the end of its turn; the next message answers or passes it. */
  afterTurn?: boolean;
  toolCallId?: string;
  ask?: AskStamp;
}

/** An approval or question waiting in a chat, as the engine holds it (T-114). */
export type OpenAsk = {
  /** `${terminalId}:${run}:${requestId}`: opaque identity for drafts and React keys. */
  key: string;
  terminalId: string;
  requestId: string;
  /** ISO, when it was asked. */
  at: string;
  /** The agent is held mid-turn until it's answered. */
  blocking: boolean;
} & (
  | { kind: "question"; question: PendingQuestion }
  | { kind: "approval"; approval: PendingApproval }
);

export const EMPTY_TRANSCRIPT: ChatTranscript = {
  usage: {}, contextPolicy: DEFAULT_CONTEXT_POLICY, contextControls: null, compaction: null, contextStale: false,
  sessionId: null,
  model: null,
  messages: [],
  running: false,
  approvals: [],
  failure: null,
  problem: null,
  retry: null,
  fallbackModel: null,
  context: null,
  plan: null,
  limit: null,
  questions: [],
  capabilities: null,
  settings: { model: null, effort: null, mode: null },
  jobs: [],
  subagentRuns: {},
  queue: EMPTY_QUEUE,
};

/** Deterministic per-transcript ID so replaying events always produces identical message IDs. */
function nextTranscriptId(messages: readonly ChatMessage[], prefix: "a" | "n", evictedCount = 0): string {
  let max = evictedCount;
  for (const m of messages) {
    if (!m.id.startsWith(prefix)) continue;
    const tail = m.id.slice(prefix.length);
    if (!/^\d+$/.test(tail)) continue;
    const n = Number(tail);
    if (n > max) max = n;
  }
  return `${prefix}${max + 1}`;
}

function currentAssistant(t: ChatTranscript): { message: ChatAssistantMessage; index: number } | null {
  const index = t.messages.length - 1;
  const last = t.messages[index];
  return last && last.role === "assistant" && !last.done ? { message: last, index } : null;
}

function withAssistant(t: ChatTranscript, update: (m: ChatAssistantMessage) => ChatAssistantMessage): ChatTranscript {
  const current = currentAssistant(t);
  if (current) {
    const messages = t.messages.slice();
    messages[current.index] = update(current.message);
    return { ...t, messages, running: true, ...(t.retry ? { retry: null } : {}) };
  }
  const fresh: ChatAssistantMessage = { role: "assistant", id: nextTranscriptId(t.messages, "a", t.evictedCount), parts: [], done: false };
  return { ...t, messages: [...t.messages, update(fresh)], running: true, ...(t.retry ? { retry: null } : {}) };
}

function updatePart(m: ChatAssistantMessage, key: string, update: (p: ChatPart) => ChatPart): ChatAssistantMessage {
  const i = m.parts.findIndex((p) => p.key === key);
  if (i < 0) return m;
  const parts = m.parts.slice();
  parts[i] = update(parts[i]);
  return { ...m, parts };
}

/** Every tool call in the transcript with this id, in whichever message it is. */
function updateToolCall(t: ChatTranscript, callId: string, update: (p: Extract<ChatPart, { type: "tool" }>) => ChatPart): ChatTranscript {
  let changed = false;
  const messages = t.messages.map((m) => {
    if (m.role !== "assistant") return m;
    const i = m.parts.findIndex((p) => p.type === "tool" && p.callId === callId);
    if (i < 0) return m;
    changed = true;
    const parts = m.parts.slice();
    parts[i] = update(parts[i] as Extract<ChatPart, { type: "tool" }>);
    return { ...m, parts };
  });
  return changed ? { ...t, messages } : t;
}

function parseInput(json: string): unknown {
  if (!json.trim()) return {};
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

export function reduceChat(t: ChatTranscript, event: ChatEvent): ChatTranscript {
  switch (event.kind) {
    case "context_policy": return { ...t, contextPolicy: event.policy };
    case "usage": return { ...t, usage: { ...t.usage, [event.usage.id]: event.usage } };
    case "context_controls": return { ...t, contextControls: event.controls };
    case "compaction": return { ...t, compaction: event.compaction, contextStale: true, running: event.compaction.status === "running" ? true : t.running };
    case "session":
      return { ...t, ...(t.sessionId && t.sessionId !== event.sessionId ? { context: null, usage: {}, subagentRuns: {}, compaction: null, contextControls: null, contextStale: false } : {}), sessionId: event.sessionId, model: event.model ?? t.model, failure: null, problem: null };

    case "user_message": {
      // A message sent mid-turn closes nothing: it steers the running turn.
      // A new turn starts without the last one's plan. Sent, the turn is on
      // until the agent ends it, so a chat reopened on history that ends
      // with the person's message isn't left waiting for a reply.
      const steered = t.running;
      return {
        ...t,
        running: true,
        failure: null,
        problem: null,
        retry: null,
        // A question asked as the last turn ended is answered by this message, or passed over.
        questions: t.questions.filter((q) => !q.afterTurn),
        ...(steered ? {} : { plan: null }),
        messages: [
          ...t.messages,
          {
            role: "user",
            id: event.id,
            text: event.text,
            at: event.at,
            ...(steered ? { steered: true } : {}),
            ...(event.attachments?.length ? { attachments: event.attachments } : {}),
            ...(event.answersAsk ? { answersAsk: event.answersAsk } : {}),
          },
        ],
      };
    }

    case "queue":
      return { ...t, queue: event.queue };

    case "message_returned": {
      const messages = t.messages.filter((m) => m.role !== "user" || m.id !== event.id);
      return { ...t, messages, ...(event.idle ? { running: false } : {}) };
    }

    case "reaction": {
      const index = t.messages.findIndex((m) => m.role !== "note" && m.id === event.messageId);
      const message = t.messages[index];
      if (!message || message.role === "note") return t;
      const { reactions: was, ...rest } = message;
      const reactions = withReaction(was, event.by, event.emoji);
      const messages = t.messages.slice();
      messages[index] = reactions ? { ...rest, reactions } : rest;
      return { ...t, messages };
    }

    case "context":
      return { ...t, contextStale: false, context: { used: event.used, window: event.window ?? t.context?.window ?? null } };

    case "compacted":
      return {
        ...t,
        contextStale: true,
        compaction: { status: "completed" },
        messages: [
          ...t.messages,
          { role: "note", id: nextTranscriptId(t.messages, "n", t.evictedCount), kind: "compacted", ...(event.preTokens !== undefined ? { preTokens: event.preTokens } : {}) },
        ],
      };

    case "auto_allowed": {
      if (t.messages.some((m) => m.role === "note" && m.id === event.id)) return t;
      const note: ChatNoteMessage = { role: "note", id: event.id, kind: "allowed", text: event.what };
      // Before the reply still being written, so that reply stays one message.
      const current = currentAssistant(t);
      const messages = t.messages.slice();
      messages.splice(current ? current.index : messages.length, 0, note);
      return { ...t, messages };
    }

    case "background_report": {
      const messages = t.messages.slice();
      const at = event.id ? messages.findIndex((m) => m.role === "note" && m.id === event.id) : -1;
      if (event.drop) {
        if (at < 0) return t;
        messages.splice(at, 1);
        return { ...t, messages };
      }
      if (at >= 0) {
        if (!event.text) return t;
        messages[at] = { ...(messages[at] as ChatNoteMessage), text: event.text };
        return { ...t, messages };
      }
      const note: ChatNoteMessage = { role: "note", id: event.id ?? nextTranscriptId(t.messages, "n", t.evictedCount), kind: "background", ...(event.text ? { text: event.text } : {}) };
      // Told once the turn's reply is there: the note goes before it.
      const before = event.afterReply && messages[messages.length - 1]?.role === "assistant" ? messages.length - 1 : messages.length;
      messages.splice(before, 0, note);
      return { ...t, messages };
    }

    case "plan":
      return { ...t, plan: event.steps };

    case "question_request": {
      const existingIdx = t.questions.findIndex((q) => q.requestId === event.requestId);
      if (existingIdx >= 0) {
        const prev = t.questions[existingIdx];
        const next: PendingQuestion = {
          ...prev,
          questions: event.questions.length > 0 ? event.questions : prev.questions,
          ...(event.afterTurn ? { afterTurn: true } : {}),
          ...(event.toolCallId ? { toolCallId: event.toolCallId } : {}),
          ...(event.ask ? { ask: event.ask } : {}),
        };
        if (
          next.afterTurn === prev.afterTurn &&
          next.toolCallId === prev.toolCallId &&
          next.ask === prev.ask &&
          next.questions === prev.questions
        ) {
          return t;
        }
        const questions = t.questions.slice();
        questions[existingIdx] = next;
        return { ...t, ...(t.retry ? { retry: null } : {}), questions };
      }
      return {
        ...t,
        ...(t.retry ? { retry: null } : {}),
        questions: [
          ...t.questions,
          {
            requestId: event.requestId,
            questions: event.questions,
            ...(event.afterTurn ? { afterTurn: true } : {}),
            ...(event.toolCallId ? { toolCallId: event.toolCallId } : {}),
            ...(event.ask ? { ask: event.ask } : {}),
          },
        ],
      };
    }

    case "question_settled":
      return {
        ...t,
        questions: t.questions.filter((q) => q.requestId !== event.requestId),
        approvals: t.approvals.filter((a) => a.requestId !== event.requestId),
      };

    case "capabilities":
      return {
        ...t,
        capabilities: {
          models: event.models,
          modes: event.modes,
          ...(event.fork !== undefined ? { fork: event.fork } : t.capabilities?.fork !== undefined ? { fork: t.capabilities.fork } : {}),
        },
      };

    case "settings":
      return { ...t, settings: event.settings, ...(t.settings.model && t.settings.model !== event.settings.model ? { contextStale: true } : {}) };

    case "rate_limit": {
      // A reading of the same window without a figure keeps the last figure.
      const same = t.limit && (!event.window || t.limit.window === event.window) && (!event.group || t.limit.group === event.group);
      return {
        ...t,
        limit: {
          ...(same ? t.limit : {}),
          status: event.status,
          ...(event.resetsAt ? { resetsAt: event.resetsAt } : {}),
          ...(event.usedPercent !== undefined ? { usedPercent: event.usedPercent } : {}),
          ...(event.window ? { window: event.window } : {}),
          ...(event.group ? { group: event.group } : {}),
          ...(event.secondary ? { secondary: event.secondary } : {}),
          ...(event.windows ? { windows: event.windows } : {}),
        },
      };
    }

    case "block_start":
      return withAssistant(t, (m) => {
        if (m.parts.some((p) => p.key === event.key)) return m;
        const part: ChatPart =
          event.block === "tool"
            ? { type: "tool", key: event.key, callId: event.toolCallId ?? event.key, name: event.toolName ?? "tool", inputJson: "", status: "running", subagentSteps: 0 }
            : { type: event.block, key: event.key, text: "", done: false };
        return { ...m, parts: [...m.parts, part] };
      });

    case "text_delta":
    case "thinking_delta":
      return withAssistant(t, (m) =>
        updatePart(m, event.key, (p) => (p.type === "text" || p.type === "thinking" ? { ...p, text: p.text + event.text } : p)),
      );

    case "tool_input_delta":
      return withAssistant(t, (m) => updatePart(m, event.key, (p) => (p.type === "tool" ? { ...p, inputJson: p.inputJson + event.json } : p)));

    case "block_done":
      return withAssistant(t, (m) =>
        updatePart(m, event.key, (p) => {
          if (p.type === "tool") {
            const input = event.input !== undefined ? event.input : p.input ?? parseInput(p.inputJson);
            // Stop retaining raw JSON once structured input is parsed cleanly.
            return { ...p, input, ...(input !== undefined ? { inputJson: "" } : {}) };
          }
          return { ...p, text: event.text ?? p.text, done: true };
        }),
      );

    case "tool_result": {
      const output = typeof event.output === "string" ? truncateToolOutput(event.output) : event.output;
      const updated = updateToolCall(t, event.toolCallId, (p) => {
        // Don't let a late empty ACP `completed` update wipe structured answers already recorded on the card.
        const keepOutput = !event.isError && !output && p.status !== "running" && typeof p.output === "string" && p.output.length > 0;
        return { ...p, status: event.isError ? "error" : "done", output: keepOutput ? p.output : output };
      });
      return updated.retry ? { ...updated, retry: null } : updated;
    }

    case "subagent_activity":
      return updateToolCall(t, event.parentToolCallId, (p) => ({ ...p, subagentSteps: p.subagentSteps + 1 }));

    case "approval_request":
      if (t.approvals.some((a) => a.requestId === event.requestId)) return t;
      return {
        ...t,
        ...(t.retry ? { retry: null } : {}),
        approvals: [
          ...t.approvals,
          {
            requestId: event.requestId,
            toolName: event.toolName,
            input: event.input,
            ...(event.toolCallId ? { toolCallId: event.toolCallId } : {}),
            ...(event.ask ? { ask: event.ask } : {}),
          },
        ],
      };

    case "approval_settled":
      // Codex settles all server requests (including questions) via approval_settled.
      return {
        ...t,
        approvals: t.approvals.filter((a) => a.requestId !== event.requestId),
        questions: t.questions.filter((q) => q.requestId !== event.requestId),
      };

    case "turn_ended": {
      const current = currentAssistant(t);
      const failure = event.outcome === "error" ? (event.failure ?? classifyFailure(event.error)) : undefined;
      // A failure stays until something goes through; housekeeping (a
      // compaction Feynest asked for) going through says nothing about it.
      const problem = failure ?? (event.outcome === "success" && !event.housekeeping ? null : t.problem);
      const survivingQuestions = event.outcome === "success" ? t.questions.filter((q) => q.afterTurn) : [];
      const waitingToolIds = new Set(survivingQuestions.map((q) => q.toolCallId).filter((id): id is string => typeof id === "string"));
      const settle = (m: ChatAssistantMessage): ChatAssistantMessage => ({
        ...m,
        done: true,
        outcome: event.outcome,
        ...(event.error ? { error: event.error } : {}),
        ...(failure ? { failure } : {}),
        ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
        // Whatever was still streaming stops where it is; a tool call that
        // never got its result ran out with the turn (except an open afterTurn question card).
        parts: m.parts.map((p) =>
          p.type === "tool"
            ? p.status === "running"
              ? waitingToolIds.has(p.callId) || Object.values(t.subagentRuns).some((run) => run.parent.toolCallId === p.callId && isSubagentActive(run.state))
                ? p
                : { ...p, status: event.outcome === "success" ? "done" : "error" }
              : p
            : { ...p, done: true },
        ),
      });
      if (current) {
        const messages = t.messages.slice();
        messages[current.index] = settle(current.message);
        return { ...t, messages, running: false, problem, retry: null, approvals: [], questions: survivingQuestions };
      }
      // A turn that produced nothing still ends, and an error says why.
      if (event.outcome !== "success") {
        const empty: ChatAssistantMessage = settle({ role: "assistant", id: nextTranscriptId(t.messages, "a", t.evictedCount), parts: [], done: false });
        return { ...t, messages: [...t.messages, empty], running: false, problem, retry: null, approvals: [], questions: survivingQuestions };
      }
      return { ...t, running: false, problem, retry: null, approvals: [], questions: survivingQuestions };
    }

    case "history": {
      // The conversation is the history's; what the agent said about itself
      // (session, model, limits, what it offers) stays.
      const h = replayChat(event.events);
      return {
        ...t,
        messages: h.messages,
        subagentRuns: { ...h.subagentRuns, ...t.subagentRuns },
        running: false,
        approvals: [],
        questions: h.questions,
        plan: h.plan,
        context: h.context ?? t.context,
        contextStale: h.context ? h.contextStale : t.contextStale,
        usage: { ...h.usage, ...t.usage },
        contextControls: h.contextControls ?? t.contextControls,
        failure: null,
        problem: null,
      };
    }

    case "started":
      return t.failure || t.problem || t.retry ? { ...t, failure: null, problem: null, retry: null } : t;

    case "retry":
      if (event.status === "cancelled") return t.retry ? { ...t, retry: null } : t;
      return {
        ...t,
        retry: {
          status: event.status,
          attempt: event.attempt,
          ...(event.max !== undefined ? { max: event.max } : {}),
          ...(event.dueAt ? { dueAt: event.dueAt } : {}),
          ...(event.source ? { source: event.source } : {}),
          ...(event.error ? { error: event.error } : {}),
          ...(event.failureKind ? { failureKind: event.failureKind } : {}),
        },
        // Sent again (or agent retrying mid-turn), the turn is on and what failed is behind it, unless it fails again.
        ...(event.status === "sending" || event.source === "agent" ? { running: true, problem: null } : {}),
      };

    case "fallback_model":
      return t.fallbackModel === event.model ? t : { ...t, fallbackModel: event.model };

    case "notice": {
      if (t.messages.some((m) => m.id === event.id)) return t;
      const note: ChatNoteMessage = {
        role: "note",
        id: event.id,
        kind: "notice",
        text: event.text,
        ...(event.tone ? { tone: event.tone } : {}),
        ...(event.code ? { code: event.code } : {}),
        ...(event.model ? { model: event.model } : {}),
        ...(event.from ? { from: event.from } : {}),
        ...(event.auto ? { auto: true } : {}),
      };
      return { ...t, messages: [...t.messages, note] };
    }

    case "subagent_run":
      return { ...t, subagentRuns: patchSubagentRun(t.subagentRuns, event.patch, event.at) };

    case "job":
      return { ...t, jobs: patchJob(t.jobs, event.job, event.at) };

    case "jobs_running":
      return { ...t, jobs: settleRunning(t.jobs, event.ids, event.at) };

    case "exited": {
      // Ended without being asked to, whatever its code, is a failure; a
      // stop Feynest asked for (code null, nothing else) is clean.
      const failed = !!(event.unexpected || event.failure || event.error || (event.code !== null && event.code !== 0));
      const failure = failed ? { ...(event.failure ?? classifyFailure(event.error, "crashed", event.code)), exited: true } : undefined;
      const ended = t.running
        ? reduceChat(t, { kind: "turn_ended", outcome: failed ? "error" : "interrupted", ...(event.error ? { error: event.error } : {}), ...(failure ? { failure } : {}) })
        : t;
      const text = event.error ?? failure?.raw ?? (event.code !== null && event.code !== 0 ? `The agent exited with code ${event.code}` : "The agent stopped unexpectedly.");
      return {
        ...ended,
        contextStale: true,
        jobs: cutOffAll(ended.jobs),
        subagentRuns: markSubagentsUncertain(ended.subagentRuns, new Date().toISOString()),
        running: false,
        approvals: [],
        questions: [],
        failure: failed ? text : null,
        problem: failure ?? null,
        retry: null,
      };
    }
  }
}

export function replayChat(events: readonly ChatEvent[], from: ChatTranscript = EMPTY_TRANSCRIPT): ChatTranscript {
  return events.reduce(reduceChat, from);
}
