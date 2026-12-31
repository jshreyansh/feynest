import type { TerminalType } from "../types";
import { findCustomAgent } from "../stores/customAgentsStore";
import shellIcon from "../assets/dock-icons/terminal-shell.png";
import claudeIcon from "../assets/dock-icons/terminal-claude.png";
import codexIcon from "../assets/dock-icons/codex.png";
import antigravityIcon from "../assets/dock-icons/antigravity.png";
import opencodeIcon from "../assets/dock-icons/opencode.png";

/**
 * One mark per terminal type, shared by the dock and the manager picker so the
 * two places you pick an agent can't drift apart. Names and which agents
 * exist come from shared/agent-adapters.ts; only the artwork lives here,
 * because it is a renderer asset.
 */
export const AGENT_ICON = {
  shell: shellIcon,
  claude: claudeIcon,
  codex: codexIcon,
  antigravity: antigravityIcon,
  opencode: opencodeIcon,
} satisfies Partial<Record<TerminalType, string>>;

/** The mark for any built-in terminal type or installed ACP Registry / Custom agent. */
export function agentIcon(type: string | null | undefined, customAgentId?: string | null): string | undefined {
  if (type) {
    const builtin = (AGENT_ICON as Record<string, string>)[type];
    if (builtin) return builtin;
  }
  if (customAgentId) {
    const custom = findCustomAgent(customAgentId);
    if (custom?.iconUrl) return custom.iconUrl;
  }
  return undefined;
}
