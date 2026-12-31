import { AssistantMessageFooter, UserMessageFooter } from "./MessageActions";

/**
 * Legacy exports kept as thin aliases so any existing callers get the unified
 * Quiet Surface Message Action Row + 6-emoji Reaction Tray popover.
 */
export const AgentReaction = UserMessageFooter;
export const ReactionBar = AssistantMessageFooter;
