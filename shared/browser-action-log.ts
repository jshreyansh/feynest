/**
 * Each browser tile's record of what agents did on it, with a picture of the
 * page before and after each change (T-8 part 4, docs/architecture/browser-agents.md).
 * Kept in main, in memory, small: the latest entries of each tile, and
 * pictures only on the newest of them. Nothing here touches a page; the
 * recorder that takes the pictures is electron/browser-action-log.ts.
 */

/** A small JPEG of the page, base64, as the driver's screenshot gives it. */
export interface BrowserActionPicture {
  data: string;
  width: number;
  height: number;
}

/** An entry as the window gets it: pictures are fetched one at a time, by entry. */
export interface BrowserActionEntry {
  id: string;
  cardId: string;
  /** The agent, as a terminal ref ("terminal:123"). */
  actor: string;
  /** A change to the page, or the person's answer to an agent's ask. */
  kind: "change" | "ask";
  /** The browser action (act, click, navigate, …), or "ask". */
  action: string;
  /** What it did, as the person reads it: one line per step. */
  what: string[];
  /** Epoch ms: when it started, and when it ended. */
  at: number;
  endedAt?: number;
  urlBefore?: string;
  urlAfter?: string;
  /** Still running, done, or failed (refused, not allowed, or an error). */
  state: "running" | "done" | "failed";
  error?: string;
  /** The driver's or the guard's reason code: not_allowed, awaiting_approval, password, … */
  reason?: string;
  /** For an ask: the person's answer. */
  answer?: string;
  /** Which pictures it has now; the data comes from pictureOf. */
  pictures: { before: boolean; after: boolean };
  /** Pictures were taken but dropped to keep the record small. */
  picturesDropped?: boolean;
}

/** The latest entries kept for each tile. */
export const MAX_ENTRIES_PER_TILE = 50;
/** Only this many of a tile's newest entries keep their pictures. */
export const MAX_PICTURED_PER_TILE = 20;
/** Tiles with a record; the one changed longest ago goes first. */
export const MAX_TILES = 40;
/** All pictures together, in base64 characters (about 24 MB). */
export const MAX_PICTURE_CHARS = 24 * 1024 * 1024;
/** A line of what an action did, at most this long. */
const MAX_LINE = 160;
const MAX_LINES = 20;

interface Kept {
  entry: BrowserActionEntry;
  before?: BrowserActionPicture;
  after?: BrowserActionPicture;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

/** Capped, in memory: every tile's entries, oldest first. */
export class BrowserActionLog {
  private readonly tiles = new Map<string, Kept[]>();
  private pictureChars = 0;
  private seq = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** Starts an entry; returns it (a copy). */
  add(input: Omit<BrowserActionEntry, "id" | "at" | "pictures" | "state" | "what"> & { what: string[]; at?: number; state?: BrowserActionEntry["state"] }): BrowserActionEntry {
    const entry: BrowserActionEntry = {
      ...input,
      id: `act-${this.now().toString(36)}-${++this.seq}`,
      at: input.at ?? this.now(),
      what: input.what.slice(0, MAX_LINES).map((l) => clip(l, MAX_LINE)),
      state: input.state ?? "running",
      pictures: { before: false, after: false },
    };
    if (entry.error) entry.error = clip(entry.error, 400);
    const list = this.tiles.get(entry.cardId) ?? [];
    // Most recently changed last, so the tile changed longest ago is the first key.
    this.tiles.delete(entry.cardId);
    this.tiles.set(entry.cardId, list);
    list.push({ entry });
    while (list.length > MAX_ENTRIES_PER_TILE) this.forget(list.shift()!);
    while (this.tiles.size > MAX_TILES) {
      const [oldest, kept] = this.tiles.entries().next().value as [string, Kept[]];
      for (const k of kept) this.forget(k);
      this.tiles.delete(oldest);
    }
    this.trim(list);
    return { ...entry, pictures: { ...entry.pictures } };
  }

  /** Changes an entry that's still kept; returns it (a copy), or null when it's gone. */
  update(id: string, patch: Partial<Pick<BrowserActionEntry, "endedAt" | "urlBefore" | "urlAfter" | "state" | "error" | "reason" | "answer" | "what">>): BrowserActionEntry | null {
    const k = this.find(id);
    if (!k) return null;
    const { what, ...rest } = patch;
    Object.assign(k.entry, rest);
    if (what) k.entry.what = what.slice(0, MAX_LINES).map((l) => clip(l, MAX_LINE));
    if (k.entry.error) k.entry.error = clip(k.entry.error, 400);
    return this.copy(k);
  }

