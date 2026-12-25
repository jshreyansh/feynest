import { useState } from "react";
import type { CloudVendor } from "../../../shared/execution-target";
import type { HandoffBlocker, HandoffPreflightReport, HandoffWarning, MoveToCloudRequest } from "../../../shared/handoff-contract";
import { findAgentAdapter } from "../../../shared/agent-adapters";
import { capsuleFor, moveToCloud, openMoveToCloud, type MoveOutcome } from "../../actions/cloudHandoff";
import { CloudGlyph } from "../../components/CloudGlyph";
import { Modal } from "../../components/ui/Modal";
import { Button, Checkbox, EmptyState, Field, SectionHeader, StatusChip, TextInput } from "../../components/ui/parts";
import { getTranslations, useT } from "../../i18n/useT";
import { useCloudExecutionStore } from "../../stores/cloudExecutionStore";
import {
  activeHandoffFor,
  buildLeavingDeskCandidates,
  formatHandoffStage,
  useHandoffStore,
  type LeavingDeskReason,
  type LeavingDeskRow,
} from "../../stores/handoffStore";
import { useManagerChatStore } from "../../stores/managerChatStore";
import { useProjectStore } from "../../stores/projectStore";
import { useTerminalRuntimeStore } from "../../terminal/terminalRuntimeStore";
import { BlockerList, Note, WarningList } from "./HandoffNotices";

/**
 * Before the lid closes: moves the agents you pick to their Cloud, one at a
 * time. Each keeps its own outcome on screen, whatever happened to the rest.
 */

export type DeskStatus =
  | { kind: "idle" }
  | { kind: "waiting" }
  | { kind: "checking" }
  | { kind: "moving" }
  /** It needs a choice only its own dialog offers. */
  | { kind: "review"; message: string }
  | Extract<MoveOutcome, { kind: "opened" | "not_opened" | "rolled_back" | "refused" }>;

export interface DeskPick {
  selected: boolean;
  goal: string;
  status: DeskStatus;
  warnings: HandoffWarning[];
}

export type DeskPicks = Record<string, DeskPick>;

const IDLE: DeskPick = { selected: false, goal: "", status: { kind: "idle" }, warnings: [] };

const settled = (status: DeskStatus) => status.kind === "opened" || status.kind === "not_opened";

/** The agents the button would move now. One that already moved isn't moved twice. */
export function readyToMove(rows: readonly LeavingDeskRow[], picks: DeskPicks): LeavingDeskRow[] {
  return rows.filter((row) => {
    const pick = picks[row.terminalId];
    return row.eligible && !!pick?.selected && !settled(pick.status);
  });
}

/** How one agent's code travels, or why it needs its own dialog first. A batch never pushes to a public repository. */
export function planBatchMove(
  provider: CloudVendor,
  report: HandoffPreflightReport,
): { ok: true; pushRemote: boolean; useLocalBundle: boolean } | { ok: false; blockers: HandoffBlocker[]; message?: string } {
  if (!report.ok || report.blockers.length > 0) return { ok: false, blockers: report.blockers };
  if (report.remoteName && report.isPublicRemote !== true) return { ok: true, pushRemote: true, useLocalBundle: false };
  if (provider === "claude") return { ok: true, pushRemote: false, useLocalBundle: true };
  const t = getTranslations();
  return { ok: false, blockers: [], message: report.remoteName ? t.handoff_desk_public : t.handoff_desk_no_remote };
}

export interface LeavingDeskViewProps {
  rows: readonly LeavingDeskRow[];
  picks: DeskPicks;
  stages: Record<string, string>;
  running: boolean;
  onPick: (terminalId: string, patch: Partial<DeskPick>) => void;
  onReview: (row: LeavingDeskRow) => void;
}

