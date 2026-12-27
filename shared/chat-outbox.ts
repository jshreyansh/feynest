import type { ChatAttachment } from "./chat-events";

/**
 * Messages the main process accepted for a chat and hasn't handed to the
 * agent yet (T-147). Desktop and the phone both send into it and both show
 * it; it is saved before a send is answered, so an accepted message survives
 * Stop, a crash and a restart. The rules here are pure, tested without
 * a process.
 */
export interface ChatQueuedMessage {
  /** The id the message keeps once it is in the conversation. */
  id: string;
  text: string;
  /** ISO, when it was accepted. */
  at: string;
  attachments?: ChatAttachment[];
  /** `next`: as soon as the agent can read it. `after`: when the turn is over, though it could steer it. */
  when: "next" | "after";
  /**
   * Why it waits for the person rather than the agent. `unconfirmed`: it was
   * handed over just before the agent went away and nothing shows it was read.
   * `failed`: a file it carries is gone.
   */
  held?: "unconfirmed" | "failed";
}

export interface ChatQueue {
  items: ChatQueuedMessage[];
  /** The last turn was stopped or failed: what waits is left to the person until a turn goes through. */
  paused?: "stopped" | "failed";
  /** Out of usage: it all waits until then (ISO). */
  waitUntil?: string;
}

export const EMPTY_QUEUE: ChatQueue = { items: [] };

/** How many messages one chat may have waiting; past it a send is refused, never dropped. */
export const MAX_QUEUED = 50;

/** An id the sender made up for its message, so sending it again after a lost answer doesn't say it twice. */
export const MESSAGE_ID = /^[A-Za-z0-9_-]{6,64}$/;

/**
 * What a queued message's receipt says: honest about what is known. Saved and
 * next in line, saved for after this turn, saved but waiting for the person,
 * or unclear whether it was read.
 */
export type QueueReceipt = "next" | "after" | "limit" | "paused" | "unconfirmed" | "failed";

export function queueReceipt(queue: ChatQueue, item: ChatQueuedMessage): QueueReceipt {
  if (item.held) return item.held;
  if (queue.waitUntil) return "limit";
  if (queue.paused) return "paused";
  return item.when;
}

/**
 * Whether what waits may go now: the agent is free, nothing is being asked
 * (sent then, it would be taken as the answer), the last turn wasn't stopped
 * or failed, and no usage limit holds it unless the wait for it is over.
 */
export function mayRelease(input: {
  running: boolean;
  asking: boolean;
  retrying: boolean;
  limited: boolean;
  paused: boolean;
  waitUntil: string | null;
  now: number;
}): boolean {
  if (input.running || input.asking || input.retrying) return false;
  if (input.waitUntil) return input.now >= Date.parse(input.waitUntil);
  return !input.limited && !input.paused;
}
