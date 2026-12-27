import { useAuiState } from "@assistant-ui/react";
import { CHAT_REACTIONS, type ChatReactions } from "../../../shared/chat-reactions";
import { reactInChat } from "../../actions/managerChatMode";
import { useT } from "../../i18n/useT";
import { useChatId } from "./ViewedImageCard";

function useReactions(): ChatReactions | undefined {
  return useAuiState((s) => (s.message.metadata as { custom?: { reactions?: ChatReactions } } | undefined)?.custom?.reactions);
}

/** The agent's reaction, under what the person sent. */
export function AgentReaction() {
  const t = useT();
  const emoji = useReactions()?.agent;
  if (!emoji) return null;
  const label = t.chat_reaction_agent(t.chat_reactions[emoji]);
  return (
    <span role="img" aria-label={label} title={label} className="tc-reaction tc-enter-fade-up mt-1" data-chosen="">
      {emoji}
    </span>
  );
}

/**
 * The person's reaction on a finished reply: the one they gave stays in view,
 * and the four show in the space under the message while it's pointed at.
 * It interrupts nothing: the agent hears of it with their next message.
 */
export function ReactionBar() {
  const t = useT();
  const chatId = useChatId();
  const messageId = useAuiState((s) => s.message.id);
  const ready = useAuiState((s) => s.message.status?.type !== "running" && s.message.content.some((p) => p.type === "text"));
  const mine = useReactions()?.user;
  // A past session has no agent to tell.
  if (!chatId || !ready) return null;
  return (
    <>
      {mine && (
        <button
          type="button"
          className="tc-reaction tc-enter-fade-up self-start"
          data-chosen=""
          title={t.chat_reaction_remove(t.chat_reactions[mine])}
          aria-label={t.chat_reaction_remove(t.chat_reactions[mine])}
          onClick={() => void reactInChat(chatId, messageId, null)}
        >
          {mine}
        </button>
      )}
      <div role="group" aria-label={t.chat_react} className="tc-reaction-bar">
        {CHAT_REACTIONS.map((emoji) => (
          <button
            key={emoji}
            type="button"
            className="tc-reaction"
            aria-pressed={mine === emoji}
            title={t.chat_reactions[emoji]}
            aria-label={t.chat_reactions[emoji]}
            onClick={() => void reactInChat(chatId, messageId, mine === emoji ? null : emoji)}
          >
            {emoji}
          </button>
        ))}
      </div>
    </>
  );
}
