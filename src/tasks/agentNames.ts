import { findAgentAdapter } from "../../shared/agent-adapters";
import { chatTitle } from "../toolbar/chatHistoryModel";

/**
 * Where an agent's name came from (T-22). It's given once and kept: on its
 * tile, in the sidebar, the chat's task tray and the board, and never handed
 * to another agent on the same workdesk.
 *
 * - role: the manager named it when it opened it (spawn_terminal `name`).
 * - prompt: a few words of the first thing it was asked, as chats are named.
 * - number: nothing to name it by yet: "Claude 3", a number that never moves.
 *   Its first prompt, when one comes, names it once (as a new chat is named
 *   by its first message); after that it's fixed.
 *
 * A name you give it (customTitle) always wins over all of these.
 */
export type AgentNameSource = "role" | "prompt" | "number";

export interface Named {
  id: string;
  type: string;
  title: string;
  customTitle?: string;
  agentName?: string;
  agentNameFrom?: AgentNameSource;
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

/**
 * A short name from the first thing an agent was asked, as the chat history
 * names a chat (chatTitle): its first typed line, a manager briefing's role,
 * cut to its first sentence and a few words. Null when there's nothing a
 * person would call it by: a task brief, a manager briefing, only a paste.
 */
export function nameFromPrompt(prompt: string | null | undefined): string | null {
  if (!prompt || isTaskBrief(prompt)) return null;
  const title = chatTitle(prompt);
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

/** The name a new agent starts with: the manager's role name, else its prompt, else a number. */
export function nameNewAgent(
  agent: { type: string; role?: string | null; prompt?: string | null; number?: number },
  used: Iterable<string>,
): { agentName: string; agentNameFrom: AgentNameSource } {
  const role = cleanRoleName(agent.role);
  if (role) return { agentName: claimName(role, used), agentNameFrom: "role" };
  const fromPrompt = nameFromPrompt(agent.prompt);
  if (fromPrompt) return { agentName: claimName(fromPrompt, used), agentNameFrom: "prompt" };
  const base = agentShortName(agent.type);
  // An agent from before stable names keeps the number it was shown, if no one has had it.
  if (agent.number && !new Set([...used].map(key)).has(key(`${base} ${agent.number}`))) {
    return { agentName: `${base} ${agent.number}`, agentNameFrom: "number" };
  }
  return { agentName: claimName(base, used, true), agentNameFrom: "number" };
}

export interface NameChange {
  id: string;
  agentName: string;
  agentNameFrom: AgentNameSource;
}

/**
 * What to change so every agent on a workdesk has its one name: those
 * without one get it (agents from before stable names, once, keeping the
 * number they were shown), and a numbered one that has since had its first
 * prompt is named by it, once. Names already given are never changed.
 *
 * `agents` is every agent on the workdesk in the order they were added,
 * `used` every name ever given there, `firstPrompts` what each was first
 * asked, where known. Pure, so the rules can be tested.
 */
export function settleAgentNames(
  agents: ReadonlyArray<Named & { initialPrompt?: string }>,
  used: Iterable<string>,
  firstPrompts: ReadonlyMap<string, string | undefined>,
): NameChange[] {
  const taken = new Set<string>([...used]);
  for (const a of agents) {
    if (a.agentName) taken.add(a.agentName);
    if (a.customTitle?.trim()) taken.add(a.customTitle.trim());
  }
  const legacy = legacyNumbers(agents.filter((a) => !a.agentName));
  const changes: NameChange[] = [];
  for (const a of agents) {
    if (!a.agentName) {
      const named = nameNewAgent({ type: a.type, prompt: a.initialPrompt ?? firstPrompts.get(a.id), number: legacy.get(a.id) }, taken);
      taken.add(named.agentName);
      changes.push({ id: a.id, ...named });
      continue;
    }
    if (a.agentNameFrom !== "number") continue;
    const fromPrompt = nameFromPrompt(firstPrompts.get(a.id));
    if (!fromPrompt) continue;
    const agentName = claimName(fromPrompt, taken);
    taken.add(agentName);
    changes.push({ id: a.id, agentName, agentNameFrom: "prompt" });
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
  return projects.flatMap((p) => p.worktrees.flatMap((w) => w.terminals.filter((t) => !t.stashed && findAgentAdapter(t.type))));
}
