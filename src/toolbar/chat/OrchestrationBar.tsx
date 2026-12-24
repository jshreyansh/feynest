import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { Bot, Check, ChevronDown, Clock, X } from "lucide-react";
import type { DelegationRecord } from "../../../shared/delegation";
import type { WakeHoldReason } from "../../../shared/wake-visibility";
import { findTerminal } from "../../actions/terminalLookup";
import { Button, IconButton, ListRow, StatusChip } from "../../components/ui/parts";
import { useT } from "../../i18n/useT";
import { useCanvasRegistryStore } from "../../stores/canvasRegistryStore";
import { selectDelegations, startDelegations, useDelegationsStore } from "../../stores/delegationsStore";
import { useProjectStore } from "../../stores/projectStore";
import { loadWakes, selectWakes, startWakeVisibility, useWakeVisibilityStore, wakeActionId, type WakeActionError } from "../../stores/wakeVisibilityStore";
import { agentNameOf } from "../../tasks/agentNames";
import { openTask } from "../../tasks/taskActions";
import { showTerminalOnCanvas } from "../../utils/panToTerminal";
import { agentIcon } from "../agentIcons";
import { workersOf } from "./jobBarModel";
import { barSummary, delegationResults, delegationRows, INLINE_RECENT_MS, shortAge, type DelegationResult } from "./orchestrationModel";
import { useTerminalStates } from "./useJobBar";
import "./orchestrationBar.css";

/**
 * The work a chat handed out, on one line above its message box: what has
 * finished and whether the agent that asked has been told, and who is still
 * at work. A result held back by Stop or an unsent draft is said at once and
 * can be delivered from here. The line opens to every agent and result.
 *
 * Nothing here touches the draft: delivering goes from the main process
 * straight to the agent.
 */

type Dict = ReturnType<typeof useT>;

/** Ages and expiry move on their own while there's something to show. */
const TICK_MS = 15_000;

function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, [on]);
  return now;
}

/** This chat's results, from the main process's wakes. */
function useResults(terminalId: string, recentMs?: number): { results: DelegationResult[]; now: number } {
  useEffect(startWakeVisibility, []);
  const wakes = useWakeVisibilityStore(useMemo(() => selectWakes(terminalId), [terminalId]));
  const hidden = useWakeVisibilityStore((s) => s.hidden);
  const ticking = useNow(wakes.held.length > 0 || wakes.recent.length > 0);
  // News can be younger than the last tick.
  const now = Math.max(ticking, ...wakes.held.map((h) => h.heldSince), ...wakes.recent.map((r) => r.deliveredAt ?? r.finishedAt));
  const results = useMemo(() => delegationResults(wakes, hidden, now, recentMs), [wakes, hidden, now, recentMs]);
  return { results, now };
}

/** Whether this chat is a workdesk's manager: its results are said to go to the manager by name. */
function useIsManager(terminalId: string): boolean {
  return useCanvasRegistryStore((s) => s.canvases.some((c) => c.workspaceManagerTerminalId === terminalId));
}

/** The agent a result came from, while its terminal is still there. */
function useAgent(targetId: string | null): { name: string; type: string } | null {
  const projects = useProjectStore((s) => s.projects);
  return useMemo(() => {
    const terminal = targetId ? findTerminal(targetId)?.terminal : undefined;
    return terminal ? { name: agentNameOf(terminal), type: terminal.type } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- findTerminal reads the projects itself
  }, [projects, targetId]);
}

function AgentGlyph({ type }: { type?: string }) {
  const icon = agentIcon(type);
  return icon ? <img src={icon} alt="" className="tc-orch-agent" /> : <Bot size={16} strokeWidth={1.75} aria-hidden="true" className="tc-orch-agent" />;
}

function StateChip({ result, manager, t }: { result: DelegationResult; manager: boolean; t: Dict }) {
  const c = t.orch.chip;
  if (result.state === "held") return <StatusChip tone="warn">{c[result.reason ?? "queued"]}</StatusChip>;
  if (result.state === "expired") return <StatusChip tone="err">{c.expired}</StatusChip>;
  if (result.state === "telling") return <StatusChip tone="info">{manager ? c.tellingManager : c.tellingAgent}</StatusChip>;
  return <StatusChip tone="ok">{manager ? c.managerHasIt : c.agentHasIt}</StatusChip>;
}

function FailedLine({ error, t }: { error: WakeActionError; t: Dict }) {
  return (
    <p role="alert" className="tc-orch-error">
      {t.orch.failed[error.action]}
      {error.detail && ` ${error.detail}`}
    </p>
  );
}

