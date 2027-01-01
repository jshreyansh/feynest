import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { CalendarClock, ChevronDown, ChevronRight, ChevronUp, Globe, Info, Server, Square, Terminal, X } from "lucide-react";
import { visibleCanvasCenter } from "../../actions/dockActions";
import { addBrowserCardToScene } from "../../actions/sceneCardActions";
import { closeTerminalInScene } from "../../actions/terminalSceneActions";
import { Button, Dropdown, IconButton, ListRow, SectionHeader, StatusChip, type ChipTone } from "../../components/ui/parts";
import { useT } from "../../i18n/useT";
import { useAskStore } from "../../stores/askStore";
import { useDelegationsStore } from "../../stores/delegationsStore";
import { useFolderConfigStore } from "../../stores/folderConfigStore";
import { useProjectStore } from "../../stores/projectStore";
import { useSchedulesStore } from "../../stores/schedulesStore";
import { useTerminalRuntimeStateStore } from "../../stores/terminalRuntimeStateStore";
import { useWorkdeskViewStore } from "../../stores/workdeskViewStore";
import { loadWakes, useWakeVisibilityStore, wakeActionId } from "../../stores/wakeVisibilityStore";
import { agentShortName } from "../../tasks/agentNames";
import { openBoard, openTask } from "../../tasks/taskActions";
import { readTerminalTail } from "../../terminal/terminalRegistry";
import { showTerminalOnCanvas } from "../../utils/panToTerminal";
import { agentIcon } from "../agentIcons";
import { firstRows, hasWork, shortAge, type AgentWork, type ChatWork, type DelegationResult, type WorkState } from "./chatWorkModel";
import { COMPOSER_DOWN_EVENT } from "./Composer";
import { activitySummary, type DockAsk } from "./dockModel";
import { JobGroups } from "./JobBar";
import { collectWorkdeskProcesses } from "./localServerModel";
import { useQueue } from "./LongRunning";
import { QueuedRow, QueuedUndoBar, useQueuedUndoStore } from "./QueuedStrip";
import { TaskRows } from "./TaskTray";
import type { TrayView } from "./taskTrayModel";
import { computeTraySignals, subagentsAskingAlone, type WhyThisDot } from "./traySignals";
import { TraySubagentRows } from "./TraySubagents";
import { useTraySubagents } from "./useTraySubagents";
import { activityOf, isLivePhase, phaseOf, subagentAsking } from "./subagentModel";
import { nameOf } from "./SubagentRow";
import { useChatWork } from "./useChatWork";
import { useJobBarUi } from "./useJobBar";
import { AgentGlyph, ResultError, resultText, resultWord } from "./WorkerResultsInline";
import { WorkdeskLinkCard } from "./WorkdeskLinkCard";

/**
 * Slot 3 of the ComposerDock, and the only place a chat's surrounding work is
 * shown: one quiet line right above the message box, opening to what needs
 * attention, tasks, workers, subagents, background jobs, linked workdesks and finished
 * work. Each agent is listed once. Expands inside the single
 * `.tc-composer-sheets` scroll owner, and folds NeedsYou so only one tall
 * section is open at a time.
 */

type Dict = ReturnType<typeof useT>;

const STATE_TONE: Record<WorkState, ChipTone> = {
  needs_you: "ask",
  restarting: "neutral",
  working: "neutral",
  queued: "neutral",
  starting: "neutral",
  didnt_start: "err",
  background: "neutral",
  finished: "ok",
  failed: "err",
  stopped: "neutral",
  cancelled: "neutral",
  closed: "neutral",
  idle: "neutral",
  unknown: "neutral",
};

/** Something it's on now: an earlier result says nothing about it. */
const ON_NOW: ReadonlySet<WorkState> = new Set<WorkState>(["needs_you", "working", "restarting", "starting", "queued"]);

interface RowAction {
  id: string;
  label: string;
  /** Read by screen readers, when the label alone doesn't say whose it is. */
  aria?: string;
  hint?: string;
  busy: boolean;
  disabled: boolean;
  run: () => void;
}

