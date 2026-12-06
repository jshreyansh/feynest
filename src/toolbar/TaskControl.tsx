import { openFolderTool, workdeskActivityTool } from "../actions/folderTools";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RunChange, RunInfo } from "../../shared/capture";
import { RUN_GOAL_MAX_LENGTH } from "../../shared/capture";
import { useT } from "../i18n/useT";
import { useMemoryFocus } from "../components/memory/memoryFocus";
import { useCanvasStore } from "../stores/canvasStore";
import { useNotificationStore } from "../stores/notificationStore";
import { taskActorName } from "../utils/taskActor";
import { PILL_GLASS, useCloseOnOutsideClick } from "./pillChrome";

/**
 * Context recording (T4.1). A context groups one piece of work's entries in
 * the record (a "run" there). Recording starts on its own when you first
 * type into an agent and closes after 5 quiet minutes, so the controls live
 * at the top of Activity, where the contexts are: see that one is open,
 * name it, end it, or start one with a goal of your own. Until 29 Oct a
 * record button sat beside the manager's pill and in its chat's message
 * box; the record showed it was almost never pressed, so it was moved here
 * rather than kept in front of every chat.
 */

/** How long a just-started automatic task says where it came from. */
const AUTO_HINT_MS = 6_000;

/**
 * `strip`: the context line at the top of Activity, its card opening
 * downward over the list. `pill`: a chip with its card opening upward.
 */
