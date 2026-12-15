import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AppWindow, ArrowUpRight, Bot, Check, ChevronDown, ChevronUp, Clock, Eye, Square, SquareCheck, Terminal, X, type LucideIcon } from "lucide-react";
import { useT } from "../../i18n/useT";
import { findAgentAdapter } from "../../../shared/agent-adapters";
import { classOfJob } from "../../../shared/agent-activity";
import { AgentOrbit } from "../../components/AgentOrbit";
import { useNotificationStore } from "../../stores/notificationStore";
import { goToTerminal, openTask } from "../../tasks/taskActions";
import { agentIcon } from "../agentIcons";
import { canTile, FINISHED_SHOWN, itemDuration, lastLines, type BarCounts, type BarGroup, type BarItem, type BarKind } from "./jobBarModel";
import { useJobBar, useJobBarUi, useRunningJobCount } from "./useJobBar";
import { COMPOSER_DOWN_EVENT } from "./Composer";
import "./jobBar.css";

/**
 * The bar of background jobs on a chat's message box (T-3): what the agent
 * left running (its shells, monitors and sub-agents) and what this chat
 * started through Feynest (workers, board tasks). Closed it's one line of
 * counts; open, the jobs in groups, each with its last lines, Stop and Tile.
 * It reads only jobBarModel's items, so nothing here knows which agent it is.
 */

type Dict = ReturnType<typeof useT>;

const KIND_ICON: Record<BarKind, LucideIcon> = {
  shell: Terminal,
  monitor: Eye,
  agent: Bot,
  worker: AppWindow,
  task: SquareCheck,
  other: Terminal,
};

const warn = (text: string) => useNotificationStore.getState().notify("warn", text);

/** Honest heading for a group: only names kinds actually present (never "Tasks" under the Task tray). */
function groupHeading(group: BarGroup, items: readonly BarItem[], t: Dict): string {
  if (group !== "delegated") return t.jobBar.groups[group];
  const dk = t.jobBar.delegatedKinds;
  const labels: string[] = [];
  if (items.some((i) => i.source === "worker")) labels.push(dk.workers);
  if (items.some((i) => i.source === "job" && i.kind === "agent")) labels.push(dk.agents);
  if (items.some((i) => i.source === "task")) labels.push(dk.tasks);
  return labels.length > 0 ? labels.join(" · ") : t.jobBar.groups.delegated;
}

