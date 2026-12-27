/**
 * Unified host-owned wake outbox (T-108 Phase 2).
 *
 * One outbox for every async wake back to a subscriber agent — tasks
 * (ManagerNotices), node watches (NodeWatches), and ask-dedupe coordination:
 * - Deduplicates per `(subscriberId, targetId, episode)` with priority
 *   `ask > task > watch`, so a single worker turn never wakes the manager twice.
 * - Coalesces bursts over a 4s window into one clean message per subscriber.
 * - Fixes Bug F: holds wakes in the host while the subscriber is busy (never
 *   pushes into volatile ACP queues and never steers Codex mid-turn for a
 *   routine completion), while the user has an unsent composer draft, or after
 *   the user pressed Stop (until the user starts their next turn).
 * - Enforces a rolling per-hour wake cap per subscriber and alerts the user if
 *   hit, preventing accidental wake storms.
 */
import fs from "node:fs";
import path from "node:path";

import { isNoticeKind, wakeKindOf, wakeTitleIn, type WakeHoldReason, type WakeVisibilitySnapshot, type HeldWakeEntry, type RecentWakeOutcome, type WakeLatencyStats, type DeliverHeldWakesResult } from "../shared/wake-visibility";

export type WakeSource = "ask" | "task" | "watch";

const SOURCE_PRIORITY: Record<WakeSource, number> = {
  ask: 3,
  task: 2,
  watch: 1,
};

/** A burst of wakes coalesces into one message per subscriber. */
export const WAKE_COALESCE_MS = 4_000;
/** Unreachable/held wakes are retried on this interval. */
export const WAKE_RETRY_MS = 30_000;
/** Pending wakes older than this are dropped. */
export const WAKE_GIVE_UP_MS = 24 * 60 * 60_000;
/** Rolling cap on delivered wakes per subscriber per hour. */
export const DEFAULT_MAX_WAKES_PER_HOUR = 60;
const HOUR_MS = 60 * 60_000;
const SENT_KEPT = 2_000;
const EPISODE_KEPT = 2_000;
const SELF_CLOSED_KEPT = 500;

export interface WakeItem {
  /** Globally unique key: the same key is never delivered twice. */
  key: string;
  /** Terminal id of the agent receiving the wake. */
  subscriberId: string;
  /** Workdesk id (used for fallback to current manager if allowed). */
  workdesk: string;
  source: WakeSource;
  /**
   * Optional `<targetId>:<episode>` key for cross-source deduplication
   * (`ask > task > watch`) on the same subscriber.
   */
  episodeKey?: string;
  /** Optional target terminal id whose completion caused this wake (cycle/echo tracking). */
  targetId?: string;
  /** Rendered line(s) for this wake. */
  text: string;
  /** Optional grouping hint for message header formatting. */
  group?: "task" | "watch";
  /** Whether a gone subscriber should fall back to the current workdesk manager (tasks: true, watches: false). */
  fallbackToManager?: boolean;
  /** Optional caller metadata (e.g. task notice record for liveness/rendering checks). */
  meta?: Record<string, unknown>;
  /** Epoch ms when enqueued. */
  at: number;
  heldReason?: WakeHoldReason;
  heldSince?: number;
  lastError?: string;
  retryAt?: number;
  tries?: number;
}

export interface WakeRecipient {
  id: string;
  name: string;
  running: boolean;
  inChat: boolean;
}

