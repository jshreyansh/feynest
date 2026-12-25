import { useMemo, useState } from "react";
import type { CloudVendor, ObservationV1 } from "../../../shared/execution-target";
import type { HandoffBlocker, HandoffPreflightReport, HandoffRecordV1, HandoffWarning, MoveToCloudRequest } from "../../../shared/handoff-contract";
import { findAgentAdapter } from "../../../shared/agent-adapters";
import {
  capsuleFor,
  cleanThreadPreview,
  moveToCloud,
  openBringToMac,
  openMoveToCloud,
  showCloudSession,
  type MoveOutcome,
} from "../../actions/cloudHandoff";
import { CloudGlyph } from "../../components/CloudGlyph";
import { isPlainTitle } from "../../components/sessionPanelModel";
import { Modal } from "../../components/ui/Modal";
import { Button, Checkbox, EmptyState, SectionHeader, StatusChip, TextArea } from "../../components/ui/parts";
import { getTranslations, useT } from "../../i18n/useT";
import { useCanvasRegistryStore } from "../../stores/canvasRegistryStore";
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
import { threadModelLabel } from "../chatListModel";
import { CLOUD_LABEL } from "./CloudSessionBar";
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
  /** Its own dialog saved the snapshot but no session opened; it's still there to open or roll back. */
  | { kind: "paused" }
  | Extract<MoveOutcome, { kind: "opened" | "not_opened" | "rolled_back" | "refused" }>;

export interface DeskPick {
  selected: boolean;
  goal: string;
  status: DeskStatus;
  warnings: HandoffWarning[];
}

export type DeskPicks = Record<string, DeskPick>;

export interface DeskRowMeta {
  displayTitle: string;
  modelLabel?: string;
  preview?: string | null;
  summary?: string;
}

const IDLE: DeskPick = { selected: false, goal: "", status: { kind: "idle" }, warnings: [] };

const settled = (status: DeskStatus) => status.kind === "opened" || status.kind === "not_opened" || status.kind === "paused";

/**
 * The picks with what happened outside this list's own button: a chat moved
 * from its own dialog has moved here too. Only moves begun since the list
 * opened count.
 */
export function withMovesElsewhere(
  picks: DeskPicks,
  records: Record<string, HandoffRecordV1>,
  since: number,
  reviewing: string | null,
): DeskPicks {
  const latest = new Map<string, HandoffRecordV1>();
  for (const record of Object.values(records)) {
    if (record.direction !== "local_to_cloud" || record.createdAt < since) continue;
    const known = latest.get(record.sourceTerminalId);
    if (!known || record.createdAt > known.createdAt) latest.set(record.sourceTerminalId, record);
  }
  const out = { ...picks };
  for (const [terminalId, record] of latest) {
    const pick = picks[terminalId];
    // The button's own move reports for itself while it runs, and once it has opened.
    if (!pick || ["waiting", "checking", "moving", "opened"].includes(pick.status.kind)) continue;
    const live = record.status === "active" || record.status === "committed";
    let status: DeskStatus = pick.status;
    if (live && record.targetTerminalId) status = { kind: "opened", terminalId: record.targetTerminalId, promptWaiting: false };
    else if (live && pick.status.kind !== "not_opened") status = { kind: reviewing === terminalId ? "moving" : "paused" };
    else if (!live && pick.status.kind === "not_opened") status = { kind: "rolled_back" };
    if (status !== pick.status) out[terminalId] = { ...pick, status };
  }
  return out;
}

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

/** Assigns friendly numbered labels ("Claude 1", "Codex 2") when a thread has only its raw agent type as title. */
export function buildDeskDisplayTitles(rows: readonly LeavingDeskRow[]): Record<string, string> {
  const counts = new Map<string, number>();
  const totals = new Map<string, number>();
  for (const row of rows) {
    if (isPlainTitle(row.title, row.type)) {
      totals.set(row.type, (totals.get(row.type) ?? 0) + 1);
    }
  }
  const out: Record<string, string> = {};
  for (const row of rows) {
    if (!isPlainTitle(row.title, row.type)) {
      out[row.terminalId] = row.title;
      continue;
    }
    const base = findAgentAdapter(row.type)?.displayName ?? row.title;
    const total = totals.get(row.type) ?? 0;
    const n = (counts.get(row.type) ?? 0) + 1;
    counts.set(row.type, n);
    out[row.terminalId] = total > 1 ? `${base} ${n}` : base;
  }
  return out;
}

