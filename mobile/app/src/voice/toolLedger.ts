import type { VoiceToolResult } from "./tools";

/**
 * What the live voice has already done in this conversation, across every
 * connection it had. A new connection that doesn't remember sending a message
 * asks for it again: it gets the first result back, and nothing is sent twice.
 *
 * Pure, tested in tests/mobile-glasses-voice.test.ts.
 */

/** Tools that change something. Reading twice is fine. */
const ACTS: ReadonlySet<string> = new Set(["message_thread", "start_new_thread", "start_task", "create_task", "answer_question", "send_glasses_photo", "look_through_glasses"]);
/** After this, the same words again are a new wish. */
export const REPEAT_MS = 2 * 60_000;
const KEPT = 12;

interface Entry {
  epoch: number;
  at: number;
  run: Promise<VoiceToolResult>;
  done: boolean;
}

const stable = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(stable)
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, stable(x)]))
  : v;
const short = (v: unknown, max: number): string => {
  const s = JSON.stringify(v) ?? "";
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};
const worked = (r: VoiceToolResult): boolean => !r.error && r.sent !== false && r.answered !== false && !r.busy && !r.waiting;

export class ToolLedger {
  private epoch = 0;
  private entries = new Map<string, Entry>();
  private log: string[] = [];
  private running = 0;

  /** Another connection took over. */
  next(): void {
    this.epoch += 1;
  }

  clear(): void {
    this.epoch += 1;
    this.entries.clear();
    this.log = [];
  }

  /** A tool is working right now. */
  get busy(): boolean {
    return this.running > 0;
  }

  /** What's been done, for the note to a new connection. */
  get completed(): readonly string[] {
    return this.log;
  }

  record(name: string, args: unknown, result: unknown): void {
    this.log = [...this.log, `${name} ${short(args, 200)} -> ${short(result, 160)}`].slice(-KEPT);
  }

  async run(name: string, args: unknown, go: () => Promise<VoiceToolResult>): Promise<VoiceToolResult> {
    if (!ACTS.has(name)) return this.count(go);
    const key = `${name} ${JSON.stringify(stable(args ?? {}))}`;
    const was = this.entries.get(key);
    if (was && was.epoch < this.epoch && (!was.done || Date.now() - was.at < REPEAT_MS)) {
      // Once: a second time, they really want it again.
      this.entries.delete(key);
      const result = await was.run;
      if (worked(result)) return { ...result, alreadyDone: true };
    }
    const epoch = this.epoch;
    const entry: Entry = { epoch, at: Date.now(), done: false, run: this.count(go) };
    this.entries.set(key, entry);
    try {
      const result = await entry.run;
      entry.done = true;
      entry.at = Date.now();
      // Looking again is a new look; only one still under way is shared.
      if ((!worked(result) || (name === "look_through_glasses" && result.sent !== true)) && this.entries.get(key) === entry) this.entries.delete(key);
      if (worked(result)) this.record(name, args, result);
      return result;
    } catch (e) {
      if (this.entries.get(key) === entry) this.entries.delete(key);
      throw e;
    }
  }

  private async count(go: () => Promise<VoiceToolResult>): Promise<VoiceToolResult> {
    this.running += 1;
    try {
      return await go();
    } finally {
      this.running -= 1;
    }
  }
}