export function JobBar({
  terminalId,
  agent,
  embedded = false,
  skipWorkers,
}: {
  terminalId: string;
  agent: string;
  /** Its last line, inside the task tray, rather than a card of its own; the tray shows the tasks. */
  embedded?: boolean;
  /** Workers the tray already shows on a task. */
  skipWorkers?: ReadonlySet<string>;
}) {
  const t = useT();
  const open = useJobBarUi((s) => !!s.open[terminalId]);
  const [now, setNow] = useState(() => Date.now());
  const view = useJobBar(terminalId, now, embedded ? { withoutTasks: true, skipWorkers } : undefined);
  const running = view.counts.running > 0;
  const rootRef = useRef<HTMLDivElement>(null);
  const agentName = findAgentAdapter(agent)?.displayName ?? agent;
  const setOpen = (next: boolean) => useJobBarUi.getState().setOpen(terminalId, next);

  // Durations tick while it's open; closed, only "recent" needs the time.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), open && running ? 1000 : 30_000);
    return () => window.clearInterval(timer);
  }, [open, running]);

  // ↓ in an empty message box opens it.
  const hidden = view.hidden;
  useEffect(() => {
    const box = rootRef.current?.closest("[data-composer]");
    if (!box) return;
    const onDown = (e: Event) => {
      if (hidden) return;
      e.preventDefault();
      useJobBarUi.getState().setOpen(terminalId, !useJobBarUi.getState().open[terminalId]);
    };
    box.addEventListener(COMPOSER_DOWN_EVENT, onDown);
    return () => box.removeEventListener(COMPOSER_DOWN_EVENT, onDown);
  }, [terminalId, hidden]);

  // Nothing left to show: it opens closed next time.
  useEffect(() => {
    if (hidden && useJobBarUi.getState().open[terminalId]) useJobBarUi.getState().setOpen(terminalId, false);
  }, [hidden, terminalId]);

  if (hidden) return null;
  const total = view.groups.reduce((n, g) => n + g.items.length, 0) + view.folded;
  const backToBox = () => (rootRef.current?.closest("[data-composer]")?.querySelector("textarea") as HTMLTextAreaElement | null)?.focus();
  return (
    <div
      ref={rootRef}
      className={embedded ? "tc-jobs tc-tray-jobs" : "tc-behind tc-jobs"}
      data-open={open || undefined}
      role="region"
      aria-label={t.jobBar.label}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        e.stopPropagation();
        setOpen(false);
        backToBox();
      }}
    >
      <button
        type="button"
        className="tc-jobs-line"
        aria-expanded={open}
        title={open ? t.jobBar.hide : t.jobBar.show}
        onClick={() => setOpen(!open)}
      >
        {open ? <span className="tc-jobs-title">{t.jobBar.title(total)}</span> : <Counts counts={view.counts} t={t} />}
        <span className="tc-jobs-chev" aria-hidden="true">
          {open ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
        </span>
      </button>
      {open && (
        <div className="tc-jobs-list">
          {view.groups.map(({ group, items }) => {
            const heading = groupHeading(group, items, t);
            return (
              <section key={group} className="tc-jobs-group" aria-label={heading}>
                <div className="tc-jobs-group-head">
                  <span>{heading}</span>
                  <span className="tc-jobs-n">{group === "finished" ? items.length + view.folded : items.length}</span>
                  {group === "finished" && (
                    <button type="button" className="tc-jobs-link" title={t.jobBar.clearHint} onClick={() => useJobBarUi.getState().dismiss(terminalId, view.finishedKeys)}>
                      {t.jobBar.clear}
                    </button>
                  )}
                </div>
                {items.map((item) => (
                  <JobRow key={item.key} item={item} terminalId={terminalId} agentName={agentName} now={now} t={t} />
                ))}
                {group === "finished" && view.folded > 0 && (
                  <button type="button" className="tc-jobs-more" onClick={() => useJobBarUi.getState().setShowAll(terminalId, true)}>
                    {t.jobBar.more(view.folded)}
                  </button>
                )}
                {group === "finished" && view.folded === 0 && items.filter((i) => !i.failed).length > FINISHED_SHOWN && (
                  <button type="button" className="tc-jobs-more" onClick={() => useJobBarUi.getState().setShowAll(terminalId, false)}>
                    {t.jobBar.fewer}
                  </button>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** The closed line: "Waiting on 1 · 2 shells 1 monitor 1 agent ✓ 3". */
function Counts({ counts, t }: { counts: BarCounts; t: Dict }) {
  const seg = (key: string, Icon: LucideIcon, n: number, word: string, tone: string) =>
    n > 0 ? (
      <span key={key} className="tc-jobs-seg" data-tone={tone}>
        <Icon size={12} strokeWidth={1.8} aria-hidden="true" />
        <b>{n}</b>
        <span className="tc-jobs-word">{word}</span>
      </span>
    ) : null;
  const w = t.jobBar.words;
  const workerIcons = counts.workerTypes.map((type) => agentIcon(type)).filter((src): src is string => Boolean(src)).slice(0, 3);
  const workerSeg =
    counts.workers > 0 ? (
      <span key="workers" className="tc-jobs-seg" data-tone="worker">
        {workerIcons.length > 0 ? (
          <span className="tc-jobs-logos" aria-hidden="true">
            {workerIcons.map((src, idx) => (
              <img key={idx} src={src} alt="" width={12} height={12} />
            ))}
          </span>
        ) : (
          <AppWindow size={12} strokeWidth={1.8} aria-hidden="true" />
        )}
        <b>{counts.workers}</b>
        <span className="tc-jobs-word">{w.workers(counts.workers)}</span>
      </span>
    ) : null;
  const segs = [
    seg("shells", Terminal, counts.shells, w.shells(counts.shells), "shell"),
    seg("monitors", Eye, counts.monitors, w.monitors(counts.monitors), "monitor"),
    seg("agents", Bot, counts.agents, w.agents(counts.agents), "agent"),
    workerSeg,
    seg("tasks", SquareCheck, counts.tasks, w.tasks(counts.tasks), "task"),
    seg("other", Terminal, counts.other, w.other(counts.other), "shell"),
  ].filter(Boolean);
  return (
    <span className="tc-jobs-counts">
      {counts.waiting > 0 && (
        <span className="tc-jobs-seg" data-tone="waiting">
          <Clock size={12} strokeWidth={1.8} aria-hidden="true" />
          <span className="tc-jobs-word">{t.jobBar.waitingOn}</span>
          <b>{counts.waiting}</b>
        </span>
      )}
      {counts.waiting > 0 && segs.length > 0 && (
        <span className="tc-jobs-sep" aria-hidden="true">
          ·
        </span>
      )}
      {segs}
      {counts.failed > 0 && (
        <span className="tc-jobs-seg" data-tone="failed" title={t.jobBar.failed(counts.failed)} aria-label={t.jobBar.failed(counts.failed)}>
          <X size={12} strokeWidth={2} aria-hidden="true" />
          <b>{counts.failed}</b>
        </span>
      )}
      {counts.done > 0 && (
        <span className="tc-jobs-seg" data-tone="done" title={t.jobBar.done(counts.done)} aria-label={t.jobBar.done(counts.done)}>
          <Check size={12} strokeWidth={2} aria-hidden="true" />
          <b>{counts.done}</b>
        </span>
      )}
    </span>
  );
}

function itemTone(item: BarItem): string {
  if (item.source === "job" && item.state !== "running") return item.failed ? "failed" : item.state === "stopped" ? "stopped" : "done";
  if (item.source === "worker" && item.worker?.state === "attention") return "waiting";
  if (item.source === "task" && item.task?.column === "needs") return "waiting";
  return item.kind;
}

function ItemIcon({ item }: { item: BarItem }) {
  const tone = itemTone(item);
  if (item.source === "worker" && item.worker) {
    const icon = agentIcon(item.worker.type) ?? null;
    const active = item.worker.state === "active";
    const waiting = item.worker.state === "attention";
    if (icon) {
      return (
        <span className="tc-job-ic tc-job-ic--agent" data-tone={tone}>
          {active || waiting ? (
            <AgentOrbit icon={icon} still={!active} />
          ) : (
            <img src={icon} alt="" width={14} height={14} />
          )}
        </span>
      );
    }
  }
  const Icon = tone === "failed" ? X : tone === "done" ? Check : tone === "stopped" ? Square : KIND_ICON[item.kind];
  return (
    <span className="tc-job-ic" data-tone={tone}>
      <Icon size={12} strokeWidth={1.9} aria-hidden="true" />
    </span>
  );
}

function meta(item: BarItem, agentName: string, now: number, t: Dict): ReactNode[] {
  const out: ReactNode[] = [];
  if (item.source === "worker" && item.worker) {
    out.push(
      findAgentAdapter(item.worker.type)?.displayName ?? item.worker.type,
      <span className="tc-job-st" data-state={item.worker.state}>{t.jobBar.workerStates[item.worker.state]}</span>,
    );
    return out;
  }
  if (item.source === "task" && item.task) {
    out.push(`T-${item.task.n}`);
    if (item.task.column === "needs") out.push(t.jobBar.needsYou);
    else if (item.task.partsTotal > 0) out.push(t.jobBar.parts(item.task.partsDone, item.task.partsTotal));
    return out;
  }
  const job = item.job;
  if (!job) return out;
  out.push(agentName, t.jobBar.kinds[item.kind]);
  const took = itemDuration(item, now);
  if (took) out.push(took);
  if (job.detail) out.push(job.detail);
  if (job.state === "running" && (classOfJob(job) === "service" || (!job.awaited && item.kind === "shell"))) out.push(t.jobBar.leftRunning);
  if (job.connectionLost) out.push(job.connectionLost === "restart" ? t.jobBar.restarted : t.jobBar.disconnected);
  else if (job.cutOff) out.push(t.jobBar.cutOff);
  else if (job.state === "stopped") out.push(t.jobBar.stopped);
  else if (typeof job.exitCode === "number" && job.exitCode !== 0) out.push(t.jobBar.exit(job.exitCode));
  return out;
}

function JobRow({ item, terminalId, agentName, now, t }: { item: BarItem; terminalId: string; agentName: string; now: number; t: Dict }) {
  const [peek, setPeek] = useState(false);
  const job = item.job;
  const running = item.state === "running";
  const stop = async () => {
    if (!job) return;
    const ok = await window.feynest.chat.stopJob(terminalId, job.id).catch(() => false);
    if (!ok) warn(t.jobBar.stopFailed);
  };
  const tile = async () => {
    if (!job) return;
    const result = await window.feynest.chat.openJobTile(terminalId, job.id).catch(() => ({ ok: false }));
    if (!result.ok) warn(t.jobBar.tileFailed);
  };
  const activate = () => {
    if (item.source === "worker" && item.worker) goToTerminal(item.worker.id);
    else if (item.source === "task" && item.task) openTask(item.task.id);
    else setPeek((p) => !p);
  };
  const parts = meta(item, agentName, now, t);
  return (
    <div
      className="tc-job"
      data-source={item.source}
      data-faded={(item.state !== "running" && !item.failed) || (item.source === "worker" && item.state !== "running") || undefined}
    >
      <button type="button" className="tc-job-main" onClick={activate} aria-expanded={item.source === "job" ? peek : undefined} title={item.name}>
        <ItemIcon item={item} />
        <span className="tc-job-text">
          <span className="tc-job-name">{item.name}</span>
          <span className="tc-job-meta">
            {parts.map((p, i) => (
              <span key={i}>{p}</span>
            ))}
          </span>
        </span>
      </button>
      <span className="tc-job-acts">
        {item.awaited && <span className="tc-job-tag" data-tone="waiting">{t.jobBar.agentWaits}</span>}
        {job && running && job.stopping && <span className="tc-job-tag">{t.jobBar.stopping}</span>}
        {job && running && !job.stopping && !job.canStop && (
          <span className="tc-job-tag" data-tone="cant" title={t.jobBar.cantStopHint(agentName)}>
            {t.jobBar.cantStop}
          </span>
        )}
        {canTile(item) && (
          <button type="button" className="tc-job-btn" title={t.jobBar.tileHint} onClick={() => void tile()}>
            {t.jobBar.tile}
          </button>
        )}
        {job && running && !job.stopping && job.canStop && (
          <button type="button" className="tc-job-btn" data-tone="stop" title={t.jobBar.stopHint} onClick={() => void stop()}>
            <Square size={9} strokeWidth={2.4} aria-hidden="true" />
            {t.jobBar.stop}
          </button>
        )}
        {item.source === "worker" && (
          <button
            type="button"
            className="tc-job-jump"
            title={t.jobBar.goToTile}
            aria-label={t.jobBar.goToTile}
            onClick={activate}
          >
            <ArrowUpRight size={13} aria-hidden="true" />
          </button>
        )}
        {item.source === "task" && (
          <button
            type="button"
            className="tc-job-jump"
            title={t.jobBar.openTask}
            aria-label={t.jobBar.openTask}
            onClick={activate}
          >
            <ArrowUpRight size={13} aria-hidden="true" />
          </button>
        )}
        {item.source === "job" && item.failed && (
          <button
            type="button"
            className="tc-job-x"
            title={t.jobBar.dismiss}
            aria-label={t.jobBar.dismiss}
            onClick={() => useJobBarUi.getState().dismiss(terminalId, [item.key])}
          >
            <X size={12} aria-hidden="true" />
          </button>
        )}
      </span>
      {peek && job && <JobPeek terminalId={terminalId} jobId={job.id} running={running} summary={job.summary} t={t} />}
    </div>
  );
}

/** A job's last lines, in place: read again every two seconds while it runs. */
function JobPeek({ terminalId, jobId, running, summary, t }: { terminalId: string; jobId: string; running: boolean; summary?: string; t: Dict }) {
  const [text, setText] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const read = () =>
      void window.feynest.chat
        .jobOutput(terminalId, jobId)
        .catch(() => null)
        .then((out) => {
          if (live) setText(out);
        });
    read();
    const timer = running ? window.setInterval(read, 2000) : null;
    return () => {
      live = false;
      if (timer) window.clearInterval(timer);
    };
  }, [terminalId, jobId, running]);
  const lines = lastLines(text ?? null);
  const empty = text === undefined ? "" : running ? t.jobBar.noOutput : summary || t.jobBar.outputGone;
  // Opens on the newest line and follows it, unless you scrolled up to read.
  const box = useRef<HTMLPreElement>(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    const el = box.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [text]);
  return (
    <pre
      ref={box}
      className="tc-job-peek"
      aria-live="polite"
      onScroll={(e) => {
        const el = e.currentTarget;
        following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
      }}
    >
      {lines.length > 0 ? lines.join("\n") : empty}
    </pre>
  );
}

/** The small count on a chat's tab or overview row: its jobs still running, while you look elsewhere. */
export function JobCount({ terminalId }: { terminalId: string }) {
  const t = useT();
  const n = useRunningJobCount(terminalId);
  if (n === 0) return null;
  return (
    <span className="tc-job-count" title={t.jobBar.tabCount(n)} aria-label={t.jobBar.tabCount(n)}>
      <Terminal size={9} strokeWidth={2.2} aria-hidden="true" />
      {n}
    </span>
  );
}
