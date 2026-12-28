import type { ChatEvent } from "./chat-events";

export interface ChatEventItem {
  terminalId: string;
  event: ChatEvent;
  /** Which group it was sent in, counted over all chats. */
  seq?: number;
}

/** At most this often does the window hear about text and tool calls: 10 times a second, over all chats together. */
export const CHAT_BATCH_MS = 100;

/** What a turn makes many of. Anything else (a permission, a question, the turn's end, your message) goes at once. */
const CAN_WAIT = new Set<ChatEvent["kind"]>(["text_delta", "thinking_delta", "tool_input_delta", "block_start", "block_done", "tool_result", "subagent_activity", "usage", "context"]);

/** Two pieces of the same block as one, or null when they aren't that. */
function joined(a: ChatEvent, b: ChatEvent): ChatEvent | null {
  if (a.kind === "text_delta" && b.kind === "text_delta" && a.key === b.key) return { ...a, text: a.text + b.text };
  if (a.kind === "thinking_delta" && b.kind === "thinking_delta" && a.key === b.key) return { ...a, text: a.text + b.text };
  if (a.kind === "tool_input_delta" && b.kind === "tool_input_delta" && a.key === b.key) return { ...a, json: a.json + b.json };
  return null;
}

/**
 * Sends chat events to the window in groups, in the order they came.
 *
 * Sent one by one, three agents writing made the window draw 90 times a
 * second; it fell behind and stopped answering for seconds (T-154). The first
 * piece after a pause goes at once, so a reply still starts right away.
 *
 * Whoever hands the window a chat's whole record must `flush()` first and send
 * `sent` along: a group and a record can overtake each other on the way, and
 * the number tells the window which groups the record already holds.
 */
export class ChatEventBatcher {
  private held: ChatEventItem[] = [];
  /** Where each chat's latest held event is: only that one may be joined, so order holds. */
  private readonly latest = new Map<string, number>();
  private readonly closed = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private sentAt = Number.NEGATIVE_INFINITY;
  /** The number of the latest group sent. */
  sent = 0;

  constructor(
    private readonly send: (items: ChatEventItem[]) => void,
    private readonly now: () => number = () => performance.now(),
  ) {}

  push(terminalId: string, event: ChatEvent): void {
    if (this.closed.has(terminalId)) return;
    const at = this.latest.get(terminalId);
    const both = at === undefined ? null : joined(this.held[at].event, event);
    if (at !== undefined && both) this.held[at] = { terminalId, event: both };
    else {
      this.latest.set(terminalId, this.held.length);
      this.held.push({ terminalId, event });
    }
    const wait = this.sentAt + CHAT_BATCH_MS - this.now();
    if (!CAN_WAIT.has(event.kind) || wait <= 0) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), wait);
  }

  /**
   * Runs `closing` for a chat whose tile is gone, and sends nothing of what it
   * held or says as it stops: the window has dropped that chat, and any event
   * would bring its record back for good.
   */
  forget(terminalId: string, closing: () => void): void {
    this.held = this.held.filter((item) => item.terminalId !== terminalId);
    // The others' places moved: they go now, which starts the list again.
    this.latest.clear();
    this.flush();
    this.closed.add(terminalId);
    try {
      closing();
    } finally {
      this.closed.delete(terminalId);
    }
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.held.length === 0) return;
    const items = this.held;
    this.held = [];
    this.latest.clear();
    this.sentAt = this.now();
    const seq = ++this.sent;
    this.send(items.map((item) => ({ ...item, seq })));
  }
}
