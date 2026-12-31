import {
  AlertCircle,
  CheckCircle2,
  CircleDot,
  Eye,
  RotateCcw,
  Terminal,
} from "lucide-react";
import type { VisualMark } from "../../shared/mark";
import { Button, StatusChip } from "../components/ui/parts";
import type { ProofPromise } from "./proofLensStore";

export interface ProofLensCardProps {
  promise: ProofPromise;
  onAccept?: (id: string) => void;
  onReopen?: (id: string) => void;
  className?: string;
}

function MarkOverlay({ mark }: { mark: VisualMark }) {
  if (mark.kind === "cover") {
    return (
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="pointer-events-none absolute inset-0 h-full w-full"
        aria-hidden="true"
      >
        <rect
          x={mark.box.x * 100}
          y={mark.box.y * 100}
          width={mark.box.w * 100}
          height={mark.box.h * 100}
          fill="none"
          stroke="var(--status-warn)"
          strokeWidth={1.6}
          rx={2}
        />
      </svg>
    );
  }
  const points = mark.points.map((p) => `${p.x * 100},${p.y * 100}`).join(" ");
  if (!points) return null;
  return (
    <svg
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      className="pointer-events-none absolute inset-0 h-full w-full"
      aria-hidden="true"
    >
      <polyline
        points={points}
        fill="none"
        stroke="var(--status-warn)"
        strokeWidth={mark.kind === "brush" ? Math.max(1.5, mark.width * 100) : 1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ProofLensCard({
  promise,
  onAccept,
  onReopen,
  className = "",
}: ProofLensCardProps) {
  const chip =
    promise.state === "kept" ? (
      <StatusChip tone="ok">Kept</StatusChip>
    ) : promise.state === "shown" ? (
      <StatusChip tone="info">Waiting on you</StatusChip>
    ) : (
      <StatusChip tone="warn">Open</StatusChip>
    );

  const evidence = promise.evidence;

  return (
    <article
      aria-label={`Proof promise: ${promise.statement}`}
      className={`rounded-[var(--radius-card)] border border-[var(--divider)] bg-[var(--surface-card)] p-3 ${className}`.trim()}
      data-testid={`proof-lens-card-${promise.id}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <CircleDot
            size={15}
            strokeWidth={1.75}
            className="mt-0.5 shrink-0 text-[var(--text-secondary)]"
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1">
            <div className="text-[length:var(--text-base)] font-medium text-[var(--text-primary)]">
              {promise.statement}
            </div>
            <div
              className="mt-0.5 flex flex-wrap items-center gap-2 text-[length:var(--text-xs)] text-[var(--text-muted)]"
            >
              <span>{promise.surfaceLabel}</span>
              <span className="tabular-nums">{promise.viewportWidth}px wide</span>
            </div>
          </div>
        </div>
        <div className="shrink-0">{chip}</div>
      </div>

      {promise.reopenedReason && promise.state === "open" && (
        <div
          className="mt-2 flex items-start gap-1.5 rounded-[var(--radius-ctrl)] px-2.5 py-1.5 text-[length:var(--text-xs)]"
          style={{
            backgroundColor: "var(--status-warn-soft)",
            color: "var(--status-warn-ink)",
          }}
        >
          <AlertCircle size={13} strokeWidth={1.75} className="mt-0.5 shrink-0" />
          <span>Reopened: {promise.reopenedReason}</span>
        </div>
      )}

      {evidence ? (
        <div className="@container mt-2.5 flex flex-col gap-2">
          <div className="grid grid-cols-1 gap-2 @min-[420px]:grid-cols-2">
            <div className="overflow-hidden rounded-[var(--radius-ctrl)] border border-[var(--divider)] bg-[var(--surface-inset)]">
              <div className="border-b border-[var(--divider)] px-2 py-1 text-[length:var(--text-xs)] font-medium text-[var(--text-secondary)]">
                Before
              </div>
              <div className="relative flex min-h-24 items-center justify-center p-2">
                {evidence.beforeImageUrl ? (
                  <img
                    src={evidence.beforeImageUrl}
                    alt="Before evidence"
                    className="max-h-36 w-full object-contain"
                  />
                ) : (
                  <span className="text-[length:var(--text-xs)] text-[var(--text-muted)]">
                    No prior capture
                  </span>
                )}
                <MarkOverlay mark={promise.mark} />
              </div>
            </div>

            <div className="overflow-hidden rounded-[var(--radius-ctrl)] border border-[var(--divider)] bg-[var(--surface-inset)]">
              <div className="border-b border-[var(--divider)] px-2 py-1 text-[length:var(--text-xs)] font-medium text-[var(--text-secondary)]">
                After, at {evidence.viewportWidth}px
              </div>
              <div className="relative flex min-h-24 items-center justify-center p-2">
                {evidence.afterImageUrl ? (
                  <img
                    src={evidence.afterImageUrl}
                    alt="After evidence"
                    className="max-h-36 w-full object-contain"
                  />
                ) : (
                  <span className="text-[length:var(--text-xs)] text-[var(--text-muted)]">
                    Awaiting capture
                  </span>
                )}
                <MarkOverlay mark={promise.mark} />
              </div>
            </div>
          </div>

          {evidence.machineCheck && (
            <div className="flex items-center justify-between gap-2 rounded-[var(--radius-ctrl)] bg-[var(--surface-inset)] px-2.5 py-1.5 text-[length:var(--text-xs)]">
              <div className="flex min-w-0 items-center gap-1.5">
                <Terminal
                  size={12}
                  strokeWidth={1.75}
                  className="shrink-0 text-[var(--text-muted)]"
                />
                <span
                  className="truncate text-[var(--text-secondary)]"
                  style={{ fontFamily: "var(--font-mono)" }}
                >
                  {evidence.machineCheck.command}
                </span>
              </div>
              <StatusChip tone={evidence.machineCheck.passed ? "ok" : "err"}>
                {evidence.machineCheck.passed ? "Check passed" : "Check failed"}
              </StatusChip>
            </div>
          )}
        </div>
      ) : (
        <div className="mt-2.5 flex items-center gap-2 rounded-[var(--radius-ctrl)] bg-[var(--surface-inset)] px-2.5 py-2 text-[length:var(--text-xs)] text-[var(--text-muted)]">
          <Eye size={13} strokeWidth={1.75} className="shrink-0" />
          <span>
            Waiting for a picture at {promise.viewportWidth}px. An agent’s word alone doesn’t close this.
          </span>
        </div>
      )}

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--divider)] pt-2">
        <span className="text-[length:var(--text-xs)] text-[var(--text-muted)]">
          Only you can close this.
        </span>
        <div className="flex items-center gap-1.5">
          {promise.state === "shown" && onReopen && (
            <Button
              tone="quiet"
              size="sm"
              onClick={() => onReopen(promise.id)}
              leading={<RotateCcw size={12} strokeWidth={1.75} />}
            >
              Still open
            </Button>
          )}
          {promise.state === "shown" && onAccept && (
            <Button
              tone="primary"
              size="sm"
              onClick={() => onAccept(promise.id)}
              leading={<CheckCircle2 size={12} strokeWidth={1.75} />}
            >
              Keep promise
            </Button>
          )}
          {promise.state === "kept" && onReopen && (
            <Button
              tone="neutral"
              size="sm"
              onClick={() => onReopen(promise.id)}
              leading={<RotateCcw size={12} strokeWidth={1.75} />}
            >
              Reopen
            </Button>
          )}
        </div>
      </div>
    </article>
  );
}
