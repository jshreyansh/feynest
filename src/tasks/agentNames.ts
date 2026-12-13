import { findAgentAdapter, isAgentTerminalType } from "../../shared/agent-adapters";
import { chatTitle } from "../toolbar/chatHistoryModel";

/**
 * Where an agent's name came from (T-22, T-87). It's shown on its tile, in
 * the sidebar, the chat's task tray and the board, and never handed to
 * another agent on the same workdesk.
 *
 * - role: the manager named it when it opened it (spawn_terminal `name`).
 *   Kept for good.
 * - session: the agent's own name for its session (Claude's title or its
 *   /rename, OpenCode's title, a Codex thread name). It follows the agent:
 *   when the agent renames its session, the name changes with it.
 * - number: nothing to name it by yet: "Claude 3", a number that never
 *   moves, until a real conversation starts or the agent names its session.
 * - prompt: a short descriptive name from the first substantive user prompt
 *   in the thread (chat or terminal). Gives way to the agent's own session
 *   title if the CLI emits one later.
 *
 * A name you give it (customTitle) always wins over all of these, and while
 * it has one the agent's title doesn't touch its name.
 */
export type AgentNameSource = "role" | "session" | "number" | "prompt";

export interface Named {
  id: string;
  type: string;
  title: string;
  customTitle?: string;
  agentName?: string;
  agentNameFrom?: AgentNameSource;
  /** For a session/prompt name: the raw text it was made from, to avoid rename loops. */
  agentNameBasis?: string;
  initialPrompt?: string;
  initialPromptSent?: boolean;
}

/** The provider's short name, for "Claude 3"; the provider itself is shown by its icon. */
export function agentShortName(type: string): string {
  const shown = findAgentAdapter(type)?.displayName ?? type;
  return shown.replace(/\s+(?:Code|CLI)$/i, "") || type;
}

const MAX_NAME = 36;
/** Openers that say nothing about the work: no name is better than "Ok". */
const VAGUE = new Set(["hi", "hey", "hello", "ok", "okay", "yes", "no", "help", "this", "that", "go", "go on", "continue", "thanks", "test", "看看", "继续", "好的"]);
const ASKING = /^(?:please|pls|could you|can you|would you|help me|i want you to|i need you to|you are|you're|帮我|请你?|麻烦)\s+(?:(?:a|an|the)\s+)?/i;
/** Leading wire/manager delivery header stripped before deriving a descriptive thread name. */
const SENDER_PREFIX = /^\[From [^\]]+\]\s*/i;

/**
 * A short descriptive name from a prompt or first substantive user message.
 * Null when there's nothing a person would call it by: a task brief, a
 * manager briefing, only a paste, or a vague opener ("hi", "ok").
 */
export function nameFromPrompt(prompt: string | null | undefined): string | null {
  if (!prompt) return null;
  const cleaned = prompt.trim().replace(SENDER_PREFIX, "").trim();
  if (!cleaned || isTaskBrief(cleaned)) return null;
  const title = chatTitle(cleaned);
  if (title.kind !== "text") return null;
  let text = title.text.replace(ASKING, "").trim();
  const stop = text.search(/[.!?。！？；;](?:\s|$)/);
  if (stop > 0) text = text.slice(0, stop).trim();
  text = text.replace(/[\s,:;–—-]+$/, "");
  if (text.length > MAX_NAME) {
    const cut = text.slice(0, MAX_NAME);
    const space = cut.lastIndexOf(" ");
    text = `${(space > MAX_NAME / 2 ? cut.slice(0, space) : cut).replace(/[\s,:;–—-]+$/, "")}…`;
  }
  if (text.replace(/[^\p{L}\p{N}]/gu, "").length < 2 || VAGUE.has(text.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, "").trim())) return null;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** First substantive prompt name from a chat transcript's user messages (skips vague openers and task briefs). */
