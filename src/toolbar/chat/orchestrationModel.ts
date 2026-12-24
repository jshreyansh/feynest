import type { DelegationRecord, DelegationState } from "../../../shared/delegation";
import type { HeldWakeEntry, RecentWakeOutcome, SubscriberWakeVisibility, WakeHoldReason } from "../../../shared/wake-visibility";
import { wakeActionId } from "../../stores/wakeVisibilityStore";

/**
 * What the orchestration bar says about the work a chat handed out: each
 * finished result once, with how far its news has come, and one line for
 * all of it.
 */

export type ResultState =
  /** On its way to the agent that asked. */
  | "telling"
  /** Waiting on something, named by `reason`. */
  | "held"
  /** The agent has it. */
  | "received"
  /** Timed out after 24h without delivery. */
  | "expired";

export interface DelegationResult {
  key: string;
  targetId: string | null;
  /** What finished, in Feynest's words, on one line. */
  summary: string;
  state: ResultState;
  reason: WakeHoldReason | null;
  /** True when user clicked Send next while the subscriber was busy. */
  deliverQueued?: boolean;
  /** When it was held, was delivered or finished: what its age counts from. */
  since: number;
  finishedAt: number;
  promotedTaskId: string | null;
  /** Nothing on the board stands for it yet, so it can become a task. */
  canPromote: boolean;
}

/** A delivered result stays in the bar this long, and in the thread for the shorter while. */
export const RECENT_MS = 10 * 60_000;
export const INLINE_RECENT_MS = 2 * 60_000;

/** The reason said first when several results wait on different things: what the person can act on leads. */
const REASON_ORDER: readonly WakeHoldReason[] = ["stopped", "draft", "offline", "cap", "queued", "busy"];

const oneLine = (text: string): string =>
  text
    .replace(/\s*[\u2013\u2014]\s*/g, ", ")
    .replace(/\s+/g, " ")
    .trim();

function heldResult(h: HeldWakeEntry, promotedTaskId: string | null): DelegationResult {
  // Just finished, being sent: not waiting on anything yet.
  const telling = h.heldReason === "queued" && h.tries === 0 && !h.lastError;
  return {
    key: h.key,
    targetId: h.targetId ?? null,
    summary: oneLine(h.summary),
    state: telling ? "telling" : "held",
    reason: telling ? null : h.heldReason,
    ...(h.deliverQueued ? { deliverQueued: true } : {}),
    since: h.heldSince,
    finishedAt: h.enqueuedAt,
    promotedTaskId,
    canPromote: h.source !== "task" && promotedTaskId === null,
  };
}

function recentResult(r: RecentWakeOutcome): DelegationResult {
  const state: ResultState =
    r.deliveryState === "received"
      ? "received"
      : r.deliveryState === "expired"
        ? "expired"
        : "telling";
  return {
    key: r.key,
    targetId: r.targetId ?? null,
    summary: oneLine(r.summary),
    state,
    reason: null,
    since: r.deliveredAt ?? r.expiredAt ?? r.finishedAt,
    finishedAt: r.finishedAt,
    promotedTaskId: r.promotedTaskId ?? null,
    canPromote: r.source !== "task" && !r.promotedTaskId,
  };
}

/**
 * A chat's results, waiting ones first, then the newest. A result is in both
 * lists while it waits: the held one says why. One that was never handed over
 * and no longer waits was dismissed, or said by a better notice: it's gone.
 */
export function delegationResults(wakes: SubscriberWakeVisibility, hidden: Readonly<Record<string, true>>, now: number, recentMs = RECENT_MS): DelegationResult[] {
  const promoted = new Map(wakes.recent.map((r) => [r.key, r.promotedTaskId ?? null]));
  const waiting = wakes.held.map((h) => heldResult(h, promoted.get(h.key) ?? null)).sort((a, b) => a.since - b.since);
  const heldKeys = new Set(waiting.map((w) => w.key));
  const told = wakes.recent
    .filter((r) => !heldKeys.has(r.key) && (r.deliveryState === "handed_over" || r.deliveryState === "received" || r.deliveryState === "expired"))
    .filter((r) => !hidden[wakeActionId(r.subscriberId, r.key)])
    .map(recentResult)
    .filter((r) => now - r.since < recentMs)
    .sort((a, b) => b.since - a.since);
  return [...waiting, ...told];
}

export interface BarSummary {
  /** What the line is about: results that wait, results on their way or there, only agents at work, or only work that ended without a result. */
  kind: "held" | "telling" | "received" | "working" | "ended";
  /** Results of that kind. */
  count: number;
  reason: WakeHoldReason | null;
  /** How long the longest of them has waited. */
  waitedMs: number;
  working: number;
}

/** The bar's one line, or null when there's nothing to say. */
export function barSummary(results: readonly DelegationResult[], working: number, now: number, ended = 0): BarSummary | null {
  const held = results.filter((r) => r.state === "held");
  if (held.length > 0) {
    const reason = REASON_ORDER.find((x) => held.some((r) => r.reason === x)) ?? null;
    const oldest = Math.min(...held.map((r) => r.since));
    return { kind: "held", count: held.length, reason, waitedMs: Math.max(0, now - oldest), working };
  }
  for (const kind of ["telling", "received"] as const) {
    const count = results.filter((r) => r.state === kind).length;
    if (count > 0) return { kind, count, reason: null, waitedMs: 0, working };
  }
  if (working > 0) return { kind: "working", count: 0, reason: null, waitedMs: 0, working };
  return ended > 0 ? { kind: "ended", count: ended, reason: null, waitedMs: 0, working } : null;
}

const OPEN_STATES: ReadonlySet<DelegationState> = new Set<DelegationState>(["queued", "running", "waiting_human"]);

export interface DelegationRows {
  /** The open delegation to cancel for each agent, by terminal id. */
  openByTarget: ReadonlyMap<string, DelegationRecord>;
  /** Open work whose agent isn't among the workers already listed. */
  open: DelegationRecord[];
  /** Work that ended lately with no result in the list, such as a cancelled one. */
  ended: DelegationRecord[];
}

/** A chat's delegations, less what its workers and results already say: each agent is listed once. */
export function delegationRows(
  records: readonly DelegationRecord[],
  workerIds: ReadonlySet<string>,
  results: readonly DelegationResult[],
  now: number,
  recentMs = RECENT_MS,
): DelegationRows {
  const newest = [...records].sort((a, b) => b.updatedAt - a.updatedAt);
  const openByTarget = new Map<string, DelegationRecord>();
  for (const r of newest) if (OPEN_STATES.has(r.state) && !openByTarget.has(r.targetId)) openByTarget.set(r.targetId, r);
  const told = new Set(results.map((r) => r.targetId));
  const seen = new Set<string>();
  const ended = newest.filter((r) => {
    if (OPEN_STATES.has(r.state) || now - (r.completedAt ?? r.updatedAt) >= recentMs) return false;
    if (openByTarget.has(r.targetId) || workerIds.has(r.targetId) || told.has(r.targetId) || seen.has(r.targetId)) return false;
    seen.add(r.targetId);
    return true;
  });
  return { openByTarget, open: [...openByTarget.values()].filter((r) => !workerIds.has(r.targetId)), ended };
}

/** 4m, 2h, 3d; null under a minute. */
export function shortAge(ms: number): string | null {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return null;
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}
