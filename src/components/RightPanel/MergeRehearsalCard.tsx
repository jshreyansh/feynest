import { useCallback, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  GitMerge,
  RefreshCw,
  Terminal,
  XCircle,
} from "lucide-react";
import { Button, StatusChip, TextInput } from "../ui/parts";

export interface MergeRehearsalRequest {
  repoPath: string;
  worktreePath: string;
  targetBranch?: string;
  verifyCommand?: string;
  timeoutMs?: number;
}

export interface MergeRehearsalResult {
  ok: boolean;
  branch: string;
  targetBranch: string;
  cleanMerge: boolean;
  conflicts: string[];
  verifyRan: boolean;
  verifyPassed: boolean | null;
  verifyExitCode: number | null;
  timedOut?: boolean;
  dirtyWorktree?: boolean;
  uncommittedFiles?: string[];
  outputTail: string;
  durationMs: number;
  error?: string;
}

export type MergeRehearsalRunner = (
  input: MergeRehearsalRequest,
) => Promise<MergeRehearsalResult>;

export interface MergeRehearsalSnapshot {
  result: MergeRehearsalResult;
  sourceCommitHash: string;
  targetCommitHash: string;
  verifyCommand?: string;
  testedAt: number;
}

export function createRehearsalSnapshot(params: {
  result: MergeRehearsalResult;
  sourceCommitHash: string;
  targetCommitHash: string;
  verifyCommand?: string;
  testedAt?: number;
}): MergeRehearsalSnapshot {
  return {
    result: params.result,
    sourceCommitHash: params.sourceCommitHash,
    targetCommitHash: params.targetCommitHash,
    ...(params.verifyCommand?.trim()
      ? { verifyCommand: params.verifyCommand.trim() }
      : {}),
    testedAt: params.testedAt ?? Date.now(),
  };
}

/**
 * A merge rehearsal is valid ONLY for the exact pair of branch HEAD commits
 * it was tested on. If either branch moves, it becomes Stale automatically.
 */