/** What can be done with one result: deliver it, open the task it's on or make it one, put it away. */
function useResultActions(chat: string, result: DelegationResult | null, workTask: string | null = null): { deliver: RowAction[]; rest: RowAction[] } {
  const t = useT();
  const id = wakeActionId(chat, result?.key);
  const pending = useWakeVisibilityStore((s) => s.pending[id] ?? s.pending[wakeActionId(chat)]);
  if (!result) return { deliver: [], rest: [] };
  const { deliverNow, dismiss, promoteToTask } = useWakeVisibilityStore.getState();
  const busyHold = result.reason === "busy";
  const taskId = result.taskId ?? workTask;
  const action = (kind: "deliver" | "promote" | "dismiss", label: string, run: () => void, hint?: string): RowAction => ({ id: kind, label, ...(hint ? { hint } : {}), busy: pending === kind, disabled: !!pending, run });
  return {
    deliver:
      result.state === "held"
        ? [
            {
              ...action(
                "deliver",
                result.deliverQueued ? t.orch.queuedNext : busyHold ? t.orch.sendNext : t.orch.deliver,
                () => void deliverNow(chat, result.key),
                busyHold ? t.orch.sendNextHint : t.orch.deliverHint,
              ),
              disabled: !!pending || !!result.deliverQueued,
            },
          ]
        : [],
    rest: [
      ...(taskId
        ? [{ id: "open", label: t.orch.openTask, hint: t.orch.openTaskHint, busy: false, disabled: false, run: () => openTask(taskId) }]
        : result.canPromote
          ? [action("promote", t.orch.promote, () => void promoteToTask(chat, result.key), t.orch.promoteHint)]
          : []),
      action("dismiss", t.orch.dismiss, () => void dismiss(chat, result.key)),
    ],
  };
}

/** The buttons of one row. In a narrow pane all but the first go in a menu. */
function RowActions({ actions, name }: { actions: readonly RowAction[]; name: string }) {
  const t = useT();
  const [first, ...rest] = actions;
  if (!first) return null;
  const button = (a: RowAction) =>
    a.id === "dismiss" ? (
      <IconButton key={a.id} label={a.label} size="sm" busy={a.busy} disabled={a.disabled} onClick={a.run}>
        <X size={14} strokeWidth={1.75} aria-hidden="true" />
      </IconButton>
    ) : (
      <Button key={a.id} size="sm" tone={a.id === "deliver" ? "neutral" : "quiet"} busy={a.busy} disabled={a.disabled} title={a.hint} aria-label={a.aria} onClick={a.run}>
        {a.label}
      </Button>
    );
  return (
    <>
      {button(first)}
      {rest.length > 0 && (
        <>
          <span className="tc-agent-wide">{rest.map(button)}</span>
          <span className="tc-agent-narrow">
            <Dropdown
              value=""
              options={rest.map((a) => ({ value: a.id, label: a.label, disabled: a.disabled }))}
              onChange={(id) => rest.find((a) => a.id === id)?.run()}
              label={t.orch.moreActions(name)}
              placeholder={t.orch.more}
            />
          </span>
        </>
      )}
    </>
  );
}

function CancelError({ delegationId }: { delegationId: string }) {
  const t = useT();
  const detail = useDelegationsStore((s) => s.cancelErrors[delegationId]);
  if (detail === undefined) return null;
  return (
    <p role="alert" className="tc-agent-error">
      {t.orch.cancelFailed}
      {detail && ` ${detail}`}
    </p>
  );
}

function useWorkActions(chat: string, work: AgentWork, name: string): RowAction[] {
  const t = useT();
  const { open, failure, result } = work;
  const cancelling = useDelegationsStore((s) => !!open && !!s.cancelling[open.delegationId]);
  const { deliver, rest } = useResultActions(chat, result, work.taskId);
  const { taskId } = work;
  return [
    ...deliver,
    // Its agent and conversation stay; only this work stops.
    ...(open
      ? [{ id: "cancel", label: t.orch.cancel, aria: t.orch.cancelNamed(name), hint: t.orch.cancelHint, busy: cancelling, disabled: cancelling, run: () => void useDelegationsStore.getState().cancel(open.delegationId) }]
      : []),
    ...rest,
    ...(failure && !result && taskId ? [{ id: "open", label: t.orch.openTask, hint: t.orch.openTaskHint, busy: false, disabled: false, run: () => openTask(taskId) }] : []),
    ...(failure && !result ? [{ id: "dismiss", label: t.orch.dismiss, busy: false, disabled: false, run: () => useJobBarUi.getState().dismiss(chat, [failure]) }] : []),
  ];
}

function WorkErrors({ chat, work }: { chat: string; work: AgentWork }) {
  const error = useWakeVisibilityStore((s) => (work.result ? s.errors[wakeActionId(chat, work.result.key)] : undefined));
  return (
    <>
      {error && <ResultError error={error} />}
      {work.record && <CancelError delegationId={work.record.delegationId} />}
    </>
  );
}

