import { useEffect, useRef, useState } from "react";
import { Button, Dropdown, Segmented, StatusChip, TextInput } from "../components/ui/parts";
import { getTranslations, useT } from "../i18n/useT";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useNotificationStore } from "../stores/notificationStore";
import { useActiveWorkdeskLinks, useWorkdeskLinksStore } from "../stores/workdeskLinksStore";
import type { Task } from "../types";
import { TASK_THEN_POLICIES, type TaskThenClause, type TaskThenPolicy } from "../../shared/task";
import { Dot } from "./TaskCard";
import { changeTask, openTask } from "./taskActions";
import { useShownColumn } from "../attention/waiting";
import { useTask } from "./taskStore";

/** What came of a follow-up that wasn't created when its task was done. */
type Skipped = "skipped_unproved" | "skipped_unlinked" | "skipped_disallowed" | "skipped_off" | "skipped_remote_unsupported" | "dismissed";
type Clause = TaskThenClause & { outcome?: "pending_approval" | Skipped; outcomeReason?: string };

/** Goes to a task on any of this Mac's workdesks: its workdesk first, then its page. */
export function openTaskOn(workdeskId: string, taskId: string): void {
  const registry = useCanvasRegistryStore.getState();
  if (!registry.canvases.some((c) => c.id === workdeskId)) {
    useNotificationStore.getState().notify("warn", getTranslations().tb.then.gone);
    return;
  }
  if (registry.activeCanvasId !== workdeskId) registry.switchCanvas(workdeskId);
  openTask(taskId);
}

function PolicyControl({ value, disabled, onChange }: { value: TaskThenPolicy; disabled?: boolean; onChange: (next: TaskThenPolicy) => void }) {
  const w = useT().tb.then;
  return (
    <Segmented
      as="radio"
      label={w.policyLabel}
      value={value}
      options={TASK_THEN_POLICIES.map((p) => ({ value: p, label: w.policy[p], title: w.policyHint[p], disabled }))}
      onChange={(next) => {
        if (next !== value) onChange(next);
      }}
    />
  );
}

/** What happens next, on a linked workdesk, once this task is done. */
export function TaskThenSection({ task, focus }: { task: Task; focus?: boolean }) {
  const w = useT().tb.then;
  const [adding, setAdding] = useState(!!focus);
  const clauses: Clause[] = task.then ?? [];
  return (
    <section aria-label={w.title} className="tc-tk-section">
      <header>
        <h3>{w.title}</h3>
      </header>
      {clauses.map((clause) => (
        <ThenRow key={clause.id} task={task} clause={clause} />
      ))}
      {!task.closed &&
        (adding ? (
          <AddFollowUp task={task} onClose={() => setAdding(false)} />
        ) : (
          <button type="button" className="tc-tk-pill mt-1" onClick={() => setAdding(true)}>
            <svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M8 3v10M3 8h10" />
            </svg>
            {w.add}
          </button>
        ))}
    </section>
  );
}

function ThenRow({ task, clause }: { task: Task; clause: Clause }) {
  const w = useT().tb.then;
  const canvasName = useCanvasRegistryStore((s) => (clause.target.hostId === "self" ? s.canvases.find((c) => c.id === clause.target.workdeskId)?.name : undefined));
  const workdesk = canvasName || clause.target.workdeskName || clause.target.workdeskId;
  const made = clause.createdTaskRef;
  const asking = !made && clause.outcome === "pending_approval";
  const skipped = !made && clause.outcome && clause.outcome !== "pending_approval" ? clause.outcome : null;
  // Once it's settled the choice is over: "Auto" beside one that wasn't created would mislead. Reopened, it's open again.
  const choosing = !made && !asking && (!skipped || !task.closed);
  return (
    <div className="tc-tk-line flex-wrap">
      <span className="max-w-[40%] shrink-0 truncate rounded-full bg-[var(--fill-selected)] px-2 py-0.5 text-[12px] text-[var(--text-secondary)]" title={workdesk}>
        {workdesk}
      </span>
      <span className="min-w-[140px] flex-1">
        {made || asking ? (
          <span className="block break-words">{clause.title}</span>
        ) : (
          <FollowUpTitle value={clause.title} onSave={(title) => void changeTask(task, { op: "then-update", id: clause.id, title })} />
        )}
      </span>
      {made && <CreatedFollowUp made={made} title={clause.title} />}
      {skipped && <StatusChip>{w.outcome[skipped]}</StatusChip>}
      {choosing && <PolicyControl value={clause.policy} onChange={(policy) => void changeTask(task, { op: "then-update", id: clause.id, policy })} />}
      {!made && !asking && (
        <span className="tc-tk-line-tools">
          <button type="button" className="tc-tk-icon" data-small="true" aria-label={w.removeNamed(clause.title)} title={w.remove} onClick={() => void changeTask(task, { op: "then-remove", id: clause.id })}>
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </span>
      )}
      {skipped && <p className="tc-then-why">{clause.outcomeReason || w.outcomeHint[skipped]}</p>}
      {asking && <Approval task={task} clause={clause} />}
    </div>
  );
}