export function LeavingDeskView({ rows, picks, stages, running, onPick, onReview }: LeavingDeskViewProps) {
  const t = useT();
  const eligible = rows.filter((row) => row.eligible);
  const rest = rows.filter((row) => !row.eligible);
  const reasons: Record<LeavingDeskReason, string> = {
    in_cloud: t.handoff_reason_in_cloud,
    other_agent: t.handoff_reason_other_agent,
    shell: t.handoff_reason_shell,
    custom_setup: t.handoff_reason_custom,
  };
  return (
    <div className="flex flex-col gap-4">
      <Note>{t.handoff_desk_note}</Note>
      <section data-desk="eligible">
        <SectionHeader className="!px-0 !pt-0" label={t.handoff_desk_eligible} count={eligible.length} />
        {eligible.length === 0 && <EmptyState>{t.handoff_desk_empty}</EmptyState>}
        <ul className="flex flex-col gap-3">
          {eligible.map((row) => {
            const pick = picks[row.terminalId] ?? IDLE;
            const done = settled(pick.status);
            return (
              <li key={row.terminalId} className="flex flex-col gap-2" data-desk-row={row.terminalId}>
                <div className="flex min-w-0 items-start gap-3">
                  <Checkbox
                    className="min-w-0 flex-1"
                    checked={pick.selected}
                    disabled={running || done}
                    onChange={(selected) => onPick(row.terminalId, { selected })}
                    label={row.title}
                    description={`${findAgentAdapter(row.type)?.displayName ?? row.type}${row.busy ? ` · ${t.handoff_desk_busy}` : ""}`}
                  />
                  <DeskStatusChip status={pick.status} stage={stages[row.terminalId]} />
                </div>
                {pick.selected && !done && (
                  <Field label={t.handoff_goal} htmlFor={`desk-goal-${row.terminalId}`} className="ml-6">
                    <TextInput
                      id={`desk-goal-${row.terminalId}`}
                      size="sm"
                      value={pick.goal}
                      disabled={running}
                      onChange={(e) => onPick(row.terminalId, { goal: e.target.value })}
                    />
                  </Field>
                )}
                <DeskOutcome row={row} pick={pick} running={running} onReview={onReview} />
              </li>
            );
          })}
        </ul>
      </section>
      {rest.length > 0 && (
        <section data-desk="ineligible">
          <SectionHeader className="!px-0 !pt-0" label={t.handoff_desk_stays} count={rest.length} />
          <ul className="flex flex-col gap-1.5">
            {rest.map((row) => (
              <li key={row.terminalId} className="text-[12px] leading-snug text-[var(--text-muted)]" data-desk-row={row.terminalId}>
                {row.title}
                {row.reason && <span className="block text-[11px]">{reasons[row.reason]}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function DeskStatusChip({ status, stage }: { status: DeskStatus; stage?: string }) {
  const t = useT();
  switch (status.kind) {
    case "idle":
      return null;
    case "waiting":
      return <StatusChip>{t.handoff_desk_waiting}</StatusChip>;
    case "checking":
      return <StatusChip>{t.handoff_stage_preflight}</StatusChip>;
    case "moving":
      return <StatusChip>{stage ?? t.handoff_starting}</StatusChip>;
    case "opened":
      return <StatusChip tone="ok">{t.handoff_desk_moved}</StatusChip>;
    case "not_opened":
      return <StatusChip tone="err">{t.handoff_desk_not_opened}</StatusChip>;
    case "rolled_back":
      return <StatusChip>{t.handoff_desk_rolled_back}</StatusChip>;
    case "review":
      return <StatusChip tone="warn">{t.handoff_desk_review}</StatusChip>;
    case "refused":
      return <StatusChip tone="err">{status.blockers.length > 0 ? t.handoff_desk_blocked : t.handoff_desk_failed}</StatusChip>;
  }
}

function DeskOutcome({ row, pick, running, onReview }: { row: LeavingDeskRow; pick: DeskPick; running: boolean; onReview: (row: LeavingDeskRow) => void }) {
  const t = useT();
  const { status, warnings } = pick;
  // One whose session didn't open is paused, and its dialog is where it rolls back.
  const canReview = status.kind === "review" || status.kind === "refused" || status.kind === "not_opened";
  if (!canReview && status.kind !== "opened" && warnings.length === 0) return null;
  return (
    <div className="ml-6 flex flex-col items-stretch gap-2">
      {status.kind === "refused" && <BlockerList blockers={status.blockers} />}
      {status.kind === "refused" && status.error && <Note tone="error">{status.error}</Note>}
      {status.kind === "review" && <Note tone="plain">{status.message}</Note>}
      {status.kind === "not_opened" && <Note tone="error">{t.handoff_not_opened(status.error)}</Note>}
      {status.kind === "opened" && status.promptWaiting && <Note>{t.handoff_prompt_waiting}</Note>}
      <WarningList warnings={warnings} />
      {canReview && (
        <div>
          <Button disabled={running} onClick={() => onReview(row)}>
            {t.handoff_desk_open_review}
          </Button>
        </div>
      )}
    </div>
  );
}

/** The agents in the middle of a turn right now, in their chat or their terminal. */
function busyNow(): Set<string> {
  const runtime = useTerminalRuntimeStore.getState().terminals;
  const chats = useManagerChatStore.getState().transcripts;
  const busy = new Set<string>();
  for (const project of useProjectStore.getState().projects) {
    for (const worktree of project.worktrees) {
      for (const { id, chatMode } of worktree.terminals) {
        if (chatMode ? chats[id]?.running : runtime[id]?.telemetry?.turn_state === "in_turn") busy.add(id);
      }
    }
  }
  return busy;
}

export function LeavingDeskModal({ onClose }: { onClose: () => void }) {
  const t = useT();
  // As it was on opening, so the sessions this makes don't join the list.
  const [rows] = useState(() =>
    buildLeavingDeskCandidates(useProjectStore.getState().projects, useCloudExecutionStore.getState().executions, busyNow()),
  );
  const [picks, setPicks] = useState<DeskPicks>(() =>
    Object.fromEntries(rows.map((row) => [row.terminalId, { ...IDLE, goal: row.eligible ? capsuleFor(row.terminalId).goal : "" }])),
  );
  const [running, setRunning] = useState(false);
  const records = useHandoffStore((s) => s.records);

  const patch = (terminalId: string, change: Partial<DeskPick>) =>
    setPicks((all) => ({ ...all, [terminalId]: { ...(all[terminalId] ?? IDLE), ...change } }));

  const ready = readyToMove(rows, picks);
  const canMove = !running && ready.length > 0 && ready.every((row) => picks[row.terminalId]?.goal.trim());

  const moveOne = async (row: LeavingDeskRow, goal: string): Promise<void> => {
    const { terminalId, cwd, provider } = row;
    if (!provider) return;
    patch(terminalId, { status: { kind: "checking" } });
    const checked = await useHandoffStore.getState().preflightMoveToCloud({ terminalId, cwd, provider });
    if (!checked.ok) return patch(terminalId, { status: { kind: "refused", error: checked.error, blockers: [] } });
    patch(terminalId, { warnings: checked.report.warnings });
    const plan = planBatchMove(provider, checked.report);
    if (!plan.ok) {
      return patch(terminalId, {
        status: plan.message
          ? { kind: "review", message: plan.message }
          : { kind: "refused", blockers: plan.blockers, ...(plan.blockers.length === 0 ? { error: t.cloud_action_failed } : {}) },
      });
    }
    patch(terminalId, { status: { kind: "moving" } });
    const draft = capsuleFor(terminalId);
    const request: MoveToCloudRequest = {
      terminalId,
      cwd,
      provider,
      goal,
      summary: draft.summary || t.handoff_summary_none,
      ...(draft.nextStep ? { nextStep: draft.nextStep } : {}),
      pushRemote: plan.pushRemote,
      ...(plan.useLocalBundle ? { useLocalBundle: true } : {}),
    };
    patch(terminalId, { status: await moveToCloud(request) });
  };

  const moveAll = async () => {
    if (!canMove) return;
    const batch = ready.map((row) => ({ row, goal: picks[row.terminalId].goal.trim() }));
    setRunning(true);
    for (const { row } of batch) patch(row.terminalId, { status: { kind: "waiting" }, warnings: [] });
    for (const { row, goal } of batch) {
      try {
        await moveOne(row, goal);
      } catch (error) {
        // One that fails says so on its row, and the rest still get their turn.
        patch(row.terminalId, {
          status: { kind: "refused", error: error instanceof Error ? error.message : String(error), blockers: [] },
        });
      }
    }
    setRunning(false);
  };

  const stages: Record<string, string> = {};
  for (const row of rows) {
    const record = activeHandoffFor(records, row.terminalId);
    if (record) stages[row.terminalId] = formatHandoffStage(record.stage);
  }
  const tried = rows.filter((row) => (picks[row.terminalId]?.status.kind ?? "idle") !== "idle");
  const moved = tried.filter((row) => picks[row.terminalId].status.kind === "opened");

  return (
    <Modal
      open
      onClose={onClose}
      busy={running}
      width="min(620px, 92vw)"
      title={
        <span className="inline-flex items-center gap-2">
          <CloudGlyph size={14} />
          {t.handoff_leaving_desk}
        </span>
      }
      ariaLabel={t.handoff_leaving_desk}
      subtitle={t.handoff_honest}
      footer={
        <>
          {tried.length > 0 && !running && (
            <span role="status" className="mr-auto text-[12px] text-[var(--text-secondary)]">
              {t.handoff_desk_result(moved.length, tried.length)}
            </span>
          )}
          <Button disabled={running} onClick={onClose}>{t.handoff_close}</Button>
          <Button tone="primary" busy={running} disabled={!canMove} onClick={() => void moveAll()}>
            {t.handoff_desk_move(ready.length)}
          </Button>
        </>
      }
    >
      <LeavingDeskView
        rows={rows}
        picks={picks}
        stages={stages}
        running={running}
        onPick={patch}
        onReview={(row) => openMoveToCloud(row.terminalId, row.title)}
      />
    </Modal>
  );
}
