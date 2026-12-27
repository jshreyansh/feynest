import { EMPTY_QUEUE, MAX_QUEUED, type ChatQueue } from "../../shared/chat-outbox";
import type { ChatOutboxStore, OutboxItem, OutboxState } from "./outbox-store";

const MAX_RECENT = 200;

/**
 * The outbox of every chat (T-147): what waits to be sent and what was just
 * handed to an agent, saved as it changes. When to send is the engine's; this
 * keeps the lists right and never loses one.
 */
export class ChatOutbox {
  private readonly boxes = new Map<string, OutboxState>();

  constructor(private readonly store: ChatOutboxStore | undefined, private readonly log: (line: string) => void) {}

  of(terminalId: string): OutboxState {
    let box = this.boxes.get(terminalId);
    if (!box) {
      const saved = this.store?.get(terminalId);
      box = saved
        ? { ...saved, items: saved.items.map((i) => ({ ...i })), handed: saved.handed.map((i) => ({ ...i })), recent: [...saved.recent] }
        : { items: [], handed: [], recent: [] };
      this.boxes.set(terminalId, box);
      // Feynest went away with these handed over: nothing says whether they were read.
      if (box.handed.length > 0) this.unconfirm(terminalId);
    }
    return box;
  }

  /** False when it couldn't be saved; the lists stay as they are now. */
  save(terminalId: string): boolean {
    if (!this.store) return true;
    try {
      this.store.set(terminalId, this.of(terminalId));
      return true;
    } catch (error) {
      this.log(`[chat] outbox of ${terminalId} couldn't be saved: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /** Puts a message in line, saved: false, and not in line, when that failed or the line is full. */
  add(terminalId: string, item: OutboxItem, at: "first" | "last" = "last"): boolean {
    const box = this.of(terminalId);
    if (box.items.length >= MAX_QUEUED) return false;
    const was = box.items;
    box.items = at === "first" ? [item, ...was] : [...was, item];
    if (this.save(terminalId)) return true;
    box.items = was;
    return false;
  }

  /** Takes a message out of line; null when it isn't there. */
  take(terminalId: string, id: string): OutboxItem | null {
    const box = this.of(terminalId);
    const item = box.items.find((i) => i.id === id) ?? null;
    if (item) box.items = box.items.filter((i) => i !== item);
    return item;
  }

  /** Back in line where it was: by when it was accepted. */
  putBack(terminalId: string, item: OutboxItem): void {
    const box = this.of(terminalId);
    const at = box.items.findIndex((i) => i.at > item.at);
    box.items = at < 0 ? [...box.items, item] : [...box.items.slice(0, at), item, ...box.items.slice(at)];
  }

  /**
   * The agent went away with these: they wait for the person, who alone can
   * say whether to send them again. One of Feynest's own is shown to them
   * like the rest, or it would wait unseen.
   */
  unconfirm(terminalId: string): OutboxItem[] {
    const box = this.of(terminalId);
    const handed = box.handed;
    box.handed = [];
    for (const { host: _host, ...item } of handed) this.putBack(terminalId, { ...item, held: "unconfirmed" });
    return handed;
  }

  /**
   * Drops the unconfirmed ones the agent's own record shows it read. `said`:
   * the person's messages in it. One counts only when its words are there
   * more often than before it was sent, so an earlier "yes" isn't taken for
   * this one.
   */
  settle(terminalId: string, said: readonly string[]): boolean {
    const box = this.of(terminalId);
    const left = box.items.filter((item) => {
      if (item.held !== "unconfirmed" || item.before === undefined) return true;
      return timesSaid(said, item.text) <= item.before;
    });
    if (left.length === box.items.length) return false;
    box.items = left;
    return true;
  }

  isRecent(terminalId: string, id: string): boolean {
    return this.of(terminalId).recent.includes(id);
  }

  remember(terminalId: string, id: string): void {
    const box = this.of(terminalId);
    box.recent = [...box.recent, id].slice(-MAX_RECENT);
  }

  /** The queue as shown to the person: theirs, without Feynest's own. */
  shown(terminalId: string): ChatQueue {
    const box = this.of(terminalId);
    const items = box.items.filter((i) => !i.host).map(({ host: _host, before: _before, ...item }) => item);
    if (items.length === 0 && !box.waitUntil) return EMPTY_QUEUE;
    return { items, ...(box.paused ? { paused: box.paused } : {}), ...(box.waitUntil ? { waitUntil: box.waitUntil } : {}) };
  }

  forget(terminalId: string): void {
    this.boxes.delete(terminalId);
    this.store?.delete(terminalId);
  }
}

/** How often the person said this, however the agent's record wrapped it. */
export function timesSaid(said: readonly string[], text: string): number {
  const words = fold(text);
  return words ? said.filter((s) => fold(s).includes(words)).length : 0;
}

function fold(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