/** What can be done with one result: deliver it, make it a task or open that task, put it away. */
function ResultActions({ terminalId, result, t }: { terminalId: string; result: DelegationResult; t: Dict }) {
  const id = wakeActionId(terminalId, result.key);
  const pending = useWakeVisibilityStore((s) => s.pending[id] ?? s.pending[wakeActionId(terminalId)]);
  const { deliverNow, dismiss, promoteToTask } = useWakeVisibilityStore.getState();
  const isBusyHold = result.reason === "busy";
  const deliverLabel = result.deliverQueued
    ? t.orch.queuedNext
    : isBusyHold
      ? t.orch.sendNext
      : t.orch.deliver;
  const deliverHint = isBusyHold ? t.orch.sendNextHint : t.orch.deliverHint;
  return (
    <>
      {result.state === "held" && (
        <Button size="sm" tone="neutral" busy={pending === "deliver"} disabled={!!pending || !!result.deliverQueued} title={deliverHint} onClick={() => void deliverNow(terminalId, result.key)}>
          {deliverLabel}
        </Button>
      )}
      {result.promotedTaskId ? (
        <Button size="sm" tone="quiet" onClick={() => openTask(result.promotedTaskId!)}>
          {t.orch.openTask}
        </Button>
      ) : (
        result.canPromote && (
          <Button size="sm" tone="quiet" busy={pending === "promote"} disabled={!!pending} onClick={() => void promoteToTask(terminalId, result.key)}>
            {t.orch.promote}
          </Button>
        )
      )}
      <IconButton label={t.orch.dismiss} size="sm" busy={pending === "dismiss"} disabled={!!pending} onClick={() => void dismiss(terminalId, result.key)}>
        <X size={14} strokeWidth={1.75} aria-hidden="true" />
      </IconButton>
    </>
  );
}

function ResultRow({ terminalId, result, manager, now, t }: { terminalId: string; result: DelegationResult; manager: boolean; now: number; t: Dict }) {
  const agent = useAgent(result.targetId);
  const error = useWakeVisibilityStore((s) => s.errors[wakeActionId(terminalId, result.key)]);
  return (
    <li>
      <ListRow
        className="tc-orch-row"
        icon={<AgentGlyph type={agent?.type} />}
        title={agent?.name ?? t.orch.someone}
        meta={`${t.orch.age(shortAge(now - result.finishedAt))} · ${result.summary}`}
        aria-disabled={agent ? undefined : true}
        aria-label={`${agent?.name ?? t.orch.someone}: ${result.summary}`}
        trailing={<StateChip result={result} manager={manager} t={t} />}
        trailingActions={<ResultActions terminalId={terminalId} result={result} t={t} />}
        onClick={() => {
          if (agent && result.targetId) showTerminalOnCanvas(result.targetId);
        }}
      />
      {error && <FailedLine error={error} t={t} />}
    </li>
  );
}

/** Stops one agent's work. Its terminal and conversation stay. */
function CancelButton({ record, name, t }: { record: DelegationRecord; name: string; t: Dict }) {
  const busy = useDelegationsStore((s) => !!s.cancelling[record.delegationId]);
  return (
    <Button size="sm" tone="quiet" busy={busy} title={t.orch.cancelHint} aria-label={t.orch.cancelNamed(name)} onClick={() => void useDelegationsStore.getState().cancel(record.delegationId)}>
      {t.orch.cancel}
    </Button>
  );
}

function CancelError({ delegationId, t }: { delegationId: string; t: Dict }) {
  const detail = useDelegationsStore((s) => s.cancelErrors[delegationId]);
  if (detail === undefined) return null;
  return (
    <p role="alert" className="tc-orch-error">
      {t.orch.cancelFailed}
      {detail && ` ${detail}`}
    </p>
  );
}

/** Work whose agent isn't in the worker list: waiting to start, or ended a short while ago. */
function DelegationRow({ record, now, t }: { record: DelegationRecord; now: number; t: Dict }) {
  const agent = useAgent(record.targetId);
  const name = agent?.name ?? (record.targetTitle || t.orch.someone);
  const { state } = record;
  const open = state === "queued" || state === "running" || state === "waiting_human";
  const why = record.error ?? record.outcomeSummary;
  const tone = state === "waiting_human" ? "ask" : state === "running" ? "live" : state === "failed" ? "err" : state === "completed" || state === "acknowledged" ? "ok" : "neutral";
  const age = t.orch.age(shortAge(now - (record.completedAt ?? record.createdAt)));
  return (
    <li>
      <ListRow
        className="tc-orch-row"
        icon={<AgentGlyph type={agent?.type} />}
        title={name}
        meta={why ? `${age} · ${why}` : age}
        aria-disabled={agent ? undefined : true}
        aria-label={`${name}: ${t.orch.delegation[state]}`}
        trailing={<StatusChip tone={tone}>{t.orch.delegation[state]}</StatusChip>}
        trailingActions={open ? <CancelButton record={record} name={name} t={t} /> : undefined}
        onClick={() => {
          if (agent) showTerminalOnCanvas(record.targetId);
        }}
      />
      <CancelError delegationId={record.delegationId} t={t} />
    </li>
  );
}