export function firstPromptNameFromMessages(
  messages: ReadonlyArray<{ role: string; text?: string }> | undefined,
): string | null {
  if (!messages || messages.length === 0) return null;
  for (const m of messages) {
    if (m.role !== "user" || !m.text) continue;
    const derived = nameFromPrompt(m.text);
    if (derived) return derived;
  }
  return null;
}

/** Text Feynest types in for a task or a wire, not something said in a person's words. */
export function isTaskBrief(text: string): boolean {
  return /^\s*(?:<pasted_content[^>]*>\s*)?(?:Feynest task T-\d+ \(|Task T-\d+[. (]|\[(?:Question from|Handed off by|Answer from|Message from) )/.test(text);
}

/** A role name as the manager gave it: one line, not too long. */
export function cleanRoleName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const line = name.replace(/\s+/g, " ").trim();
  if (!line) return null;
  return line.length > 48 ? `${line.slice(0, 47).trimEnd()}…` : line;
}

const key = (name: string) => name.trim().toLowerCase();

/**
 * `base`, or `base 2`, `base 3`… whichever no agent on the workdesk has had.
 * Numbered names ("Claude") always carry a number, one past the highest
 * ever given, so a number never comes back after its agent is closed.
 */
export function claimName(base: string, used: Iterable<string>, numbered = false): string {
  const taken = new Set([...used].map(key));
  if (numbered) {
    const pattern = new RegExp(`^${escapeRegExp(key(base))} (\\d+)$`);
    let top = 0;
    for (const name of taken) {
      const m = name.match(pattern);
      if (m) top = Math.max(top, Number(m[1]));
    }
    return `${base} ${top + 1}`;
  }
  if (!taken.has(key(base))) return base;
  for (let n = 2; ; n += 1) if (!taken.has(key(`${base} ${n}`))) return `${base} ${n}`;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The name a new agent starts with: the manager's role name, else the next
 * number. Its own session title, when it gives one, names it after that
 * (settleAgentNames); Feynest doesn't make a name from what it was asked.
 */
export function nameNewAgent(
  agent: { type: string; role?: string | null; promptName?: string | null; number?: number },
  used: Iterable<string>,
): { agentName: string; agentNameFrom: AgentNameSource; agentNameBasis?: string } {
  const role = cleanRoleName(agent.role);
  if (role) return { agentName: claimName(role, used), agentNameFrom: "role" };
  const promptName = cleanRoleName(agent.promptName);
  if (promptName) {
    return {
      agentName: claimName(promptName, used),
      agentNameFrom: "prompt",
      agentNameBasis: promptName,
    };
  }
  const base = agentShortName(agent.type);
  // An agent from before stable names keeps the number it was shown, if no one has had it.
  if (agent.number && !new Set([...used].map(key)).has(key(`${base} ${agent.number}`))) {
    return { agentName: `${base} ${agent.number}`, agentNameFrom: "number" };
  }
  return { agentName: claimName(base, used, true), agentNameFrom: "number" };
}

/** An agent's session title as a name: one line, not too long. Null when there's none. */
export function cleanSessionTitle(title: unknown): string | null {
  return cleanRoleName(title);
}

export interface NameChange {
  id: string;
  agentName: string;
  agentNameFrom: AgentNameSource;
  /** Set with a session name: the title it came from. */
  agentNameBasis?: string;
}

/**
 * What to change so every agent on a workdesk has its one name (T-22, T-87):
 *
 * - one without a name gets one: the agent's session title if it has given
 *   one, else a number (an agent from before stable names keeps the number
 *   it was shown);
 * - a numbered one, or one named from its prompt before T-87, takes the
 *   agent's own session title once it has one;
 * - one named by its session follows the agent when it renames the session;
 * - a role name, and any agent you've named (customTitle), stay as they are.
 *
 * A title another agent on the workdesk has had gets a number ("Fix login
 * 2"): names are never reused. `agents` is every agent on the workdesk in
 * the order they were added, `used` every name ever given there,
 * `sessionTitles` each agent's own title for its session, where it has one.
 * Pure, so the rules can be tested.
 */
export function settleAgentNames(
  agents: ReadonlyArray<Named>,
  used: Iterable<string>,
  sessionTitles: ReadonlyMap<string, string | undefined>,
  promptNames?: ReadonlyMap<string, string | null | undefined>,
): NameChange[] {
  const taken = new Set<string>([...used]);
  for (const a of agents) {
    if (a.agentName) taken.add(a.agentName);
    if (a.customTitle?.trim()) taken.add(a.customTitle.trim());
  }
  const legacy = legacyNumbers(agents.filter((a) => !a.agentName));
  const changes: NameChange[] = [];
  const fromDerived = (
    id: string,
    title: string,
    source: "session" | "prompt",
    own?: string,
  ): NameChange => {
    // Its own current name doesn't count against it.
    const others = own ? [...taken].filter((n) => n !== own) : taken;
    const agentName = claimName(title, others);
    taken.add(agentName);
    return { id, agentName, agentNameFrom: source, agentNameBasis: title };
  };
  for (const a of agents) {
    const title = cleanSessionTitle(sessionTitles.get(a.id));
    const promptTitle = cleanSessionTitle(promptNames?.get(a.id));
    const yours = !!a.customTitle?.trim();
    if (!a.agentName) {
      if (title && !yours) {
        changes.push(fromDerived(a.id, title, "session"));
        continue;
      }
      if (promptTitle && !yours) {
        changes.push(fromDerived(a.id, promptTitle, "prompt"));
        continue;
      }
      const fallbackRole = a.type === "custom" && a.title?.trim() ? a.title.trim() : undefined;
      const named = nameNewAgent({ type: a.type, role: fallbackRole, number: legacy.get(a.id) }, taken);
      taken.add(named.agentName);
      changes.push({ id: a.id, ...named });
      continue;
    }
    if (a.agentNameFrom === "role" || yours) continue;
    if (title) {
      if (a.agentNameFrom === "session" && (a.agentNameBasis ?? a.agentName) === title) continue;
      changes.push(fromDerived(a.id, title, "session", a.agentName));
      continue;
    }
    if (promptTitle && a.agentNameFrom === "number") {
      changes.push(fromDerived(a.id, promptTitle, "prompt", a.agentName));
    }
  }
  return changes;
}

/**
 * The number each agent was shown before names were kept ("Claude Code 2"
 * was the second Claude on the workdesk), so the one-time move to stable
 * names doesn't renumber what you've been looking at.
 */
function legacyNumbers(agents: readonly Named[]): Map<string, number> {
  const seen = new Map<string, number>();
  const out = new Map<string, number>();
  for (const a of agents) {
    if (a.customTitle?.trim()) continue;
    const n = (seen.get(a.type) ?? 0) + 1;
    seen.set(a.type, n);
    out.set(a.id, n);
  }
  return out;
}

/**
 * What each agent on a workdesk is called: the name you gave it, else the
 * one it was given when it started. Never by position, so closing one
 * doesn't rename the others.
 */
export function agentNames(terminals: readonly Named[]): Map<string, string> {
  return new Map(terminals.map((t) => [t.id, agentNameOf(t)]));
}

/** One agent's name, by the same rule. */
export function agentNameOf(t: Named): string {
  return t.customTitle?.trim() || t.agentName || (findAgentAdapter(t.type) ? agentShortName(t.type) : t.title);
}

/** Every agent on one workdesk, in the order they were added. */
export function agentsIn(projects: ReadonlyArray<{ worktrees: ReadonlyArray<{ terminals: ReadonlyArray<Named & { stashed?: boolean }> }> }>): Named[] {
  return projects.flatMap((p) => p.worktrees.flatMap((w) => w.terminals.filter((t) => !t.stashed && isAgentTerminalType(t.type))));
}
