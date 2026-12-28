import { createContext } from "react";
import { flushSync } from "react-dom";
import type { ThreadMessage } from "./threadMessages";

/**
 * Which messages of a thread are drawn, and when (T-159). Going back to a
 * workdesk draws its chats again: all of a long one, three times over, held
 * the window for 0.3 s. A thread now starts from what fills its view; each
 * earlier message holds its place at its height, and is drawn once it comes
 * near the view or the window has nothing else to do.
 */

/** This many views are drawn at once, up from the latest message. */
const VIEWS_AT_ONCE = 1.25;
/** The latest messages are always laid out: the turn being written, and what it answers. */
export const RECENT = 4;
/** Nothing earlier is drawn before this, unless it comes near the view: you may be passing through. */
const REST_MS = 600;
const MOST_HEIGHTS = 5000;

/** Heights messages had when last drawn, and views, by chat. */
const heights = new Map<string, number>();

function keep(key: string, height: number): void {
  heights.delete(key);
  heights.set(key, height);
  if (heights.size > MOST_HEIGHTS) heights.delete(heights.keys().next().value!);
}

/** About how tall a message is that was never drawn; on the low side, so a view is never left part empty. */
export function guessHeight(message: Pick<ThreadMessage, "content" | "attachments">): number {
  let height = 18;
  let steps = false;
  for (const part of message.content) {
    if (part.type !== "text") {
      // A run of work folds to one row.
      if (!steps) height += 24;
      steps = true;
      continue;
    }
    steps = false;
    for (const line of part.text.split("\n")) if (line) height += 21 * Math.ceil(line.length / 130);
  }
  return height + (message.attachments?.length ? 40 : 0);
}

/** The first message to draw at once, so those from it on fill `room`. */
export function firstDrawn(count: number, heightAt: (index: number) => number, room: number): number {
  let index = count;
  let filled = 0;
  while (index > 0 && (filled < room || count - index < 2)) filled += heightAt(--index);
  return index;
}

interface Waiting {
  el: HTMLElement;
  draw: () => void;
}

const idle = (run: () => void): (() => void) => {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(run, { timeout: 2000 });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(run, 50);
  return () => clearTimeout(id);
};

export class LazyMessages {
  /** Messages before this one, counted over the whole chat, wait. */
  private waitsBefore = 0;
  private count = 0;
  private start = 0;
  private messages: readonly ThreadMessage[] = [];
  private readonly waiting = new Map<string, Waiting>();
  private viewport: HTMLElement | null = null;
  private sizes: ResizeObserver | null = null;
  private near: IntersectionObserver | null = null;
  private cancelIdle: (() => void) | null = null;

  constructor(private readonly chatId: string | null) {}

  private key(id: string): string {
    return `${this.chatId}\n${id}`;
  }

  /** The messages the thread draws now, from `start` in the whole chat. Called as it draws, before they do. */
  show(messages: readonly ThreadMessage[], start: number): void {
    const count = start + messages.length;
    this.messages = messages;
    this.start = start;
    // Opened, or its record came: not a message or two more.
    if (this.count === 0 || count - this.count > RECENT * 2) {
      const room = (heights.get(this.key("")) ?? globalThis.innerHeight ?? 900) * VIEWS_AT_ONCE;
      this.waitsBefore = start + firstDrawn(messages.length, (i) => this.heightOf(messages[i].id, i), room);
    }
    this.count = count;
  }

  /** Whether a message now appearing is drawn at once. */
  drawsAtOnce(index: number): boolean {
    return this.start + index >= this.waitsBefore;
  }

  heightOf(id: string, index: number): number {
    const message = this.messages[index];
    return heights.get(this.key(id)) ?? (message ? guessHeight(message) : 40);
  }

  /** Calls `draw` once the message comes near the view, or in a quiet moment. */
  wait(id: string, el: HTMLElement, draw: () => void): () => void {
    const entry = { el, draw };
    this.waiting.set(id, entry);
    this.near?.observe(el);
    if (this.viewport) this.rest(REST_MS);
    return () => {
      this.near?.unobserve(el);
      if (this.waiting.get(id) === entry) this.waiting.delete(id);
    };
  }

  drawNow(id: string): void {
    const entry = this.waiting.get(id);
    if (entry) this.near?.unobserve(entry.el);
    this.waiting.delete(id);
    entry?.draw();
  }

