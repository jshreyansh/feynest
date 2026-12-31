import {
  Folder,
  GitMerge,
  ShieldAlert,
  Terminal,
  Users,
  X,
} from "lucide-react";
import { Button, IconButton, Kbd, StatusChip } from "../components/ui/parts";

export const UNKNOWN_EFFECT_LABEL = "Effect not known";

export interface DecisionLensMergeFact {
  cleanMerge: boolean;
  conflictsCount: number;
  verifyPassed: boolean | null;
  stale: boolean;
  branch: string;
  targetBranch: string;
}

export interface DecisionLensFacts {
  command?: string | null;
  folder?: string | null;
  blockedAgentsCount?: number;
  mergeRehearsal?: DecisionLensMergeFact | null;
}

export interface DecisionLensOption {
  id: string;
  label: string;
  tone?: "primary" | "neutral" | "danger";
  /** Risky asks keep their full confirmation; the lens never shortcuts past it. */
  requiresConfirmation?: boolean;
  facts?: DecisionLensFacts | null;
}

export interface DecisionLensOverlayProps {
  open: boolean;
  title: string;
  sourceLabel?: string;
  evidenceSummary?: string | null;
  options: readonly DecisionLensOption[];
  onAnswer: (optionId: string) => void;
  onRequestFullConfirmation?: (optionId: string) => void;
  onRelease: () => void;
}

/**
 * Formats strictly factual consequences for a decision option.
 * Never generates speculative predictions: returns `["Effect not known"]` when
 * no concrete facts exist.
 */
export function summarizeDecisionFacts(
  facts?: DecisionLensFacts | null,
): string[] {
  if (!facts) return [UNKNOWN_EFFECT_LABEL];
  const lines: string[] = [];

  const command = facts.command?.trim();
  const folder = facts.folder?.trim();
  if (command && folder) {
    lines.push(`Runs \`${command}\` in ${folder}.`);
  } else if (command) {
    lines.push(`Runs \`${command}\`.`);
  } else if (folder) {
    lines.push(`Folder: ${folder}.`);
  }

  if (
    typeof facts.blockedAgentsCount === "number" &&
    facts.blockedAgentsCount > 0
  ) {
    lines.push(
      facts.blockedAgentsCount === 1
        ? "1 agent is waiting on it."
        : `${facts.blockedAgentsCount} agents are waiting on it.`,
    );
  }

  if (facts.mergeRehearsal) {
    const m = facts.mergeRehearsal;
    const status = !m.cleanMerge
      ? m.conflictsCount > 0
        ? `conflicts in ${m.conflictsCount} file${m.conflictsCount === 1 ? "" : "s"}`
        : "merge conflicts"
      : m.verifyPassed === false
        ? "clean merge, check failed"
        : m.verifyPassed === true
          ? "clean merge, check passed"
          : "clean merge";
    const staleTag = m.stale ? " (stale)" : "";
    lines.push(
      `Merge rehearsal ${m.branch} → ${m.targetBranch}: ${status}${staleTag}.`,
    );
  }

  return lines.length > 0 ? lines : [UNKNOWN_EFFECT_LABEL];
}

/**
 * Phase 3 Decision Lens factual peek card (§4.3).
 *
 * Brings the oldest waiting question forward alongside strictly factual
 * evidence (command, folder, blocked agents, merge rehearsal result) without
 * moving your canvas position. Risky asks keep their full confirmation path.
 */
