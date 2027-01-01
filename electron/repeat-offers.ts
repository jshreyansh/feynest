import { createHmac, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { isRepeat, localDay, REPEAT_WINDOW_DAYS, requestShape, type RepeatOffer } from "../shared/repeat-requests";

interface Entry {
  /** One day per ask, oldest first. */
  asks: string[];
  /** Turned down, or already a schedule: never offered again. */
  settled?: true;
}
interface State {
  version: 1;
  salt: string;
  workdesks: Record<string, Record<string, Entry>>;
}

const MAX_PER_WORKDESK = 400;
const MAX_ASKS = 50;

/**
 * Remembers how often each request was typed in a workdesk, by a salted hash:
 * the words themselves are never written down, and nothing leaves this computer.
 */
export class RepeatOffers {
  private state: State | null = null;

  constructor(private readonly deps: { file: string; now?: () => Date }) {}

  /** The person typed this into a chat. An offer when it's been asked often enough. */
  typed(workdesk: string, text: string): RepeatOffer | null {
    const shape = requestShape(text);
    if (!shape) return null;
    const state = this.load();
    const key = createHmac("sha256", state.salt).update(shape).digest("hex").slice(0, 32);
    const desk = (state.workdesks[workdesk] ??= {});
    const entry = desk[key] ?? { asks: [] };
    if (entry.settled) return null;
    const now = this.deps.now?.() ?? new Date();
    const since = localDay(new Date(now.getTime() - REPEAT_WINDOW_DAYS * 86_400_000));
    entry.asks = [...entry.asks.filter((d) => d >= since), localDay(now)].slice(-MAX_ASKS);
    // Last in, last out: the newest asks are at the end.
    delete desk[key];
    desk[key] = entry;
    for (const [k, e] of Object.entries(desk)) {
      if (!e.settled && e.asks.every((d) => d < since)) delete desk[k];
    }
    const open = Object.keys(desk).filter((k) => !desk[k].settled);
    for (const k of open.slice(0, Math.max(0, open.length - MAX_PER_WORKDESK))) delete desk[k];
    this.save();
    const count = { times: entry.asks.length, days: [...new Set(entry.asks)] };
    return isRepeat(count) ? { key, times: count.times } : null;
  }

  /** "Not now", or it became a schedule. Either way it isn't offered again. */
  settle(workdesk: string, key: string): boolean {
    const entry = this.load().workdesks[workdesk]?.[key];
    if (!entry) return false;
    entry.settled = true;
    entry.asks = [];
    this.save();
    return true;
  }

  private load(): State {
    if (this.state) return this.state;
    try {
      const read = JSON.parse(fs.readFileSync(this.deps.file, "utf8")) as State;
      if (read.version === 1 && typeof read.salt === "string" && read.workdesks && typeof read.workdesks === "object") this.state = { ...read, workdesks: Object.assign(Object.create(null), read.workdesks) };
    } catch {
      /* none yet, or unreadable: counting starts over */
    }
    this.state ??= { version: 1, salt: randomBytes(16).toString("hex"), workdesks: Object.create(null) };
    return this.state;
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.deps.file), { recursive: true });
    const tmp = `${this.deps.file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(this.state), { mode: 0o600 });
      fs.renameSync(tmp, this.deps.file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
}
