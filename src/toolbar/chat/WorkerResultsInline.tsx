import { useMemo, useState } from "react";
import { Bot, Check, ChevronDown, ChevronUp } from "lucide-react";
import { findTerminal } from "../../actions/terminalLookup";
import { StatusChip, type ChipTone } from "../../components/ui/parts";
import { useT } from "../../i18n/useT";
import { useProjectStore } from "../../stores/projectStore";
import { useWakeVisibilityStore, wakeActionId, type WakeActionError } from "../../stores/wakeVisibilityStore";
import { agentNameOf } from "../../tasks/agentNames";
import { showTerminalOnCanvas } from "../../utils/panToTerminal";
import { agentIcon } from "../agentIcons";
import { INLINE_RECENT_MS, shortAge, type DelegationResult } from "./chatWorkModel";
import { cleanWorkerOutcome, groupFinishedResults } from "./traySignals";
import { useChatResults } from "./useChatWork";
import { useManagedWorkdesk } from "./useDockAsks";
import "./composerDock.css";

/**
 * The results a chat's agents sent, under its conversation. Single results
 * render as one calm card; multiple finishes in the same turn collapse into
 * one quiet expandable summary line ("3 agents finished · ...") showing real
 * outcomes instead of stacked walls of cards (never saying "Manager has it"
 * or raw line counts).
 */

type Dict = ReturnType<typeof useT>;

export function AgentGlyph({ type, customAgentId }: { type?: string | null; customAgentId?: string | null }) {
  const icon = agentIcon(type, customAgentId);
  return icon ? <img src={icon} alt="" className="tc-agent-glyph" /> : <Bot size={16} strokeWidth={1.75} aria-hidden="true" className="tc-agent-glyph" />;
}

/** Where a result's news has got to, in words, and why it's still there. */
export function resultWord(result: DelegationResult, manager: boolean, t: Dict): { word: string; tone: ChipTone; hint?: string } {
  const c = t.orch.chip;
  if (result.state === "held") {
    if (result.deliverQueued) return { word: t.orch.queuedNext, tone: "info", hint: t.orch.sendNextHint };
    const reason = result.reason ?? "queued";
    return { word: c[reason], tone: "warn", hint: t.orch.chipHint[reason] };
  }
  if (result.state === "expired") return { word: c.expired, tone: "err", hint: t.orch.chipHint.expired };
  if (result.state === "telling") return { word: manager ? c.tellingManager : c.tellingAgent, tone: "info" };
  return { word: t.orch.state.finished, tone: "ok" };
}

/** What a result says. News of the agent itself is in Feynest's words; finished work, in the agent's. */
export function resultText(result: DelegationResult, t: Dict): string {
  const news: Partial<Record<string, string>> = t.orch.news;
  const raw = (result.kind && news[result.kind]) || result.summary;
  const cleaned = cleanWorkerOutcome(raw);
  return cleaned || raw;
}

export function ResultError({ error }: { error: WakeActionError }) {
  const t = useT();
  return (
    <p role="alert" className="tc-agent-error">
      {t.orch.failed[error.action]}
      {error.detail && ` ${error.detail}`}
    </p>
  );
}

/** One finished result: whose it is, what it said, and whether delivery still waits. */
function WorkerResultInlineCard({
  terminalId,
  result,
  manager,
  now,
}: {
  terminalId: string;
  result: DelegationResult;
  manager: boolean;
  now: number;
}) {
  const t = useT();
  const projects = useProjectStore((s) => s.projects);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- findTerminal reads the projects itself
  const agent = useMemo(() => (result.targetId ? findTerminal(result.targetId)?.terminal : undefined), [projects, result.targetId]);
  const name = agent ? agentNameOf(agent) : (result.title ?? t.orch.someone);
  const error = useWakeVisibilityStore((s) => s.errors[wakeActionId(terminalId, result.key)]);
  const { word, tone, hint } = resultWord(result, manager, t);
  const text = resultText(result, t);
  const head = (
    <>
      <AgentGlyph type={agent?.type} customAgentId={agent?.customAgentId} />
      <span className="tc-result-name">{name}</span>
    </>
  );
  return (
    <div className="tc-result-card" role="group" aria-label={name}>
      <div className="tc-result-head">
        {agent ? (
          <button type="button" className="tc-result-who" title={t.orch.showAgent} onClick={() => showTerminalOnCanvas(agent.id)}>
            {head}
          </button>
        ) : (
          <span className="tc-result-who">{head}</span>
        )}
        {result.state !== "received" && (
          <StatusChip tone={tone} title={hint}>
            {word}
          </StatusChip>
        )}
        <span className="tc-result-age">{t.orch.age(shortAge(now - result.finishedAt))}</span>
      </div>
      <p className="tc-result-text" title={text}>
        {text}
      </p>
      {error && <ResultError error={error} />}
    </div>
  );
}

