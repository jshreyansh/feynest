import { useCallback, useMemo } from "react";
import { useT } from "../i18n/useT";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useProjectStore } from "../stores/projectStore";
import { CROWN } from "../toolbar/railIcons";
import { agentNames, agentsIn } from "./agentNames";

/**
 * The workdesk manager, wherever tasks name agents (T-35): "Manager · Alex"
 * with the crown Feynest marks the manager by (as on the rail's manager chat),
 * not just its name. Names are the agent's current one, so a rename shows
 * here too, not the name it had when it took the task.
 */

/** Terminals that manage a workdesk. */
export function useManagerIds(): ReadonlySet<string> {
  const canvases = useCanvasRegistryStore((s) => s.canvases);
  return useMemo(() => new Set(canvases.map((c) => c.workspaceManagerTerminalId).filter((id): id is string => !!id)), [canvases]);
}

/** An agent's name as tasks show it: its current name, "Manager · …" for the manager. */
export function useAgentLabel(): (terminal: string | null | undefined, fallback: string) => string {
  const t = useT();
  const projects = useProjectStore((s) => s.projects);
  const managers = useManagerIds();
  const names = useMemo(() => agentNames(agentsIn(projects)), [projects]);
  return useCallback(
    (terminal, fallback) => {
      const name = (terminal && names.get(terminal)) || fallback;
      return terminal && managers.has(terminal) ? t.tb.managerNamed(name) : name;
    },
    [names, managers, t],
  );
}

export function ManagerCrown({ size = 11 }: { size?: number }) {
  return (
    <svg className="tc-manager-crown" width={size} height={size} viewBox="6.4 6 11.2 8.4" aria-hidden="true">
      <path d={CROWN} fill="currentColor" stroke="currentColor" strokeWidth={0.8} strokeLinejoin="round" />
    </svg>
  );
}

/** An agent's name in a row; the manager's wears the crown. */
export function AgentLabel({ terminal, name }: { terminal: string | null | undefined; name: string }) {
  const label = useAgentLabel();
  const managers = useManagerIds();
  const manager = !!terminal && managers.has(terminal);
  return (
    <span className={manager ? "tc-manager-label" : undefined}>
      {manager && <ManagerCrown />}
      {label(terminal, name)}
    </span>
  );
}