export interface WakeOutboxDeps {
  /** Resolves a subscriber terminal id to its current live state. */
  onChange?: (snapshot: WakeVisibilitySnapshot) => void;
  recipient: (terminalId: string) => Promise<WakeRecipient | null>;
  /** Current manager terminal id for a workdesk (used only when `fallbackToManager` is true). */
  manager?: (workdesk: string) => Promise<string | null>;
  /**
   * True when the subscriber shouldn't be interrupted right now (mid-turn,
   * awaiting approval, compacting, moving, or waiting to retry). Held in the
   * host until idle instead of pushing into volatile ACP queues or steering Codex.
   */
  isBusy: (terminalId: string) => boolean;
  /** True while the user is typing an unsent draft in the subscriber's composer or terminal. */
  hasDraft: (terminalId: string) => boolean;
  /** Optional liveness check before sending an item (e.g. task request still open). */
  stillValid?: (item: WakeItem) => boolean;
  /** Optional dynamic formatter for an item right before send; returning null drops it. */
  renderItem?: (item: WakeItem, recipient: WakeRecipient) => string | null;
  /** Delivers the final combined wake text to the subscriber. */
  deliver: (to: WakeRecipient, text: string, items: readonly WakeItem[]) => Promise<{ status: "delivered" | "queued" | "failed"; detail?: string }>;
  /** Called after delivery with the target terminal ids that caused this wake (prevents A↔B echo). */
  onWakeDelivered?: (subscriberId: string, targetIds: readonly string[], items: readonly WakeItem[]) => void;
  /** Called when the per-hour wake cap is hit for a subscriber so the user can be alerted. */
  onCapHit?: (subscriberId: string, detail: string) => void;
  /** Optional persistence path. */
  file?: string;
  coalesceMs?: number;
  retryMs?: number;
  giveUpMs?: number;
  maxWakesPerHour?: number;
  now: () => number;
  log?: (line: string) => void;
}

interface SavedWakeState {
  pending: WakeItem[];
  sent: string[];
}

/** Formats coalesced wakes for a subscriber cleanly. */
export function formatWakeBatch(items: readonly { text: string; group?: "task" | "watch" }[]): string {
  const unique: Array<{ text: string; group?: "task" | "watch" }> = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.text)) continue;
    seen.add(item.text);
    unique.push(item);
  }
  if (unique.length === 0) return "";
  const allTasks = unique.every((u) => u.group === "task");
  if (allTasks) {
    if (unique.length === 1) return `[Feynest] A task you handed out: ${unique[0].text}`;
    return `[Feynest] Tasks you handed out:\n${unique.map((u) => `- ${u.text}`).join("\n")}`;
  }
  const allWatches = unique.every((u) => u.group === "watch");
  if (allWatches) {
    if (unique.length === 1) return `[Feynest] ${unique[0].text}`;
    return `[Feynest] Watched updates:\n${unique.map((u) => `- ${u.text}`).join("\n")}`;
  }
  return `[Feynest] Updates:\n${unique.map((u) => `- ${u.text}`).join("\n")}`;
}

/** What a wake is about, for whoever shows it. */
function wakeFacts(item: WakeItem): Partial<Pick<HeldWakeEntry, "targetTitle" | "kind" | "taskId" | "targetFolder" | "reportPath" | "delegationId" | "attemptId">> {
  const said = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);
  const { meta } = item;
  const facts = {
    targetTitle: said(meta?.targetTitle) ?? wakeTitleIn(item.text, item.targetId),
    kind: wakeKindOf(item.key, meta?.kind),
    taskId: said((meta?.taskNotice as { task?: unknown } | undefined)?.task),
    targetFolder: said(meta?.targetFolder),
    reportPath: said(meta?.reportPath),
    delegationId: said(meta?.delegationId),
    attemptId: said(meta?.attemptId),
  };
  return Object.fromEntries(Object.entries(facts).filter(([, value]) => value !== undefined));
}

/** News that an agent closed, or of what it was doing until then: nothing to whoever closed it. */
function saysItClosed(item: Pick<WakeItem, "key" | "meta">): boolean {
  if ((item.meta?.taskNotice as { kind?: unknown } | undefined)?.kind === "stuck") return true;
  return isNoticeKind(wakeKindOf(item.key, item.meta?.kind));
}

const pairOf = (subscriberId: string, targetId: string) => `${subscriberId}|${targetId}`;

export class WakeOutbox {
  private pending: WakeItem[] = [];
  private readonly recent = new Map<string, RecentWakeOutcome[]>();
  private readonly forced = new Set<string>();
  /** Items explicitly requested for immediate delivery once a busy subscriber turns idle. */
  private readonly priorityDeliver = new Set<string>();
  private revision = 0;
  private readonly visibleLatency: number[] = [];
  private readonly receivedLatency: number[] = [];
  private readonly holdCounts: Partial<Record<WakeHoldReason, number>> = {};
  private sweepRescues = 0;

