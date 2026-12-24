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
  | "received";

export interface HeldWakeEntry {
  key: string;
  subscriberId: string;
  workdesk: string;
  source: "ask" | "task" | "watch";
  targetId?: string;
  targetName?: string;
  summary: string;
  enqueuedAt: number;
  heldReason: WakeHoldReason;
  heldSince: number;
  tries: number;
  lastError?: string;
}

export interface RecentWakeOutcome {
  key: string;
  subscriberId: string;
  workdesk: string;
  source: "ask" | "task" | "watch";
  targetId?: string;
  targetName?: string;
  summary: string;
  finishedAt: number;
  deliveryState: WakeDeliveryState;
  heldReason?: WakeHoldReason;
  heldSince?: number;
  deliveredAt?: number;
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
  bySubscriber: Record<string, SubscriberWakeVisibility>;
}

export interface DeliverHeldWakesResult {
  ok: boolean;
  delivered: number;
  remaining: number;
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
