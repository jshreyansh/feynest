import { Bookmark, Scissors, ShieldCheck } from "lucide-react";
import { Button, StatusChip } from "../components/ui/parts";

export type ConstraintEnforcementKind = "enforced" | "reminder";

export interface ConstraintThreadRule {
  id: string;
  statement: string;
  sectionLabel: string;
  /** Exact path prefixes or repo-relative paths that must not change. */
  protectedPaths?: readonly string[];
  /** Regular expression strings checked against changed file paths. */
  protectedPatterns?: readonly string[];
  tiedBy: "human";
  tiedAt: number;
}

export interface ConstraintCheckResult {
  kind: ConstraintEnforcementKind;
  violatedPaths: string[];
  /** Breaking an enforced rule raises an ask, never a silent block. */
  shouldRaiseAsk: boolean;
}

function cleanList(items?: readonly string[]): string[] {
  if (!items) return [];
  return items.map((item) => item.trim()).filter(Boolean);
}

/**
 * Classifies a Constraint Thread rule strictly by checkability (§4.4):
 * - Rules with concrete protected paths or regex patterns -> `"enforced"`
 * - Non-checkable memory/taste rules -> `"reminder"` (never labelled enforced)
 */
export function classifyConstraintRule(
  rule: Pick<ConstraintThreadRule, "protectedPaths" | "protectedPatterns">,
): ConstraintEnforcementKind {
  const paths = cleanList(rule.protectedPaths);
  const patterns = cleanList(rule.protectedPatterns);
  return paths.length > 0 || patterns.length > 0 ? "enforced" : "reminder";
}

function normalizeRepoPath(filePath: string): string {
  return filePath.replace(/\\/g, "/").replace(/^\.\//, "");
}

/**
 * Evaluates changed file paths against a Constraint Thread rule.
 * Reminder rules never claim enforcement; enforced rules report matching paths
 * and signal `shouldRaiseAsk: true` (never a silent block).
 */
export function evaluateConstraintRule(
  rule: ConstraintThreadRule,
  changedPaths: readonly string[],
): ConstraintCheckResult {
  const kind = classifyConstraintRule(rule);
  if (kind === "reminder") {
    return { kind, violatedPaths: [], shouldRaiseAsk: false };
  }

  const protectedPaths = cleanList(rule.protectedPaths).map(normalizeRepoPath);
  const compiledPatterns: RegExp[] = [];
  for (const rawPattern of cleanList(rule.protectedPatterns)) {
    try {
      compiledPatterns.push(new RegExp(rawPattern));
    } catch {
      // Invalid regex is skipped rather than throwing inside a check.
    }
  }

  const violated: string[] = [];
  for (const rawPath of changedPaths) {
    const normalized = normalizeRepoPath(rawPath);
    const matchesPath = protectedPaths.some(
      (prefix) =>
        normalized === prefix ||
        normalized.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`),
    );
    const matchesPattern = compiledPatterns.some((re) => re.test(normalized));
    if (matchesPath || matchesPattern) {
      violated.push(rawPath);
    }
  }

  return {
    kind,
    violatedPaths: violated,
    shouldRaiseAsk: violated.length > 0,
  };
}

export interface ConstraintThreadBadgeProps {
  rule: ConstraintThreadRule;
  onCut?: (ruleId: string) => void;
  compact?: boolean;
  className?: string;
}

export function ConstraintThreadBadge({
  rule,
  onCut,
  compact = false,
  className = "",
}: ConstraintThreadBadgeProps) {
  const kind = classifyConstraintRule(rule);
  const isEnforced = kind === "enforced";
  const label = isEnforced ? "Enforced" : "Reminder";
  const description = isEnforced
    ? "Feynest checks this. Changes that break it ask you first."
    : "Agents are told this. Nothing checks it.";

  if (compact) {
    return (
      <span
        className={`inline-flex items-center gap-1.5 ${className}`.trim()}
        title={`${label}: ${rule.statement} (${description})`}
        data-constraint-kind={kind}
      >
        <StatusChip tone={isEnforced ? "info" : "neutral"}>
          <span className="inline-flex items-center gap-1">
            {isEnforced ? (
              <ShieldCheck size={12} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Bookmark size={12} strokeWidth={1.75} aria-hidden="true" />
            )}
            {label}
          </span>
        </StatusChip>
      </span>
    );
  }

  return (
    <div
      className={`flex items-start justify-between gap-2 rounded-[var(--radius-card)] border border-[var(--divider)] bg-[var(--surface-card)] px-3 py-2 ${className}`.trim()}
      data-constraint-kind={kind}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip tone={isEnforced ? "info" : "neutral"}>
            <span className="inline-flex items-center gap-1">
              {isEnforced ? (
                <ShieldCheck size={12} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Bookmark size={12} strokeWidth={1.75} aria-hidden="true" />
              )}
              {label}
            </span>
          </StatusChip>
          <span className="truncate text-[length:var(--text-xs)] text-[var(--text-muted)]">
            {rule.sectionLabel}
          </span>
        </div>
        <p className="mt-1 text-[length:var(--text-sm)] text-[var(--text-primary)]">
          {rule.statement}
        </p>
        <p className="mt-0.5 text-[length:var(--text-xs)] text-[var(--text-muted)]">
          {description}
        </p>
      </div>
      {onCut && (
        <Button
          tone="quiet"
          size="sm"
          onClick={() => onCut(rule.id)}
          aria-label={`Cut thread: ${rule.statement}`}
          leading={<Scissors size={12} strokeWidth={1.75} />}
        >
          Cut
        </Button>
      )}
    </div>
  );
}
