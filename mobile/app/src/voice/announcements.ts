/**
 * What the live voice brings up by itself, a few seconds' worth at a time:
 * "Claude and Codex finished; Codex has a question" instead of three
 * interruptions. What matters most goes first.
 *
 * Something stays here until it has been said. If more comes in while the
 * person is still talking, it's all told together; if an ask is settled
 * meanwhile, it's never mentioned.
 *
 * Pure, tested in tests/mobile-glasses-voice.test.ts.
 */

export type NewsKind = "approval" | "question" | "check" | "failure" | "finish";

export interface News {
  /** The same thing twice is told once. */
  key: string;
  kind: NewsKind;
  who: string;
  workdesk: string;
  /** What it's about, in a few words. */
  about?: string;
}

/** News is collected this long before it's told. */
export const NEWS_BATCH_MS = 4_000;
const RANK: Record<NewsKind, number> = { approval: 0, question: 1, check: 1, failure: 2, finish: 3 };
const SAID: Record<NewsKind, string> = { approval: "needs a permission", question: "asked a question", check: "finished a task and wants their look at it", failure: "stopped without finishing", finish: "finished" };

const listed = (names: string[]): string => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** All of it as one thing to say. */
export function composeNews(items: readonly News[]): string {
  const sorted = [...items].sort((a, b) => RANK[a.kind] - RANK[b.kind]);
  const finished = sorted.filter((n) => n.kind === "finish");
  const lines = sorted.filter((n) => n.kind !== "finish").map((n) => `${n.who} in ${n.workdesk} ${SAID[n.kind]}${n.about ? `: ${n.about}` : ""}`);
  if (finished.length === 1) lines.push(`${finished[0].who} in ${finished[0].workdesk} finished${finished[0].about ? `: ${finished[0].about}` : ""}`);
  else if (finished.length) lines.push(`${listed(finished.map((n) => `${n.who} in ${n.workdesk}`))} finished`);
  const asks = sorted.some((n) => RANK[n.kind] < 2);
  return `News for the user, most important first: ${lines.join("; ")}. Unless you already told them, say it in one or two short sentences, all together${asks ? ", and ask what they'd like to do. Take the details from the radar and its updates" : ""}.`;
}

export class NewsQueue {
  private items = new Map<string, News>();
  /** Handed over, and not said yet. */
  private told = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly say: (text: string | null) => void) {}

  get size(): number {
    return this.items.size;
  }

  add(news: News): void {
    this.items.set(news.key, news);
    // Newer than what it's about to say.
    this.told.delete(news.key);
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.tell();
    }, NEWS_BATCH_MS);
    (this.timer as { unref?: () => void }).unref?.();
  }

  /** Settled meanwhile. */
  drop(key: string): void {
    if (!this.items.delete(key) || !this.told.delete(key)) return;
    this.told.size ? this.hand([...this.told].flatMap((k) => this.items.get(k) ?? [])) : this.say(null);
  }

  keys(): string[] {
    return [...this.items.keys()];
  }

  /** The voice is saying what it was handed. */
  said(): void {
    for (const k of this.told) this.items.delete(k);
    this.told.clear();
  }

  /** A new connection doesn't know what the last one was about to say. */
  again(): void {
    if (this.told.size && !this.timer) this.tell();
  }

  clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.items.clear();
    this.told.clear();
  }

  private tell(): void {
    if (this.items.size) this.hand([...this.items.values()]);
  }

  private hand(items: readonly News[]): void {
    this.told = new Set(items.map((n) => n.key));
    this.say(composeNews(items));
  }
}