  private hold(items: readonly WakeItem[], reason: WakeHoldReason): void {
    for (const item of items) {
      if (item.heldReason !== reason) {
        item.heldSince = this.deps.now();
        this.holdCounts[reason] = (this.holdCounts[reason] ?? 0) + 1;
      }
      item.heldReason = reason;
      this.rememberOutcome(item, "held");
    }
    this.changed();
  }

  private changed(): void {
    this.revision += 1;
    this.deps.onChange?.(this.snapshot());
  }

  snapshot(subscriberId?: string): WakeVisibilitySnapshot {
    const bySubscriber: WakeVisibilitySnapshot["bySubscriber"] = {};
    const ids = new Set([...this.pending.map(i => i.subscriberId), ...this.recent.keys(), ...this.pausedAfterStop]);
    for (const id of ids) {
      if (subscriberId && id !== subscriberId) continue;
      bySubscriber[id] = {
        subscriberId: id, pausedAfterStop: this.pausedAfterStop.has(id),
        held: this.pending.filter(i => i.subscriberId === id).map(i => ({
          key: i.key, subscriberId: id, workdesk: i.workdesk, source: i.source,
          targetId: i.targetId,
          ...wakeFacts(i),
          summary: i.text, enqueuedAt: i.at,
          heldReason: this.pausedAfterStop.has(id) ? "stopped" : this.deps.isBusy(id) ? "busy" : this.deps.hasDraft(id) ? "draft" : i.heldReason ?? "queued",
          heldSince: i.heldSince ?? i.at, tries: i.tries ?? 0, lastError: i.lastError,
          ...(this.priorityDeliver.has(i.key) ? { deliverQueued: true } : {}),
        })), recent: (this.recent.get(id) ?? []).map(i => ({ ...i })),
      };
    }
    return { updatedAt: this.deps.now(), revision: this.revision, bySubscriber };
  }

  async deliverNow(subscriberId: string, key?: string): Promise<DeliverHeldWakesResult> {
    const items = this.pending.filter(i => i.subscriberId === subscriberId && (!key || i.key === key));
    if (items.length === 0) {
      return { ok: true, delivered: 0, remaining: this.pending.filter(i => i.subscriberId === subscriberId).length };
    }
    if (this.deps.isBusy(subscriberId)) {
      for (const item of items) {
        this.priorityDeliver.add(item.key);
        item.retryAt = 0;
      }
      this.changed();
      const remaining = this.pending.filter(i => i.subscriberId === subscriberId).length;
      return {
        ok: true,
        delivered: 0,
        remaining,
        queuedForIdle: true,
        detail: "Queued to deliver as soon as this turn finishes.",
      };
    }
    for (const item of items) { this.forced.add(item.key); this.priorityDeliver.add(item.key); item.retryAt = 0; }
    this.changed();
    try { await this.flush(); } finally { for (const item of items) this.forced.delete(item.key); }
    this.changed();
    const remaining = this.pending.filter(i => i.subscriberId === subscriberId).length;
    const delivered = items.filter(i => !this.pending.includes(i)).length;
    for (const item of items) {
      if (!this.pending.includes(item)) this.priorityDeliver.delete(item.key);
    }
    const stillBusy = delivered < items.length && this.deps.isBusy(subscriberId);
    return {
      ok: delivered === items.length || stillBusy,
      delivered,
      remaining,
      ...(stillBusy ? { queuedForIdle: true, detail: "Queued to deliver as soon as this turn finishes." } : {}),
    };
  }

  /** Concise list of held wakes for compaction rehydration. */
  activeSummaryForSubscriber(subscriberId: string): Array<{ key: string; source: WakeSource; targetId?: string; summary: string; heldReason: WakeHoldReason }> {
    return this.pending
      .filter(i => i.subscriberId === subscriberId)
      .map(i => ({
        key: i.key,
        source: i.source,
        targetId: i.targetId,
        summary: i.text,
        heldReason: this.pausedAfterStop.has(subscriberId)
          ? "stopped"
          : this.deps.isBusy(subscriberId)
            ? "busy"
            : this.deps.hasDraft(subscriberId)
              ? "draft"
              : i.heldReason ?? "queued",
      }));
  }

