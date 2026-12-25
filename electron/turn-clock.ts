import type { TurnStamp } from "../shared/agent-activity";

/**
 * Numbers a terminal's turns, so that "it finished" can always say which turn.
 *
 * One turn is reported by several sources at once: a prompt hook, the lines in
 * the agent's session file, or its chat engine. They arrive in any order and
 * some arrive late, so a start counts once however many times it is told, and
 * nothing dated before the last counted end can open a new turn. Compaction,
 * a session that opens, and a replayed history start no turn.
 */

/** A prompt hook and the session file's own line about the same prompt come within this. */
const SAME_START_MS = 5_000;

export interface SavedTurn extends TurnStamp {
  /** Still open when saved: after a restart the same turn may go on. */
  open: boolean;
  byPrompt: boolean;
}

export class TurnClock {
  private seq = 0;
  private startedAt: number | null = null;
  private endedAt: number | null = null;
  private open = false;
  private byPrompt = false;
  /** Codex opens a turn for /compact too: held until something shows a real one. */
  private tentativeAt: number | null = null;
  private compacted = false;

  constructor(saved?: SavedTurn | null) {
    if (!saved) return;
    this.seq = saved.seq;
    this.startedAt = saved.startedAt;
    this.endedAt = saved.endedAt;
    this.open = saved.open;
    this.byPrompt = saved.byPrompt;
  }

  get isOpen(): boolean {
    return this.open;
  }

  stamp(): TurnStamp {
    return { seq: this.seq, startedAt: this.startedAt, endedAt: this.endedAt };
  }

  saved(): SavedTurn {
    return { ...this.stamp(), open: this.open, byPrompt: this.byPrompt };
  }

  /** The agent's own hook says a prompt was submitted: always a turn, once. */
  prompted(at: number): boolean {
    if (this.open && !this.byPrompt && this.startedAt !== null && Math.abs(at - this.startedAt) < SAME_START_MS) {
      this.byPrompt = true;
      return false;
    }
    this.begin(at, true);
    return true;
  }

  /** The session file or the chat engine shows a turn under way. */
  seen(at: number): boolean {
    if (this.open || this.isPast(at)) return false;
    this.begin(this.tentativeAt ?? at, false);
    return true;
  }

  /** A turn that may turn out to be a compaction. */
  maybe(at: number): void {
    if (this.open || this.isPast(at)) return;
    this.tentativeAt = at;
    this.compacted = false;
  }

  /** The session was compacted: a turn that only did that isn't one. */
  compaction(): void {
    if (this.tentativeAt !== null) this.compacted = true;
  }

  get undecided(): boolean {
    return this.tentativeAt !== null;
  }

  /** The turn is over. One dated before this turn began was an earlier turn's end. */
  end(at: number): boolean {
    if (!this.open && this.tentativeAt !== null && !this.compacted && at >= this.tentativeAt) this.begin(this.tentativeAt, false);
    this.tentativeAt = null;
    this.compacted = false;
    if (!this.open || this.isStaleEnd(at)) return false;
    this.open = false;
    this.endedAt = Math.max(at, this.startedAt ?? at);
    return true;
  }

  /**
   * Only a prompt hook can be ahead of the ends still to be read. A start read
   * from a session comes in order with its ends, and Antigravity dates the two
   * by different clocks.
   */
  isStaleEnd(at: number): boolean {
    return this.open && this.byPrompt && this.startedAt !== null && at < this.startedAt;
  }

  /** The session it was in is gone, with no word on how the turn went. */
  forget(): void {
    this.open = false;
    this.tentativeAt = null;
    this.compacted = false;
  }

  private isPast(at: number): boolean {
    return this.endedAt !== null && at <= this.endedAt;
  }

  private begin(at: number, byPrompt: boolean): void {
    this.seq += 1;
    this.startedAt = at;
    this.endedAt = null;
    this.open = true;
    this.byPrompt = byPrompt;
    this.tentativeAt = null;
    this.compacted = false;
  }
}
