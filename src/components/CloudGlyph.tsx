import { useEffect, useState } from "react";
import type { ExecutionTargetV1 } from "../../shared/execution-target";
import { useT } from "../i18n/useT";
import { cloudStatus, useCloudExecution, useCloudExecutionStore } from "../stores/cloudExecutionStore";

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

/** The glyph and what was last heard, in neutral ink. */
export function CloudStatusBadge({ terminalId, execution }: { terminalId: string; execution: ExecutionTargetV1 }) {
  const t = useT();
  const queuedAt = useCloudExecutionStore((s) => s.queuedAt[terminalId]);
  // "3m ago" goes on counting while nothing arrives.
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), RELABEL_MS);
    return () => clearInterval(timer);
  }, []);
  const status = cloudStatus(execution, queuedAt);
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] text-[var(--text-muted)]" role="status">
      <CloudGlyph />
      <span className="truncate">{status.queued ? t.cloud_queued : status.label}</span>
    </span>
  );
}
