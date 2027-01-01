import { useState } from "react";
import { X } from "lucide-react";
import type { SubagentRun } from "../../../shared/chat-subagents";
import { Button, IconButton, StatusChip } from "../../components/ui/parts";
import { useT } from "../../i18n/useT";
import { canStop, PHASE_TONE, useStopSubagent } from "./SubagentInspector";
import { Elapsed, InspectButton, nameOf } from "./SubagentRow";
import { reviewSubagentAsk, useSubagentInspector } from "./subagentInspectorStore";
import { activityOf, isLivePhase, phaseOf, type TraySubagents } from "./subagentModel";
import { dismissSubagent } from "./useTraySubagents";
import { AgentGlyph } from "./WorkerResultsInline";

const EXPLAINED = "feynest.subagents-explained";

/** What sets a subagent apart from a worker, said until you put it away. */
function Explain() {
  const t = useT();
  const [told, setTold] = useState(() => localStorage.getItem(EXPLAINED) === "1");
  if (told) return null;
  return (
    <p className="tc-sub-explain">
      <span>{t.subagents.explain}</span>
      <IconButton
        size="sm"
        label={t.subagents.dismiss}
        onClick={() => {
          localStorage.setItem(EXPLAINED, "1");
          setTold(true);
        }}
      >
        <X size={12} strokeWidth={1.75} aria-hidden="true" />
      </IconButton>
    </p>
  );
}

function Row({ terminalId, run }: { terminalId: string; run: SubagentRun }) {
  const t = useT();
  const w = t.subagents;
  const phase = phaseOf(run);
  const name = nameOf(run, t);
  const { stopping, refused, stop } = useStopSubagent(terminalId, run);
  const selected = useSubagentInspector((s) => s.chats[terminalId]?.runId === run.id);
  const activity = activityOf(run, w.activity);
  return (
    <li data-subagent={run.id} data-phase={phase}>
      <div className="tc-sub-tray-card" data-selected={selected || undefined}>
        <button
          type="button"
          className="tc-sub-tray-main"
          aria-label={`${name}: ${w.phase[phase]}, ${activity}`}
          onClick={(e) => useSubagentInspector.getState().open(terminalId, run, e.currentTarget)}
        >
          <AgentGlyph type={run.provider} customAgentId={run.customAgentId} />
          <span className="tc-sub-tray-title" title={name}>{name}</span>
          <Elapsed runs={[run]} />
        </button>
        <div className="tc-sub-tray-footer">
          <span className="tc-sub-tray-meta">
            <StatusChip tone={PHASE_TONE[phase]}>{w.phase[phase]}</StatusChip>
            <span title={activity}>{activity}</span>
          </span>
          <div className="tc-sub-tray-actions">
            {phase === "needs_you" && (
              <Button size="sm" onClick={() => reviewSubagentAsk(terminalId, run)}>
                {run.attention?.kind === "question" ? w.answer : w.review}
              </Button>
            )}
            <InspectButton run={run} chat={terminalId} />
            {canStop(run) && (
              <Button size="sm" tone="quiet" busy={stopping} disabled={stopping} aria-label={w.stopNamed(name)} onClick={stop}>
                {stopping ? w.stopping : w.stop}
              </Button>
            )}
            {phase === "failed" && (
              <IconButton size="sm" label={w.dismiss} onClick={() => dismissSubagent(terminalId, run.id)}>
                <X size={14} strokeWidth={1.75} aria-hidden="true" />
              </IconButton>
            )}
          </div>
        </div>
      </div>
      {refused && isLivePhase(phase) && (
        <p role="alert" className="tc-agent-error">
          {refused}
        </p>
      )}
    </li>
  );
}

/** The conversation's subagents in the tray's drawer. Opening one inspects it; it has no tile to jump to. */
export function TraySubagentRows({ terminalId, subagents }: { terminalId: string; subagents: TraySubagents }) {
  return (
    <>
      <Explain />
      <ul className="tc-agent-list">
        {subagents.rows.map((run) => (
          <Row key={run.id} terminalId={terminalId} run={run} />
        ))}
      </ul>
    </>
  );
}
