import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button, IconButton, StatusChip, Switch, type ChipTone } from "../components/ui/parts";
import { confirmAsync } from "../components/ui/confirmAsync";
import { useDismissLayer } from "../components/ui/dismissStack";
import { useT } from "../i18n/useT";
import { useLocaleStore } from "../stores/localeStore";
import { agentNameOf, useSchedulesStore } from "../stores/schedulesStore";
import type { ScheduleDefinition, ScheduleRun, ScheduleRunStatus } from "../../shared/schedules";
import { NewScheduleModal } from "./NewScheduleModal";
import { useFolderName } from "./TaskCard";
import { openTask } from "./taskActions";
import { useTask } from "./taskStore";
import { useNow } from "./useNow";
import "./tasks.css";

const TONE: Record<ScheduleRunStatus, ChipTone> = { clean: "ok", needs_review: "warn", failed: "err", timed_out: "err", preflight_skipped: "neutral", running: "info" };

export function RunStatusChip({ status }: { status: ScheduleRunStatus }) {
  const w = useT().tb.sched;
  return <StatusChip tone={TONE[status]}>{w.status[status]}</StatusChip>;
}

/** A schedule's words, in one language and one way of writing the time everywhere it's shown. */
export function useScheduleWords() {
  const w = useT().tb.sched;
  const locale = useLocaleStore((s) => s.locale);
  return useMemo(() => {
    // In English, your Mac's own region decides between 9:00 AM and 09:00.
    const region = locale === "zh" ? "zh-CN" : undefined;
    const clock = (date: Date) => date.toLocaleTimeString(region, { hour: "numeric", minute: "2-digit" });
    /** "today at 9:00 AM", "Mon 28 Dec at 9:00 AM". */
    const when = (at: number, now: number): string => {
      const date = new Date(at);
      const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
      const days = Math.round((midnight(at) - midnight(now)) / 86_400_000);
      const day = days === 0 ? w.today : days === 1 ? w.tomorrow : days === -1 ? w.yesterday : date.toLocaleDateString(region, { weekday: "short", day: "numeric", month: "short" });
      return w.dayAt(day, clock(date));
    };
    /** When it runs next, or why it doesn't. */
    const next = (schedule: ScheduleDefinition, now: number): string => {
      if (schedule.pausedReason) return schedule.pausedReason;
      if (!schedule.enabled) return w.paused;
      if (schedule.nextRunAt === null) return w.noNext;
      return schedule.nextRunAt <= now ? w.dueNow : w.next(when(schedule.nextRunAt, now));
    };
    /** "Weekdays at 9:00 AM", or the expression itself when it's nothing so simple. */
    const cadence = (cron: string): string => {
      const raw = cron.trim();
      const [min, hour, dom, mon, dow, ...rest] = raw.split(/\s+/);
      if (!dow || rest.length || dom !== "*" || mon !== "*") return raw;
      const minutes = /^\*(?:\/(\d+))?$/.exec(min);
      if (minutes && hour === "*" && dow === "*") return w.everyMinutes(Number(minutes[1] ?? 1));
      if (!/^\d+$/.test(min)) return raw;
      const hours = /^\*(?:\/(\d+))?$/.exec(hour);
      if (hours && dow === "*") {
        const n = Number(hours[1] ?? 1);
        return n > 1 ? w.everyHours(n) : Number(min) === 0 ? w.everyHours(1) : w.hourlyAt(min.padStart(2, "0"));
      }
      if (!/^\d+$/.test(hour)) return raw;
      const time = clock(new Date(2024, 0, 1, Number(hour), Number(min)));
      if (dow === "*") return w.dailyAt(time);
      if (dow === "1-5") return w.weekdaysAt(time);
      if (dow === "0,6" || dow === "6,0") return w.weekendsAt(time);
      // 7 January 2024 was a Sunday, cron's day 0.
      if (/^[0-7]$/.test(dow)) return w.everyDayAt(new Date(2024, 0, 7 + (Number(dow) % 7)).toLocaleDateString(region, { weekday: "short" }), time);
      return raw;
    };
    const duration = (ms: number): string => {
      const seconds = Math.max(0, Math.round(ms / 1000));
      if (seconds < 60) return w.seconds(seconds);
      const minutes = Math.floor(seconds / 60);
      return minutes < 60 ? w.minutesSeconds(minutes, seconds % 60) : w.hoursMinutes(Math.floor(minutes / 60), minutes % 60);
    };
    return { w, when, next, cadence, duration, host: (hostId: string) => (hostId === "self" ? w.thisMac : hostId) };
  }, [w, locale]);
}

