import { isAgentTerminalType } from "../../shared/agent-adapters";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useProjectStore } from "../stores/projectStore";
import { useTerminalRuntimeStore } from "../terminal/terminalRuntimeStore";
import type { TerminalData } from "../types";
import { agentsIn, nameNewAgent, settleAgentNames } from "./agentNames";

/**
 * Gives agents on the open workdesk their one name and keeps the workdesk's
 * list of names given, so none comes back (T-22). The rules are in
 * agentNames.ts; this only reads and writes the stores.
 */

function activeCanvas() {
  const { canvases, activeCanvasId } = useCanvasRegistryStore.getState();
  return canvases.find((c) => c.id === activeCanvasId) ?? null;
}

/** Every name given on the open workdesk: the ones it remembers and the ones its agents have now. */
function usedNames(): string[] {
  const live = useProjectStore.getState().projects.flatMap((p) =>
    p.worktrees.flatMap((w) => w.terminals.flatMap((t) => [t.agentName, t.customTitle?.trim()].filter((n): n is string => !!n))),
  );
  return [...(activeCanvas()?.agentNamesUsed ?? []), ...live];
}

function remember(names: readonly string[]) {
  const canvas = activeCanvas();
  if (canvas && names.length) useCanvasRegistryStore.getState().noteAgentNames(canvas.id, names);
}

/**
 * A new agent with its name, before it goes on the workdesk: the role the
 * manager gave it, else the next number until the agent names its session.
 */
export function withAgentName(terminal: TerminalData, role?: string | null): TerminalData {
  if (terminal.agentName || !isAgentTerminalType(terminal.type)) return terminal;
  const effectiveRole = role ?? (terminal.type === "custom" && terminal.title?.trim() ? terminal.title.trim() : undefined);
  const named = nameNewAgent({ type: terminal.type, role: effectiveRole }, usedNames());
  remember([named.agentName]);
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
  // The manager's session is titled after Feynest's briefing, not its work:
  // it keeps the name it has.
  const manager = activeCanvas()?.workspaceManagerTerminalId ?? null;
  const titles = new Map(agents.map((a) => [a.id, a.id === manager ? undefined : runtime[a.id]?.telemetry?.session_title]));
  const changes = settleAgentNames(agents, usedNames(), titles);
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
