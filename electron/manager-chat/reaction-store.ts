import type { ChatAssistantMessage, ChatMessage, ChatUserMessage } from "../../shared/chat-transcript";
import { isReaction, type ChatReactionEmoji } from "../../shared/chat-reactions";
import { chatStateFile } from "./chat-state-file";

/**
 * Reactions, kept beside the conversation: the agents' own records have no
 * place for them, and a conversation read back from one gives its messages
 * new ids. So each is kept with the words it was put on, and which of the
 * messages with those words it was, counted from the first.
 */
export interface SavedReaction {
  role: "user" | "assistant";
  /** The start of the message's words, spaces folded. */
  words: string;
  nth: number;
  by: "user" | "agent";
  emoji: ChatReactionEmoji;
  /** The person's: the agent has been told of it. */
  told?: boolean;
}

export interface ChatReactionStore {
  get(terminalId: string): SavedReaction[] | null;
  set(terminalId: string, reactions: SavedReaction[]): void;
  delete(terminalId: string): void;
}

const MAX_WORDS = 400;
export const MAX_REACTIONS = 300;

export function chatReactionStore(file: string, log: (line: string) => void): ChatReactionStore {
  return chatStateFile<SavedReaction[]>({
    file,
    what: "chat reactions",
    log,
    parse: (value) => (Array.isArray(value) ? value.filter(isSaved).slice(-MAX_REACTIONS) : null),
    spare: () => true,
  });
}

function isSaved(value: unknown): value is SavedReaction {
  const r = value as SavedReaction | null;
  return !!r && typeof r === "object" && (r.role === "user" || r.role === "assistant") && typeof r.words === "string" && Number.isInteger(r.nth) &&
    (r.by === "user" || r.by === "agent") && isReaction(r.emoji);
}

type Said = ChatUserMessage | ChatAssistantMessage;

export function messageWords(message: Said): string {
  const text = message.role === "user" ? message.text : message.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join(" ");
  return text.replace(/\s+/g, " ").trim().slice(0, MAX_WORDS);
}

/** Where a message is, in terms that hold when its id doesn't. */
export function anchorOf(messages: readonly ChatMessage[], message: Said): Pick<SavedReaction, "role" | "words" | "nth"> {
  const words = messageWords(message);
  let nth = 0;
  for (const m of messages) {
    if (m === message) break;
    if (m.role === message.role && messageWords(m) === words) nth++;
  }
  return { role: message.role, words, nth };
}

/** The message a kept reaction is on, in a conversation read back; null when it isn't there. */
export function findAnchored(messages: readonly ChatMessage[], at: Pick<SavedReaction, "role" | "words" | "nth">): Said | null {
  const same = messages.filter((m): m is Said => m.role === at.role && messageWords(m) === at.words);
  if (same.length > 0) return same[at.nth] ?? same.at(-1)!;
  // The record can wrap a message's words, say with the files sent with it.
  const start = at.words.slice(0, 200);
  return start.length < 20 ? null : (messages.filter((m): m is Said => m.role === at.role && messageWords(m).includes(start)).at(-1) ?? null);
}
