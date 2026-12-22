import { useEffect, useState } from "react";
import { Button, EmptyState, IconButton, StatusChip, Switch } from "../components/ui/parts";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { agentNameOf, scheduleMatches, useSchedulesStore } from "../stores/schedulesStore";
import type { DiscoveredNativeSchedule, ScheduleDefinition } from "../../shared/schedules";
import { NewScheduleModal } from "./NewScheduleModal";
import { Chevron, RunStatusChip, ScheduleDetailPage, setScheduleEnabled, useScheduleWords } from "./ScheduleDetailPage";
import { useNow } from "./useNow";
import "./tasks.css";

/** The schedule whose page is open, if it's one of this workdesk's. */
export function useOpenSchedule(): ScheduleDefinition | null {
  const workdesk = useCanvasRegistryStore((s) => s.activeCanvasId);
  return useSchedulesStore((s) => (s.activeWorkdeskId === workdesk ? (s.schedules.find((x) => x.id === s.openScheduleId) ?? null) : null));
}

/** Work that repeats, on this workdesk: each schedule, then those set up in other tools. */
export function ScheduledView({ query, folder, creating, onCreating }: { query: string; folder: string | null; creating: boolean; onCreating: (creating: boolean) => void }) {
  const workdesk = useCanvasRegistryStore((s) => s.activeCanvasId);
  const here = useSchedulesStore((s) => s.activeWorkdeskId === workdesk);
  const all = useSchedulesStore((s) => s.schedules);
  const loading = useSchedulesStore((s) => s.loading);
  const error = useSchedulesStore((s) => s.error);
  const native = useSchedulesStore((s) => s.nativeSchedules);
  const open = useOpenSchedule();
  const { w } = useScheduleWords();
  const [moved, setMoved] = useState<{ workdesk: string; title: string; hint: string; paused: boolean } | null>(null);

  useEffect(() => {
    const store = useSchedulesStore.getState();
    const stop = store.subscribe(workdesk);
    void store.load(workdesk);
    void store.discoverNative();
    return stop;
  }, [workdesk]);

  // Whether one is running now, and whether its last run was late, is in its runs.
  useEffect(() => {
    if (!here) return;
    const { runsBySchedule, loadRuns } = useSchedulesStore.getState();
    for (const s of all) if (!runsBySchedule[s.id]) void loadRuns(workdesk, s.id);
  }, [all, here, workdesk]);

  if (open) return <ScheduleDetailPage key={open.id} schedule={open} onBack={() => useSchedulesStore.getState().openSchedule(null)} />;

  const schedules = here ? all : [];
  const shown = schedules.filter((s) => scheduleMatches(s, query, folder));
  const others = native.filter((n) => scheduleMatches(n, query, folder));
  return (
    <div className="tc-tk-scroll px-3 pb-4 pt-3">
      {error && (
        <div role="alert" className="mb-3 flex items-center gap-2 rounded-[var(--radius-card)] bg-[var(--status-err-soft)] px-3 py-2 text-[13px] text-[var(--status-err-ink)]">
          <span className="min-w-0 flex-1 break-words">{error}</span>
          <Dismiss onClick={() => useSchedulesStore.setState({ error: null })} />
        </div>
      )}
      {moved?.workdesk === workdesk && (
        <div role="status" className="mb-3 flex items-start gap-2 rounded-[var(--radius-card)] bg-[var(--status-warn-soft)] px-3 py-2 text-[13px] text-[var(--status-warn-ink)]">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="font-medium">{moved.paused ? w.movedPaused(moved.title) : w.moved(moved.title)}</span>
            <span className="break-words">{moved.hint}</span>
          </div>
          <Dismiss onClick={() => setMoved(null)} />
        </div>
      )}
      {schedules.length === 0 ? (
        !here || loading ? (
          <p className="tc-tk-empty">{w.loading}</p>
        ) : (
          <EmptyState
            title={w.none}
            description={w.noneHint}
            action={
              <Button tone="primary" onClick={() => onCreating(true)}>
                {w.add}
              </Button>
            }
          />
        )
      ) : shown.length === 0 ? (
        <EmptyState title={w.noMatch} description={w.noMatchHint} />
      ) : (
        <ul className="flex flex-col gap-2">
          {shown.map((s) => (
            <ScheduleRow key={s.id} schedule={s} />
          ))}
        </ul>
      )}
      {others.length > 0 && <OtherTools native={others} schedules={schedules} workdesk={workdesk} onMoved={(title, hint, paused) => setMoved({ workdesk, title, hint, paused })} />}
      {creating && <NewScheduleModal folder={folder} onClose={() => onCreating(false)} />}
    </div>
  );
}

function Dismiss({ onClick }: { onClick: () => void }) {
  const { w } = useScheduleWords();
  return (
    <IconButton label={w.dismiss} size="sm" onClick={onClick}>
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
        <path d="M4 4l8 8M12 4l-8 8" />
      </svg>
    </IconButton>
  );
}

const Badge = ({ children }: { children: string }) => <span className="shrink-0 rounded-[var(--radius-pill)] bg-[var(--fill-selected)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">{children}</span>;