/** Turning it back on also clears why it stopped. */
export const setScheduleEnabled = (schedule: ScheduleDefinition, enabled: boolean) =>
  useSchedulesStore.getState().updateSchedule(schedule.workdeskId, schedule.id, enabled ? { enabled, pausedReason: null } : { enabled });

/** One schedule: what it does and how far it may go, then every run it has made. */
export function ScheduleDetailPage({ schedule, onBack }: { schedule: ScheduleDefinition; onBack: () => void }) {
  const now = useNow();
  const { w, next, cadence, host } = useScheduleWords();
  const running = useSchedulesStore((s) => !!s.runningIds[schedule.id]);
  const runs = useSchedulesStore((s) => s.runsBySchedule[schedule.id]);
  const error = useSchedulesStore((s) => s.error);
  const folder = useFolderName(schedule.folder ?? null);
  const [editing, setEditing] = useState(false);
  const { workdeskId, id } = schedule;
  useEffect(() => {
    void useSchedulesStore.getState().loadRuns(workdeskId, id);
  }, [workdeskId, id]);

  const state: { label: string; tone: ChipTone } = running
    ? { label: w.status.running, tone: "info" }
    : schedule.pausedReason
      ? { label: w.autoPaused, tone: "warn" }
      : schedule.enabled
        ? { label: w.active, tone: "ok" }
        : { label: w.paused, tone: "neutral" };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="tc-sched-bar">
        <div className="tc-sched-head">
          <Button
            tone="quiet"
            onClick={onBack}
            leading={
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M10 3L5 8l5 5" />
              </svg>
            }
          >
            {w.back}
          </Button>
          <h2 className="min-w-0 truncate text-[14px] font-medium text-[var(--text-primary)]" title={schedule.title}>
            {schedule.title}
          </h2>
          <div className="tc-sched-controls">
            <span role="status" className="mr-auto inline-flex shrink-0">
              <StatusChip tone={state.tone}>{state.label}</StatusChip>
            </span>
            <Switch label={w.enable(schedule.title)} checked={schedule.enabled} onChange={(on) => void setScheduleEnabled(schedule, on)} />
            <Button tone="primary" busy={running} onClick={() => void useSchedulesStore.getState().runNow(workdeskId, id)}>
              {running ? w.running : w.runNow}
            </Button>
          </div>
          <MoreMenu schedule={schedule} />
        </div>
      </div>
      <div className="tc-tk-scroll">
        <div className="tc-tk-doc">
          <p className="tc-tk-meta">
            <span title={`${schedule.cron} (${schedule.timezone})`}>{cadence(schedule.cron)}</span>
            <span>{schedule.agent.model ? `${agentNameOf(schedule.agent.cli)} (${schedule.agent.model})` : agentNameOf(schedule.agent.cli)}</span>
            {folder && <span title={schedule.folder ?? undefined}>{folder}</span>}
            {schedule.enabled && !schedule.pausedReason && <span>{next(schedule, now)}</span>}
          </p>
          {error && (
            <p role="alert" className="text-[13px] text-[var(--status-err-ink)]">
              {error}
            </p>
          )}
          {schedule.pausedReason && (
            <div role="status" className="flex flex-wrap items-center gap-3 rounded-[var(--radius-card)] bg-[var(--status-warn-soft)] px-4 py-3">
              <div className="flex min-w-[180px] flex-1 flex-col gap-0.5 text-[13px] text-[var(--status-warn-ink)]">
                <span className="font-medium">{w.pausedItself}</span>
                <span className="break-words">{schedule.pausedReason}</span>
              </div>
              <Button onClick={() => void setScheduleEnabled(schedule, true)}>{w.resume}</Button>
            </div>
          )}
          <Section
            title={w.prompt}
            action={
              <Button tone="quiet" onClick={() => setEditing(true)}>
                {w.edit}
              </Button>
            }
          >
            <p className="max-h-[260px] overflow-y-auto whitespace-pre-wrap break-words rounded-[var(--radius-card)] bg-[var(--surface-inset)] px-4 py-3 text-[13px] leading-relaxed text-[var(--text-primary)]">{schedule.prompt}</p>
          </Section>
          <Section title={w.guardrails}>
            <dl className="flex flex-wrap gap-2">
              <Guardrail name={w.host} value={host(schedule.hostId)} />
              <Guardrail name={w.session} value={w.freshSession} />
              <Guardrail name={w.workspace} value={schedule.workspaceMode === "worktree" ? w.isolated : w.readOnly} />
              <Guardrail name={w.permissions} value={w.permission[schedule.permissionProfile]} />
              <Guardrail name={w.reliability} value={w.reliabilityValue(Math.round(schedule.timeoutMs / 60_000), schedule.maxConsecutiveFailures)} />
              <Guardrail name={w.boardRule} value={schedule.boardRule === "always_post" ? w.alwaysPost : w.quiet} />
            </dl>
          </Section>
          <Section title={w.history}>
            {!runs ? (
              <p className="tc-tk-empty">{error ? w.runsFailed : w.runsLoading}</p>
            ) : runs.length === 0 ? (
              <p className="tc-tk-empty">{w.noRuns}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {runs.map((run) => (
                  <RunRow key={run.id} run={run} now={now} />
                ))}
              </ul>
            )}
          </Section>
        </div>
      </div>
      {editing && <NewScheduleModal schedule={schedule} onClose={() => setEditing(false)} />}
    </div>
  );
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="tc-tk-section">
      <header>
        <h3>{title}</h3>
        {action}
      </header>
      {children}
    </section>
  );
}