export function DecisionLensOverlay({
  open,
  title,
  sourceLabel,
  evidenceSummary,
  options,
  onAnswer,
  onRequestFullConfirmation,
  onRelease,
}: DecisionLensOverlayProps) {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-label="Decision Lens"
      className="fixed inset-x-0 bottom-6 z-[var(--z-modal)] mx-auto w-full max-w-[560px] px-4"
      data-testid="decision-lens-overlay"
    >
      <div className="tc-pane overflow-hidden rounded-[var(--radius-pane)] border border-[var(--divider-strong)] bg-[var(--surface-pane)] shadow-[var(--shadow-elev-2)]">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--divider)] px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <span className="shrink-0 text-[length:var(--text-base)] font-medium text-[var(--text-primary)]">Decision Lens</span>
            {sourceLabel && (
              <span className="truncate text-[length:var(--text-sm)] text-[var(--text-secondary)]">
                {sourceLabel}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="flex items-center gap-1 text-[length:var(--text-xs)] text-[var(--text-muted)]">
              Let go or press <Kbd>Esc</Kbd>
            </span>
            <IconButton label="Return to previous view" size="sm" onClick={onRelease}>
              <X size={14} strokeWidth={1.75} aria-hidden="true" />
            </IconButton>
          </div>
        </div>

        <div className="flex flex-col gap-3 p-4">
          <div className="text-[length:var(--text-md)] font-medium text-[var(--text-primary)]">
            {title}
          </div>

          {evidenceSummary && (
            <div
              className="rounded-[var(--radius-card)] bg-[var(--surface-inset)] px-3 py-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
              style={{ fontFamily: "var(--font-mono)" }}
            >
              {evidenceSummary}
            </div>
          )}

          <div className="flex flex-col gap-2">
            {options.map((opt) => {
              const factLines = summarizeDecisionFacts(opt.facts);
              const unknownOnly =
                factLines.length === 1 && factLines[0] === UNKNOWN_EFFECT_LABEL;
              const facts = opt.facts;

              return (
                <div
                  key={opt.id}
                  className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-[var(--divider)] bg-[var(--surface-card)] p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[length:var(--text-base)] font-medium text-[var(--text-primary)]">
                        {opt.label}
                      </span>
                      {opt.requiresConfirmation && (
                        <StatusChip tone="warn">Needs confirming</StatusChip>
                      )}
                    </div>
                    <Button
                      tone={opt.tone ?? "neutral"}
                      size="sm"
                      onClick={() => {
                        if (opt.requiresConfirmation && onRequestFullConfirmation) {
                          onRequestFullConfirmation(opt.id);
                          return;
                        }
                        onAnswer(opt.id);
                      }}
                    >
                      {opt.requiresConfirmation ? "Review and confirm" : opt.label}
                    </Button>
                  </div>

                  <div className="flex flex-col gap-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                    {unknownOnly ? (
                      <span className="text-[var(--text-muted)]">
                        {UNKNOWN_EFFECT_LABEL}
                      </span>
                    ) : (
                      <>
                        {facts?.command && (
                          <div className="flex items-center gap-1.5">
                            <Terminal
                              size={12}
                              strokeWidth={1.75}
                              className="shrink-0 text-[var(--text-muted)]"
                            />
                            <span style={{ fontFamily: "var(--font-mono)" }}>
                              {facts.command}
                            </span>
                          </div>
                        )}
                        {facts?.folder && (
                          <div className="flex items-center gap-1.5">
                            <Folder
                              size={12}
                              strokeWidth={1.75}
                              className="shrink-0 text-[var(--text-muted)]"
                            />
                            <span style={{ fontFamily: "var(--font-mono)" }}>
                              {facts.folder}
                            </span>
                          </div>
                        )}
                        {typeof facts?.blockedAgentsCount === "number" &&
                          facts.blockedAgentsCount > 0 && (
                            <div className="flex items-center gap-1.5">
                              <Users
                                size={12}
                                strokeWidth={1.75}
                                className="shrink-0 text-[var(--text-muted)]"
                              />
                              <span>
                                {facts.blockedAgentsCount === 1
                                  ? "1 agent is waiting on it."
                                  : `${facts.blockedAgentsCount} agents are waiting on it.`}
                              </span>
                            </div>
                          )}
                        {facts?.mergeRehearsal && (
                          <div className="flex items-center gap-1.5">
                            <GitMerge
                              size={12}
                              strokeWidth={1.75}
                              className="shrink-0 text-[var(--text-muted)]"
                            />
                            <span>
                              {
                                factLines[factLines.length - 1]
                              }
                            </span>
                          </div>
                        )}
                      </>
                    )}
                    {opt.requiresConfirmation && (
                      <div
                        className="mt-0.5 flex items-center gap-1.5 text-[length:var(--text-xs)]"
                        style={{ color: "var(--status-warn-ink)" }}
                      >
                        <ShieldAlert size={12} strokeWidth={1.75} />
                        <span>
                          You’ll confirm this in full before it runs.
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