const WAIT_ICON: Partial<Record<WakeHoldReason, true>> = { stopped: true, draft: true, offline: true, cap: true };

export function OrchestrationBar({
  terminalId,
  className = "",
  needsYouOpen = false,
  onMakeRoom,
}: {
  /** The chat whose agent handed the work out. */
  terminalId: string;
  className?: string;
  /** A question for the person is open at the message box: this stays one line while it is. */
  needsYouOpen?: boolean;
  /** Folds that question, when the person opens this instead. */
  onMakeRoom?: () => void;
}) {
  const t = useT();
  const drawerId = useId();
  const [open, setOpen] = useState(false);
  const { results, now } = useResults(terminalId);
  const projects = useProjectStore((s) => s.projects);
  const stateOf = useTerminalStates();
  const workers = useMemo(
    () => workersOf(projects, terminalId, stateOf).filter((w) => w.state === "active" || w.state === "attention"),
    [projects, terminalId, stateOf],
  );
  const manager = useIsManager(terminalId);
  const loadError = useWakeVisibilityStore((s) => s.loadError);
  const loading = useWakeVisibilityStore((s) => s.loading);
  const allId = wakeActionId(terminalId);
  const deliveringAll = useWakeVisibilityStore((s) => s.pending[allId] === "deliver");
  const allError = useWakeVisibilityStore((s) => s.errors[allId]);

  useEffect(startDelegations, []);
  const records = useDelegationsStore(useMemo(() => selectDelegations(terminalId), [terminalId]));
  const delegationNow = Math.max(useNow(records.length > 0), now, records[0]?.updatedAt ?? 0);
  const handedOut = useMemo(
    () => delegationRows(records, new Set(workers.map((w) => w.id)), results, delegationNow),
    [records, workers, results, delegationNow],
  );

  const summary = barSummary(results, workers.length + handedOut.open.length, now, handedOut.ended.length);
  if (!summary && !loadError) return null;

  if (!summary)
    return (
      <section aria-label={t.orch.region} className={`tc-orch ${className}`.trim()}>
        <div className="tc-orch-line">
          <span role="alert" className="tc-orch-text tc-orch-text--still" title={loadError ?? undefined}>
            {t.orch.loadFailed}
          </span>
          <Button size="sm" tone="quiet" busy={loading} onClick={() => void loadWakes()}>
            {t.orch.retry}
          </Button>
        </div>
      </section>
    );

  const expanded = open && !needsYouOpen;
  const age = summary.kind === "held" ? shortAge(summary.waitedMs) : null;
  const how =
    summary.kind === "held"
      ? t.orch.waits[summary.reason ?? "queued"]
      : summary.kind === "telling"
        ? manager ? t.orch.tellingManager : t.orch.tellingAgent
        : manager ? t.orch.toldManager : t.orch.toldAgent;
  const held = summary.kind === "held";

  return (
    <section aria-label={t.orch.region} className={`tc-orch ${className}`.trim()} data-held={held && summary.reason && WAIT_ICON[summary.reason] ? "" : undefined}>
      <div className="tc-orch-line">
        <button
          type="button"
          className="tc-orch-summary"
          aria-expanded={expanded}
          aria-controls={expanded ? drawerId : undefined}
          title={expanded ? t.orch.hide : t.orch.show}
          onClick={() => {
            if (needsYouOpen) onMakeRoom?.();
            setOpen(!expanded);
          }}
        >
          <span className="tc-orch-mark" data-kind={summary.kind} aria-hidden="true">
            {held ? <Clock size={14} strokeWidth={1.75} /> : summary.kind === "working" ? <span className="tc-orch-dot" /> : <Check size={14} strokeWidth={1.75} />}
          </span>
          <span
            className="tc-orch-text tc-orch-text--parts"
            role="status"
            title={summary.kind === "working" || summary.kind === "ended" ? undefined : `${t.orch.finished(summary.count)} · ${how}${age ? ` (${age})` : ""}`}
          >
            {summary.kind === "working" ? (
              <span className="tc-orch-words">{t.orch.working(summary.working)}</span>
            ) : summary.kind === "ended" ? (
              <span className="tc-orch-words">{t.orch.ended(summary.count)}</span>
            ) : (
              <>
                <span className="tc-orch-words">
                  <span className="tc-orch-strong">{t.orch.finished(summary.count)}</span> · {how}
                </span>
                {age && <span className="tc-orch-age">{` (${age})`}</span>}
                {summary.working > 0 && <span className="tc-orch-more"> · {t.orch.working(summary.working)}</span>}
              </>
            )}
          </span>
          <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" className="tc-orch-chevron" />
        </button>
        {held && (() => {
          const allBusy = results.filter((r) => r.state === "held").every((r) => r.reason === "busy");
          const allQueued = results.filter((r) => r.state === "held").every((r) => r.deliverQueued);
          const label = allQueued ? t.orch.queuedNext : allBusy ? t.orch.sendNext : t.orch.deliver;
          const hint = allBusy ? t.orch.sendNextHint : t.orch.deliverAllHint;
          return (
            <Button size="sm" tone="primary" busy={deliveringAll} disabled={deliveringAll || allQueued} title={hint} onClick={() => void useWakeVisibilityStore.getState().deliverNow(terminalId)}>
              {label}
            </Button>
          );
        })()}
      </div>
      {allError && <FailedLine error={allError} t={t} />}
      {expanded && (
        <div id={drawerId} className="tc-orch-reveal">
          <div className="tc-orch-drawer">
            <h3 className="tc-orch-heading">{t.orch.title}</h3>
            <ul className="tc-orch-list">
              {results.map((r) => (
                <ResultRow key={r.key} terminalId={terminalId} result={r} manager={manager} now={now} t={t} />
              ))}
              {workers.map((w) => {
                const record = handedOut.openByTarget.get(w.id);
                return (
                <li key={w.id}>
                  <ListRow
                    className="tc-orch-row"
                    icon={<AgentGlyph type={w.type} />}
                    title={w.name}
                    aria-label={`${w.name}: ${t.orch.showAgent}`}
                    trailing={<StatusChip tone={w.state === "attention" ? "ask" : "live"}>{w.state === "attention" ? t.orch.chip.attention : t.orch.chip.working}</StatusChip>}
                    trailingActions={record && <CancelButton record={record} name={w.name} t={t} />}
                    onClick={() => showTerminalOnCanvas(w.id)}
                  />
                  {record && <CancelError delegationId={record.delegationId} t={t} />}
                </li>
                );
              })}
              {[...handedOut.open, ...handedOut.ended].map((r) => (
                <DelegationRow key={r.delegationId} record={r} now={delegationNow} t={t} />
              ))}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}

/** One finished result at the foot of the conversation: whose it is, what it said, and whether the agent has it. */
export function WorkerResultInlineCard({ terminalId, result, manager, now }: { terminalId: string; result: DelegationResult; manager: boolean; now: number }) {
  const t = useT();
  const agent = useAgent(result.targetId);
  const name = agent?.name ?? t.orch.someone;
  const error = useWakeVisibilityStore((s) => s.errors[wakeActionId(terminalId, result.key)]);
  const head: ReactNode = (
    <>
      <AgentGlyph type={agent?.type} />
      <span className="tc-orch-card-name">{name}</span>
    </>
  );
  return (
    <div className="tc-orch-card" role="group" aria-label={name}>
      <div className="tc-orch-card-head">
        {agent && result.targetId ? (
          <button type="button" className="tc-orch-card-who" title={t.orch.showAgent} onClick={() => showTerminalOnCanvas(result.targetId!)}>
            {head}
          </button>
        ) : (
          <span className="tc-orch-card-who">{head}</span>
        )}
        <StateChip result={result} manager={manager} t={t} />
        <span className="tc-orch-card-age">{t.orch.age(shortAge(now - result.finishedAt))}</span>
      </div>
      <p className="tc-orch-card-text" title={result.summary}>
        {result.summary}
      </p>
      {error && <FailedLine error={error} t={t} />}
    </div>
  );
}

/** At most this many cards in the thread; the bar has them all. */
const INLINE_MAX = 3;

/** The results waiting on delivery, and the ones that just arrived, under the conversation. */
export function WorkerResultsInline({ terminalId }: { terminalId: string }) {
  const { results, now } = useResults(terminalId, INLINE_RECENT_MS);
  const manager = useIsManager(terminalId);
  if (results.length === 0) return null;
  return (
    <div className="tc-orch-cards">
      {results.slice(0, INLINE_MAX).map((r) => (
        <WorkerResultInlineCard key={r.key} terminalId={terminalId} result={r} manager={manager} now={now} />
      ))}
    </div>
  );
}