export function TaskControl({
  variant = "pill",
  trailing,
  inActivity = false,
}: { variant?: "pill" | "strip"; trailing?: React.ReactNode; inActivity?: boolean } = {}) {
  const t = useT();
  const [run, setRun] = useState<RunInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [autoHint, setAutoHint] = useState(false);
  const [, setTick] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useCloseOnOutsideClick(open, rootRef, close);

  useEffect(() => {
    const api = window.feynest?.run;
    if (!api) return;
    let cancelled = false;
    void api.current().then((current) => {
      if (!cancelled) setRun(current);
    });
    let hintTimer: number | undefined;
    const off = api.onChanged(({ run: next, change }) => {
      setRun(next);
      if (change?.kind === "started" && change.by === "auto") {
        setAutoHint(true);
        window.clearTimeout(hintTimer);
        hintTimer = window.setTimeout(() => setAutoHint(false), AUTO_HINT_MS);
      }
    });
    return () => {
      cancelled = true;
      window.clearTimeout(hintTimer);
      off();
    };
  }, []);

  // The elapsed time only needs minutes.
  useEffect(() => {
    if (!run) return;
    const id = window.setInterval(() => setTick((n) => n + 1), 30_000);
    return () => window.clearInterval(id);
  }, [run]);

  const name = run?.goal ?? t.task_untitled;

  if (variant === "strip") {
    return (
      <div ref={rootRef} className="relative shrink-0 border-b border-[var(--border)]">
        <button
          className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-[12px] text-[var(--text-muted)] transition-colors duration-quick hover:bg-[color-mix(in_srgb,var(--text-primary)_5%,transparent)]"
          style={open ? { background: "color-mix(in srgb, var(--text-primary) 6%, transparent)" } : undefined}
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-haspopup="dialog"
        >
          <span
            className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${run ? "animate-pulse" : ""}`}
            style={run ? { background: "var(--red)" } : { border: "1.5px solid var(--text-muted)" }}
          />
          {run ? (
            <>
              <span className="min-w-0 truncate text-[var(--text-secondary)]">
                {t.task_recording_short} · {name}
              </span>
              <span className="tc-mono shrink-0 tabular-nums">{autoHint ? t.task_auto_hint : elapsed(run.started_at)}</span>
            </>
          ) : (
            <span>{t.task_record}</span>
          )}
          {trailing && <span className="ml-auto flex shrink-0 items-center gap-1.5">{trailing}</span>}
        </button>
        {open && <TaskPanel run={run} onDone={close} placement="below" inActivity={inActivity} />}
      </div>
    );
  }

  return (
    <div ref={rootRef} className="pointer-events-auto relative shrink-0">
      <button
        className={`tc-pill flex h-10 items-center gap-2.5 px-3 text-left text-[12px] text-[var(--text-muted)] transition-colors duration-quick hover:text-[var(--text-primary)] ${PILL_GLASS}`}
        style={open ? { borderColor: "color-mix(in srgb, var(--red) 45%, transparent)" } : undefined}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={run ? t.task_recording : t.task_record_title}
      >
        <span
          className={`inline-block h-2 w-2 shrink-0 rounded-full ${run ? "animate-pulse" : ""}`}
          style={run ? { background: "var(--red)" } : { border: "1.5px solid var(--text-muted)" }}
        />
        {run ? (
          <>
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="tc-eyebrow">{t.task_recording_short}</span>
              <span className="max-w-[11rem] truncate text-[12px] text-[var(--text-primary)]">{name}</span>
            </span>
            <span className="tc-mono tabular-nums text-[11px] text-[var(--text-muted)]">
              {autoHint ? t.task_auto_hint : elapsed(run.started_at)}
            </span>
          </>
        ) : (
          <span>{t.task_record}</span>
        )}
      </button>
      {open && <TaskPanel run={run} onDone={close} />}
    </div>
  );
}

function TaskPanel({
  run,
  onDone,
  placement = "above",
  inActivity = false,
}: {
  run: RunInfo | null;
  onDone: () => void;
  placement?: "above" | "below";
  /** Shown in Activity already: no link to it. */
  inActivity?: boolean;
}) {
  const t = useT();
  // "new" is a goal for a task to start; "rename" edits the open one's name.
  const [editing, setEditing] = useState<"new" | "rename" | null>(run ? null : "new");
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  const submit = async () => {
    if (editing === "rename") {
      if (text.trim()) await window.feynest.run.rename(text);
      setEditing(null);
      setText("");
      return;
    }
    await window.feynest.run.start(text.trim() || null);
    onDone();
  };

  const showInActivity = (taskId: string) => {
    const workdeskId = useCanvasRegistryStore.getState().activeCanvasId;
    if (workdeskId) openFolderTool(workdeskActivityTool(workdeskId));
    useMemoryFocus.getState().showHistory(`run:${taskId}`);
    onDone();
  };

  const input = (
    <input
      ref={inputRef}
      className="w-full rounded-md border border-[var(--border)] bg-transparent px-2 py-1 text-[12px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
      placeholder={t.task_goal_placeholder}
      value={text}
      maxLength={RUN_GOAL_MAX_LENGTH}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") void submit();
        if (e.key === "Escape") {
          e.stopPropagation();
          if (run) {
            setEditing(null);
            setText("");
          } else {
            onDone();
          }
        }
      }}
    />
  );

  const button =
    "rounded-md px-2 py-1 text-[11px] text-[var(--text-muted)] hover:bg-[color-mix(in_srgb,var(--text-primary)_8%,transparent)] hover:text-[var(--text-primary)]";

  return (
    <div
      role="dialog"
      aria-label={t.task_recording}
      // Upward from the chip; downward from Activity's context line, over the list.
      className={
        placement === "above"
          ? "tc-float tc-enter-fade-up absolute bottom-full left-0 z-10 mb-2 w-[22rem] p-3.5 text-[11px]"
          : "tc-float tc-enter-fade-down absolute left-2 right-2 top-full z-10 mt-1 p-3.5 text-[11px]"
      }
      style={{ borderRadius: 18 }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onDone();
      }}
    >
      {run ? (
        <>
          {editing === "rename" ? (
            input
          ) : (
            <button
              className="block w-full truncate text-left text-[13px] font-medium text-[var(--text-primary)] hover:underline"
              title={t.task_rename_hint}
              onClick={() => {
                setText(run.goal ?? "");
                setEditing("rename");
              }}
            >
              {run.goal ?? t.task_untitled}
            </button>
          )}
          <div className="mt-1 text-[var(--text-muted)]">
            {namedLine(run, t) ?? startedLine(run, t)} · {t.task_rename_hint}
          </div>
          <div className="mt-2.5 grid grid-cols-2 gap-1.5">
            <div className="rounded-lg border border-[var(--border)] px-2.5 py-1.5">
              <div className="text-[15px] font-semibold tabular-nums text-[var(--text-primary)]">{run.entries}</div>
              <div className="text-[11px] text-[var(--text-muted)]">{t.task_count_entries}</div>
            </div>
            <div className="rounded-lg border border-[var(--border)] px-2.5 py-1.5">
              <div className="tc-mono text-[15px] font-semibold tabular-nums text-[var(--text-primary)]">{elapsed(run.started_at)}</div>
              <div className="text-[11px] text-[var(--text-muted)]">{startedLine(run, t)}</div>
            </div>
          </div>
          <div className="mt-2.5 flex flex-wrap items-center gap-1">
            <button
              className={`${button} border border-[var(--border)]`}
              onClick={() => {
                void window.feynest.run.end();
                onDone();
              }}
            >
              {t.task_end}
            </button>
            {!inActivity && (
              <button className={button} onClick={() => showInActivity(run.run_id)}>
                {t.task_show_activity}
              </button>
            )}
          </div>
          <div className="mt-2.5 border-t border-[var(--border)] pt-2.5">
            {editing === "new" ? (
              <>
                {input}
                <div className="mt-1 text-[var(--text-muted)]">{t.task_new_hint}</div>
              </>
            ) : (
              <button className={button} title={t.task_new_hint} onClick={() => setEditing("new")}>
                {t.task_new}
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          {input}
          <div className="mt-1.5 flex justify-end">
            <button className={`${button} border border-[var(--border)]`} onClick={() => void submit()}>
              {t.task_start_recording}
            </button>
          </div>
        </>
      )}
      <p className="mt-2.5 leading-snug text-[var(--text-muted)]">{t.task_panel_what}</p>
      <p className="mt-1.5 leading-snug text-[var(--text-muted)]">{t.task_panel_how}</p>
    </div>
  );
}

type Dict = ReturnType<typeof useT>;

function who(ref: string, t: Dict): string {
  return taskActorName(ref, t.task_manager);
}

function startedLine(run: RunInfo, t: Dict): string {
  if (run.started_by === "user") return t.task_started_by_you;
  if (run.started_by === "auto") return t.task_started_auto;
  return t.task_started_by(who(run.started_by, t));
}

function namedLine(run: RunInfo, t: Dict): string | null {
  if (run.goal_source === "agent_title") return t.task_named_from_title;
  if (run.goal_source === "prompt") return t.task_named_from_prompt;
  if (run.named_by && run.named_by !== "user") return t.task_named_by(who(run.named_by, t));
  return null;
}

/**
 * Notices for what someone else did to the open context (a manager started,
 * named or ended one; it closed after 5 quiet minutes). Mounted once, with
 * the manager's pill, so they show whether or not Activity is open.
 */
export function useContextNotices(): void {
  const t = useT();
  useEffect(() => {
    const api = window.feynest?.run;
    if (!api) return;
    return api.onChanged(({ run, change }) => {
      const notice = noticeFor(change, run, t);
      if (notice) useNotificationStore.getState().notify("info", notice);
    });
  }, [t]);
}

/**
 * A notice for what someone else did to the task: the person's own clicks,
 * and Feynest's naming from a prompt or title, go without one.
 */
function noticeFor(change: RunChange | null, run: RunInfo | null, t: Dict): string | null {
  if (!change) return null;
  switch (change.kind) {
    case "started":
      return change.by === "user" || change.by === "auto" ? null : t.task_notice_started(who(change.by, t), run?.goal ?? t.task_untitled);
    case "named":
      return change.by === "user" || change.by === "system" ? null : t.task_notice_named(who(change.by, t), run?.goal ?? t.task_untitled);
    case "ended": {
      const goal = change.goal ?? t.task_untitled;
      if (change.reason === "idle") return t.task_notice_idle(goal);
      if (change.reason === "superseded") return change.by === "user" ? null : t.task_notice_superseded(goal);
      return change.by === "user" ? null : t.task_notice_ended(who(change.by, t), goal);
    }
    case "refused":
      return t.task_notice_refused(who(change.by, t));
  }
}

function elapsed(startedAt: string): string {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(startedAt)) / 60_000));
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
