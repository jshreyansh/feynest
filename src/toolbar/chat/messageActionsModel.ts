import type { ChatForkCapability } from "../../../shared/chat-events";
import type { ChatMessage, ChatTranscript } from "../../../shared/chat-transcript";
import { parseQuotedReply } from "../../../shared/chat-reply";

/**
 * Pure view-model helpers for the Chat View message action row (Copy, Reply,
 * Reaction Tray, and capability-gated Fork). Kept DOM-free for unit tests.
 */

export interface MessageCopyPart {
  readonly type: string;
  readonly text?: string;
}

/**
 * Extracts clean human-readable text to copy from a message's parts:
 * - Assistant turns: joins prose `text` parts with blank lines, skipping raw tool JSON & thinking.
 * - User turns: joins text parts; if wrapped in a formatted quoted reply, copies the user's reply body.
 */
export function extractMessageCopyText(role: "user" | "assistant", parts: readonly MessageCopyPart[]): string {
  const joined = parts
    .filter((p) => p.type === "text" && typeof p.text === "string" && p.text.trim().length > 0)
    .map((p) => p.text!.trim())
    .join("\n\n");
  if (!joined) return "";
  if (role === "user") {
    const parsed = parseQuotedReply(joined);
    if (parsed && parsed.body.trim()) return parsed.body.trim();
  }
  return joined;
}

/**
 * Computes a map from visible message id to its 0-based `turnIndex` (matching
 * `extractUserPromptText` in `electron/session-fork.ts`), counting both real
 * user messages and manager briefings (which are Turn 0 in on-disk JSONLs).
 * Each assistant message inherits the `turnIndex` of the user turn it answers.
 */
export function buildTurnIndexMap(messages: readonly ChatMessage[]): Map<string, number> {
  const map = new Map<string, number>();
  let currentTurn = -1;
  for (const m of messages) {
    if (m.role === "user" || (m.role === "note" && m.kind === "briefing")) {
      currentTurn += 1;
      map.set(m.id, currentTurn);
    } else if (m.role === "assistant" && currentTurn >= 0) {
      map.set(m.id, currentTurn);
    }
  }
  return map;
}

/** Resolves a message id (including wake-split synthetic ids like `<id>:wake-0`) to its turnIndex. */
export function turnIndexForMessage(turnMap: ReadonlyMap<string, number>, messageId: string): number | null {
  const direct = turnMap.get(messageId);
  if (direct !== undefined) return direct;
  const baseId = messageId.replace(/:wake-\d+$/, "");
  const fallback = turnMap.get(baseId);
  return fallback !== undefined ? fallback : null;
}

/** Returns the latest finished assistant message id that has text content, or null. */
export function lastFinishedAssistantId(messages: readonly ChatMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m.role !== "assistant" || !m.done) continue;
    if (m.parts.some((p) => p.type === "text" && p.text.trim().length > 0)) return m.id;
  }
  return null;
}

/**
 * Resolves the honest fork capability for a live chat:
 * - Requires an active `sessionId`.
 * - Trusts `transcript.capabilities.fork` when present (including ACP `sessionCapabilities.fork`).
 * - Claude & Codex support turn-level JSONL fork whenever a sessionId exists.
 * - All other agents stay strictly capability-gated (never fake fork).
 */
export function effectiveForkCapability(
  agent: string,
  transcript: Pick<ChatTranscript, "sessionId" | "capabilities">,
): ChatForkCapability | null {
  if (!transcript.sessionId) return null;
  if (transcript.capabilities?.fork) return transcript.capabilities.fork;
  if (agent === "claude" || agent === "codex") return "turn";
  return null;
}

/** Cross-provider fork target for JSONL-backed agents (Claude <-> Codex), or null. */
export function crossForkTarget(agent: string): "claude" | "codex" | null {
  if (agent === "claude") return "codex";
  if (agent === "codex") return "claude";
  return null;
}

/**
 * Determines whether a specific message in the thread should show the native Fork action:
 * - `"turn"` capability: any message belonging to a valid turn (`turnIndex >= 0`).
 * - `"latest"` capability (ACP tip-only `session/fork`): ONLY the latest finished assistant reply.
 */
export function canForkAtMessage(input: {
  forkCapability: ChatForkCapability | null;
  isLatestFinishedAssistant: boolean;
  turnIndex: number | null;
}): boolean {
  if (!input.forkCapability) return false;
  if (input.forkCapability === "turn") return input.turnIndex !== null && input.turnIndex >= 0;
  return input.isLatestFinishedAssistant;
}

export type MessageForkMode = "native-turn" | "native-latest" | "carry-over";

/**
 * Resolves the honest branching mode for any message across all chat-capable agents:
 * - `"native-turn"`: Claude & Codex JSONL turn-level fork (including Claude ↔ Codex).
 * - `"native-latest"`: ACP agent natively advertising `session/fork` on the latest reply.
 * - `"carry-over"`: Universal honest fallback ("Continue in new chat") for any agent or
 *   earlier message that does not expose native turn-level forking.
 */
export function resolveMessageForkMode(input: {
  forkCapability: ChatForkCapability | null;
  isLatestFinishedAssistant: boolean;
  turnIndex: number | null;
  hasTranscript: boolean;
}): MessageForkMode | null {
  if (input.forkCapability === "turn" && input.turnIndex !== null && input.turnIndex >= 0) {
    return "native-turn";
  }
  if (input.forkCapability === "latest" && input.isLatestFinishedAssistant) {
    return "native-latest";
  }
  if (input.hasTranscript) {
    return "carry-over";
  }
  return null;
}