function ThreadAvatar({ type, iconSrc, inCloud }: { type: string; iconSrc?: string; inCloud?: boolean }) {
  return (
    <span className="relative inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-ctrl)] border border-[var(--divider)] bg-[var(--surface-inset)]">
      {iconSrc ? (
        <img src={iconSrc} alt="" draggable={false} className="h-3.5 w-3.5 object-contain" />
      ) : (
        <svg
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="text-[var(--text-muted)]"
        >
          <polyline points="4 17 10 11 4 5" />
          <line x1="12" y1="19" x2="20" y2="19" />
        </svg>
      )}
      {inCloud && (
        <span
          aria-hidden="true"
          className="absolute -bottom-1 -right-1 inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border border-[var(--divider)] bg-[var(--surface-card)] text-[var(--text-secondary)]"
          title={type}
        >
          <CloudGlyph size={12} className="!h-2.5 !w-2.5" />
        </span>
      )}
    </span>
  );
}

function CloudLiveChip({ state }: { state?: ObservationV1["remoteState"] }) {
  const t = useT();
  switch (state) {
    case "starting":
      return <StatusChip>{t.cloud_starting}</StatusChip>;
    case "working":
      return <StatusChip tone="warn">{t.cloud_working}</StatusChip>;
    case "waiting_human":
      return <StatusChip tone="warn">{t.handoff_desk_waiting}</StatusChip>;
    case "finished":
      return <StatusChip tone="ok">{t.handoff_desk_moved}</StatusChip>;
    case "failed":
      return <StatusChip tone="err">{t.handoff_desk_failed}</StatusChip>;
    case "idle":
    case "unknown":
    default:
      return <StatusChip>{t.handoff_desk_moved}</StatusChip>;
  }
}

export interface LeavingDeskViewProps {
  rows: readonly LeavingDeskRow[];
  picks: DeskPicks;
  stages: Record<string, string>;
  meta?: Readonly<Record<string, DeskRowMeta>>;
  resolveIcon?: (type: string) => string | undefined;
  running: boolean;
  onPick: (terminalId: string, patch: Partial<DeskPick>) => void;
  onReview: (row: LeavingDeskRow) => void;
  onOpenThread?: (terminalId: string) => void;
  onBringToMac?: (terminalId: string) => void;
}

const STAY_COLLAPSE_THRESHOLD = 4;