/** Another result of an agent already listed, waiting too. */
function MoreResult({ chat, result, name, manager }: { chat: string; result: DelegationResult; name: string; manager: boolean }) {
  const t = useT();
  const { deliver, rest } = useResultActions(chat, result);
  const error = useWakeVisibilityStore((s) => s.errors[wakeActionId(chat, result.key)]);
  return (
    <>
      <div className="tc-agent-extra">
        <span className="tc-agent-extra-text" title={resultText(result, t)}>{`${resultWord(result, manager, t).word} · ${resultText(result, t)}`}</span>
        <span className="tc-row-actions">
          <RowActions actions={[...deliver, ...rest]} name={name} />
        </span>
      </div>
      {error && <ResultError error={error} />}
    </>
  );
}

interface RowProps {
  chat: string;
  work: AgentWork;
  manager: boolean;
  now: number;
}

/** One agent: who, what it's doing, and what it sent back. */
function AgentRow({ chat, work, manager, now }: RowProps) {
  const t = useT();
  const { result, state, terminalId } = work;
  const name = work.name ?? t.orch.someone;
  const actions = useWorkActions(chat, work, name);
  const said = result ? resultWord(result, manager, t) : null;
  // How far the news has got is the word for finished work, until the chat has it.
  const byNews = !!result && result.state !== "received" && (state === "finished" || state === "idle" || state === "unknown" || state === "closed");
  const chip: { word: string; tone: ChipTone; hint?: string } = byNews && said ? said : { word: t.orch.state[state], tone: STATE_TONE[state] };
  const aboutResult = !!result && !(ON_NOW.has(state) && result.state === "received");
  const meta = [
    work.type ? agentShortName(work.type) : null,
    work.since !== null ? t.orch.age(shortAge(now - work.since)) : null,
    work.under > 0 ? t.orch.under(work.under) : null,
    aboutResult && !byNews ? said?.word : null,
    aboutResult ? resultText(result, t) : work.closedOnPurpose ? t.orch.closedOnPurpose : ON_NOW.has(state) ? null : work.detail,
  ].filter(Boolean);
  return (
    <li data-agent={terminalId ?? undefined} data-state={state}>
      <ListRow
        className="tc-agent-row"
        icon={<AgentGlyph type={work.type} />}
        title={name}
        meta={meta.length > 0 ? meta.join(" · ") : undefined}
        aria-disabled={work.here ? undefined : true}
        aria-label={[`${name}: ${chip.word}`, ...meta].join(", ")}
        trailing={<StatusChip tone={chip.tone} title={chip.hint}>{chip.word}</StatusChip>}
        trailingActions={actions.length > 0 ? <RowActions actions={actions} name={name} /> : undefined}
        onClick={() => {
          if (work.here && terminalId) showTerminalOnCanvas(terminalId);
        }}
      />
      <WorkErrors chat={chat} work={work} />
      {work.more.map((r) => (
        <MoreResult key={r.key} chat={chat} result={r} name={name} manager={manager} />
      ))}
    </li>
  );
}

/** Under an agent a task row already names: only what can be done about its work. */
function TaskAgentWork({ chat, work, manager }: RowProps) {
  const t = useT();
  const name = work.name ?? t.orch.someone;
  const actions = useWorkActions(chat, work, name);
  const { result } = work;
  if (actions.length === 0 && work.under === 0) return null;
  const words = [work.failure ? t.orch.state[work.state] : null, work.under > 0 ? t.orch.under(work.under) : null, result ? resultWord(result, manager, t).word : null, result ? resultText(result, t) : (work.failure ? work.detail : null)].filter(Boolean).join(" · ");
  return (
    <div className="tc-agent-on-task" data-compact={!words && !work.failure && work.more.length === 0 || undefined}>
      <div className="tc-agent-extra">
        {words && <span className="tc-agent-extra-text" title={words}>{words}</span>}
        <span className="tc-row-actions">
          <RowActions actions={actions} name={name} />
        </span>
      </div>
      <WorkErrors chat={chat} work={work} />
      {work.more.map((r) => (
        <MoreResult key={r.key} chat={chat} result={r} name={name} manager={manager} />
      ))}
    </div>
  );
}

/** Tells the agent about every result that waits, for one or more agents at once. */
function DeliverAll({ chat, held }: { chat: string; held: NonNullable<ChatWork["held"]> }) {
  const t = useT();
  const busy = useWakeVisibilityStore((s) => s.pending[wakeActionId(chat)] === "deliver");
  return (
    <Button size="sm" tone="primary" busy={busy} disabled={busy || held.allQueued} title={held.allBusy ? t.orch.sendNextHint : t.orch.deliverAllHint} onClick={() => void useWakeVisibilityStore.getState().deliverNow(chat)}>
      {held.allQueued ? t.orch.queuedNext : t.orch.deliverAll}
    </Button>
  );
}

