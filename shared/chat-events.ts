/**
 * One shape for a chat with an agent, whatever protocol it speaks (T6.2).
 *
 * Each driver (Claude's stream-json, Codex's app-server) turns its own
 * stream into these, and the chat's transcript (shared/chat-transcript.ts)
 * is built from them alone, so the view never knows which agent it shows.
 */

import type { ChatFailure, ChatFailureKind } from "./chat-failure";
import type { ChatUsage } from "./chat-usage";
import type { ContextControls, Compaction, ContextPolicy } from "./chat-context";
import type { ChatJobPatch } from "./chat-jobs";
import type { ChatQueue } from "./chat-outbox";
import type { ChatReactionEmoji } from "./chat-reactions";
import type { SubagentRunPatch } from "./chat-subagents";

export type ChatBlockKind = "text" | "thinking" | "tool";

export type ChatEvent =
  | { kind: "context_policy"; policy: ContextPolicy }
  | { kind: "usage"; usage: ChatUsage }
  | { kind: "context_controls"; controls: ContextControls }
  | { kind: "compaction"; compaction: Compaction }
  /** The agent's session id: what "Open in terminal" resumes. */
  | { kind: "session"; sessionId: string; model?: string }
  /** What the person sent, as the engine sent it. */
  | { kind: "user_message"; id: string; text: string; at: string; attachments?: ChatAttachment[]; answersAsk?: string }
  /** What waits to be sent to this chat, whole: it replaces the queue last told (T-147). */
  | { kind: "queue"; queue: ChatQueue }
  /**
   * A message shown as sent that the agent never got (Stop came first): it
   * leaves the conversation for the queue. `idle`: no turn is running for it.
   */
  | { kind: "message_returned"; id: string; idle?: boolean }
  /** The person or the agent reacted to a message, or (null) took it back (T-147). */
  | { kind: "reaction"; messageId: string; by: "user" | "agent"; emoji: ChatReactionEmoji | null }
  /** A block of the agent's reply opens. `key` is unique within the turn. */
  | { kind: "block_start"; key: string; block: ChatBlockKind; toolCallId?: string; toolName?: string }
  | { kind: "text_delta"; key: string; text: string }
  | { kind: "thinking_delta"; key: string; text: string }
  /** More of a tool call's input, as raw JSON text. */
  | { kind: "tool_input_delta"; key: string; json: string }
  /** The block is complete; `text` or `input` is its final content when known. */
  | { kind: "block_done"; key: string; text?: string; input?: unknown }
  | { kind: "tool_result"; toolCallId: string; isError: boolean; output: string }
  /** A subagent the agent started did something; counted on its tool call. */
  | { kind: "subagent_activity"; parentToolCallId: string; toolName?: string }
  /** Normalized lifecycle/progress update for an internal provider subagent run. */
  | { kind: "subagent_run"; patch: SubagentRunPatch; at: string; /** Internal parser-to-main metadata, stripped before broadcast. */ source?: import("./chat-subagent-stream").SubagentSource; trace?: import("./chat-subagents").SubagentTraceEntry[] }
  /** The agent asks before using a tool; the turn waits for an answer. */
  | { kind: "approval_request"; requestId: string; toolName: string; input: unknown; toolCallId?: string; ask?: AskStamp }
  | { kind: "approval_settled"; requestId: string; outcome?: AskOutcome }
  /** An ask Feynest answered itself because the person chose Full access; `what` is what it allowed. */
  | { kind: "auto_allowed"; id: string; what: string }
  | {
      kind: "turn_ended";
      outcome: "success" | "error" | "interrupted";
      error?: string;
      durationMs?: number;
      housekeeping?: boolean;
      /** Why it failed, in the kinds every agent shares (T-107); set with an error outcome. */
      failure?: ChatFailure;
    }
  /** How full the agent's context window is, in tokens; `window` when the agent says. */
  | { kind: "context"; used: number; window?: number }
  /** Earlier turns were summarized to make room; `preTokens` is how full it was before. */
  | { kind: "compacted"; trigger?: "auto" | "manual"; preTokens?: number }
  /**
   * A turn the person didn't start: something the agent runs in the
   * background reported (a Monitor's event, a job that ended) and woke it
   * (T-3). `text` is what it reported, when known. With an `id`, a later
   * report of that id fills in the same note (Claude says what woke it
   * only as the turn ends); `afterReply`: the turn's reply is already
   * there, and the note goes before it; `drop`: it wasn't a background
   * job after all, and the note goes.
   */
  | { kind: "background_report"; id?: string; text?: string; afterReply?: boolean; drop?: boolean }
  /** The agent's plan for this turn, replaced whole each time it changes. */
  | { kind: "plan"; steps: PlanStep[] }
  /**
   * Where the account stands against its usage limit: fine, close to it, or
   * out until `resetsAt` (ISO time). `windows` carries the full set of active
   * quota windows (5h session, 7d weekly, monthly, spend caps) while top-level
   * fields + `secondary` remain populated for backwards compatibility (T-97).
   */
  | {
      kind: "rate_limit";
      status: "ok" | "warning" | "limited";
      resetsAt?: string;
      usedPercent?: number;
      window?: string;
      group?: string;
      secondary?: { resetsAt?: string; usedPercent?: number; window?: string };
      windows?: UsageWindow[];
    }
  /**
   * The agent asks the person something (Claude's AskUserQuestion, Codex's
   * request_user_input): one or more questions, answered together.
   */
  | {
      kind: "question_request";
      requestId: string;
      questions: ChatQuestion[];
      /** Asked as the turn ends (Codex's request_user_input_async): waits past it, and the answer is the next message. */
      afterTurn?: boolean;
      toolCallId?: string;
      ask?: AskStamp;
    }
  | { kind: "question_settled"; requestId: string; outcome?: AskOutcome }
  /** What this agent offers to choose: its models (each with its efforts), modes, and optional fork capability. */
  | { kind: "capabilities"; models: ChatModelOption[]; modes: ChatModeOption[]; fork?: ChatForkCapability }
  /** The model, effort and mode now in use (null: the agent's default). */
  | { kind: "settings"; settings: ChatSettings }
  /**
   * The session's history, replayed by the agent as it opened the session
   * (OpenCode): it replaces the conversation the chat held, as history read
   * from Claude's or Codex's session file does.
   */
  | { kind: "history"; events: ChatEvent[] }
  /**
   * Something the agent runs in the background started or changed (T-3,
   * shared/chat-jobs.ts): a shell, a monitor, a subagent. `at` is when, ISO.
   */
  | { kind: "job"; job: ChatJobPatch; at?: string }
  /** Everything the agent still runs in the background, by id: any other running job has ended. */
  | { kind: "jobs_running"; ids: string[]; at?: string }
  /**
   * Something Feynest tells the person about the chat itself, not the agent's
   * words (T-107): a remembered model the agent no longer offers, dropped.
   */
  | {
      kind: "notice";
      id: string;
      /** In English, for anything that can't word it itself. */
      text: string;
      tone?: "info" | "warn";
      /**
       * What it's about, for the chat to word in the person's language:
       * `model` names the model; for a fallback, `from` the one it left.
       */
      code?: "stale_model" | "fallback_model";
      model?: string;
      from?: string;
      /** True when Feynest picked the fallback automatically (`Auto`) rather than a model pinned by the user. */
      auto?: boolean;
    }
  /**
   * The agent process ended. A non-zero code or an error means it failed;
   * so does `unexpected`, set when it ended without being asked to, whatever
   * its code (agy exits 0 on a signal). A stop Feynest asked for is clean.
   */
  | { kind: "exited"; code: number | null; error?: string; unexpected?: boolean; failure?: ChatFailure }
  /** The agent's process started (again): what failed before is behind it (T-107). */
  | { kind: "started"; at?: string }
  /**
   * A retry in progress: either Feynest retrying a failed turn with backoff,
   * or the agent itself reconnecting/retrying mid-turn (OpenCode `opencode/retry`,
   * Codex `error` with `willRetry`, Claude `system:api_retry`). `max` is omitted
   * when the agent retries without a fixed cap.
   */
  | {
      kind: "retry";
      status: "waiting" | "sending" | "cancelled";
      attempt: number;
      max?: number;
      dueAt?: string;
      source?: "feynest" | "agent";
      error?: string;
      failureKind?: ChatFailureKind;
    }
  /**
   * Fallback preference when a model is unavailable or out of quota (T-107):
   * `null` means Auto (next available model), `FALLBACK_DISABLED` means never
   * switch automatically, or a specific offered model id.
   */
  | { kind: "fallback_model"; model: string | null };

