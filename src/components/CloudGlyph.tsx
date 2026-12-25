import { useEffect, useState } from "react";
import { formatObservationStatus, type ExecutionTargetV1 } from "../../shared/execution-target";
import { useT } from "../i18n/useT";
import { cloudStatus, useCloudExecution, useCloudExecutionStore } from "../stores/cloudExecutionStore";
import { StatusChip } from "./ui/parts";

/**
 * Where a session runs, not how it's doing: always neutral, so it never
 * reads as a status dot.
 */
export function CloudGlyph({ size = 12, label, className = "" }: { size?: 12 | 14; label?: string; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 text-[var(--text-muted)] ${className}`.trim()}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-cloud-glyph=""
    >
      {label && <title>{label}</title>}
      <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
    </svg>
  );
}

/** The glyph beside a session's name, for one that runs in a vendor's Cloud; nothing for the rest. */
export function CloudMark({ terminalId, size = 12 }: { terminalId: string; size?: 12 | 14 }) {
  const t = useT();
  return useCloudExecution(terminalId) ? <CloudGlyph size={size} label={t.cloud_runs_in_cloud} /> : null;
}

const RELABEL_MS = 30_000;
const ELAPSED_MS = 1_000;

/** When each session entered the state it's in, kept here so the count survives its tile being closed and opened. */
const phases = new Map<string, { key: string; since: number }>();

function phaseSince(terminalId: string, { executionId, observation }: ExecutionTargetV1, now = Date.now()): number {
  const key = `${executionId}:${observation.remoteState}`;
  const known = phases.get(terminalId);
  if (known?.key === key) return known.since;
  const since = Math.min(observation.lastConfirmedAt ?? now, now);
  phases.set(terminalId, { key, since });
  return since;
}

// Changes are noted as they arrive, also for a session nothing is showing.
useCloudExecutionStore.subscribe((state, before) => {
  if (state.executions === before.executions) return;
  for (const [id, execution] of Object.entries(state.executions)) phaseSince(id, execution);
});

/** "12s", then "1m 05s". */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/** Starting or working, and heard from recently enough to say so. */
export function cloudIsActive({ observation }: ExecutionTargetV1, now = Date.now()): boolean {
  const { remoteState, attachment, certainty } = observation;
  if (remoteState !== "starting" && remoteState !== "working") return false;
  if (attachment === "detached" || certainty === "unknown") return false;
  return !formatObservationStatus(observation, now).stale;
}

/** How a Cloud session is doing: a moving ring and a running count while it's busy, otherwise what was last heard. */
export function CloudStatusBadge({ terminalId, execution }: { terminalId: string; execution: ExecutionTargetV1 }) {
  const t = useT();
  const queuedAt = useCloudExecutionStore((s) => s.queuedAt[terminalId]);
  const status = cloudStatus(execution, queuedAt);
  const active = !status.queued && cloudIsActive(execution);
  // The count runs each second; "3m ago" only needs a look now and then.
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), active ? ELAPSED_MS : RELABEL_MS);
    return () => clearInterval(timer);
  }, [active]);

  const { remoteState, attachment, certainty } = execution.observation;
  if (remoteState === "failed" && !status.queued) {
    return (
      <span role="status" className="inline-flex min-w-0">
        <StatusChip tone="err">{status.label}</StatusChip>
      </span>
    );
  }
  if (remoteState === "waiting_human" && !status.queued) {
    return (
      <span role="status" className="inline-flex min-w-0">
        <StatusChip tone="warn">{status.label}</StatusChip>
      </span>
    );
  }
  // Nothing has been sent yet (e.g. Codex before first turn), so there's no session at the vendor yet.
  // Antigravity remote workspaces never expose a session ID and report "Connected to remote workspace".
  const unsent =
    remoteState === "idle" &&
    attachment !== "detached" &&
    certainty !== "unknown" &&
    execution.location.kind === "vendor_cloud" &&
    execution.location.provider !== "antigravity" &&
    !execution.location.cloudSessionId;
  const label = status.queued
    ? t.cloud_queued
    : active
      ? remoteState === "starting" ? t.cloud_starting : t.cloud_working
      : unsent
        ? t.cloud_ready
        : status.label;
  return (
    <span
      data-cloud-active={active ? "" : undefined}
      className="inline-flex h-5 min-w-0 items-center gap-1.5 rounded-full bg-[var(--surface-card)] px-2 text-[11px] text-[var(--text-secondary)]"
    >
      {active ? (
        <span
          aria-hidden="true"
          className="h-2.5 w-2.5 shrink-0 animate-spin rounded-full border-[1.5px] border-[var(--accent)] border-t-transparent motion-reduce:animate-none"
        />
      ) : (
        <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--text-muted)]" />
      )}
      <span role="status" className="truncate">{label}</span>
      {/* Outside the status, so a screen reader isn't told every second. */}
      {active && (
        <span aria-hidden="true" className="shrink-0 tabular-nums text-[var(--text-muted)]">
          · {formatElapsed(Date.now() - phaseSince(terminalId, execution))}
        </span>
      )}
    </span>
  );
}