function ScheduleRow({ schedule }: { schedule: ScheduleDefinition }) {
  const now = useNow();
  const { w, next, cadence, host } = useScheduleWords();
  const running = useSchedulesStore((s) => !!s.runningIds[schedule.id]);
  const last = useSchedulesStore((s) => s.runsBySchedule[schedule.id]?.find((r) => r.status !== "running"));
  const state = running ? { label: w.status.running, color: "var(--status-info)" } : schedule.pausedReason ? { label: w.autoPaused, color: "var(--status-warn)" } : schedule.enabled ? { label: w.active, color: "var(--status-ok)" } : { label: w.paused, color: "var(--text-muted)" };
  const status = last?.status ?? (schedule.lastRunStatus === "running" ? undefined : schedule.lastRunStatus);
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[var(--radius-card)] border border-[var(--divider)] bg-[var(--surface-card)] pr-3 hover:border-[var(--divider-strong)]">
      <button
        type="button"
        className="flex min-w-[min(220px,100%)] flex-1 items-start gap-3 rounded-[var(--radius-card)] py-3 pl-3 text-left focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
        onClick={() => useSchedulesStore.getState().openSchedule(schedule.id)}
      >
        <span role="img" aria-label={state.label} title={state.label} aria-hidden={(!running && !schedule.enabled) || undefined} className="tc-tk-dot mt-[6px]" style={{ width: 8, height: 8, background: state.color }} />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="min-w-0 max-w-full truncate text-[14px] font-medium text-[var(--text-primary)]">{schedule.title}</span>
            <Badge>{schedule.workspaceMode === "worktree" ? w.worktree : w.readOnly}</Badge>
            {schedule.hostId !== "self" && <Badge>{host(schedule.hostId)}</Badge>}
            {status && <RunStatusChip status={status} />}
            {last?.trigger === "catch_up" && <StatusChip>{w.trigger.catch_up}</StatusChip>}
          </span>
          <span className="flex flex-wrap gap-x-3 text-[12px] text-[var(--text-secondary)]">
            <span>{cadence(schedule.cron)}</span>
            <span>{agentNameOf(schedule.agent.cli)}</span>
            <span className={schedule.pausedReason ? "break-words text-[var(--status-warn-ink)]" : undefined}>{next(schedule, now)}</span>
          </span>
        </span>
      </button>
      <span className="ml-auto flex shrink-0 items-center gap-2 py-2">
        <Button busy={running} aria-label={w.runNamed(schedule.title)} onClick={() => void useSchedulesStore.getState().runNow(schedule.workdeskId, schedule.id)}>
          {running ? w.running : w.runNow}
        </Button>
        <Switch label={w.enable(schedule.title)} checked={schedule.enabled} onChange={(on) => void setScheduleEnabled(schedule, on)} />
      </span>
    </li>
  );
}

/** Schedules other tools run: only read here, until you move one over. */
function OtherTools({ native, schedules, workdesk, onMoved }: { native: DiscoveredNativeSchedule[]; schedules: ScheduleDefinition[]; workdesk: string; onMoved: (title: string, hint: string, paused: boolean) => void }) {
  const { w, cadence } = useScheduleWords();
  const [open, setOpen] = useState(false);
  const [moving, setMoving] = useState<string | null>(null);
  const move = async (n: DiscoveredNativeSchedule) => {
    setMoving(n.id);
    const result = await useSchedulesStore.getState().moveNative(workdesk, n.id);
    setMoving(null);
    if (result) onMoved(n.title, result.disableHint, !result.schedule.enabled);
  };
  // The original stays listed until it's turned off there: don't offer to copy it twice.
  const isHere = (n: DiscoveredNativeSchedule) => schedules.some((s) => s.cron.trim() === n.cron.trim() && s.prompt.trim() === n.prompt.trim());
  return (
    <section aria-label={w.otherTools} className="mt-5">
      <button type="button" aria-expanded={open} className="flex items-center gap-2 rounded-[var(--radius-ctrl)] px-1 py-1.5 text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]" onClick={() => setOpen(!open)}>
        <Chevron open={open} />
        {w.otherTools}
        <span className="tc-tk-count">{native.length}</span>
      </button>
      {open && (
        <ul className="mt-1 flex flex-col">
          {native.map((n) => (
            <li key={n.id} className="flex flex-wrap items-center gap-3 border-t border-[var(--divider)] px-2 py-2.5 first:border-t-0">
              <span className="flex min-w-[180px] flex-1 flex-col gap-0.5">
                <span className="truncate text-[13px] text-[var(--text-primary)]" title={n.prompt}>
                  {n.title}
                </span>
                <span className="flex flex-wrap gap-x-3 text-[12px] text-[var(--text-secondary)]">
                  <span title={n.sourcePath}>{agentNameOf(n.source)}</span>
                  <span>{cadence(n.cron)}</span>
                </span>
              </span>
              {isHere(n) ? (
                <StatusChip>{w.inFeynest}</StatusChip>
              ) : (
                <Button busy={moving === n.id} disabled={moving !== null} onClick={() => void move(n)}>
                  {w.move}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
