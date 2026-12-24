/**
 * Shared read/action contract for live wake visibility & held results (Phase 1).
 *
 * Used by Electron main (WakeOutbox projection), preload (`window.feynest.wakes`),
 * and Desktop/Mobile UI so finished worker outcomes surface immediately even when
 * autonomous manager delivery is held (busy, typing draft, Stop, offline, or cap).
 */

export type WakeHoldReason =
  | "stopped"
  | "busy"
  | "draft"
  | "offline"
  | "cap"
  | "queued";

export type WakeDeliveryState =
  | "ready"
  | "held"
  | "handed_over"
  | "received"
  | "expired";

export interface HeldWakeEntry {
  key: string;
  subscriberId: string;
  workdesk: string;
  source: "ask" | "task" | "watch";
  targetId?: string;
  targetName?: string;
  targetFolder?: string;
  reportPath?: string;
  delegationId?: string;
  attemptId?: string;
  summary: string;
  enqueuedAt: number;
  heldReason: WakeHoldReason;
  heldSince: number;
  tries: number;
  lastError?: string;
  /** True when user clicked Send next while subscriber was busy. */
  deliverQueued?: boolean;
}

export interface RecentWakeOutcome {
  key: string;
  subscriberId: string;
  workdesk: string;
  source: "ask" | "task" | "watch";
  targetId?: string;
  targetName?: string;
  targetFolder?: string;
  reportPath?: string;
  delegationId?: string;
  attemptId?: string;
  summary: string;
  finishedAt: number;
  deliveryState: WakeDeliveryState;
  heldReason?: WakeHoldReason;
  heldSince?: number;
  deliveredAt?: number;
  expiredAt?: number;
  promotedTaskId?: string;
}

export interface SubscriberWakeVisibility {
  subscriberId: string;
  pausedAfterStop: boolean;
  held: HeldWakeEntry[];
  recent: RecentWakeOutcome[];
}

export interface WakeVisibilitySnapshot {
  updatedAt: number;
  /** Monotonic host revision counter; beats wall-clock skew for out-of-order guards. */
  revision?: number;
  bySubscriber: Record<string, SubscriberWakeVisibility>;
}

export interface DeliverHeldWakesResult {
  ok: boolean;
  delivered: number;
  remaining: number;
  queuedForIdle?: boolean;
  detail?: string;
}

export interface PromoteWakeToTaskResult {
  ok: boolean;
  taskId?: string;
  error?: string;
}

export interface WakeLatencyStats {
  recorded: number;
  medianFinishToVisibleMs: number | null;
  medianFinishToReceivedMs: number | null;
  sweepRescues: number;
  holdsByReason: Partial<Record<WakeHoldReason, number>>;
}
