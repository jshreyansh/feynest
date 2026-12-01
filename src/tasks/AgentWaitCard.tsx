import { agentNameOf } from "./agentNames";
import { findTerminal } from "../actions/terminalLookup";
import { useT } from "../i18n/useT";
import { useTerminalRuntimeStore } from "../terminal/terminalRuntimeStore";
import { AgentAsk } from "./TaskAsks";

/**
 * An agent on no task, waiting on you: a card in Needs you, as a task's
 * permission is. A chat's question or permission is answered here; a
 * terminal's in its terminal, which the card takes you to.
 */
export function AgentWaitCard({ terminalId }: { terminalId: string }) {
  const t = useT();
  const tool = useTerminalRuntimeStore((s) => s.terminals[terminalId]?.telemetry?.foreground_tool ?? null);
  const found = findTerminal(terminalId);
  const name = found ? agentNameOf(found.terminal) : terminalId;
  const text = tool === "AskUserQuestion" ? t.needs_agent_question : tool ? t.needs_agent_tool(tool) : t.needs_agent_waiting;
  return (
    <div className="tc-tk-card tc-tk-asks">
      <AgentAsk terminal={terminalId} byName={name} text={text} meta={found ? (found.project.name ?? "") : ""} />
    </div>
  );
}