function Guardrail({ name, value }: { name: string; value: string }) {
  return (
    <div className="inline-flex max-w-full items-baseline gap-1.5 rounded-[var(--radius-ctrl)] bg-[var(--surface-inset)] px-2.5 py-1.5 text-[12px]">
      <dt className="shrink-0 text-[var(--text-muted)]">{name}</dt>
      <dd className="min-w-0 break-words text-[var(--text-primary)]">{value}</dd>
    </div>
  );
}

function MoreMenu({ schedule }: { schedule: ScheduleDefinition }) {
  const { w } = useScheduleWords();
  // Fixed to the window, under the button: the page's own edges never cut it off.
  const [place, setPlace] = useState<{ top: number; right: number } | null>(null);
  const open = place !== null;
  const close = () => setPlace(null);
  const menu = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useDismissLayer({ open, onDismiss: () => { close(); button.current?.focus(); }, containerRef: menu, triggerRef: button, dismissOnOutsideClick: true });
  useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", close);
    return () => window.removeEventListener("resize", close);
  }, [open]);
  const toggle = () => {
    const at = button.current?.getBoundingClientRect();
    setPlace(open || !at ? null : { top: at.bottom + 6, right: Math.max(8, window.innerWidth - at.right) });
  };
  const remove = async () => {
    close();
    const sure = await confirmAsync({
      title: w.removeTitle(schedule.title),
      body: w.removeBody,
      confirmLabel: w.remove,
      confirmTone: "danger",
      focusCancel: true,
    });
    if (sure) await useSchedulesStore.getState().removeSchedule(schedule.workdeskId, schedule.id);
  };
  return (
    <div className="tc-sched-more">
      <IconButton ref={button} label={w.more} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="12" r="1.7" />
          <circle cx="12" cy="12" r="1.7" />
          <circle cx="19" cy="12" r="1.7" />
        </svg>
      </IconButton>
      {place && createPortal(
        <div ref={menu} role="menu" aria-label={w.more} className="tc-menu-pop" style={{ ...place, width: 180 }}>
          <button type="button" role="menuitem" autoFocus className="tc-menu-option" style={{ color: "var(--status-err-ink)" }} onClick={() => void remove()}>
            {w.remove}
          </button>
        </div>,
        document.body,
      )}
    </div>
  );
}

/* ---------- a run ---------- */

function RunRow({ run, now }: { run: ScheduleRun; now: number }) {
  const { w, when, duration } = useScheduleWords();
  const [open, setOpen] = useState(false);
  const summary = run.report?.summary || run.preflightReason || (run.status === "running" ? w.working : w.noReport);
  return (
    <li className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--divider)] bg-[var(--surface-card)]">
      <button type="button" aria-expanded={open} className="flex w-full flex-col gap-1.5 px-3 py-2.5 text-left hover:bg-[var(--fill-hover)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus-ring)]" onClick={() => setOpen(!open)}>
        <span className="flex w-full flex-wrap items-center gap-2 text-[12px] text-[var(--text-secondary)]">
          <RunStatusChip status={run.status} />
          <span className="rounded-[var(--radius-pill)] bg-[var(--fill-selected)] px-2 py-0.5 text-[11px]">{w.trigger[run.trigger]}</span>
          <span className="tabular-nums">{when(run.startedAt, now)}</span>
          {run.durationMs !== null && <span className="tabular-nums">{duration(run.durationMs)}</span>}
          <span className="flex-1" />
          <Chevron open={open} />
        </span>
        {!open && <span className="w-full truncate text-[13px] text-[var(--text-primary)]">{summary}</span>}
      </button>
      {open && <RunDetail run={run} now={now} />}
    </li>
  );
}