  /** Remembers how tall a message is while it's drawn. */
  watch(id: string, el: HTMLElement): () => void {
    if (this.chatId === null) return () => {};
    this.sizes ??= new ResizeObserver((entries) => {
      for (const { target, borderBoxSize } of entries) {
        const height = borderBoxSize?.[0]?.blockSize;
        const name = (target as HTMLElement).dataset.msgId;
        if (!height) continue;
        if (name === undefined) keep(this.key(""), height);
        // One that isn't laid out has the height it was given, not its own.
        else if (target.firstElementChild?.checkVisibility?.({ contentVisibilityAuto: true })) keep(this.key(name), height);
      }
    });
    this.sizes.observe(el);
    return () => this.sizes?.unobserve(el);
  }

  attach(viewport: HTMLElement): () => void {
    this.viewport = viewport;
    let frame = 0;
    // Those within half a view of what's on screen are drawn before you get there.
    this.near = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) if (isIntersecting) this.drawNow((target as HTMLElement).dataset.msgId!);
      },
      { root: viewport, rootMargin: "50% 0px" },
    );
    for (const { el } of this.waiting.values()) this.near.observe(el);
    // A message laid out as it nears the view can turn out another height.
    // The thread's scroll follower only looks when something in the thread
    // changes, so this tells it to: at the bottom it stays there, and reading
    // further up it takes in the new height, or it would miss your next scroll.
    // Several come together: at the first, so nothing is shown out of place,
    // and once more after the last.
    let again = false;
    const laidOut = () => {
      if (frame) {
        again = true;
        return;
      }
      viewport.toggleAttribute("data-laid-out");
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (again) viewport.toggleAttribute("data-laid-out");
        again = false;
      });
    };
    // Scrolled further than that at once: drawn before this frame shows.
    const scrolled = () => {
      if (this.waiting.size === 0) return;
      const { top, bottom } = viewport.getBoundingClientRect();
      const seen = [...this.waiting].filter(([, { el }]) => {
        const box = el.getBoundingClientRect();
        return box.bottom > top && box.top < bottom;
      });
      if (seen.length) flushSync(() => seen.forEach(([id]) => this.drawNow(id)));
      if (this.waiting.size > 0) this.rest(REST_MS);
    };
    viewport.addEventListener("scroll", scrolled, { passive: true });
    viewport.addEventListener("contentvisibilityautostatechange", laidOut);
    const unwatch = this.watch("", viewport);
    if (this.waiting.size) this.rest(REST_MS);
    return () => {
      this.viewport = null;
      viewport.removeEventListener("scroll", scrolled);
      this.near?.disconnect();
      this.near = null;
      viewport.removeEventListener("contentvisibilityautostatechange", laidOut);
      cancelAnimationFrame(frame);
      this.cancelIdle?.();
      this.cancelIdle = null;
      unwatch();
      this.sizes?.disconnect();
      this.sizes = null;
      this.messages = [];
    };
  }

  /** Latest waiting message within visible + ±1 viewport band (never eagerly mounts far history). */
  private nextInIdleBand(): string | undefined {
    const viewport = this.viewport;
    if (!viewport || this.waiting.size === 0) return undefined;
    const vpRect = viewport.getBoundingClientRect();
    const vpHeight = vpRect.height || viewport.clientHeight || globalThis.innerHeight || 900;
    const minTop = vpRect.top - vpHeight;
    const maxBottom = vpRect.bottom + vpHeight;
    const entries = [...this.waiting.entries()];
    for (let i = entries.length - 1; i >= 0; i--) {
      const [id, { el }] = entries[i];
      const box = el.getBoundingClientRect();
      if (box.bottom >= minTop && box.top <= maxBottom) return id;
    }
    return undefined;
  }

  /** Pre-renders nearby waiting messages (visible + ±1 viewport), one at a time in idle slices. */
  private rest(after: number): void {
    if (this.cancelIdle) return;
    const next = () => {
      this.cancelIdle = null;
      const id = this.nextInIdleBand();
      if (id === undefined) return;
      this.drawNow(id);
      if (this.nextInIdleBand() !== undefined) this.cancelIdle = idle(next);
    };
    const timer = setTimeout(() => (this.cancelIdle = idle(next)), after);
    this.cancelIdle = () => clearTimeout(timer);
  }
}

export const LazyMessagesContext = createContext<LazyMessages | null>(null);
