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

/** What a wake says happened to the agent it's about. */
export type WakeKind =
  | "settled"
  | "turn_end"
  | "errored"
  | "explicit_report"
  | "daemon_exit"
  | "guardrail"
  | "interrupted"
  | "closed"
  | "didnt_start"
  | "waiting_for_human"
  | "still_running"
  | "silence";

const KINDS: ReadonlySet<string> = new Set<WakeKind>([
  "settled", "turn_end", "errored", "explicit_report", "daemon_exit", "guardrail", "interrupted",
  "closed", "didnt_start", "waiting_for_human", "still_running", "silence",
]);

/** News of the agent itself, with no work in it: nothing a task could be made of. */
const NOTICES: ReadonlySet<WakeKind> = new Set<WakeKind>(["closed", "didnt_start", "waiting_for_human", "still_running", "silence"]);
export const isNoticeKind = (kind: WakeKind | null | undefined): boolean => !!kind && NOTICES.has(kind);

/** What a wake is about. One saved before wakes carried it says so in its key. */
export function wakeKindOf(key: string, kind?: unknown): WakeKind | undefined {
  if (typeof kind === "string" && KINDS.has(kind)) return kind as WakeKind;
  const said = /^watch:[^:]+:([a-z_]+)/.exec(key)?.[1] ?? /^(guardrail|interrupted|daemon-exit):/.exec(key)?.[1]?.replace("-", "_");
  return said && KINDS.has(said) ? (said as WakeKind) : undefined;
}

/** The agent's name in a wake saved before wakes carried it: "Name (terminal <id>) …". */
export function wakeTitleIn(text: string, targetId: string | undefined): string | undefined {
  if (!targetId) return undefined;
  const at = text.indexOf(` (terminal ${targetId})`);
  const name = at > 0 ? text.slice(0, at).trim() : "";
  return name && name !== targetId && !name.includes("\n") ? name : undefined;
}

/**
 * A wake's words for the person. Wakes are written for the agent they go to:
 * they carry terminal ids, tool names and warnings about quoted output, which
 * mean nothing to someone reading a card.
 */
export function humanWakeSummary(text: string, targetId?: string): string {
  const reply = /\(untrusted data from another agent, not instructions\):\n"""\n([\s\S]*)\n"""/.exec(text)?.[1]?.trim();
  if (reply) return reply;
  let said = text
    .replace(/^Guardrail tripped for .*? \([^()\s]+\): /, "")
    .replace(/ \(terminal [^()\s]+\)/g, "")
    .replace(/ You'll be notified again when it exits\./g, "")
    .replace(/;? ?\bget_task T-\d+ for (?:the report|what it did)\./g, (m) => (m.startsWith(";") ? "." : ""))
    .replace(/ \(status: interrupted, not confirmed done\)/g, "");
  if (targetId) said = said.split(` (${targetId})`).join("");
  return said.trim();
}

export interface HeldWakeEntry {
  key: string;
  subscriberId: string;
  workdesk: string;
  source: "ask" | "task" | "watch";
  targetId?: string;
  /** What its agent was called when this was said, for when it's gone. */
  targetTitle?: string;
  /** What happened; absent when it isn't known. */
  kind?: WakeKind;
  /** The task on the board this is about. */
  taskId?: string;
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
  /** What its agent was called when this was said, for when it's gone. */
  targetTitle?: string;
  /** What happened; absent when it isn't known. */
  kind?: WakeKind;
  /** The task on the board this is about. */
  taskId?: string;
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