  /**
   * `subscriberId` is about to close `targetId`. The close isn't news to it,
   * so it's never told of it, however soon or late the process ends. What the
   * agent had finished before still goes, and other subscribers hear as usual.
   */
  beginClose(subscriberId: string, targetId: string): { done(): void; failed(): void } {
    const pair = pairOf(subscriberId, targetId);
    const before = new Set(this.pending);
    this.selfClosed.add(pair);
    return {
      done: () => {
        if (this.selfClosed.size > SELF_CLOSED_KEPT) this.selfClosed.delete(this.selfClosed.values().next().value!);
        // A task notice from before the close is about its work, not the close.
        const stale = (i: WakeItem) => i.subscriberId === subscriberId && i.targetId === targetId && (i.source === "watch" ? saysItClosed(i) || !before.has(i) : !before.has(i) && saysItClosed(i));
        const dropped = this.pending.filter(stale);
        if (dropped.length === 0) return;
        for (const item of dropped) {
          this.sent.add(item.key);
          this.priorityDeliver.delete(item.key);
        }
        this.pending = this.pending.filter((i) => !dropped.includes(i));
        this.save();
        this.changed();
      },
      failed: () => void this.selfClosed.delete(pair),
    };
  }

  /** An agent this subscriber closed is there again: its news counts. */
  reopened(subscriberId: string, targetId: string): void {
    this.selfClosed.delete(pairOf(subscriberId, targetId));
  }

  dismiss(subscriberId: string, key: string): void {
    if (!this.pending.some(i => i.subscriberId === subscriberId && i.key === key) && !this.recent.get(subscriberId)?.some(i => i.key === key)) return;
    this.pending = this.pending.filter(i => i.subscriberId !== subscriberId || i.key !== key);
    this.priorityDeliver.delete(key);
    this.sent.add(key); this.save(); this.changed();
  }

  markPromoted(subscriberId: string, key: string, taskId: string): void {
    const outcome = this.recent.get(subscriberId)?.find(i => i.key === key);
    if (outcome) outcome.promotedTaskId = taskId;
    const item = this.pending.find(i => i.subscriberId === subscriberId && i.key === key);
    if (item && !outcome) this.rememberOutcome(item, "held", taskId);
    this.changed();
  }

  stats(): WakeLatencyStats {
    const median = (values: number[]) => { const sorted = [...values].sort((a,b) => a-b); const n = sorted.length; return n ? (sorted[Math.floor((n-1)/2)] + sorted[Math.floor(n/2)]) / 2 : null; };
    return { recorded: this.visibleLatency.length, medianFinishToVisibleMs: median(this.visibleLatency), medianFinishToReceivedMs: median(this.receivedLatency), sweepRescues: this.sweepRescues, holdsByReason: { ...this.holdCounts } };
  }

  private rememberOutcome(item: WakeItem, deliveryState: RecentWakeOutcome["deliveryState"], promotedTaskId?: string): void {
    const list = this.recent.get(item.subscriberId) ?? [];
    const previous = list.find(i => i.key === item.key);
    const outcome: RecentWakeOutcome = {
      key: item.key,
      subscriberId: item.subscriberId,
      workdesk: item.workdesk,
      source: item.source,
      targetId: item.targetId,
      ...wakeFacts(item),
      summary: item.text,
      finishedAt: item.at,
      deliveryState,
      heldReason: deliveryState === "handed_over" ? "queued" : deliveryState === "held" ? item.heldReason : undefined,
      heldSince: deliveryState === "held" ? item.heldSince : deliveryState === "handed_over" ? this.deps.now() : undefined,
      promotedTaskId: promotedTaskId ?? previous?.promotedTaskId,
      ...(deliveryState === "received" ? { deliveredAt: this.deps.now() } : {}),
      ...(deliveryState === "expired" ? { expiredAt: this.deps.now() } : {}),
    };
    this.recent.set(item.subscriberId, [outcome, ...list.filter(i => i.key !== item.key)].slice(0,20));
  }

