/**
 * Takes the pictures for a browser tile's record of what agents did
 * (shared/browser-action-log.ts): one before a change and one after it.
 *
 * Pictures never fail an action, and barely slow it: each is time-boxed, taken
 * only when the page is being drawn (a hidden tile gives none; it isn't woken
 * for one), and the one after is taken once the agent already has its answer.
 * The tile's next change waits for it, so the two never mix. A picture is the
 * page as drawn, never a clip (a clip hangs Excel, see browser-agents.md).
 */
import { BrowserActionLog, type BrowserActionEntry } from "../shared/browser-action-log";
import type { BrowserAsk } from "../shared/browser-permission";

/** What a picture is taken with: the tile's driver (electron/browser-driver.ts). */
export interface PictureSource {
  drawable(): Promise<boolean>;
  screenshot(opts: { maxWidth?: number; quality?: number; remember?: boolean }): Promise<{ data: string; width: number; height: number }>;
}

export const PICTURE_WIDTH = 480;
const PICTURE_QUALITY = 55;
/** Longest a picture may take; past it, the entry goes without. */
export const PICTURE_MS = 1500;
/** Longest the check that the page is being drawn may take. */
const DRAWABLE_MS = 600;
/** After a click or a step through history, a moment for the page to show what it did. */
const SETTLE_MS = 300;

/** Resolves to the value, or undefined when it takes too long or fails. */
export function within<T>(p: Promise<T> | undefined, ms: number): Promise<T | undefined> {
  if (!p) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      () => { clearTimeout(timer); resolve(undefined); },
    );
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface RecorderDeps {
  /** An entry was added or changed: the window shows it (without pictures' data). */
  changed?(entry: BrowserActionEntry): void;
  /** Returns true while a secret fill is running on `cardId`: blocks taking any picture. */
  isLocked?(cardId: string): boolean;
  now?(): number;
  /** Shorter in tests. */
  pictureMs?: number;
  settleMs?: number;
}

export class BrowserActionRecorder {
  readonly log: BrowserActionLog;
  /** Each tile's picture after its last change, while it's being taken. */
  private readonly pendingAfter = new Map<string, Promise<void>>();

  constructor(private readonly deps: RecorderDeps = {}) {
    this.log = new BrowserActionLog(deps.now ?? Date.now);
  }

  /** A change starting: its entry, and its id for the rest. */
  start(cardId: string, actor: string, action: string, what: string[], urlBefore?: string): string {
    const entry = this.log.add({ cardId, actor, kind: "change", action, what, ...(urlBefore ? { urlBefore } : {}) });
    this.deps.changed?.(entry);
    return entry.id;
  }

  /** What the change does, once it's known (a batch's steps are named by the page). */
  describe(id: string, what: string[]): void {
    if (!what.length) return;
    const e = this.log.update(id, { what });
    if (e) this.deps.changed?.(e);
  }

  /**
   * The picture before: after the tile's last picture is in. `drawn` says the page is known
   * to be drawn now (the driven acts keep it awake); otherwise it's checked first.
   */
  async before(id: string, cardId: string, source: PictureSource | null, drawn: boolean): Promise<void> {
    await within(this.pendingAfter.get(cardId), (this.deps.pictureMs ?? PICTURE_MS) + (this.deps.settleMs ?? SETTLE_MS) + 200);
    await this.take(id, cardId, "before", source, drawn);
  }

  /** The change ended. The picture after comes a moment later; the tile's next change waits for it. */
  end(id: string, cardId: string, outcome: { ok: boolean; error?: string; reason?: string; urlAfter?: string }, source: PictureSource | null, opts: { drawn: boolean; settle: boolean }): void {
    const e = this.log.update(id, {
      endedAt: this.deps.now?.() ?? Date.now(),
      state: outcome.ok ? "done" : "failed",
      ...(outcome.error ? { error: outcome.error } : {}),
      ...(outcome.reason ? { reason: outcome.reason } : {}),
      ...(outcome.urlAfter ? { urlAfter: outcome.urlAfter } : {}),
    });
    if (e) this.deps.changed?.(e);
    if (!source || this.deps.isLocked?.(cardId)) return;
    const after = (async () => {
      if (opts.settle) await sleep(this.deps.settleMs ?? SETTLE_MS);
      await this.take(id, cardId, "after", source, opts.drawn);
    })();
    const mine = after.catch(() => {}).finally(() => {
      if (this.pendingAfter.get(cardId) === mine) this.pendingAfter.delete(cardId);
    });
    this.pendingAfter.set(cardId, mine);
  }

  /** The person answered an agent's ask: into the record too. */
  asked(ask: BrowserAsk, answer: string): void {
    const what = ask.steps?.length ? [ask.what, ...ask.steps] : [ask.what];
    const entry = this.log.add({
      cardId: ask.cardId,
      actor: ask.actor,
      kind: "ask",
      action: "ask",
      what,
      at: this.deps.now?.() ?? Date.now(),
      state: answer === "deny" ? "failed" : "done",
      answer,
      ...(ask.url ? { urlBefore: ask.url } : {}),
      ...(answer === "deny" ? { reason: "not_allowed" } : {}),
    });
    this.deps.changed?.(entry);
  }

  /** Waits for a tile's picture after its last change (tests, and the window asking for it). */
  async settled(cardId: string): Promise<void> {
    await this.pendingAfter.get(cardId);
  }

  private async take(id: string, cardId: string, which: "before" | "after", source: PictureSource | null, drawn: boolean): Promise<void> {
    if (!source || this.deps.isLocked?.(cardId)) return;
    const ms = this.deps.pictureMs ?? PICTURE_MS;
    if (!drawn && (await within(source.drawable(), Math.min(ms, DRAWABLE_MS))) !== true) return;
    if (this.deps.isLocked?.(cardId)) return;
    const shot = await within(source.screenshot({ maxWidth: PICTURE_WIDTH, quality: PICTURE_QUALITY, remember: false }), ms);
    if (!shot || !shot.data || this.deps.isLocked?.(cardId)) return;
    const e = this.log.picture(id, which, { data: shot.data, width: shot.width, height: shot.height });
    if (e) this.deps.changed?.(e);
  }
}
