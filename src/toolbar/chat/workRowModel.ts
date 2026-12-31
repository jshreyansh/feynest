import { Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import { formatElapsed } from "./workingModel";

/** What a run of tool calls says on one line, before it's put into the person's language. */

export interface WorkPart {
  type: string;
  toolName?: string;
  toolCallId?: string;
  args?: Record<string, unknown>;
  isError?: boolean;
  artifact?: { status?: string };
}

/** Fewer steps than this stay as they are: one call is already one line. */
export const FOLD_AT = 2;

export interface WorkSummary<P extends WorkPart = WorkPart> {
  /** The tool calls the line stands for: the ones kept in view aren't counted. */
  steps: readonly P[];
  folds: boolean;
  running: boolean;
  failed: boolean;
  /** The latest call still running. */
  live: P | null;
}

export const stepFailed = (p: WorkPart): boolean => p.isError === true || p.artifact?.status === "error";
const stepRunning = (p: WorkPart): boolean => p.artifact?.status === "running";

export function summarizeWork<P extends WorkPart>(parts: readonly P[], keptInView: (part: P) => boolean): WorkSummary<P> {
  const steps = parts.filter((p) => p.type === "tool-call" && !keptInView(p));
  const live = steps.filter(stepRunning).at(-1) ?? null;
  return { steps, folds: steps.length >= FOLD_AT, running: live !== null, failed: steps.some(stepFailed), live };
}

export interface WorkWords {
  steps: (n: number) => string;
  workedFor: (elapsed: string, n: number) => string;
  live: (doing: string) => string;
}

/**
 * The row's words: what it's doing while it runs, then how long the turn took
 * when that's known and this run is all the turn's work, else how many steps.
 */
export function workRowLabel(words: WorkWords, work: { steps: number; doing: string | null; durationMs: number | null }): string {
  if (work.doing) return words.live(work.doing);
  return work.durationMs !== null ? words.workedFor(formatElapsed(work.durationMs), work.steps) : words.steps(work.steps);
}

/** How many separate runs of work a turn has: tool calls with only thinking between them are one. */
export function workRuns(parts: readonly { type: string }[]): number {
  let runs = 0;
  let inRun = false;
  for (const p of parts) {
    if (p.type === "tool-call") {
      if (!inRun) runs++;
      inRun = true;
    } else if (p.type !== "reasoning") inRun = false;
  }
  return runs;
}

/**
 * A run's rows one by one, as assistant-ui hands them over (a fragment with a
 * row for each part, in order), or null when they come any other way: then
 * they're drawn as they are.
 */
export function runRows(children: ReactNode, count: number): ReactElement[] | null {
  if (!isValidElement<{ children?: ReactNode }>(children) || children.type !== Fragment) return null;
  const rows = children.props.children;
  return Array.isArray(rows) && rows.length === count && rows.every((row) => isValidElement(row)) ? (rows as ReactElement[]) : null;
}