  /** `subscriber|target`: agents the subscriber closed itself. */
  private readonly selfClosed = new Set<string>();
  private readonly sent = new Set<string>();
  /** Highest-priority source that handled `(subscriberId|episodeKey)`. */
  private readonly handledEpisodes = new Map<string, WakeSource>();
  /** Subscribers paused after user pressed Stop; resumes on next user turn. */
  private readonly pausedAfterStop = new Set<string>();
  /** Delivered wake timestamps per subscriber for the rolling 1-hour cap. */
  private readonly deliveredAt = new Map<string, number[]>();
  /** Subscribers we already alerted about hitting the hourly cap in this window. */
  private readonly capAlertedAt = new Map<string, number>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private sweeper: ReturnType<typeof setInterval> | null = null;
  private flushing: Promise<void> | null = null;
  private flushAgain = false;

  constructor(private readonly deps: WakeOutboxDeps) {
    this.load();
  }

  private coalesceMs(): number {
    return this.deps.coalesceMs ?? WAKE_COALESCE_MS;
  }

  private retryMs(): number {
    return this.deps.retryMs ?? WAKE_RETRY_MS;
  }

  private giveUpMs(): number {
    return this.deps.giveUpMs ?? WAKE_GIVE_UP_MS;
  }

  private maxPerHour(): number {
    return this.deps.maxWakesPerHour ?? DEFAULT_MAX_WAKES_PER_HOUR;
  }

  start(): void {
    this.sweeper ??= setInterval(() => void this.flush(true), this.retryMs());
    this.sweeper.unref?.();
    if (this.pending.length > 0) this.schedule();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    if (this.sweeper) clearInterval(this.sweeper);
    this.timer = null;
    this.sweeper = null;
  }

  /**
   * Records that `(subscriberId, episodeKey)` was already handled by `source`
   * (for example, an `ask` answer or a `task` notice). Drops any lower-priority
   * pending wakes for the same subscriber + episode, and prevents future
   * lower-priority wakes for it.
   */
  recordHandledEpisode(subscriberId: string, episodeKey: string, source: WakeSource): void {
    const composite = `${subscriberId}|${episodeKey}`;
    const existing = this.handledEpisodes.get(composite);
    if (existing && SOURCE_PRIORITY[existing] >= SOURCE_PRIORITY[source]) return;
    this.handledEpisodes.set(composite, source);
    if (this.handledEpisodes.size > EPISODE_KEPT) {
      const oldest = this.handledEpisodes.keys().next().value;
      if (oldest !== undefined) this.handledEpisodes.delete(oldest);
    }
    const before = this.pending.length;
    this.pending = this.pending.filter((item) => {
      if (item.subscriberId !== subscriberId || item.episodeKey !== episodeKey) return true;
      if (SOURCE_PRIORITY[item.source] < SOURCE_PRIORITY[source]) {
        this.sent.add(item.key);
        return false;
      }
      return true;
    });
    if (this.pending.length !== before) this.save();
  }

  /** Enqueues a wake item. Returns false if duplicate or superseded by a higher-priority source. */
  enqueue(item: Omit<WakeItem, "at"> & { at?: number }): boolean {
    if (this.sent.has(item.key) || this.pending.some((p) => p.key === item.key)) return false;
    if (item.targetId && this.selfClosed.has(pairOf(item.subscriberId, item.targetId)) && saysItClosed(item)) {
      this.sent.add(item.key);
      this.save();
      return false;
    }
    if (item.episodeKey) {
      const composite = `${item.subscriberId}|${item.episodeKey}`;
      const existing = this.handledEpisodes.get(composite);
      if (existing && SOURCE_PRIORITY[existing] > SOURCE_PRIORITY[item.source]) {
        this.sent.add(item.key);
        return false;
      }
      // Drop any pending lower-priority wake for the same subscriber + episode.
      this.pending = this.pending.filter((p) => {
        if (p.subscriberId !== item.subscriberId || p.episodeKey !== item.episodeKey) return true;
        if (SOURCE_PRIORITY[p.source] < SOURCE_PRIORITY[item.source]) {
          this.sent.add(p.key);
          return false;
        }
        return true;
      });
      // Also suppress equal-priority duplicate on same episode if already pending from same source.
      if (this.pending.some((p) => p.subscriberId === item.subscriberId && p.episodeKey === item.episodeKey && SOURCE_PRIORITY[p.source] >= SOURCE_PRIORITY[item.source])) {
        this.sent.add(item.key);
        return false;
      }
    }
    const full: WakeItem = { ...item, at: item.at ?? this.deps.now() };
    this.pending.push(full);
    this.visibleLatency.push(Math.max(0, this.deps.now() - full.at));
    this.rememberOutcome(full, "ready");
    this.changed();
    this.save();
    this.schedule();
    return true;
  }