export function Chevron({ open }: { open: boolean }) {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0" style={{ transform: open ? "rotate(90deg)" : undefined }}>
      <path d="M6 3l5 5-5 5" />
    </svg>
  );
}

const Ref = ({ children }: { children: ReactNode }) => <span className="max-w-full break-all rounded-[var(--radius-ctrl)] bg-[var(--surface-inset)] px-2 py-1 font-mono text-[11px] text-[var(--text-secondary)]">{children}</span>;

function RunDetail({ run, now }: { run: ScheduleRun; now: number }) {
  const { w, when } = useScheduleWords();
  const report = run.report;
  const task = useTask(run.linkedTaskId);
  const openLabel = useT().tb.tray.openTask;
  return (
    <div className="flex flex-col gap-3 border-t border-[var(--divider)] px-3 py-3 text-[13px] text-[var(--text-primary)]">
      {report ? (
        <p className="whitespace-pre-wrap break-words leading-relaxed">{report.summary}</p>
      ) : (
        <p className="break-words text-[var(--text-secondary)]">{run.preflightReason ?? (run.status === "running" ? w.reportLater : w.leftNoReport)}</p>
      )}
      {run.ranLateFrom !== undefined && <p className="text-[12px] text-[var(--text-secondary)]">{w.ranLate(when(run.ranLateFrom, now))}</p>}
      {!!report?.findings?.length && (
        <div>
          <h4 className="pb-1 text-[12px] font-medium text-[var(--text-secondary)]">{w.findings}</h4>
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {report.findings.map((finding, i) => (
              <li key={i} className="break-words">
                {finding}
              </li>
            ))}
          </ul>
        </div>
      )}
      {(!!report?.artifacts?.length || report?.diffRef) && (
        <div className="flex flex-wrap gap-1.5">
          {report.artifacts?.map((artifact) => <Ref key={artifact}>{artifact}</Ref>)}
          {report.diffRef && <Ref>{w.diff(report.diffRef)}</Ref>}
        </div>
      )}
      {report?.tokensUsed !== undefined && <p className="text-[12px] tabular-nums text-[var(--text-secondary)]">{w.tokens(report.tokensUsed.toLocaleString())}</p>}
      <RunLog run={run} openTask={task && <Button onClick={() => openTask(task.id)}>{openLabel}</Button>} />
    </div>
  );
}

function RunLog({ run, openTask: taskButton }: { run: ScheduleRun; openTask: ReactNode }) {
  const { w } = useScheduleWords();
  const [log, setLog] = useState<{ text: string; truncated: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const fetchLog = async () => {
    setLoading(true);
    setError(null);
    const result = await useSchedulesStore.getState().readLog(run.workdeskId, run.scheduleId, run.id);
    setLoading(false);
    if (result.ok) setLog({ text: result.value.log, truncated: result.value.truncated });
    else setError(result.error);
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {taskButton}
        <Button busy={loading} aria-expanded={!!log} onClick={() => (log ? setLog(null) : void fetchLog())}>
          {log ? w.hideLog : w.viewLog}
        </Button>
        {log && run.status === "running" && (
          <Button tone="quiet" busy={loading} onClick={() => void fetchLog()}>
            {w.refresh}
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-[12px] text-[var(--status-err-ink)]">
          {error}
        </p>
      )}
      {log && (
        <div>
          {log.truncated && <p className="pb-1.5 text-[12px] text-[var(--text-secondary)]">{w.logCut}</p>}
          <pre
            tabIndex={0}
            aria-label={w.log}
            className="max-h-[360px] overflow-auto whitespace-pre-wrap break-words rounded-[var(--radius-ctrl)] bg-[var(--surface-inset)] p-3 text-[12px] leading-relaxed text-[var(--text-primary)]"
            style={{ fontFamily: "var(--font-mono)" }}
          >
            {log.text || w.logEmpty}
          </pre>
        </div>
      )}
    </>
  );
}