  /** Puts a picture on an entry, unless it's gone or too old to keep one. */
  picture(id: string, which: "before" | "after", pic: BrowserActionPicture): BrowserActionEntry | null {
    const found = this.locate(id);
    if (!found) return null;
    const { k, list } = found;
    const old = k[which];
    if (old) this.pictureChars -= old.data.length;
    k[which] = pic;
    k.entry.pictures[which] = true;
    this.pictureChars += pic.data.length;
    this.trim(list);
    return this.copy(k);
  }

  /** A tile's entries, newest first, without the pictures' data. */
  list(cardId: string): BrowserActionEntry[] {
    return (this.tiles.get(cardId) ?? []).map((k) => this.copy(k)).reverse();
  }

  /** One of an entry's pictures, if it's still kept. */
  pictureOf(cardId: string, id: string, which: "before" | "after"): BrowserActionPicture | null {
    const k = (this.tiles.get(cardId) ?? []).find((x) => x.entry.id === id);
    return k?.[which] ?? null;
  }

  /** Forgets a tile's record (the person cleared it). */
  clear(cardId: string): void {
    for (const k of this.tiles.get(cardId) ?? []) this.forget(k);
    this.tiles.delete(cardId);
  }

  /** All pictures' size together, in base64 characters. */
  get size(): number {
    return this.pictureChars;
  }

  private find(id: string): Kept | null {
    return this.locate(id)?.k ?? null;
  }

  private locate(id: string): { k: Kept; list: Kept[] } | null {
    // Newest tiles and entries first: an update is nearly always for one just added.
    for (const list of [...this.tiles.values()].reverse()) {
      for (let i = list.length - 1; i >= 0; i--) if (list[i].entry.id === id) return { k: list[i], list };
    }
    return null;
  }

  private copy(k: Kept): BrowserActionEntry {
    return { ...k.entry, what: [...k.entry.what], pictures: { ...k.entry.pictures } };
  }

  /** Drops an entry's pictures, keeping the entry. */
  private unpicture(k: Kept): void {
    if (!k.before && !k.after) return;
    this.pictureChars -= (k.before?.data.length ?? 0) + (k.after?.data.length ?? 0);
    k.before = undefined;
    k.after = undefined;
    k.entry.pictures = { before: false, after: false };
    k.entry.picturesDropped = true;
  }

  private forget(k: Kept): void {
    this.pictureChars -= (k.before?.data.length ?? 0) + (k.after?.data.length ?? 0);
    k.before = undefined;
    k.after = undefined;
  }

  /** Pictures only on a tile's newest entries, and within the budget for all tiles: oldest dropped first. */
  private trim(list: Kept[]): void {
    let pictured = 0;
    for (let i = list.length - 1; i >= 0; i--) {
      const k = list[i];
      if (!k.before && !k.after) continue;
      if (++pictured > MAX_PICTURED_PER_TILE) this.unpicture(k);
    }
    if (this.pictureChars <= MAX_PICTURE_CHARS) return;
    // Over the budget: the oldest pictures of the tile changed longest ago go first.
    for (const tile of this.tiles.values()) {
      for (const k of tile) {
        if (this.pictureChars <= MAX_PICTURE_CHARS) return;
        this.unpicture(k);
      }
    }
  }
}

/** A change other than a batch of steps, as the person reads it. */
export function actionLine(action: string, params: Record<string, unknown>): string {
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  switch (action) {
    case "act": {
      const n = Array.isArray(params.steps) ? params.steps.length : 0;
      return `${n} step${n === 1 ? "" : "s"}`;
    }
    case "navigate": return `go to ${s(params.url)}`;
    case "back": return "go back a page";
    case "forward": return "go forward a page";
    case "reload": return "reload the page";
    case "eval": return "run a script on the page";
    case "click": return `click ${s(params.ref) || s(params.selector) || "on the page"}`;
    case "dialog": return params.accept === true ? (typeof params.promptText === "string" ? `answer the page's dialog with ${JSON.stringify(clip(params.promptText, 60))}` : "accept the page's dialog") : "dismiss the page's dialog";
    default: return action;
  }
}