  /** User pressed Stop on this subscriber: hold wakes until the user sends their next turn. */
  onSubscriberInterrupted(terminalId: string): void {
    this.pausedAfterStop.add(terminalId);
    this.changed();
  }

  /** User sent a new message / started a turn on this subscriber: lifts Stop pause. */
  onSubscriberUserTurn(terminalId: string): void {
    this.pausedAfterStop.delete(terminalId);
    this.changed();
  }

  /** True if wakes for this subscriber are paused waiting for the user's next turn after Stop. */
  isPausedAfterStop(terminalId: string): boolean {
    return this.pausedAfterStop.has(terminalId);
  }

  /** Subscriber became idle or cleared its composer draft: try delivering held wakes now. */
  pokeSubscriber(terminalId: string): void {
    const subscriberItems = this.pending.filter((item) => item.subscriberId === terminalId);
    if (subscriberItems.length === 0) return;
    const hasPriority = subscriberItems.some((item) => this.priorityDeliver.has(item.key));
    if (!hasPriority && this.pausedAfterStop.has(terminalId)) return;
    if (this.deps.isBusy(terminalId)) return;
    if (!hasPriority && this.deps.hasDraft(terminalId)) return;
    // Clear retryAt for held items of this subscriber so flush picks them up immediately
    // once their coalesce window has elapsed (or immediately for priority items).
    const now = this.deps.now();
    for (const item of subscriberItems) {
      if (this.priorityDeliver.has(item.key) || (item.retryAt !== undefined && now - item.at >= this.coalesceMs() - 50)) {
        item.retryAt = undefined;
      }
    }
    void this.flush();
  }

  /** Subscriber closed permanently: drop non-fallback wakes for it. */
  forgetSubscriber(terminalId: string): void {
    this.pausedAfterStop.delete(terminalId);
    this.changed();
    const before = this.pending.length;
    this.pending = this.pending.filter((item) => item.subscriberId !== terminalId || item.fallbackToManager);
    if (this.pending.length !== before) this.save();
  }