export type ApprovalDecision = "allow_once" | "allow_always" | "deny";

export type AskOutcome = "answered" | "skipped" | "cancelled" | "expired";

/** Added by the chat engine as it records an ask event. Drivers leave it out. */
export interface AskStamp {
  /** `${terminalId}:${run}:${requestId}`: opaque identity for drafts and React keys. */
  key: string;
  /** ISO timestamp when the ask opened. */
  at: string;
}

/** Shared result returned by chat and notch ask-settlement IPC handlers (T-114). */
export type SettleAskResult =
  | { ok: true; outcome: "answered" | "skipped" }
  | { ok: false; reason: "already_settled"; outcome: AskOutcome }
  /** No such ask, or its agent isn't running. */
  | { ok: false; reason: "gone" }
  /** Refused before the agent saw it. The ask stays open. */
  | { ok: false; reason: "invalid"; problem: "too_many" | "too_long" | "malformed" }
  /** Couldn't be handed to the agent. The ask stays open. */
  | { ok: false; reason: "not_sent" };

/** Shared bounds enforced by both the form UI and main-process IPC validation. */
export const CHAT_ANSWER_LIMITS = {
  maxQuestions: 12,
  maxPicks: 20,
  maxAnswerChars: 4000,
  maxIdChars: 1000,
  maxRequestIdChars: 256,
  maxNoteChars: 20_000,
} as const;