/** One compact outcome row inside a collapsed multi-agent finish group. */
function FinishGroupRow({
  terminalId,
  result,
  name,
  type,
  outcome,
  manager,
}: {
  terminalId: string;
  result: DelegationResult;
  name: string;
  type: string | null;
  outcome: string;
  manager: boolean;
}) {
  const t = useT();
  const projects = useProjectStore((s) => s.projects);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- findTerminal reads the projects itself
  const agent = useMemo(() => (result.targetId ? findTerminal(result.targetId)?.terminal : undefined), [projects, result.targetId]);
  const error = useWakeVisibilityStore((s) => s.errors[wakeActionId(terminalId, result.key)]);
  const { word, tone, hint } = resultWord(result, manager, t);

  const whoContent = (
    <>
      <AgentGlyph type={type} />
      <strong className="tc-finish-name">{name}</strong>
    </>
  );

  return (
    <div className="tc-finish-item">
      <div className="tc-finish-row">
        {agent ? (
          <button type="button" className="tc-finish-who" title={t.orch.showAgent} onClick={() => showTerminalOnCanvas(agent.id)}>
            {whoContent}
          </button>
        ) : (
          <span className="tc-finish-who">{whoContent}</span>
        )}
        {result.state !== "received" && (
          <StatusChip tone={tone} title={hint}>
            {word}
          </StatusChip>
        )}
        <span className="tc-finish-outcome" title={outcome}>
          {outcome}
        </span>
      </div>
      {error && <ResultError error={error} />}
    </div>
  );
}

/** The results waiting on delivery, and the ones that just arrived, under the conversation. */
export function WorkerResultsInline({ terminalId }: { terminalId: string }) {
  const t = useT();
  const { results, now } = useChatResults(terminalId, INLINE_RECENT_MS);
  const manager = useManagedWorkdesk(terminalId) !== null;
  const projects = useProjectStore((s) => s.projects);
  const [expanded, setExpanded] = useState(false);

  const group = useMemo(() => {
    // eslint-disable-next-line react-hooks/exhaustive-deps -- projects triggers terminal lookup refresh
    return groupFinishedResults(results, (r) => {
      const terminal = r.targetId ? findTerminal(r.targetId)?.terminal : undefined;
      return {
        name: terminal ? agentNameOf(terminal) : (r.title ?? t.orch.someone),
        type: terminal?.type ?? null,
        text: resultText(r, t),
      };
    });
  }, [results, projects, t]);

  if (results.length === 0) return null;

  if (!group.collapsed) {
    return (
      <div className="tc-result-cards">
        <WorkerResultInlineCard terminalId={terminalId} result={results[0]} manager={manager} now={now} />
      </div>
    );
  }

  const Chev = expanded ? ChevronUp : ChevronDown;

  return (
    <div className="tc-finish-group" role="region" aria-label={group.headline}>
      <button
        type="button"
        className="tc-finish-summary"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        <Check size={13} strokeWidth={2} className="tc-finish-check" aria-hidden="true" />
        <span className="tc-finish-summary-text">
          <strong>{group.headline}</strong>
          {group.preview && <span className="tc-finish-preview">{` · ${group.preview}`}</span>}
        </span>
        <Chev size={13} strokeWidth={1.75} className="tc-finish-chev" aria-hidden="true" />
      </button>
      {expanded && (
        <div className="tc-finish-list">
          {group.items.map((item) => (
            <FinishGroupRow
              key={item.key}
              terminalId={terminalId}
              result={item.result}
              name={item.name}
              type={item.type}
              outcome={item.outcome}
              manager={manager}
            />
          ))}
        </div>
      )}
    </div>
  );
}
