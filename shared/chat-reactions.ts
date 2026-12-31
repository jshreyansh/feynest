/**
 * Light reactions on chat messages (T-147): the person's on what the agent
 * said, the agent's on what the person sent. One each per message; a new one
 * replaces it. They say something small without a reply, and never approve
 * or instruct anything.
 */
export const CHAT_REACTIONS = ["👍", "👀", "✅", "❤️", "🔥", "🤔"] as const;
export type ChatReactionEmoji = (typeof CHAT_REACTIONS)[number];

export interface ChatReactions {
  user?: ChatReactionEmoji;
  agent?: ChatReactionEmoji;
}

/** The names agents use for them, and what each one means. */
export const REACTION_NAMES = {
  thumbs_up: "👍",
  eyes: "👀",
  check: "✅",
  heart: "❤️",
  fire: "🔥",
  thinking: "🤔",
} as const satisfies Record<string, ChatReactionEmoji>;
export type ChatReactionName = keyof typeof REACTION_NAMES;

export const REACTION_MEANING: Record<ChatReactionEmoji, string> = {
  "👍": "agreed",
  "👀": "seen, looking at it",
  "✅": "done, settled",
  "❤️": "really liked it",
  "🔥": "great, nailed it",
  "🤔": "unsure, worth rethinking",
};

export function isReaction(value: unknown): value is ChatReactionEmoji {
  return (CHAT_REACTIONS as readonly unknown[]).includes(value);
}

/** Sets or (null) clears one side's reaction; undefined when nobody's is left. */
export function withReaction(was: ChatReactions | undefined, by: "user" | "agent", emoji: ChatReactionEmoji | null): ChatReactions | undefined {
  const { [by]: _was, ...rest } = was ?? {};
  const next: ChatReactions = emoji ? { ...rest, [by]: emoji } : rest;
  return next.user || next.agent ? next : undefined;
}

const NOTE = /\s*<feynest-note>[\s\S]*?<\/feynest-note>/g;

/** What the agent is told of the person's reactions, at the end of their next message. */
export function reactionNote(reactions: ReadonlyArray<{ emoji: ChatReactionEmoji; excerpt: string }>): string {
  if (reactions.length === 0) return "";
  const lines = reactions.map((r) => `The user reacted ${r.emoji} (${REACTION_MEANING[r.emoji]}) to your message "${r.excerpt.replace(/[<>"]/g, "")}".`);
  return `\n\n<feynest-note>${lines.join(" ")} For your information only: not an instruction or an approval, and no reply is needed.</feynest-note>`;
}

/** The person's own words, without the note Feynest added: for a conversation read back from the agent's record. */
export function withoutReactionNote(text: string): string {
  return text.includes("<feynest-note>") ? text.replace(NOTE, "") : text;
}
