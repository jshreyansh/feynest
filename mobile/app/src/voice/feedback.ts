import type { CueName } from "./earcons";

/**
 * When a live call makes one of its small sounds. Sparse on purpose: the first
 * one waits, so anything quick stays silent, and one that would land on
 * somebody's voice is left out rather than played late.
 *
 * Pure, tested in tests/mobile-glasses-voice.test.ts.
 */

/** What there's to wait for. */
export type FeedbackState = "quiet" | "looking" | "working" | "reconnecting";

interface Pulse {
  cue: CueName;
  /** Before the first one. */
  after: number;
  every: number;
  /** Played as it begins. */
  first?: CueName;
}

export const PULSES: Record<Exclude<FeedbackState, "quiet">, Pulse> = {
  looking: { cue: "looking", after: 2_500, every: 2_500, first: "shutter" },
  working: { cue: "working", after: 1_200, every: 3_000 },
  reconnecting: { cue: "reconnecting", after: 1_200, every: 3_000 },
};

export interface FeedbackDeps {
  /** False when it couldn't. */
  play: (cue: CueName) => boolean;
  stop: () => void;
  /** Somebody is talking, or the call is muted, on hold or confirming. */
  busy: () => boolean;
}

export class Feedback {
  private state: FeedbackState = "quiet";
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The wait was long enough to be heard, so its end is worth a sound. */
  private pulsed = false;

  constructor(private readonly d: FeedbackDeps) {}

  get now(): FeedbackState {
    return this.state;
  }

  set(next: FeedbackState): void {
    if (next === this.state) return;
    const was = this.state;
    this.clear();
    this.state = next;
    if (next === "quiet") {
      this.d.stop();
      return;
    }
    // The line can drop in the middle of a look: that's one wait to the ear.
    if (was === "quiet") this.pulsed = false;
    const p = PULSES[next];
    if (p.first && was !== "reconnecting") this.once(p.first);
    this.next(p, p.after);
  }

  /** Back on the line. Heard only after a wait that was heard too. */
  ready(): void {
    const heard = this.pulsed;
    this.pulsed = false;
    if (heard) this.once("ready");
  }

  /** One sound, unless it would land on somebody's voice. */
  once(cue: CueName): boolean {
    if (this.d.busy()) return false;
    return this.d.play(cue);
  }

  private next(p: Pulse, ms: number): void {
    this.timer = setTimeout(() => {
      if (this.once(p.cue)) this.pulsed = true;
      this.next(p, p.every);
    }, ms);
    // Under Node a waiting timer would hold the process open.
    (this.timer as { unref?: () => void }).unref?.();
  }

  private clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