export function isRehearsalStale(
  snapshot: MergeRehearsalSnapshot | null,
  currentSourceCommitHash: string | null | undefined,
  currentTargetCommitHash: string | null | undefined,
): boolean {
  if (!snapshot) return false;
  if (
    currentSourceCommitHash &&
    snapshot.sourceCommitHash &&
    currentSourceCommitHash !== snapshot.sourceCommitHash
  ) {
    return true;
  }
  if (
    currentTargetCommitHash &&
    snapshot.targetCommitHash &&
    currentTargetCommitHash !== snapshot.targetCommitHash
  ) {
    return true;
  }
  return false;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return "under 1s";
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function shortHash(hash: string): string {
  return hash ? hash.slice(0, 7) : "unknown";
}

function resolveDefaultRunner(): MergeRehearsalRunner | null {
  const projectApi = (
    typeof window !== "undefined" ? window.feynest?.project : undefined
  ) as
    | (typeof window.feynest.project & {
        verifyWorktreeMerge?: MergeRehearsalRunner;
      })
    | undefined;
  if (typeof projectApi?.verifyWorktreeMerge === "function") {
    return projectApi.verifyWorktreeMerge;
  }
  return null;
}

export interface MergeRehearsalCardProps {
  repoPath: string;
  worktreePath: string;
  sourceBranch: string;
  targetBranch: string;
  sourceCommitHash: string;
  targetCommitHash: string;
  /** Optional runner override (or uses window.feynest.project.verifyWorktreeMerge when available). */
  runRehearsal?: MergeRehearsalRunner;
  /** Optional pre-populated snapshot (useful for controlled views & tests). */
  initialSnapshot?: MergeRehearsalSnapshot | null;
  onSnapshotChange?: (snapshot: MergeRehearsalSnapshot | null) => void;
  className?: string;
}

/**
 * Non-destructive "Try merging" rehearsal card (Phase 2 §3.3C).
 *
 * Runs `verifyWorktreeMerge` in a throwaway temporary worktree. Reports clean
 * vs conflicting files, check output tail, and the exact commit hashes tested,
 * and marks itself Stale whenever either branch HEAD moves. NEVER auto-merges.
 */
export function MergeRehearsalCard({
  repoPath,
  worktreePath,
  sourceBranch,
  targetBranch,
  sourceCommitHash,
  targetCommitHash,
  runRehearsal,
  initialSnapshot = null,
  onSnapshotChange,
  className = "",
}: MergeRehearsalCardProps) {
  const [snapshot, setSnapshot] = useState<MergeRehearsalSnapshot | null>(
    initialSnapshot,
  );
  const [verifyCommand, setVerifyCommand] = useState("");
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);

  const runner = useMemo(
    () => runRehearsal ?? resolveDefaultRunner(),
    [runRehearsal],
  );

  const stale = isRehearsalStale(snapshot, sourceCommitHash, targetCommitHash);

  const handleRehearse = useCallback(async () => {
    if (running) return;
    if (!runner) {
      setRunError(
        "Trying a merge isn’t available in this window. You can ask an agent to try it instead.",
      );
      return;
    }
    setRunning(true);
    setRunError(null);
    try {
      const result = await runner({
        repoPath,
        worktreePath,
        targetBranch,
        ...(verifyCommand.trim() ? { verifyCommand: verifyCommand.trim() } : {}),
      });
      const next = createRehearsalSnapshot({
        result,
        sourceCommitHash,
        targetCommitHash,
        verifyCommand,
      });
      setSnapshot(next);
      onSnapshotChange?.(next);
    } catch (error) {
      setRunError(error instanceof Error ? error.message : String(error));
    } finally {
      setRunning(false);
    }
  }, [
    running,
    runner,
    repoPath,
    worktreePath,
    targetBranch,
    verifyCommand,
    sourceCommitHash,
    targetCommitHash,
    onSnapshotChange,
  ]);

  const statusChip = useMemo(() => {
    if (!snapshot) return null;
    const { result } = snapshot;
    if (result.dirtyWorktree) {
      return <StatusChip tone="warn">Uncommitted files</StatusChip>;
    }
    if (!result.cleanMerge) {
      return (
        <StatusChip tone="err">
          {result.conflicts.length > 0
            ? `Conflicts (${result.conflicts.length})`
            : "Merge conflict"}
        </StatusChip>
      );
    }
    if (result.verifyRan && result.verifyPassed === false) {
      return <StatusChip tone="err">Check failed</StatusChip>;
    }
    if (result.cleanMerge && result.ok) {
      return <StatusChip tone="ok">Clean merge</StatusChip>;
    }
    return <StatusChip tone="warn">Incomplete</StatusChip>;
  }, [snapshot]);

  return (
    <section
      aria-label="Merge rehearsal"
      className={`rounded-[var(--radius-card)] border border-[var(--divider)] bg-[var(--surface-card)] p-3 ${className}`.trim()}
      data-testid="merge-rehearsal-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <GitMerge
            size={14}
            strokeWidth={1.75}
            className="shrink-0 text-[var(--text-secondary)]"
            aria-hidden="true"
          />
          <span className="shrink-0 text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
            Try merging
          </span>
          <span
            className="truncate text-[length:var(--text-xs)] text-[var(--text-muted)]"
            style={{ fontFamily: "var(--font-mono)" }}
          >
            {sourceBranch} → {targetBranch}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {stale ? <StatusChip tone="warn">Out of date</StatusChip> : statusChip}
          <Button
            tone="neutral"
            size="sm"
            busy={running}
            onClick={() => void handleRehearse()}
            leading={
              running ? (
                <RefreshCw size={12} strokeWidth={1.75} className="animate-spin" />
              ) : (
                <GitMerge size={12} strokeWidth={1.75} />
              )
            }
          >
            {running
              ? "Trying…"
              : snapshot
                ? "Try again"
                : "Try it"}
          </Button>
        </div>
      </div>

      <div className="mt-2 flex items-center gap-2">
        <TextInput
          size="sm"
          value={verifyCommand}
          onChange={(e) => setVerifyCommand(e.target.value)}
          placeholder="Also run a check, e.g. pnpm typecheck"
          aria-label="Optional check command"
          className="min-w-0 flex-1"
          style={{ fontFamily: "var(--font-mono)" }}
        />
      </div>

      <p className="mt-1.5 text-[length:var(--text-xs)] text-[var(--text-muted)]">
        Runs in a temporary copy. Your files and branches stay as they are.
      </p>

      {runError && (
        <div
          role="alert"
          className="mt-2 flex items-start gap-2 rounded-[var(--radius-ctrl)] px-2.5 py-2 text-[length:var(--text-xs)]"
          style={{
            backgroundColor: "var(--status-err-soft)",
            color: "var(--status-err-ink)",
          }}
        >
          <AlertTriangle size={13} strokeWidth={1.75} className="mt-0.5 shrink-0" />
          <span className="min-w-0 flex-1 break-words">{runError}</span>
        </div>
      )}

      {snapshot && (
        <div className="mt-2.5 flex flex-col gap-2 border-t border-[var(--divider)] pt-2.5">
          {stale && (
            <div
              className="flex items-start gap-2 rounded-[var(--radius-ctrl)] px-2.5 py-1.5 text-[length:var(--text-xs)]"
              style={{
                backgroundColor: "var(--status-warn-soft)",
                color: "var(--status-warn-ink)",
              }}
              data-testid="merge-rehearsal-stale-banner"
            >
              <AlertTriangle size={13} strokeWidth={1.75} className="mt-0.5 shrink-0" />
              <span>
                A branch has changed since. Try again for a current answer.
              </span>
            </div>
          )}

          <div
            className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
            style={{ fontFamily: "var(--font-mono)" }}
          >
            <span>
              Tested on {snapshot.result.branch || sourceBranch}@
              {shortHash(snapshot.sourceCommitHash)} →{" "}
              {snapshot.result.targetBranch || targetBranch}@
              {shortHash(snapshot.targetCommitHash)}
            </span>
            <span className="text-[var(--text-muted)]">
              {formatDuration(snapshot.result.durationMs)}
            </span>
          </div>

          {snapshot.result.cleanMerge && snapshot.result.ok && (
            <div
              className="flex items-center gap-1.5 text-[length:var(--text-xs)]"
              style={{ color: "var(--status-ok-ink)" }}
            >
              <CheckCircle2 size={13} strokeWidth={1.75} />
              <span>
                {snapshot.result.verifyRan
                  ? "Merges cleanly, and the check passed."
                  : "Merges cleanly with no conflicts."}
              </span>
            </div>
          )}

          {snapshot.result.error && (
            <div
              className="flex items-start gap-1.5 text-[length:var(--text-xs)]"
              style={{
                color: snapshot.result.dirtyWorktree
                  ? "var(--status-warn-ink)"
                  : "var(--status-err-ink)",
              }}
            >
              <XCircle size={13} strokeWidth={1.75} className="mt-0.5 shrink-0" />
              <span className="min-w-0 flex-1 break-words">
                {snapshot.result.error}
              </span>
            </div>
          )}

          {snapshot.result.conflicts.length > 0 && (
            <div className="rounded-[var(--radius-ctrl)] bg-[var(--surface-inset)] p-2">
              <div className="mb-1 text-[length:var(--text-xs)] font-medium text-[var(--text-secondary)]">
                Conflicting files
              </div>
              <ul
                className="flex flex-col gap-0.5 text-[length:var(--text-xs)]"
                style={{
                  fontFamily: "var(--font-mono)",
                  color: "var(--status-err-ink)",
                }}
              >
                {snapshot.result.conflicts.map((file) => (
                  <li key={file} className="truncate">
                    {file}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {snapshot.result.outputTail && (
            <div className="rounded-[var(--radius-ctrl)] bg-[var(--surface-inset)] p-2">
              <div className="mb-1 flex items-center gap-1 text-[length:var(--text-xs)] font-medium text-[var(--text-secondary)]">
                <Terminal size={11} strokeWidth={1.75} />
                <span>End of the output</span>
              </div>
              <pre
                className="max-h-36 overflow-auto whitespace-pre-wrap break-words text-[length:var(--text-xs)] text-[var(--text-secondary)]"
                style={{ fontFamily: "var(--font-mono)" }}
              >
                {snapshot.result.outputTail}
              </pre>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