export function LeavingDeskView({
  rows,
  picks,
  stages,
  meta,
  resolveIcon,
  running,
  onPick,
  onReview,
  onOpenThread,
  onBringToMac,
}: LeavingDeskViewProps) {
  const t = useT();
  const [expandedSummary, setExpandedSummary] = useState<Record<string, boolean>>({});
  const [showAllLocal, setShowAllLocal] = useState(false);

  const fallbackTitles = useMemo(
    () =>
      buildDeskDisplayTitles(
        rows.map((r) => (r.reason === "in_cloud" && r.provider ? { ...r, type: r.provider } : r)),
      ),
    [rows],
  );
  const eligible = rows.filter((row) => row.eligible);
  const inCloudRows = rows.filter((row) => !row.eligible && row.reason === "in_cloud");
  const stayRows = rows.filter((row) => !row.eligible && row.reason !== "in_cloud");
  const hasIneligible = inCloudRows.length > 0 || stayRows.length > 0;

  const reasons: Record<LeavingDeskReason, string> = {
    in_cloud: t.handoff_reason_in_cloud,
    other_agent: t.handoff_reason_other_agent,
    shell: t.handoff_reason_shell,
    custom_setup: t.handoff_reason_custom,
  };

  const locationLine = (row: LeavingDeskRow, label?: string) =>
    [label, row.projectName, row.worktreeName && row.worktreeName !== row.projectName ? row.worktreeName : null]
      .filter(Boolean)
      .join(" · ");

  const visibleStayRows = showAllLocal ? stayRows : stayRows.slice(0, STAY_COLLAPSE_THRESHOLD);
  const hiddenStayCount = Math.max(0, stayRows.length - visibleStayRows.length);

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-[var(--radius-ctrl)] border border-[var(--divider)] bg-[var(--surface-inset)] px-3 py-2">
        <Note>{t.handoff_desk_note}</Note>
      </div>

      <section data-desk="eligible" className="flex flex-col gap-2">
        <SectionHeader className="!px-0 !pt-0" label={t.handoff_desk_eligible} count={eligible.length} />
        {eligible.length === 0 && <EmptyState>{t.handoff_desk_empty}</EmptyState>}
        <ul className="flex flex-col gap-2">
          {eligible.map((row) => {
            const pick = picks[row.terminalId] ?? IDLE;
            const done = settled(pick.status);
            const rowMeta = meta?.[row.terminalId];
            const displayTitle = rowMeta?.displayTitle ?? fallbackTitles[row.terminalId] ?? row.title;
            const agentLabel = rowMeta?.modelLabel || findAgentAdapter(row.type)?.displayName || row.type;
            const preview = rowMeta?.preview;
            const summary = rowMeta?.summary;
            const showSum = !!expandedSummary[row.terminalId];

            return (
              <li
                key={row.terminalId}
                data-desk-row={row.terminalId}
                className={`flex flex-col gap-2.5 rounded-[var(--radius-ctrl)] border px-3 py-2.5 transition-colors ${
                  pick.selected && !done
                    ? "border-[var(--control-border)] bg-[var(--surface-card)]"
                    : "border-[var(--divider)] bg-[var(--surface-card)]"
                }`}
              >
                <div className="flex min-w-0 items-start gap-2.5">
                  <div className="pt-0.5">
                    <Checkbox
                      checked={pick.selected}
                      disabled={running || done}
                      onChange={(selected) => onPick(row.terminalId, { selected })}
                      label={<span className="sr-only">{displayTitle}</span>}
                    />
                  </div>
                  <ThreadAvatar type={row.type} iconSrc={resolveIcon?.(row.type)} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                        {displayTitle}
                      </span>
                      {row.isManager && <StatusChip>{t.handoff_desk_manager_badge}</StatusChip>}
                      {row.busy && <StatusChip tone="warn">{t.handoff_desk_busy}</StatusChip>}
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-[var(--text-secondary)]">
                      {locationLine(row, agentLabel)}
                    </p>
                    {preview ? (
                      <p className="mt-1 line-clamp-1 text-[11.5px] leading-snug text-[var(--text-muted)]">
                        {preview}
                      </p>
                    ) : (
                      <p className="mt-1 text-[11px] italic text-[var(--text-muted)]">
                        {t.handoff_desk_no_preview}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <DeskStatusChip status={pick.status} stage={stages[row.terminalId]} />
                  </div>
                </div>

                {pick.selected && !done && (
                  <div className="ml-6 flex flex-col gap-2 rounded-[var(--radius-ctrl)] border border-[var(--divider)] bg-[var(--surface-inset)] p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor={`desk-goal-${row.terminalId}`}
                        className="text-[11px] font-medium text-[var(--text-secondary)]"
                      >
                        {t.handoff_desk_goal_label}
                      </label>
                      <div className="flex items-center gap-2">
                        {summary && (
                          <button
                            type="button"
                            className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            onClick={() =>
                              setExpandedSummary((prev) => ({
                                ...prev,
                                [row.terminalId]: !prev[row.terminalId],
                              }))
                            }
                          >
                            {showSum ? t.handoff_desk_hide_summary : t.handoff_desk_show_summary}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={running}
                          className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-40"
                          onClick={() => onReview(row)}
                        >
                          {t.handoff_desk_review_files}
                        </button>
                      </div>
                    </div>
                    <TextArea
                      id={`desk-goal-${row.terminalId}`}
                      rows={2}
                      value={pick.goal}
                      disabled={running}
                      placeholder={t.handoff_desk_goal_placeholder}
                      onChange={(e) => onPick(row.terminalId, { goal: e.target.value })}
                    />
                    {showSum && summary && (
                      <p className="max-h-24 overflow-y-auto whitespace-pre-wrap rounded-[var(--radius-ctrl)] border border-[var(--divider)] bg-[var(--surface-card)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                        {summary}
                      </p>
                    )}
                  </div>
                )}

                <DeskOutcome row={row} pick={pick} running={running} onReview={onReview} />
              </li>
            );
          })}
        </ul>
      </section>

      {hasIneligible && (
        <div data-desk="ineligible" className="flex flex-col gap-4">
          {inCloudRows.length > 0 && (
            <section data-desk="in-cloud" className="flex flex-col gap-2">
              <SectionHeader className="!px-0 !pt-0" label={t.handoff_desk_in_cloud} count={inCloudRows.length} />
              <ul className="flex flex-col gap-1.5">
                {inCloudRows.map((row) => {
                  const rowMeta = meta?.[row.terminalId];
                  const displayTitle = rowMeta?.displayTitle ?? fallbackTitles[row.terminalId] ?? row.title;
                  const cloudLabel = row.provider ? CLOUD_LABEL[row.provider] : findAgentAdapter(row.type)?.displayName ?? row.type;
                  const preview = rowMeta?.preview;

                  return (
                    <li
                      key={row.terminalId}
                      data-desk-row={row.terminalId}
                      className="flex min-w-0 items-center gap-2.5 rounded-[var(--radius-ctrl)] border border-[var(--divider)] bg-[var(--surface-card)] px-3 py-2"
                    >
                      <ThreadAvatar type={row.provider ?? row.type} iconSrc={resolveIcon?.(row.provider ?? row.type)} inCloud />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                            {displayTitle}
                          </span>
                          <CloudLiveChip state={row.cloudState} />
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-[var(--text-secondary)]">
                          {locationLine(row, cloudLabel)}
                        </p>
                        {preview && (
                          <p className="mt-0.5 line-clamp-1 text-[11px] text-[var(--text-muted)]">
                            {preview}
                          </p>
                        )}
                        <span className="sr-only">{reasons.in_cloud}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {onOpenThread && (
                          <Button size="sm" disabled={running} onClick={() => onOpenThread(row.terminalId)}>
                            {t.handoff_desk_open_thread}
                          </Button>
                        )}
                        {onBringToMac && row.provider && (
                          <Button size="sm" disabled={running} onClick={() => onBringToMac(row.terminalId)}>
                            {t.cloud_bring_back}
                          </Button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {stayRows.length > 0 && (
            <section data-desk="stays" className="flex flex-col gap-2">
              <SectionHeader className="!px-0 !pt-0" label={t.handoff_desk_stays} count={stayRows.length} />
              <ul className="flex flex-col gap-1.5">
                {visibleStayRows.map((row) => {
                  const rowMeta = meta?.[row.terminalId];
                  const displayTitle = rowMeta?.displayTitle ?? fallbackTitles[row.terminalId] ?? row.title;
                  return (
                    <li
                      key={row.terminalId}
                      data-desk-row={row.terminalId}
                      className="flex min-w-0 items-center gap-2.5 rounded-[var(--radius-ctrl)] border border-[var(--divider)] bg-[var(--surface-inset)] px-3 py-2"
                    >
                      <ThreadAvatar type={row.type} iconSrc={resolveIcon?.(row.type)} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[12px] font-medium text-[var(--text-secondary)]">
                            {displayTitle}
                          </span>
                          {row.projectName && (
                            <span className="truncate text-[11px] text-[var(--text-muted)]">
                              · {row.projectName}
                            </span>
                          )}
                        </div>
                        {row.reason && (
                          <span className="block text-[11px] text-[var(--text-muted)]">
                            {reasons[row.reason]}
                          </span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
              {hiddenStayCount > 0 && (
                <div>
                  <Button size="sm" onClick={() => setShowAllLocal(true)}>
                    {t.handoff_desk_show_more(hiddenStayCount)}
                  </Button>
                </div>
              )}
              {showAllLocal && stayRows.length > STAY_COLLAPSE_THRESHOLD && (
                <div>
                  <Button size="sm" onClick={() => setShowAllLocal(false)}>
                    {t.handoff_desk_show_less}
                  </Button>
                </div>
              )}
            </section>
          )}
        </div>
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
    case "paused":
      return <StatusChip tone="err">{t.handoff_desk_not_opened}</StatusChip>;
    case "rolled_back":
      return <StatusChip>{t.handoff_desk_rolled_back}</StatusChip>;
    case "review":
      return <StatusChip tone="warn">{t.handoff_desk_review}</StatusChip>;
    case "refused":
      return <StatusChip tone="err">{status.blockers.length > 0 ? t.handoff_desk_blocked : t.handoff_desk_failed}</StatusChip>;
  }
}

function DeskOutcome({
  row,
  pick,
  running,
  onReview,
}: {
  row: LeavingDeskRow;
  pick: DeskPick;
  running: boolean;
  onReview: (row: LeavingDeskRow) => void;
}) {
  const t = useT();
  const { status, warnings } = pick;
  // One whose session didn't open is paused, and its dialog is where it rolls back.
  const canReview = status.kind === "review" || status.kind === "refused" || status.kind === "not_opened" || status.kind === "paused";
  if (!canReview && status.kind !== "opened" && warnings.length === 0) return null;
  return (
    <div className="ml-6 flex flex-col items-stretch gap-2">
      {status.kind === "refused" && <BlockerList blockers={status.blockers} />}
      {status.kind === "refused" && status.error && <Note tone="error">{status.error}</Note>}
      {status.kind === "review" && <Note tone="plain">{status.message}</Note>}
      {status.kind === "not_opened" && <Note tone="error">{t.handoff_not_opened(status.error)}</Note>}
      {status.kind === "paused" && <Note tone="plain">{t.handoff_not_opened_next}</Note>}
      {status.kind === "opened" && status.promptWaiting && <Note>{t.handoff_prompt_waiting}</Note>}
      <WarningList warnings={warnings} />
      {canReview && (
        <div>
          <Button size="sm" disabled={running} onClick={() => onReview(row)}>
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

function activeManagerTerminalId(): string | null {
  const state = useCanvasRegistryStore.getState();
  const canvas = state.canvases.find((c) => c.id === state.activeCanvasId) ?? state.canvases[0];
  return canvas?.workspaceManagerTerminalId ?? null;
}

export function LeavingDeskModal({
  onClose,
  resolveIcon,
}: {
  onClose: () => void;
  resolveIcon?: (type: string) => string | undefined;
}) {
  const t = useT();
  // As it was on opening, so the sessions this makes don't join the list.
  const [rows] = useState(() =>
    buildLeavingDeskCandidates(
      useProjectStore.getState().projects,
      useCloudExecutionStore.getState().executions,
      busyNow(),
      activeManagerTerminalId(),
    ),
  );
  const [meta] = useState<Record<string, DeskRowMeta>>(() => {
    const titles = buildDeskDisplayTitles(
      rows.map((r) => (r.reason === "in_cloud" && r.provider ? { ...r, type: r.provider } : r)),
    );
    const transcripts = useManagerChatStore.getState().transcripts;
    const initialPrompts = new Map<string, string | undefined>();
    for (const project of useProjectStore.getState().projects) {
      for (const worktree of project.worktrees) {
        for (const terminal of worktree.terminals) {
          initialPrompts.set(terminal.id, terminal.initialPrompt);
        }
      }
    }
    const out: Record<string, DeskRowMeta> = {};
    for (const row of rows) {
      const transcript = transcripts[row.terminalId];
      const fallbackAgent = findAgentAdapter(row.type)?.displayName ?? row.type;
      const capsule = row.eligible ? capsuleFor(row.terminalId) : null;
      out[row.terminalId] = {
        displayTitle: titles[row.terminalId] ?? row.title,
        modelLabel: threadModelLabel({ transcript, fallbackAgent }),
        preview: cleanThreadPreview(transcript, initialPrompts.get(row.terminalId)),
        ...(capsule?.summary ? { summary: capsule.summary } : {}),
      };
    }
    return out;
  });
  const [ownPicks, setPicks] = useState<DeskPicks>(() =>
    Object.fromEntries(
      rows.map((row) => [
        row.terminalId,
        { ...IDLE, goal: row.eligible ? capsuleFor(row.terminalId).goal : "" },
      ]),
    ),
  );
  const [running, setRunning] = useState(false);
  const records = useHandoffStore((s) => s.records);
  const reviewing = useHandoffStore((s) => s.moveTarget?.terminalId ?? null);
  const [openedAt] = useState(() => Date.now());
  const picks = withMovesElsewhere(ownPicks, records, openedAt, reviewing);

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
      width="min(640px, 92vw)"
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
        meta={meta}
        resolveIcon={resolveIcon}
        running={running}
        onPick={patch}
        onReview={(row) => openMoveToCloud(row.terminalId, meta[row.terminalId]?.displayTitle ?? row.title)}
        onOpenThread={(terminalId) => {
          showCloudSession(terminalId);
          onClose();
        }}
        onBringToMac={(terminalId) => {
          onClose();
          openBringToMac(terminalId);
        }}
      />
    </Modal>
  );
}