function Section({ label, count, action, children }: { label: string; count?: number; action?: ReactNode; children?: ReactNode }) {
  return (
    <section className="tc-act-section" aria-label={label}>
      <SectionHeader label={label} count={count} action={action} />
      {children}
    </section>
  );
}

interface Count {
  key: string;
  tone: "needs" | "failed" | "working" | "waiting" | "done" | "none";
  body: ReactNode;
  /** How long it has waited: kept whole when the words are cut. */
  age?: string | null;
}

/** Read-only collapsible "Why this dot" truth row inside expanded Activity. */
function WhyThisDotRow({ why }: { why: WhyThisDot }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const Chev = expanded ? ChevronDown : ChevronRight;
  return (
    <div className="tc-dock-why" data-open={expanded || undefined}>
      <button
        type="button"
        className="tc-dock-why-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        <Info size={13} strokeWidth={1.75} className="tc-dock-why-ic" aria-hidden="true" />
        <span className="tc-dock-why-label">{t.dock.why}</span>
        <span className="tc-dock-why-dot" data-tone={why.tone} aria-hidden="true" />
        <span className="tc-dock-why-preview">{why.winner.label}{why.winner.age ? ` (${why.winner.age})` : ""}</span>
        <Chev size={14} strokeWidth={1.75} className="tc-dock-why-chev" aria-hidden="true" />
      </button>
      {expanded && (
        <div className="tc-dock-why-body">
          <p className="tc-dock-why-sentence">
            <strong>{t.dock.whyThisDot}</strong> {why.sentence}
          </p>
          {why.overruled.length > 0 && (
            <ul className="tc-dock-why-list">
              {why.overruled.map((sig) => (
                <li key={sig.kind} className="tc-dock-why-item">
                  <span className="tc-dock-why-dot" data-tone={sig.tone} aria-hidden="true" />
                  <span>{sig.label}</span>
                  {sig.age && <span className="tc-dock-why-age tabular-nums">{sig.age}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export function Activity({
  terminalId,
  agent,
  tray,
  asks,
  holder,
  askOpen,
  typing = false,
  scrolledUp = false,
  interruptsOnSendNow,
  onSendNow,
  onJumpToAsk,
}: {
  terminalId: string;
  agent: string;
  tray: TrayView;
  asks: readonly DockAsk[];
  holder?: string;
  /** Whether a NeedsYou card is currently open (folds queued messages into Activity). */
  askOpen: boolean;
  typing?: boolean;
  scrolledUp?: boolean;
  interruptsOnSendNow: boolean;
  onSendNow: (id: string) => void;
  onJumpToAsk: (askKey: string) => void;
}) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const drawerId = useId();
  const chosen = useJobBarUi((s) => !!s.open[terminalId]);
  const chosenAskView = useAskStore((s) => s.views[terminalId]);
  const [allAgents, setAllAgents] = useState(false);
  const [showFinished, setShowFinished] = useState(false);
  const { work, jobs, linked, managesWorkdesk, now } = useChatWork(terminalId, tray);
  const subagents = useTraySubagents(terminalId, now);
  const queue = useQueue(terminalId);
  const undoEntry = useQueuedUndoStore((s) => s.entries[terminalId]);
  const hasVisibleUndo = !!undoEntry && !queue.some((q) => q.id === undoEntry.item.id);
  const loadError = useWakeVisibilityStore((s) => s.loadError);
  const loading = useWakeVisibilityStore((s) => s.loading);
  const allError = useWakeVisibilityStore((s) => s.errors[wakeActionId(terminalId)]);
  const manager = managesWorkdesk !== null;

  const projects = useProjectStore((s) => s.projects);
  const runtimeByTerminal = useTerminalRuntimeStateStore((s) => s.terminals);
  const folderConfigs = useFolderConfigStore((s) => s.configs);
  const schedules = useSchedulesStore((s) => s.schedules);
  const runningScheduleIds = useSchedulesStore((s) => s.runningIds);

  const workdeskProcesses = useMemo(() => {
    if (!manager) return { items: [], runningCount: 0, schedules: [] };
    return collectWorkdeskProcesses({
      projects,
      runtimeByTerminal,
      getFolderConfig: (repoPath) => useFolderConfigStore.getState().getCached(repoPath),
      readTail: (id) => readTerminalTail(id, 40),
      schedules,
      runningScheduleIds,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- folderConfigs & now trigger re-scan of folder actions and live port output
  }, [manager, projects, runtimeByTerminal, folderConfigs, schedules, runningScheduleIds, now]);

  const hasProcesses = workdeskProcesses.items.length > 0;
  const hasRunningSchedules = workdeskProcesses.schedules.length > 0;
  const showQueuedInLine = queue.length > 0 && (askOpen || chosen);
  const hasTasks = tray.rows.length > 0;
  const hasSubagents = subagents.rows.length > 0;
  const hasLinked = linked.items.length > 0;
  const hasAnything =
    hasTasks ||
    hasWork(work) ||
    !jobs.hidden ||
    hasSubagents ||
    hasLinked ||
    hasProcesses ||
    hasRunningSchedules ||
    showQueuedInLine ||
    (chosen && hasVisibleUndo);
  const open = chosen && hasAnything;

  const signals = useMemo(
    () =>
      computeTraySignals({
        asks,
        work,
        jobs,
        tray,
        subagents,
        queuedCount: queue.length,
        linkedCount: linked.items.length,
        linkedAsleep: linked.asleep,
        typing,
        scrolledUp,
        chosenAskView,
        now,
        words: { label: (kind, count) => t.dock.signalLabels[kind](count), reason: t.dock.statusReason },
      }),
    [asks, work, jobs, tray, subagents, queue.length, linked.items.length, linked.asleep, typing, scrolledUp, chosenAskView, now, t],
  );

  const providerIcons = useMemo(
    () =>
      signals.activeWorkerTypes
        .map((ty) => ({ type: ty, src: agentIcon(ty) }))
        .filter((x): x is { type: string; src: string } => Boolean(x.src))
        .slice(0, 3),
    [signals.activeWorkerTypes],
  );

  // Job durations tick each second, only while they can be seen.
  const [second, setSecond] = useState(now);
  const ticking = open && jobs.counts.running > 0;
  useEffect(() => {
    if (!ticking) return;
    setSecond(Date.now());
    const timer = window.setInterval(() => setSecond(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [ticking]);

  const setOpen = (next: boolean) => {
    useJobBarUi.getState().setOpen(terminalId, next);
    // Only one tall layer at a time: opening Activity folds NeedsYou to its bar.
    if (next && asks.length > 0) useAskStore.getState().setView(terminalId, "folded");
  };
  const toggle = useRef(() => {});
  toggle.current = () => setOpen(!open);

  // ↓ in this chat's own empty message box opens or closes Activity. Another chat beside it has its own.
  useEffect(() => {
    const composer = hasAnything ? root.current?.closest("[data-composer]") : null;
    if (!composer) return;
    const onDown = (e: Event) => {
      e.preventDefault();
      toggle.current();
    };
    composer.addEventListener(COMPOSER_DOWN_EVENT, onDown);
    return () => composer.removeEventListener(COMPOSER_DOWN_EVENT, onDown);
  }, [hasAnything]);

  if (!hasAnything && !loadError) return null;

  const { counts, held } = work;
  const asking = new Set(asks.map((a) => a.terminal));
  const needsYou = asks.length + subagentsAskingAlone(subagents, asks).length + work.all.filter((w) => w.state === "needs_you" && !asking.has(w.terminalId)).length;
  const failed = counts.failed + jobs.counts.failed + subagents.tally.failed;
  const finished = counts.finished + (jobs.hidden ? 0 : jobs.counts.done);
  const background = counts.background + jobs.counts.running;
  const summary = activitySummary(tray.rows, jobs.counts);

  const heldAge = held ? shortAge(held.waitedMs) : null;
  const why = held && (
    <>
      {" · "}
      {t.orch.waits[held.reason ?? "queued"]}
    </>
  );
  const line: Count[] = [];
  const add = (n: number, key: string, tone: Count["tone"], body: ReactNode, age?: string | null) => {
    if (n > 0) line.push({ key, tone, body, age });
  };
  // One ask, and it's a subagent's: say which.
  const asker =
    needsYou !== 1 ? null : (subagents.rows.find((r) => phaseOf(r) === "needs_you") ?? (asks[0] ? subagentAsking(Object.fromEntries(subagents.rows.map((r) => [r.id, r])), asks[0].key) : null));
  add(needsYou, "needs", "needs", asker ? `${t.orch.needsYou(needsYou)} · ${t.subagents.who(nameOf(asker, t))}` : t.orch.needsYou(needsYou));
  // Why news waits is said once, after the count it's most about.
  const { updates } = counts;
  const whyOn = finished > 0 ? "finished" : updates > 0 ? "updates" : "failed";
  add(failed, "failed", "failed", <>{t.orch.failing(failed)}{whyOn === "failed" && why}</>, whyOn === "failed" ? heldAge : null);
  // Beside subagents, a bare "2 working" could be either: each says what it is.
  const noun = hasSubagents ? t.jobBar.words : null;
  add(counts.working, "working", "working", noun ? `${counts.working} ${noun.workers(counts.working)}` : t.orch.working(counts.working));
  const { tally } = subagents;
  const others = tally.total - tally.failed - tally.needsYou;
  if (subagents.settled) add(tally.finished, "subagents", "done", t.subagents.finished(tally.finished));
  else if (tally.running === 1 && others === 1 && line.length === 0 && background === 0) {
    const one = subagents.rows.find((r) => isLivePhase(phaseOf(r)) && phaseOf(r) !== "needs_you");
    add(1, "subagents", "working", [t.subagents.working(1), one && nameOf(one, t), one && activityOf(one, t.subagents.activity)].filter(Boolean).join(" · "));
  } else if (tally.running > 0) {
    const alone = line.length === 0 && background === 0 && tray.rows.length === 0;
    add(others, "subagents", "working", alone && tally.finished > 0 ? [t.subagents.count(others), t.subagents.n.running(tally.running), t.subagents.n.finished(tally.finished)].join(" · ") : alone ? t.subagents.working(others) : t.subagents.count(others));
  } else add(others, "subagents", "none", t.subagents.count(others));
  add(finished, "finished", held ? "waiting" : "done", <>{t.orch.finished(finished)}{why}</>, heldAge);
  add(updates, "updates", held ? "waiting" : "none", <>{t.orch.updates(updates)}{whyOn === "updates" && why}</>, whyOn === "updates" ? heldAge : null);
  add(linked.items.length, "linked", linked.asleep > 0 ? "waiting" : "none", linked.asleep > 0 ? t.orch.linkedAsleep(linked.asleep) : t.orch.linked(linked.items.length));
  add(counts.starting, "starting", "none", t.orch.starting(counts.starting));
  add(background, "background", "none", noun && background === jobs.counts.shells ? `${background} ${noun.shells(background)}` : t.orch.background(background));
  if (workdeskProcesses.runningCount > 0) {
    const runningServers = workdeskProcesses.items.filter((p) => p.running);
    const loneServer = runningServers.length === 1 ? runningServers[0].server : null;
    add(
      workdeskProcesses.runningCount,
      "servers",
      "working",
      loneServer ? loneServer.label : t.orch.serversRunning(workdeskProcesses.runningCount),
    );
  }
  if (workdeskProcesses.schedules.length > 0) {
    add(
      workdeskProcesses.schedules.length,
      "schedules",
      "working",
      t.orch.schedulesRunning(workdeskProcesses.schedules.length),
    );
  }
  if (counts.working === 0) add(counts.under, "under", "working", t.orch.working(counts.under));
  add(counts.ended, "ended", "none", t.orch.ended(counts.ended));
  if (summary.task)
    line.push({
      key: "task",
      tone: "none",
      body: (
        <span className="tc-dock-act-task">
          <span className="tc-dock-act-tid">{`T-${summary.task.task.n}`}</span>
          <span className="tc-dock-act-ttitle">{summary.task.task.title || t.tb.untitled}</span>
          {summary.task.partsTotal > 0 && <span className="tc-dock-act-parts tabular-nums">{`${summary.task.partsDone}/${summary.task.partsTotal}`}</span>}
          {summary.toCheck > 0 && <span className="tc-dock-act-check">{t.dock.toCheck}</span>}
        </span>
      ),
    });
  else
    add(summary.tasks, "tasks", "none", (
      <>
        {`${summary.tasks} ${t.dock.tasks(summary.tasks)}`}
        {summary.toCheck > 0 && (
          <>
            {" · "}
            <span className="tc-dock-act-check">{`${summary.toCheck} ${t.dock.toCheck}`}</span>
          </>
        )}
      </>
    ));
  add(showQueuedInLine ? queue.length : 0, "queued", "none", `${queue.length} ${t.dock.queued}${askOpen ? ` (${t.dock.queuedWaiting})` : ""}`);

  // The one thing read out as it changes.
  const spoken = [needsYou > 0 && t.orch.needsYou(needsYou), failed > 0 && t.orch.failing(failed), finished > 0 && t.orch.finished(finished), subagents.settled && t.subagents.finished(tally.finished)].filter(Boolean).join(", ");

  const agentRows = firstRows(work.agents, allAgents);
  const foldable = work.agents.length - firstRows(work.agents, false).length;
  const deliverAll = held && held.results > 1 ? <DeliverAll chat={terminalId} held={held} /> : undefined;
  const rows = (list: readonly AgentWork[]) => (
    <ul className="tc-agent-list">
      {list.map((w) => (
        <AgentRow key={w.key} chat={terminalId} work={w} manager={manager} now={now} />
      ))}
    </ul>
  );
  // One that failed or needs you comes with what needs attention; the rest with the other work.
  const urgent = tally.failed + tally.needsYou > 0;
  const subagentRows = hasSubagents && (
    <Section label={t.subagents.section} count={subagents.rows.length}>
      <TraySubagentRows terminalId={terminalId} subagents={subagents} />
    </Section>
  );
  const Chev = open ? ChevronDown : ChevronUp;

  return (
    <div
      ref={root}
      className="tc-behind tc-dock-activity"
      data-open={open || undefined}
      data-case={signals.supervisionCase}
      data-dot-tone={signals.dotTone}
      role="region"
      aria-label={t.dock.activity}
    >
      <span className="sr-only" aria-live="polite">
        {spoken}
      </span>
      {open && (
        <div id={drawerId} className="tc-dock-act-body">
          {allError && <ResultError error={allError} />}
          {work.attention.length > 0 && (
            <Section label={t.orch.sections.attention} count={work.attention.length} action={deliverAll}>
              {rows(work.attention)}
            </Section>
          )}
          {urgent && subagentRows}
          {hasTasks && (
            <Section label={t.orch.sections.tasks} count={tray.rows.length} action={work.attention.length === 0 ? deliverAll : undefined}>
              <TaskRows
                terminalId={terminalId}
                view={tray}
                asks={asks}
                holder={holder}
                work={work.onTasks}
                renderWork={(w) => <TaskAgentWork chat={terminalId} work={w} manager={manager} now={now} />}
                onJumpToAsk={(key) => {
                  useJobBarUi.getState().setOpen(terminalId, false);
                  onJumpToAsk(key);
                }}
              />
            </Section>
          )}
          {work.agents.length > 0 && (
            <Section label={t.orch.sections.agents} count={work.agents.length}>
              {rows(agentRows)}
              {foldable > 0 && (
                <Button size="sm" tone="quiet" className="tc-act-more" onClick={() => setAllAgents(!allAgents)}>
                  {allAgents ? t.orch.showFewer : t.orch.showMore(foldable)}
                </Button>
              )}
            </Section>
          )}
          {!urgent && subagentRows}
          {jobs.groups.length > 0 && (
            // Its groups carry their own headings ("Waiting on", "Running"), so it needs none above them.
            <section className="tc-act-section" aria-label={t.orch.sections.jobs}>
              <JobGroups view={jobs} terminalId={terminalId} agent={agent} now={Math.max(now, second)} />
            </section>
          )}
          {hasProcesses && (
            <Section label={t.orch.sections.servers} count={workdeskProcesses.items.length}>
              <ul className="tc-agent-list">
                {workdeskProcesses.items.map((proc) => {
                  const Icon = proc.server ? Server : Terminal;
                  return (
                    <li key={proc.id} className="tc-agent-item" data-state={proc.running ? "working" : "stopped"}>
                      <ListRow
                        className="tc-agent-row"
                        icon={<Icon size={15} strokeWidth={1.75} aria-hidden="true" className="tc-agent-glyph" />}
                        title={proc.title}
                        meta={proc.subtitle}
                        trailing={
                          <StatusChip tone={proc.running ? "ok" : "neutral"}>
                            {proc.running ? t.orch.serverRunning : t.orch.serverStopped}
                          </StatusChip>
                        }
                        trailingActions={
                          <>
                            {proc.server && (
                              <Button
                                size="sm"
                                tone="quiet"
                                leading={<Globe size={12} strokeWidth={1.75} aria-hidden="true" />}
                                title={t.orch.openPreview(proc.server.label)}
                                onClick={() => {
                                  const id = addBrowserCardToScene(visibleCanvasCenter(), proc.server!.url, "user");
                                  const view = useWorkdeskViewStore.getState();
                                  if (view.mode === "grid") view.setOpenNode({ kind: "browser", id });
                                }}
                              >
                                {proc.server.label}
                              </Button>
                            )}
                            <IconButton
                              size="sm"
                              label={t.orch.stopServer}
                              onClick={() => closeTerminalInScene(proc.projectId, proc.worktreeId, proc.terminalId)}
                            >
                              <Square size={11} strokeWidth={2} aria-hidden="true" />
                            </IconButton>
                          </>
                        }
                        onClick={() => showTerminalOnCanvas(proc.terminalId)}
                      />
                    </li>
                  );
                })}
              </ul>
            </Section>
          )}
          {hasRunningSchedules && (
            <Section label={t.orch.sections.schedules} count={workdeskProcesses.schedules.length}>
              <ul className="tc-agent-list">
                {workdeskProcesses.schedules.map((sched) => (
                  <li key={sched.id} className="tc-agent-item" data-state="working">
                    <ListRow
                      className="tc-agent-row"
                      icon={<CalendarClock size={15} strokeWidth={1.75} aria-hidden="true" className="tc-agent-glyph" />}
                      title={sched.name}
                      meta={t.orch.scheduleActiveMeta}
                      trailing={<StatusChip tone="neutral">{t.orch.state.working}</StatusChip>}
                      onClick={() => {
                        useSchedulesStore.getState().openSchedule(sched.id);
                        openBoard();
                      }}
                    />
                  </li>
                ))}
              </ul>
            </Section>
          )}
          {hasLinked && (
            <Section
              label={t.orch.sections.linked}
              count={linked.items.length}
              action={
                <IconButton label={t.linked.hideLabel} size="sm" onClick={linked.dismiss}>
                  <X size={14} strokeWidth={1.75} aria-hidden="true" />
                </IconButton>
              }
            >
              <div className="tc-dock-act-linked-list">
                {linked.items.map((card) => (
                  <WorkdeskLinkCard key={card.id} card={card} workdeskId={managesWorkdesk ?? undefined} onResolveAsleep={linked.resolve} />
                ))}
              </div>
            </Section>
          )}
          {(queue.length > 0 || hasVisibleUndo) && (
            <Section
              label={t.dock.queuedTitle}
              count={queue.length > 0 ? queue.length : undefined}
              action={asks.length > 0 ? <span className="tc-dock-act-qnote">{t.dock.queuedWaiting}</span> : undefined}
            >
              {queue.map((q, i) => (
                <QueuedRow
                  key={q.id}
                  terminalId={terminalId}
                  item={q}
                  label={i === 0 ? t.chat_queued_next : t.chat_queued(i + 1)}
                  interruptsOnSendNow={interruptsOnSendNow}
                  onSendNow={onSendNow}
                />
              ))}
              <QueuedUndoBar terminalId={terminalId} />
            </Section>
          )}
          {work.finished.length > 0 && (
            <Section
              label={t.orch.sections.finished}
              count={work.finished.length}
              action={
                <Button size="sm" tone="quiet" aria-expanded={showFinished} onClick={() => setShowFinished(!showFinished)}>
                  {showFinished ? t.orch.hideFinished : t.orch.showFinished}
                </Button>
              }
            >
              {showFinished && rows(work.finished)}
            </Section>
          )}
          {signals.why && signals.why.overruled.length > 0 && <WhyThisDotRow why={signals.why} />}
        </div>
      )}

      {loadError && (
        <div className="tc-act-unread">
          <span role="alert" title={loadError}>
            {t.orch.loadFailed}
          </span>
          <Button size="sm" tone="quiet" busy={loading} onClick={() => void loadWakes()}>
            {t.orch.retry}
          </Button>
        </div>
      )}
      {hasAnything && (
        <button
          type="button"
          className="tc-dock-act-line"
          aria-expanded={open}
          aria-controls={open ? drawerId : undefined}
          title={open ? t.dock.hideActivity : t.dock.showActivity}
          onClick={() => toggle.current()}
        >
          {providerIcons.length > 0 && (
            <span className="tc-dock-prov-stack" aria-hidden="true">
              {providerIcons.map((p) => (
                <img key={p.type} src={p.src} alt="" width={14} height={14} />
              ))}
            </span>
          )}
          <span className="tc-dock-act-summary">
            {line.map((c, i) => (
              <span key={c.key} className="tc-act-count" data-count={c.key} data-tone={c.tone}>
                {i > 0 && (
                  <span className="tc-jobs-sep" aria-hidden="true">
                    ·
                  </span>
                )}
                {c.tone !== "none" && <span className="tc-act-dot" aria-hidden="true" />}
                <span className="tc-act-words">{c.body}</span>
                {c.age && <span className="tc-act-age">{` (${c.age})`}</span>}
              </span>
            ))}
          </span>
          <span className="tc-jobs-chev" aria-hidden="true">
            <Chev size={13} />
          </span>
        </button>
      )}
    </div>
  );
}