  waiting(subscriberId?: string): readonly WakeItem[] {
    return subscriberId ? this.pending.filter((item) => item.subscriberId === subscriberId) : this.pending;
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.coalesceMs());
    this.timer.unref?.();
  }

  flush(fromSweep = false): Promise<void> {
    if (this.flushing) {
      this.flushAgain = true;
      return this.flushing;
    }
    const run = async () => {
      do {
        this.flushAgain = false;
        await this.doFlush(fromSweep);
      } while (this.flushAgain);
    };
    this.flushing = run().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private withinHourlyCap(subscriberId: string, now: number): boolean {
    const cutoff = now - HOUR_MS;
    const recent = (this.deliveredAt.get(subscriberId) ?? []).filter((ts) => ts > cutoff);
    if (recent.length > 0) this.deliveredAt.set(subscriberId, recent);
    else this.deliveredAt.delete(subscriberId);
    return recent.length < this.maxPerHour();
  }

  private recordDeliveryTimestamp(subscriberId: string, now: number): void {
    const cutoff = now - HOUR_MS;
    const recent = (this.deliveredAt.get(subscriberId) ?? []).filter((ts) => ts > cutoff);
    recent.push(now);
    this.deliveredAt.set(subscriberId, recent);
  }

  private async resolveRecipient(subscriberId: string, workdesk: string, allowManagerFallback: boolean): Promise<WakeRecipient | null> {
    const direct = await this.deps.recipient(subscriberId).catch(() => null);
    if (direct?.running) return direct;
    if (!allowManagerFallback || !this.deps.manager) return null;
    const managerId = await this.deps.manager(workdesk).catch(() => null);
    if (!managerId || managerId === subscriberId) return null;
    const manager = await this.deps.recipient(managerId).catch(() => null);
    return manager?.running ? manager : null;
  }

  private async doFlush(fromSweep = false): Promise<void> {
    const now = this.deps.now();
    const coalesce = this.coalesceMs();
    const giveUp = this.giveUpMs();

    // Prune stale, expired, or superseded items first.
    const keep: WakeItem[] = [];
    for (const item of this.pending) {
      if (now - item.at > giveUp) {
        this.priorityDeliver.delete(item.key);
        this.sent.add(item.key);
        this.rememberOutcome(item, "expired");
        this.deps.log?.(`[wake-outbox] expired after 24h without delivery: ${item.key}`);
        continue;
      }
      if (item.episodeKey) {
        const handled = this.handledEpisodes.get(`${item.subscriberId}|${item.episodeKey}`);
        if (handled && SOURCE_PRIORITY[handled] > SOURCE_PRIORITY[item.source]) {
          this.priorityDeliver.delete(item.key);
          this.sent.add(item.key);
          continue;
        }
      }
      if (this.deps.stillValid && !this.deps.stillValid(item)) {
        this.priorityDeliver.delete(item.key);
        this.sent.add(item.key);
        continue;
      }
      keep.push(item);
    }
    this.pending = keep;

    const isForcedOrPriority = (key: string) => this.forced.has(key) || this.priorityDeliver.has(key);
    const forcedSubscribers = new Set(keep.filter(i => isForcedOrPriority(i.key)).map(i => i.subscriberId));
    const due = keep.filter((item) => isForcedOrPriority(item.key) || (!forcedSubscribers.has(item.subscriberId) && now - item.at >= coalesce - 50 && (item.retryAt ?? 0) <= now));
    const bySubscriber = new Map<string, WakeItem[]>();
    for (const item of due) {
      const list = bySubscriber.get(item.subscriberId);
      if (list) list.push(item);
      else bySubscriber.set(item.subscriberId, [item]);
    }

    for (const [subscriberId, batch] of bySubscriber) {
      const allowFallback = batch.some((item) => item.fallbackToManager);
      const to = await this.resolveRecipient(subscriberId, batch[0].workdesk, allowFallback);
      if (!to) {
        this.hold(batch, "offline");
        this.defer(batch, now, "recipient unavailable");
        continue;
      }
      // If fallback resolved to a different manager, keep only fallback-eligible items for it.
      const eligible = to.id === subscriberId ? batch : batch.filter((item) => item.fallbackToManager);
      if (eligible.length === 0) {
        this.defer(batch, now, "subscriber offline");
        continue;
      }

      // Hold in host if paused after user Stop, busy (mid-turn / awaiting approval), or user has an active draft.
      const force = eligible.some(i => isForcedOrPriority(i.key));
      if (!force && this.pausedAfterStop.has(to.id)) {
        this.hold(eligible, "stopped");
        this.deps.log?.(`[wake-outbox] holding ${eligible.length} wake(s) for ${to.name} (${to.id}): paused after Stop`);
        continue;
      }
      if (this.deps.isBusy(to.id)) {
        this.hold(eligible, "busy");
        this.deps.log?.(`[wake-outbox] holding ${eligible.length} wake(s) for ${to.name} (${to.id}): busy`);
        continue;
      }
      if (!force && this.deps.hasDraft(to.id) && (!to.inChat || eligible.some(i => i.heldReason !== "draft" || now - (i.heldSince ?? now) < 60_000))) {
        this.hold(eligible, "draft");
        this.deps.log?.(`[wake-outbox] holding ${eligible.length} wake(s) for ${to.name} (${to.id}): user typing draft`);
        continue;
      }

      // Per-hour wake rate cap.
      if (!force && !this.withinHourlyCap(to.id, now)) {
        this.hold(eligible, "cap");
        const lastAlert = this.capAlertedAt.get(to.id);
        if (lastAlert === undefined || now - lastAlert >= HOUR_MS) {
          this.capAlertedAt.set(to.id, now);
          const detail = `${to.name} reached the safety limit of ${this.maxPerHour()} automatic wakes in one hour; further wakes are held.`;
          this.deps.log?.(`[wake-outbox] ${detail}`);
          this.deps.onCapHit?.(to.id, detail);
        }
        this.defer(eligible, now, "hourly wake cap reached");
        continue;
      }

      // Render lines and drop any that no longer apply to this recipient.
      const rendered: Array<{ item: WakeItem; text: string; group?: "task" | "watch" }> = [];
      const dropped: WakeItem[] = [];
      for (const item of eligible) {
        const line = this.deps.renderItem ? this.deps.renderItem(item, to) : item.text;
        if (line === null || !line.trim()) {
          dropped.push(item);
        } else {
          rendered.push({ item, text: line, group: item.group });
        }
      }
      for (const d of dropped) this.sent.add(d.key);
      if (dropped.length > 0) {
        const dropSet = new Set(dropped);
        this.pending = this.pending.filter((p) => !dropSet.has(p));
      }
      if (rendered.length === 0) continue;

      const text = formatWakeBatch(rendered);
      const sentItems = rendered.map((r) => r.item);
      const result = await this.deps
        .deliver(to, text, sentItems)
        .catch((err: unknown) => ({ status: "failed" as const, detail: err instanceof Error ? err.message : String(err) }));
      if (result.status === "failed") {
        for (const item of sentItems) item.lastError = result.detail;
        this.defer(sentItems, now, result.detail);
        continue;
      }

      if (fromSweep) this.sweepRescues += sentItems.length;
      for (const item of sentItems) {
        this.rememberOutcome(item, result.status === "queued" ? "handed_over" : "received");
        if (result.status === "delivered") this.receivedLatency.push(Math.max(0, now - item.at));
      }
      this.recordDeliveryTimestamp(to.id, now);
      this.deps.log?.(`[wake-outbox] told ${to.name} (${to.id}): ${sentItems.map((i) => i.key).join(", ")}`);
      const targetIds = [...new Set(sentItems.map((i) => i.targetId).filter((id): id is string => typeof id === "string" && id.length > 0))];
      for (const item of sentItems) {
        this.priorityDeliver.delete(item.key);
        this.sent.add(item.key);
        if (result.status === "delivered" && item.episodeKey) {
          this.recordHandledEpisode(to.id, item.episodeKey, item.source);
          if (to.id !== item.subscriberId) this.recordHandledEpisode(item.subscriberId, item.episodeKey, item.source);
        }
      }
      const sentSet = new Set(sentItems);
      this.pending = this.pending.filter((p) => !sentSet.has(p));
      if (result.status === "delivered" && targetIds.length > 0) {
        this.deps.onWakeDelivered?.(to.id, targetIds, sentItems);
      }
    }

    this.save();
    this.changed();
    if (this.pending.some((item) => item.retryAt === undefined && now - item.at < coalesce - 50)) {
      this.schedule();
    }
  }

  private defer(items: readonly WakeItem[], now: number, why?: string): void {
    for (const item of items) {
      item.tries = (item.tries ?? 0) + 1;
      item.retryAt = now + this.retryMs();
    }
    this.deps.log?.(`[wake-outbox] deferred${why ? ` (${why})` : ""}: ${items.map((i) => i.key).join(", ")}`);
  }

  private load(): void {
    if (!this.deps.file) return;
    try {
      const saved = JSON.parse(fs.readFileSync(this.deps.file, "utf8")) as Partial<SavedWakeState>;
      this.pending = Array.isArray(saved.pending) ? saved.pending.filter((i) => i && typeof i.key === "string" && typeof i.subscriberId === "string") : [];
      for (const k of Array.isArray(saved.sent) ? saved.sent : []) if (typeof k === "string") this.sent.add(k);
    } catch {
      // None yet or unreadable: start empty.
    }
  }

  private save(): void {
    if (!this.deps.file) return;
    const sent = [...this.sent].slice(-SENT_KEPT);
    if (sent.length < this.sent.size) {
      this.sent.clear();
      for (const k of sent) this.sent.add(k);
    }
    try {
      fs.mkdirSync(path.dirname(this.deps.file), { recursive: true });
      const tmp = `${this.deps.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ pending: this.pending, sent } satisfies SavedWakeState), { mode: 0o600 });
      fs.renameSync(tmp, this.deps.file);
    } catch (err) {
      this.deps.log?.(`[wake-outbox] couldn't save: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
