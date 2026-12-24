import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import type { ChatAttachmentInfo } from "../../../shared/chat-events";
import { useT } from "../../i18n/useT";
import { useAskStore } from "../../stores/askStore";
import { useCanvasRegistryStore } from "../../stores/canvasRegistryStore";
import { COMPOSER_DOWN_EVENT } from "./Composer";
import { activitySummary, type DockAsk } from "./dockModel";
import { JobCounts, JobGroups } from "./JobBar";
import { useQueue } from "./LongRunning";
import { QueuedRow } from "./QueuedStrip";
import { TaskRows } from "./TaskTray";
import type { TrayView } from "./taskTrayModel";
import { useJobBar, useJobBarUi } from "./useJobBar";
import { useLinkedWorkdeskActivity, WorkdeskLinkCard } from "./WorkdeskLinkCard";

/**
 * Slot 3 of the ComposerDock: one quiet collapsible line right above the
 * message box summarizing tasks, parts, workers, subagents, shells, monitors,
 * and (when folded in) queued messages. Expands inside the single
 * `.tc-composer-sheets` scroll owner, and automatically folds NeedsYou so only
 * one tall section is open at a time.
 */
export function Activity({
  terminalId,
  agent,
  tray,
  asks,
  holder,
  askOpen,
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
  interruptsOnSendNow: boolean;
  onSendNow: (text: string, attachments?: ChatAttachmentInfo[]) => void;
  onJumpToAsk: (askKey: string) => void;
}) {
  const t = useT();
  const open = useJobBarUi((s) => !!s.open[terminalId]);
  const [now, setNow] = useState(() => Date.now());
  const jobView = useJobBar(terminalId, now, { withoutTasks: true, skipWorkers: tray.shown });
  const queue = useQueue(terminalId);
  const isManager = useCanvasRegistryStore((s) => s.canvases.some((c) => c.workspaceManagerTerminalId === terminalId));
  const linked = useLinkedWorkdeskActivity(isManager);

  const hasRunningJobs =
    jobView.counts.shells +
      jobView.counts.monitors +
      jobView.counts.agents +
      jobView.counts.workers +
      jobView.counts.other >
    0;

  // Tick elapsed durations only while expanded and at least one job is running.
  useEffect(() => {
    if (!open || !hasRunningJobs) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [open, hasRunningJobs]);

  const showQueuedInLine = queue.length > 0 && (askOpen || open);
  const hasTasks = tray.rows.length > 0;
  const hasJobs = jobView.groups.length > 0;
  const hasLinked = linked.items.length > 0;
  const hasAnything = hasTasks || hasJobs || hasLinked || showQueuedInLine;

  // ↓ in an empty message box opens or closes Activity.
  useEffect(() => {
    if (!hasAnything) return;
    const onDown = (e: Event) => {
      e.preventDefault();
      const next = !useJobBarUi.getState().open[terminalId];
      useJobBarUi.getState().setOpen(terminalId, next);
      if (next && asks.length > 0) useAskStore.getState().setView(terminalId, "folded");
    };
    window.addEventListener(COMPOSER_DOWN_EVENT, onDown);
    return () => window.removeEventListener(COMPOSER_DOWN_EVENT, onDown);
  }, [hasAnything, terminalId, asks.length]);

  if (!hasAnything) return null;

  const summary = activitySummary(tray.rows, jobView.counts);
  const Chev = open ? ChevronDown : ChevronUp;
  const toggle = () => {
    const next = !open;
    useJobBarUi.getState().setOpen(terminalId, next);
    // Only one tall layer at a time: opening Activity folds NeedsYou to its bar.
    if (next && asks.length > 0) useAskStore.getState().setView(terminalId, "folded");
  };

  const hasJobCounts =
    summary.counts.waiting > 0 ||
    summary.counts.shells > 0 ||
    summary.counts.monitors > 0 ||
    summary.counts.agents > 0 ||
    summary.counts.workers > 0 ||
    summary.counts.tasks > 0 ||
    summary.counts.other > 0 ||
    summary.counts.failed > 0 ||
    summary.counts.done > 0;

  const totalJobItems = jobView.groups.reduce((sum, g) => sum + g.items.length, 0) + jobView.folded;
  const fallbackOnly = summary.tasks === 0 && !hasJobCounts && !hasLinked && !showQueuedInLine;

  return (
    <div className="tc-behind tc-dock-activity" data-open={open || undefined} role="region" aria-label={t.dock.activity}>
      {open && (
        <div className="tc-dock-act-body">
          {hasTasks && (
            <TaskRows
              terminalId={terminalId}
              view={tray}
              asks={asks}
              holder={holder}
              onJumpToAsk={(key) => {
                useJobBarUi.getState().setOpen(terminalId, false);
                onJumpToAsk(key);
              }}
            />
          )}
          {hasJobs && <JobGroups view={jobView} terminalId={terminalId} agent={agent} now={now} />}
          {hasLinked && (
            <section className="tc-jobs-group tc-dock-act-linked" aria-label="Linked workdesks">
              <div className="tc-jobs-group-head">
                <span>Linked workdesks</span>
                <span className="tc-jobs-n">{linked.items.length}</span>
                <button
                  type="button"
                  className="tc-dock-act-linked-hide"
                  title="Hide until they change"
                  aria-label="Hide linked workdesk messages until they change"
                  onClick={linked.dismiss}
                >
                  <X size={12} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </div>
              <div className="tc-dock-act-linked-list">
                {linked.items.map((card) => (
                  <WorkdeskLinkCard key={card.id} card={card} onResolveAsleep={linked.resolve} />
                ))}
              </div>
            </section>
          )}
          {queue.length > 0 && (
            <section className="tc-jobs-group tc-dock-act-queue" aria-label={t.dock.queuedTitle}>
              <div className="tc-jobs-group-head">
                <span>{t.dock.queuedTitle}</span>
                <span className="tc-jobs-n">{queue.length}</span>
                {asks.length > 0 && <span className="tc-dock-act-qnote">{t.dock.queuedWaiting}</span>}
              </div>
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
            </section>
          )}
        </div>
      )}

      <button
        type="button"
        className="tc-dock-act-line"
        aria-expanded={open}
        title={open ? t.dock.hideActivity : t.dock.showActivity}
        onClick={toggle}
      >
        <span className="tc-dock-act-summary">
          {summary.task ? (
            <span className="tc-dock-act-task">
              <span className="tc-tray-dot" data-tone={summary.task.tone} aria-hidden="true" />
              <span className="tc-dock-act-tid">{`T-${summary.task.task.n}`}</span>
              <span className="tc-dock-act-ttitle">{summary.task.task.title || t.tb.untitled}</span>
              {summary.task.partsTotal > 0 && (
                <span className="tc-dock-act-parts tabular-nums">{`${summary.task.partsDone}/${summary.task.partsTotal}`}</span>
              )}
              {summary.toCheck > 0 && <span className="tc-dock-act-check">{t.dock.toCheck}</span>}
            </span>
          ) : summary.tasks > 1 ? (
            <span className="tc-dock-act-tasks">
              <span className="tc-tray-dot" data-tone={summary.toCheck > 0 ? "check" : "working"} aria-hidden="true" />
              <b>{summary.tasks}</b>
              <span className="tc-dock-act-word">{t.dock.tasks(summary.tasks)}</span>
              {summary.toCheck > 0 && <span className="tc-dock-act-check">{`· ${summary.toCheck} ${t.dock.toCheck}`}</span>}
            </span>
          ) : null}

          {summary.tasks > 0 && hasJobCounts && <span className="tc-jobs-sep" aria-hidden="true">·</span>}

          {hasJobCounts && <JobCounts counts={summary.counts} t={t} />}

          {hasLinked && (
            <>
              {(summary.tasks > 0 || hasJobCounts) && <span className="tc-jobs-sep" aria-hidden="true">·</span>}
              <span className="tc-dock-act-qsum">
                {linked.asleep > 0 ? (
                  <span className="tc-tray-dot" data-tone="waiting" aria-hidden="true" />
                ) : linked.underWay > 0 ? (
                  <span className="tc-tray-dot" data-tone="working" aria-hidden="true" />
                ) : null}
                <b>{linked.asleep > 0 ? linked.asleep : linked.underWay > 0 ? linked.underWay : linked.items.length}</b>
                <span>
                  {linked.asleep > 0
                    ? "linked asleep"
                    : linked.underWay > 0
                      ? "linked active"
                      : "linked"}
                </span>
              </span>
            </>
          )}

          {fallbackOnly && totalJobItems > 0 && (
            <span className="tc-dock-act-qsum">
              <span>{t.dock.activity}</span>
              <span className="tc-jobs-sep" aria-hidden="true">·</span>
              <b>{totalJobItems}</b>
            </span>
          )}

          {showQueuedInLine && (
            <>
              {(summary.tasks > 0 || hasJobCounts || hasLinked) && <span className="tc-jobs-sep" aria-hidden="true">·</span>}
              <span className="tc-dock-act-qsum">
                <b>{queue.length}</b>
                <span>{t.dock.queued}</span>
                {askOpen && <span className="tc-dock-act-qwait">{`(${t.dock.queuedWaiting})`}</span>}
              </span>
            </>
          )}
        </span>
        <span className="tc-jobs-chev" aria-hidden="true">
          <Chev size={13} />
        </span>
      </button>
    </div>
  );
}
