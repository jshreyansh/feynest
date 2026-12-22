/**
 * The quiet commentary of a long turn: at most one unprompted line once the
 * turn has run 8 seconds, then none closer than 20 seconds apart, and only
 * when the plan moves to a new step. "What's it doing?" is answered with the
 * time elapsed and the current step.
 *
 * Pure (no React Native, no timers): the session calls `tick(now, …)`.
 * Tested in tests/mobile-glasses-voice.test.ts. Glasses mode, Phase 1:
 * docs/architecture/meta-glasses-mode-plan.md §4.6.
 */

import { capWords, speakable } from "./earFormatter";

export interface StepLike {
  text: string;
  status: "pending" | "active" | "done";
}

/** A turn must run this long before anything is said unprompted. */
export const FIRST_MILESTONE_MS = 8_000;
/** No unprompted line comes closer than this to the previous line. */
export const NARRATION_COOLDOWN_MS = 20_000;

/** "8 seconds", "1 minute 5 seconds", "2 minutes", "1 hour 3 minutes". */
export function spokenElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const unit = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  if (s < 60) return unit(s, "second");
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${unit(m, "minute")} ${unit(s % 60, "second")}` : unit(m, "minute");
  const h = Math.floor(m / 60);
  return m % 60 ? `${unit(h, "hour")} ${unit(m % 60, "minute")}` : unit(h, "hour");
}

function activeStep(plan: readonly StepLike[] | null | undefined): { n: number; of: number; text: string } | null {
  if (!plan?.length) return null;
  const i = plan.findIndex((s) => s.status === "active");
  if (i < 0) return null;
  return { n: i + 1, of: plan.length, text: plan[i].text };
}

/** Ends with a sentence mark (capWords sees to it). */
function stepLine(step: { n: number; of: number; text: string }): string {
  const what = capWords(speakable(step.text), 12);
  return step.of > 1 ? `Step ${step.n} of ${step.of}: ${what}` : `Working on: ${what}`;
}

export class Narrator {
  private startedAt: number | null = null;
  private lastLineAt = Number.NEGATIVE_INFINITY;
  private narrated: string | null = null;

  /** A turn began (or the session joined one already running at `startedAt`). */
  turnStarted(startedAt: number): void {
    this.startedAt = startedAt;
    this.narrated = null;
  }

  turnEnded(): void {
    this.startedAt = null;
    this.narrated = null;
  }

  get running(): boolean {
    return this.startedAt !== null;
  }

  /** Any line was spoken (a reply, a prompt, an answer): unprompted lines wait their cooldown from it. */
  spoke(now: number): void {
    this.lastLineAt = now;
  }

  /**
   * The unprompted line to say now, if any. It records itself as spoken, so
   * the caller only has to say it.
   */
  tick(now: number, plan: readonly StepLike[] | null | undefined): string | null {
    if (this.startedAt === null) return null;
    if (now - this.startedAt < FIRST_MILESTONE_MS) return null;
    if (now - this.lastLineAt < NARRATION_COOLDOWN_MS) return null;
    const step = activeStep(plan);
    if (!step) return null;
    const key = `${step.n}:${step.text}`;
    if (key === this.narrated) return null;
    this.narrated = key;
    this.lastLineAt = now;
    return stepLine(step);
  }

  /** The answer to "what's it doing?". Never silent. */
  status(now: number, plan: readonly StepLike[] | null | undefined, waitingOnYou: boolean): string {
    if (waitingOnYou) return "It's waiting for you.";
    if (this.startedAt === null) return "Nothing's running right now.";
    const step = activeStep(plan);
    const time = `${spokenElapsed(now - this.startedAt)} in.`;
    return step ? `${time} ${stepLine(step)}` : `Still working, ${time}`;
  }
}