/** A file sent with a message; the agent reads it from its path. */
export interface ChatAttachment {
  /** Set while Feynest holds the file, so the chat can open it. */
  id?: string;
  name: string;
  path: string;
  kind: "image" | "file";
  /** A picture of an image, as a data URL, for the chat to show. */
  preview?: string;
}

/** A file attached in the message box, named by its id until it's sent. */
export interface ChatAttachmentInfo extends ChatAttachment {
  id: string;
  size: number;
}

/** What attaching gave: the files, and why any couldn't be attached. */
export interface ChatAttachResult {
  attachments: ChatAttachmentInfo[];
  errors: string[];
}

export type UsageWindowKind = "session" | "weekly" | "monthly" | "other";

export interface UsageWindowSpend {
  usedUsd: number;
  limitUsd: number;
}

/** One active quota or budget window for an agent account or model group (T-97). */
export interface UsageWindow {
  kind: UsageWindowKind;
  /** Optional display label override (e.g. "Monthly budget"). */
  label?: string;
  /** Protocol window token when known (e.g. "five_hour", "seven_day", "monthly", "300m"). */
  window?: string;
  usedPercent?: number;
  resetsAt?: string;
  /** Optional model group or model ids this window governs. */
  modelGroup?: string;
  modelIds?: string[];
  /** Optional monetary spend cap for monthly API / BYOK budgets. */
  spend?: UsageWindowSpend;
}

export interface PlanStep {
  text: string;
  status: "pending" | "active" | "done";
}

export interface ChatQuestion {
  /** What the answer is keyed by when it goes back. */
  id: string;
  /** A short label, e.g. "Colour". */
  header: string;
  question: string;
  /** null: answered in the person's own words. */
  options: { label: string; description?: string; recommended?: boolean }[] | null;
  /** What turns on it, said under the question. */
  why?: string;
  multiSelect: boolean;
  /** An "Other" answer in the person's own words is allowed. */
  allowOther: boolean;
  /** The answer is a secret: typed hidden, and not shown afterwards. */
  secret: boolean;
}

/** Answers by question id; several for a multi-select. */
export type ChatAnswers = Record<string, string[]>;

export interface ChatModelOption {
  id: string;
  label: string;
  /** The name alone, for the chip (Claude's "Default (recommended)" is "Opus 5.5"). */
  short?: string;
  description?: string;
  /** Effort levels this model takes, low to high; empty when it has none. */
  efforts: string[];
  defaultEffort?: string;
  isDefault?: boolean;
}

export interface ChatModeOption {
  id: string;
  label: string;
  /** A word or two, for the chip. */
  short?: string;
  description?: string;
}

/** Whether and how finely an agent session can be forked into a new chat. */
export type ChatForkCapability = "turn" | "latest";

export interface ChatSettings {
  model: string | null;
  effort: string | null;
  mode: string | null;
  /** The mode the agent is working in now, when that isn't `mode` yet: Codex takes a new mode from its next turn. */
  appliedMode?: string | null;
}
