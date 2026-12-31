import { isAgentTerminalType } from "../../shared/agent-adapters";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useManagerChatStore } from "../stores/managerChatStore";
import { useProjectStore } from "../stores/projectStore";
import { useTerminalRuntimeStore } from "../terminal/terminalRuntimeStore";
import type { TerminalData } from "../types";
import { agentsIn, firstPromptNameFromMessages, nameFromPrompt, nameNewAgent, settleAgentNames } from "./agentNames";

/**
 * Gives agents on the open workdesk their one name and keeps the workdesk's
 * list of names given, so none comes back (T-22). The rules are in
 * agentNames.ts; this only reads and writes the stores.
 */

function canvasById(canvasId?: string) {
  const { canvases, activeCanvasId } = useCanvasRegistryStore.getState();
  const targetId = canvasId ?? activeCanvasId;
  return canvases.find((c) => c.id === targetId) ?? null;
}

/** Every name given on the target workdesk: the ones it remembers and the ones its agents have now. */
function usedNames(canvasId?: string): string[] {
  const { activeCanvasId } = useCanvasRegistryStore.getState();
  const target = canvasById(canvasId);
  const projects = !canvasId || canvasId === activeCanvasId
    ? useProjectStore.getState().projects
    : (target?.scene?.projects ?? []);
  const live = projects.flatMap((p) =>
    p.worktrees.flatMap((w) => w.terminals.flatMap((t) => [t.agentName, t.customTitle?.trim()].filter((n): n is string => !!n))),
  );
  return [...(target?.agentNamesUsed ?? []), ...live];
}

function remember(names: readonly string[], canvasId?: string) {
  const canvas = canvasById(canvasId);
  if (canvas && names.length) useCanvasRegistryStore.getState().noteAgentNames(canvas.id, names);
}

/**
 * A new agent with its name, before it goes on the workdesk: the role the
 * manager gave it, else the next number until the agent names its session.
 */
export function withAgentName(
  terminal: TerminalData,
  role?: string | null,
  promptName?: string | null,
  canvasId?: string,
): TerminalData {
  if (terminal.agentName || !isAgentTerminalType(terminal.type)) return terminal;
  const effectiveRole = role ?? (terminal.type === "custom" && terminal.title?.trim() ? terminal.title.trim() : undefined);
  const named = nameNewAgent({ type: terminal.type, role: effectiveRole, promptName }, usedNames(canvasId));
  remember([named.agentName], canvasId);
  return { ...terminal, ...named };
}

/**
 * Names the agents that don't have one yet (agents from before stable
 * names, once), and names an agent by its own session title when it gives
 * or changes one (T-87).
 */
export function settleNamesNow(): void {
  const agents = agentsIn(useProjectStore.getState().projects);
  if (agents.length === 0) return;
  const runtime = useTerminalRuntimeStore.getState().terminals;
  const transcripts = useManagerChatStore.getState().transcripts;
  // The manager's session is titled after Feynest's briefing, not its work:
  // it keeps the name it has.
  const manager = canvasById()?.workspaceManagerTerminalId ?? null;
  const titles = new Map(agents.map((a) => [a.id, a.id === manager ? undefined : runtime[a.id]?.telemetry?.session_title]));
  const promptNames = new Map(
    agents.map((a) => {
      if (a.id === manager) return [a.id, null] as const;
      const derived =
        firstPromptNameFromMessages(transcripts[a.id]?.messages) ??
        nameFromPrompt(runtime[a.id]?.telemetry?.first_user_prompt) ??
        (a.initialPromptSent ? nameFromPrompt(a.initialPrompt) : null);
      return [a.id, derived] as const;
    }),
  );
  const changes = settleAgentNames(agents, usedNames(), titles, promptNames);
  // Names already given are remembered too: a workdesk from before this
  // keeps its agents' names out of reach of new ones once they close.
  const kept = agents.flatMap((a) => [a.agentName, a.customTitle?.trim()].filter((n): n is string => !!n));
  remember([...kept, ...changes.map((c) => c.agentName)]);
  if (changes.length) useProjectStore.getState().setAgentNames(changes);
}

let started = false;

/** Keeps names settled as agents come and go and name their sessions. Once per window. */
export function keepAgentNamesSettled(): () => void {
  if (started) return () => {};
  started = true;
  let queued = false;
  const settle = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      settleNamesNow();
    });
  };
  const unsubs = [
    useProjectStore.subscribe((s, prev) => {
      if (s.projects !== prev.projects) settle();
    }),
    useTerminalRuntimeStore.subscribe((s, prev) => {
      if (s.terminals !== prev.terminals) settle();
    }),
    // Chat-mode agents have no terminal runtime; name them when their first real
    // user message arrives or hydrates (skipping agents that already have a stable non-number name).
    useManagerChatStore.subscribe((s, prev) => {
      if (s.transcripts === prev.transcripts) return;
      const agentsById = new Map(agentsIn(useProjectStore.getState().projects).map((a) => [a.id, a]));
      for (const id of Object.keys(s.transcripts)) {
        const nextMsgs = s.transcripts[id]?.messages;
        const prevMsgs = prev.transcripts[id]?.messages;
        if ((nextMsgs?.length ?? 0) === (prevMsgs?.length ?? 0)) continue;
        const agent = agentsById.get(id);
        if (!agent) continue;
        if (agent.customTitle?.trim()) continue;
        if (agent.agentName && agent.agentNameFrom && agent.agentNameFrom !== "number") continue;
        // Only user messages can derive a prompt name.
        const added = nextMsgs?.slice(prevMsgs?.length ?? 0) ?? [];
        if (added.some((m) => m.role === "user")) {
          settle();
          return;
        }
      }
    }),
    // A workdesk switched to, or restored, settles its own names.
    useCanvasRegistryStore.subscribe((s, prev) => {
      if (s.activeCanvasId !== prev.activeCanvasId) settle();
    }),
  ];
  settle();
  return () => {
    started = false;
    for (const u of unsubs) u();
  };
}