/** It waits for you: create it there, or let it go. */
function Approval({ task, clause }: { task: Task; clause: Clause }) {
  const w = useT().tb.then;
  const [busy, setBusy] = useState<"approve" | "dismiss" | null>(null);
  const answer = async (action: "approve" | "dismiss") => {
    if (busy) return;
    setBusy(action);
    const done = await useWorkdeskLinksStore.getState().resolveThenClause(task.workdesk, task.id, clause.id, action);
    setBusy(null);
    if (!done) useNotificationStore.getState().notify("warn", useWorkdeskLinksStore.getState().error ?? w.unresolved);
  };
  return (
    <div role="group" aria-label={`${w.waiting}: ${clause.title}`} className="tc-then-ask">
      <span className="min-w-[140px] flex-1 break-words">{clause.outcomeReason || w.waiting}</span>
      <span className="ml-auto flex flex-wrap items-center gap-2">
        <Button tone="quiet" busy={busy === "dismiss"} disabled={busy !== null} onClick={() => void answer("dismiss")}>
          {w.dismiss}
        </Button>
        <Button tone="primary" busy={busy === "approve"} disabled={busy !== null} onClick={() => void answer("approve")}>
          {w.create}
        </Button>
      </span>
    </div>
  );
}

/** The task it became: how it's going there, and the way to it when it's on this Mac. */
function CreatedFollowUp({ made, title }: { made: NonNullable<TaskThenClause["createdTaskRef"]>; title: string }) {
  const w = useT().tb.then;
  const here = made.hostId === "self";
  const live = useTask(here ? made.taskId : null);
  return (
    <span className="inline-flex shrink-0 items-center gap-2">
      {live ? <LiveState task={live} /> : <State column={made.status} />}
      {here && (
        <button type="button" className="tc-tk-btn" data-quiet="true" aria-label={w.openNamed(title)} onClick={() => openTaskOn(made.workdeskId, made.taskId)}>
          {w.open}
        </button>
      )}
    </span>
  );
}
function LiveState({ task }: { task: Task }) {
  return <State column={useShownColumn(task)} />;
}
function State({ column }: { column: NonNullable<TaskThenClause["createdTaskRef"]>["status"] }) {
  const t = useT();
  return (
    <span className="inline-flex items-center gap-1.5 text-[12.5px] text-[var(--text-metadata)]">
      <Dot column={column} />
      {t.tb.columns[column]}
    </span>
  );
}

/** Saved on Enter or when you leave it, back as it was on Esc. */
function FollowUpTitle({ value, onSave }: { value: string; onSave: (title: string) => void }) {
  const w = useT().tb.then;
  const [text, setText] = useState(value);
  const cancelled = useRef(false);
  useEffect(() => setText(value), [value]);
  return (
    <input
      className="tc-tk-line-input"
      aria-label={w.titleLabel}
      value={text}
      maxLength={300}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        const next = text.trim();
        if (!cancelled.current && next && next !== value) onSave(next);
        else setText(value);
        cancelled.current = false;
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          cancelled.current = true;
          e.currentTarget.blur();
        }
      }}
    />
  );
}

function AddFollowUp({ task, onClose }: { task: Task; onClose: () => void }) {
  const w = useT().tb.then;
  const workdeskId = useActiveWorkdeskLinks();
  const loading = useWorkdeskLinksStore((s) => s.loading);
  const allLinks = useWorkdeskLinksStore((s) => s.links);
  // The links read are the active workdesk's; a task of another has none to offer here.
  const links = task.workdesk === workdeskId ? allLinks : [];
  const [linkId, setLinkId] = useState("");
  const [title, setTitle] = useState("");
  const [policy, setPolicy] = useState<TaskThenPolicy>("auto");
  const [saving, setSaving] = useState(false);
  const allowed = links.filter((l) => l.canSendFollowupsFromHere);
  const target = allowed.find((l) => l.id === linkId) ?? allowed[0] ?? null;

  if (!target) {
    return (
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] text-[var(--text-metadata)]">
          {loading && links.length === 0
            ? w.looking
            : links.length === 0
              ? w.noLinks
              : w.noneAllowed}
        </p>
        <Button tone="quiet" onClick={onClose}>
          {w.close}
        </Button>
      </div>
    );
  }

  const save = async () => {
    const words = title.trim();
    if (!words || saving) return;
    setSaving(true);
    const saved = await changeTask(task, {
      op: "then-add",
      target: { hostId: target.partner.hostId, workdeskId: target.partner.workdeskId, workdeskName: target.partnerName },
      title: words,
      policy,
    });
    setSaving(false);
    if (saved) onClose();
  };
  return (
    <form
      aria-label={w.add}
      className="mt-1 flex flex-col gap-2.5 rounded-[var(--radius-card)] bg-[var(--surface-inset)] p-3"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Dropdown
          label={w.workdesk}
          size="md"
          value={target.id}
          options={links.map((l) => ({
            value: l.id,
            label: l.partnerName,
            detail: l.canSendFollowupsFromHere ? (l.partner.hostId === "self" ? w.thisMac : l.partnerHostName) : w.notAllowed,
            disabled: !l.canSendFollowupsFromHere,
          }))}
          onChange={setLinkId}
        />
        <div className="min-w-[180px] flex-1">
          <TextInput
            autoFocus
            aria-label={w.titleLabel}
            placeholder={w.example}
            value={title}
            maxLength={300}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape" && !e.nativeEvent.isComposing) onClose();
            }}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <PolicyControl value={policy} onChange={setPolicy} />
        <span className="min-w-[120px] flex-1 text-[12px] text-[var(--text-metadata)]">{w.policyHint[policy]}</span>
        <Button tone="quiet" disabled={saving} onClick={onClose}>
          {w.cancel}
        </Button>
        <Button type="submit" tone="primary" busy={saving} disabled={!title.trim()}>
          {w.addShort}
        </Button>
      </div>
    </form>
  );
}
