import { useMemo } from "react";
import { Bot } from "lucide-react";
import { findTerminal } from "../../actions/terminalLookup";
import { StatusChip, type ChipTone } from "../../components/ui/parts";

import { useT } from "../../i18n/useT";
import { useProjectStore } from "../../stores/projectStore";
import { useWakeVisibilityStore, wakeActionId, type WakeActionError } from "../../stores/wakeVisibilityStore";
import { agentNameOf } from "../../tasks/agentNames";
import { showTerminalOnCanvas } from "../../utils/panToTerminal";
import { agentIcon } from "../agentIcons";
import { INLINE_RECENT_MS, shortAge, type DelegationResult } from "./chatWorkModel";
import { useChatResults } from "./useChatWork";
import { useManagedWorkdesk } from "./useDockAsks";
import "./composerDock.css";

/**
 * The results a chat's agents sent, as cards under its conversation. The
 * Activity line above the message box is where they're acted on.
 */

type Dict = ReturnType<typeof useT>;

export function AgentGlyph({ type }: { type?: string | null }) {
  const icon = agentIcon(type);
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
  return { word: manager ? c.managerHasIt : c.agentHasIt, tone: "ok" };
}

/** What a result says. News of the agent itself is in Feynest's words; finished work, in the agent's. */
export function resultText(result: DelegationResult, t: Dict): string {
  const news: Partial<Record<string, string>> = t.orch.news;
  return (result.kind && news[result.kind]) || result.summary;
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

/** One finished result: whose it is, what it said, and whether the agent has it. */
function WorkerResultInlineCard({ terminalId, result, manager, now }: { terminalId: string; result: DelegationResult; manager: boolean; now: number }) {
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
      <AgentGlyph type={agent?.type} />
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
        <StatusChip tone={tone} title={hint}>
          {word}
        </StatusChip>
        <span className="tc-result-age">{t.orch.age(shortAge(now - result.finishedAt))}</span>
      </div>
      <p className="tc-result-text" title={text}>
        {text}
      </p>
      {error && <ResultError error={error} />}
    </div>
  );
}

/** At most this many cards in the thread; Activity has them all. */
const INLINE_MAX = 3;

/** The results waiting on delivery, and the ones that just arrived, under the conversation. */
export function WorkerResultsInline({ terminalId }: { terminalId: string }) {
  const { results, now } = useChatResults(terminalId, INLINE_RECENT_MS);
  const manager = useManagedWorkdesk(terminalId) !== null;
  if (results.length === 0) return null;
  return (
    <div className="tc-result-cards">
      {results.slice(0, INLINE_MAX).map((r) => (
        <WorkerResultInlineCard key={r.key} terminalId={terminalId} result={r} manager={manager} now={now} />
      ))}
    </div>
  );
}
