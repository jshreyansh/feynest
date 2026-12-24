import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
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
  /** Optional file path to persist held cross-desk replies across restarts. */
  heldRepliesFile?: string;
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
  private readonly chatReading = new Set<string>();

  constructor(private readonly deps: WorkdeskReplyTrackerDeps) {
    this.loadHeldReplies();
  }

  private loadHeldReplies(): void {
    const file = this.deps.heldRepliesFile;
    if (!file) return;
    try {
      if (!fs.existsSync(file)) return;
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      for (const [workdeskId, items] of Object.entries(parsed)) {
        if (!Array.isArray(items)) continue;
        const clean = items.filter((v): v is string => typeof v === "string" && v.length > 0).slice(-50);
        if (clean.length > 0) this.heldRepliesByWorkdesk.set(workdeskId, clean);
      }
    } catch {
      // Corrupt or unreadable file: start clean without crashing main.
    }
  }

  private saveHeldReplies(): void {
    const file = this.deps.heldRepliesFile;
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const data: Record<string, string[]> = {};
      for (const [workdeskId, items] of this.heldRepliesByWorkdesk.entries()) {
        if (items.length > 0) data[workdeskId] = items;
      }
      const tmp = `${file}.${randomUUID()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch {
      // Best-effort persistence.
    }
  }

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
  consumeExplicitReply(fromWorkdeskId: string, toWorkdeskId: string, inReplyTo?: string, retain = false): PendingWorkdeskReply | null {
    for (const [targetManagerId, list] of this.pendingByTarget.entries()) {
      const idx = list.findIndex(
        (item) => item.toWorkdeskId === fromWorkdeskId && item.fromWorkdeskId === toWorkdeskId && (inReplyTo === undefined || item.cardId === inReplyTo),
      );
      if (idx >= 0) {
        const entry = list[idx];
        if (!retain) list.splice(idx, 1);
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
    if (this.chatReading.has(targetManagerId)) return false;
    const list = this.pendingByTarget.get(targetManagerId);
    if (!list?.length) return false;
    const head = list[0];
    const read = readAfterCard(head.cardId);
    if (!read.seenPrompt) return false;

    this.chatReading.add(targetManagerId);
    try {
      const text = read.text?.trim() ?? "";
      if (text) {
        await this.deps.onReply(head, text);
        this.untrack(targetManagerId, head.cardId);
        return true;
      }

      if (opts?.failed) {
        await this.deps.onFailure(
          head,
          opts.error?.trim() || "The partner Manager finished without replying.",
        );
        this.untrack(targetManagerId, head.cardId);
        return true;
      }

      return false;
    } finally {
      this.chatReading.delete(targetManagerId);
    }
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
          await this.deps.onFailure(
            current,
            result.reason || "Could not read a reply from this terminal Manager.",
          );
          this.untrack(targetManagerId, current.cardId);
          return true;
        }
        if (result.status === "ready") {
          const text = result.text.trim();
          if (text && text !== (current.beforeText?.trim() ?? "")) {
            await this.deps.onReply(current, text);
            this.untrack(targetManagerId, current.cardId);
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
    this.saveHeldReplies();
  }

  drainHeldReplies(fromWorkdeskId: string): string[] {
    const list = this.heldRepliesByWorkdesk.get(fromWorkdeskId);
    if (!list?.length) return [];
    this.heldRepliesByWorkdesk.delete(fromWorkdeskId);
    this.saveHeldReplies();
    return list;
  }

  pendingCount(): number {
    let total = 0;
    for (const list of this.pendingByTarget.values()) total += list.length;
    return total;
  }

  heldReplyCount(workdeskId?: string): number {
    if (workdeskId !== undefined) return this.heldRepliesByWorkdesk.get(workdeskId)?.length ?? 0;
    let total = 0;
    for (const list of this.heldRepliesByWorkdesk.values()) total += list.length;
    return total;
  }
}
