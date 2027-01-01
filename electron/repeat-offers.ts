import { createHmac, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { isRepeat, localDay, REPEAT_WINDOW_DAYS, requestShape, type RepeatOffer } from "../shared/repeat-requests";

interface Entry {
  /** One day per ask, oldest first. */
  asks: string[];
  /** Legacy v1 inline flag; migrated to `settled` arrays on load. */
  settled?: true;
}
interface State {
  version: 1;
  salt: string;
  /** Open (unsettled) ask windows per workdesk; capped at MAX_PER_WORKDESK. */
  workdesks: Record<string, Record<string, Entry>>;
  /** Compact list of dismissed / scheduled HMAC keys per workdesk so they are never offered again. */
  settled?: Record<string, string[]>;
}

const MAX_PER_WORKDESK = 400;
const MAX_ASKS = 50;

/**
 * Remembers how often each request was typed in a workdesk, by a salted hash:
 * the words themselves are never written down, and nothing leaves this computer.
 */
export class RepeatOffers {
  private state: State | null = null;
  private settledIndex = new Map<string, Set<string>>();
  private writeTimer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> | null = null;
  private dirty = false;
  private writeEpoch = 0;
  private syncEpoch = 0;

  constructor(private readonly deps: { file: string; now?: () => Date; asyncSave?: boolean }) {}

  /** The person typed this into a chat. An offer when it's been asked often enough. */
  typed(workdesk: string, text: string): RepeatOffer | null {
    const shape = requestShape(text);
    if (!shape) return null;
    const state = this.load();
    const key = createHmac("sha256", state.salt).update(shape).digest("hex").slice(0, 32);
    if (this.settledSet(workdesk).has(key)) return null;
    const desk = (state.workdesks[workdesk] ??= Object.create(null) as Record<string, Entry>);
    const entry = desk[key] ?? { asks: [] };
    if (entry.settled) {
      this.markSettled(workdesk, key);
      delete desk[key];
      this.scheduleSave();
      return null;
    }
    const now = this.deps.now?.() ?? new Date();
    const since = localDay(new Date(now.getTime() - REPEAT_WINDOW_DAYS * 86_400_000));
    entry.asks = [...entry.asks.filter((d) => d >= since), localDay(now)].slice(-MAX_ASKS);
    // Last in, last out: the newest asks are at the end.
    delete desk[key];
    desk[key] = entry;
    for (const [k, e] of Object.entries(desk)) {
      if (e.asks.every((d) => d < since)) delete desk[k];
    }
    const open = Object.keys(desk);
    for (const k of open.slice(0, Math.max(0, open.length - MAX_PER_WORKDESK))) delete desk[k];
    this.scheduleSave();
    const count = { times: entry.asks.length, days: [...new Set(entry.asks)] };
    return isRepeat(count) ? { key, times: count.times } : null;
  }

  /** "Not now", or it became a schedule. Either way it isn't offered again. */
  settle(workdesk: string, key: string): boolean {
    const state = this.load();
    const desk = state.workdesks[workdesk];
    const entry = desk?.[key];
    if (!entry && !this.settledSet(workdesk).has(key)) return false;
    if (desk) delete desk[key];
    this.markSettled(workdesk, key);
    this.scheduleSave();
    return true;
  }

  /** Drops stored state for a deleted workdesk. */
  removeWorkdesk(workdesk: string): void {
    const state = this.load();
    let changed = false;
    if (workdesk in state.workdesks) {
      delete state.workdesks[workdesk];
      changed = true;
    }
    if (state.settled && workdesk in state.settled) {
      delete state.settled[workdesk];
      changed = true;
    }
    this.settledIndex.delete(workdesk);
    if (changed) this.scheduleSave();
  }

  /** Flushes any pending or in-flight state synchronously (e.g. on app quit). */
  flushSync(): void {
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    if (!this.state || (!this.dirty && !this.writing)) return;
    this.dirty = false;
    this.writeEpoch += 1;
    this.syncEpoch = this.writeEpoch;
    this.writeSync();
  }

  /** Awaits all pending and follow-up async saves until disk matches the latest state. */
  async flush(): Promise<void> {
    while (this.writeTimer || this.dirty || this.writing) {
      if (this.writeTimer) {
        clearTimeout(this.writeTimer);
        this.writeTimer = null;
      }
      if (this.dirty && !this.writing) this.kickAsyncWrite();
      if (this.writing) await this.writing;
    }
  }

  private settledSet(workdesk: string): Set<string> {
    let set = this.settledIndex.get(workdesk);
    if (!set) {
      set = new Set(this.state?.settled?.[workdesk] ?? []);
      this.settledIndex.set(workdesk, set);
    }
    return set;
  }

  private markSettled(workdesk: string, key: string): void {
    const state = this.load();
    const set = this.settledSet(workdesk);
    if (set.has(key)) return;
    set.add(key);
    state.settled ??= Object.create(null) as Record<string, string[]>;
    (state.settled[workdesk] ??= []).push(key);
  }

  private load(): State {
    if (this.state) return this.state;
    try {
      const read = JSON.parse(fs.readFileSync(this.deps.file, "utf8")) as State;
      if (read.version === 1 && typeof read.salt === "string" && read.workdesks && typeof read.workdesks === "object") {
        const workdesks: Record<string, Record<string, Entry>> = Object.create(null);
        const settled: Record<string, string[]> = Object.create(null);
        if (read.settled && typeof read.settled === "object") {
          for (const [desk, keys] of Object.entries(read.settled)) {
            if (Array.isArray(keys)) settled[desk] = keys.filter((k): k is string => typeof k === "string");
          }
        }
        // Migrate legacy inline `entry.settled` entries into compact `settled` arrays.
        for (const [desk, entries] of Object.entries(read.workdesks)) {
          if (!entries || typeof entries !== "object") continue;
          const clean: Record<string, Entry> = Object.create(null);
          const settledSet = new Set(settled[desk] ?? []);
          for (const [k, e] of Object.entries(entries)) {
            if (e?.settled) settledSet.add(k);
            else if (e && Array.isArray(e.asks)) clean[k] = { asks: e.asks };
          }
          if (Object.keys(clean).length > 0) workdesks[desk] = clean;
          if (settledSet.size > 0) settled[desk] = [...settledSet];
        }
        this.state = { version: 1, salt: read.salt, workdesks, settled };
      }
    } catch {
      /* none yet, or unreadable: counting starts over */
    }
    this.state ??= { version: 1, salt: randomBytes(16).toString("hex"), workdesks: Object.create(null), settled: Object.create(null) };
    return this.state;
  }

  private scheduleSave(): void {
    if (!this.deps.asyncSave) {
      this.writeSync();
      return;
    }
    this.dirty = true;
    if (this.writeTimer || this.writing) return;
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      this.kickAsyncWrite();
    }, 50);
    this.writeTimer.unref?.();
  }

  private kickAsyncWrite(): void {
    if (this.writing || !this.dirty || !this.state) return;
    this.dirty = false;
    const epoch = ++this.writeEpoch;
    const payload = JSON.stringify(this.state);
    this.writing = (async () => {
      const tmp = `${this.deps.file}.${randomUUID()}.tmp`;
      let renamed = false;
      try {
        await fs.promises.mkdir(path.dirname(this.deps.file), { recursive: true });
        await fs.promises.writeFile(tmp, payload, { mode: 0o600 });
        if (this.writeEpoch !== epoch) return;
        await fs.promises.rename(tmp, this.deps.file);
        renamed = true;
      } catch {
        /* non-fatal offer bookkeeping */
      } finally {
        await fs.promises.rm(tmp, { force: true }).catch(() => {});
        this.writing = null;
        // If flushSync published a newer snapshot while our rename was already in flight,
        // immediately restore the newest state so the older rename can never leave disk stale.
        if (renamed && this.syncEpoch > epoch && this.state) {
          this.dirty = false;
          this.writeEpoch += 1;
          this.syncEpoch = this.writeEpoch;
          try { this.writeSync(); } catch { /* ignore */ }
        } else if (this.dirty) {
          this.scheduleSave();
        }
      }
    })();
  }

  private writeSync(): void {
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
