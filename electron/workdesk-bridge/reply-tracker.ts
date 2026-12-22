import type { WorkdeskMessageArtifactRef } from "../../shared/workdesk-links.js";

export interface PendingWorkdeskReply {
  cardId: string;
  fromWorkdeskId: string;
  fromLabel: string;
  toWorkdeskId: string;
  toLabel: string;
  targetManagerId: string;
  beforeText?: string;
  cwd?: string;
  sentAt: number;
}

export interface ChatReplyRead {
  seenPrompt: boolean;
  text: string | null;
}

export type PtyReplyRead =
  | { status: "ready"; text: string }
  | { status: "mid-task" }
  | { status: "no-reply" }
  | { status: "unavailable"; reason?: string };

export interface WorkdeskReplyTrackerDeps {
  onReply: (
    entry: PendingWorkdeskReply,
    reply: string,
    attachments?: WorkdeskMessageArtifactRef[],
  ) => void | Promise<void>;
  onFailure: (entry: PendingWorkdeskReply, error: string) => void | Promise<void>;
  wait?: (ms: number) => Promise<void>;
  settleMs?: number;
  maxAttempts?: number;
}

const DEFAULT_SETTLE_MS = 1_000;
const DEFAULT_MAX_ATTEMPTS = 4;

/**
 * Tracks in-flight cross-workdesk messages so the receiving Manager's final
 * reply is automatically recorded on the message card and delivered back to
 * the originating workdesk's Manager.
 */
export class WorkdeskReplyTracker {
  private readonly pendingByTarget = new Map<string, PendingWorkdeskReply[]>();
  private readonly heldRepliesByWorkdesk = new Map<string, string[]>();
  private readonly ptyReading = new Set<string>();

  constructor(private readonly deps: WorkdeskReplyTrackerDeps) {}

  track(entry: PendingWorkdeskReply): void {
    const list = this.pendingByTarget.get(entry.targetManagerId) ?? [];
    list.push({ ...entry });
    this.pendingByTarget.set(entry.targetManagerId, list);
  }

  untrack(targetManagerId: string, cardId: string): boolean {
    const list = this.pendingByTarget.get(targetManagerId);
    if (!list) return false;
    const idx = list.findIndex((item) => item.cardId === cardId);
    if (idx < 0) return false;
    list.splice(idx, 1);
    if (list.length === 0) this.pendingByTarget.delete(targetManagerId);
    return true;
  }

  hasPending(targetManagerId: string): boolean {
    return (this.pendingByTarget.get(targetManagerId)?.length ?? 0) > 0;
  }

  peek(targetManagerId: string): PendingWorkdeskReply | null {
    return this.pendingByTarget.get(targetManagerId)?.[0] ?? null;
  }

  /**
   * If a receiving Manager explicitly calls `message_workdesk_manager` back to
   * the originating workdesk while a pending request is active, consume the
   * oldest matching entry so we resolve the existing card and avoid a duplicate
   * delivery when the turn ends.
   */
  consumeExplicitReply(fromWorkdeskId: string, toWorkdeskId: string): PendingWorkdeskReply | null {
    for (const [targetManagerId, list] of this.pendingByTarget.entries()) {
      const idx = list.findIndex(
        (item) => item.toWorkdeskId === fromWorkdeskId && item.fromWorkdeskId === toWorkdeskId,
      );
      if (idx >= 0) {
        const [entry] = list.splice(idx, 1);
        if (list.length === 0) this.pendingByTarget.delete(targetManagerId);
        return entry;
      }
    }
    return null;
  }

  async onChatTurnEnded(
    targetManagerId: string,
    readAfterCard: (cardId: string) => ChatReplyRead,
    opts?: { failed?: boolean; error?: string },
  ): Promise<boolean> {
    const list = this.pendingByTarget.get(targetManagerId);
    if (!list?.length) return false;
    const head = list[0];
    const read = readAfterCard(head.cardId);
    if (!read.seenPrompt) return false;

    const text = read.text?.trim() ?? "";
    if (text) {
      list.shift();
      if (list.length === 0) this.pendingByTarget.delete(targetManagerId);
      await this.deps.onReply(head, text);
      return true;
    }

    if (opts?.failed) {
      list.shift();
      if (list.length === 0) this.pendingByTarget.delete(targetManagerId);
      await this.deps.onFailure(
        head,
        opts.error?.trim() || "The partner Manager finished without replying.",
      );
      return true;
    }

    return false;
  }

  async onPtyTurnEnded(
    targetManagerId: string,
    readReply: (entry: PendingWorkdeskReply) => PtyReplyRead,
  ): Promise<boolean> {
    if (this.ptyReading.has(targetManagerId)) return false;
    const head = this.peek(targetManagerId);
    if (!head) return false;
    this.ptyReading.add(targetManagerId);
    try {
      const wait = this.deps.wait ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
      const settleMs = this.deps.settleMs ?? DEFAULT_SETTLE_MS;
      const maxAttempts = this.deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (attempt > 0) await wait(settleMs);
        const current = this.peek(targetManagerId);
        if (!current || current.cardId !== head.cardId) return false;
        const result = readReply(current);
        if (result.status === "mid-task") return false;
        if (result.status === "unavailable") {
          this.untrack(targetManagerId, current.cardId);
          await this.deps.onFailure(
            current,
            result.reason || "Could not read a reply from this terminal Manager.",
          );
          return true;
        }
        if (result.status === "ready") {
          const text = result.text.trim();
          if (text && text !== (current.beforeText?.trim() ?? "")) {
            this.untrack(targetManagerId, current.cardId);
            await this.deps.onReply(current, text);
            return true;
          }
        }
      }
      return false;
    } finally {
      this.ptyReading.delete(targetManagerId);
    }
  }

  onTargetExited(targetManagerId: string): void {
    const list = this.pendingByTarget.get(targetManagerId);
    if (!list?.length) return;
    this.pendingByTarget.delete(targetManagerId);
    for (const entry of list) {
      void this.deps.onFailure(entry, "The partner Manager stopped before replying.");
    }
  }

  queueHeldReply(fromWorkdeskId: string, promptText: string): void {
    const list = this.heldRepliesByWorkdesk.get(fromWorkdeskId) ?? [];
    list.push(promptText);
    if (list.length > 50) list.splice(0, list.length - 50);
    this.heldRepliesByWorkdesk.set(fromWorkdeskId, list);
  }

  drainHeldReplies(fromWorkdeskId: string): string[] {
    const list = this.heldRepliesByWorkdesk.get(fromWorkdeskId);
    if (!list?.length) return [];
    this.heldRepliesByWorkdesk.delete(fromWorkdeskId);
    return list;
  }
}
