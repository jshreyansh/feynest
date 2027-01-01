/**
 * Moves delegations along as their workers do (electron/delegation-store.ts
 * keeps them). A worker that finishes its turn with nothing left running has
 * completed its delegation, though its process stays open for more. Being
 * stopped, by a limit or by whoever delegated, reaches the worker itself: the
 * record is closed first, so nothing the worker still says can reopen it.
 */
import { isSettled, type AgentActivity } from "../shared/agent-activity";
import type { DelegationRecord, GuardrailTrip, RestartReconcileSummary } from "../shared/delegation";
import type { DelegationStore } from "./delegation-store";
import type { NodeEventKind } from "./node-events";
import { UNKNOWN_JOB_HOLD_MS } from "./node-watches";
import type { WakeItem } from "./wake-outbox";

/** After a turn ends: time for a message already on its way, or a job it left, to show. */
const SETTLE_MS = 3_000;
/** How often work a worker left running is looked at again. */
const HOLDING_RECHECK_MS = 15_000;
/** How long an interrupted worker has to stop before its process is ended. */
const STOP_GRACE_MS = 8_000;
/** How long a turn that hadn't started when its delegation was stopped is still stopped. */
const LATE_START_MS = 10 * 60_000;

export interface DelegationLifecycleDeps {
  store: DelegationStore;
  activityOf(targetId: string): AgentActivity | null;
  /** Stops the turn it's in, leaving the agent open. */
  interrupt(targetId: string): void;
  /** Ends its process: for one that ignored the interrupt. */
  terminate(targetId: string): void;
  /** Looks at its processes now, so work it left running is seen. */
  refresh?(targetId: string): Promise<void>;
  now?: () => number;
  settleMs?: number;
  recheckMs?: number;
  /** How long work a worker left running keeps its delegation open. */
  maxHoldMs?: number;
  stopGraceMs?: number;
  log?: (line: string) => void;
}

interface Stopping {
  /** A turn starting before this is part of what was stopped. */
  lateStartUntil: number;
  timer?: ReturnType<typeof setTimeout>;
}

/** Someone is closing a worker on purpose (close_node). */
interface Closing {
  by: string;
  /** It manages the workdesk: the close ends everyone's work there, not only its own. */
  manager: boolean;
}

export interface CloseInProgress {
  /** It closed. */
  done(): void;
  /** It's still open: the close was refused, or went wrong. */
  failed(): void;
}

export class DelegationLifecycle {
  private readonly settling = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly stopping = new Map<string, Stopping>();
  /** Since when a worker whose turn is over has had work running, by which turn. */
  private readonly holding = new Map<string, { seq: number | undefined; since: number }>();
  /** Follow-ups sent while a turn was on: the turn after it is the subscriber's, not anyone else's. */
  private readonly followUps = new Map<string, { subscriberId: string; afterSeq: number | undefined }>();
  private readonly closing = new Map<string, Closing>();
  private closed = false;
  private readonly now: () => number;

  constructor(private readonly deps: DelegationLifecycleDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** What a worker is doing changed (its terminal's or its chat's activity). */
  observe(
    targetId: string,
    activity: AgentActivity,
    events: ReadonlyArray<{ kind: NodeEventKind; detail?: string }> = [],
  ): void {
    if (this.closed) return;
    const has = (kind: NodeEventKind) => events.some((e) => e.kind === kind);
    if (activity.life === "closed" || has("closed")) {
      this.ended(targetId, { ok: false, error: "Its agent stopped before it finished." });
      return;
    }
    if (has("turn_started")) {
      this.stopSettling(targetId);
      const stopped = this.stopping.get(targetId);
      if (stopped && !stopped.timer && this.now() < stopped.lateStartUntil) {
        this.interruptNow(targetId);
        return;
      }
      this.clearStopping(targetId);
      const next = this.followUps.get(targetId);
      if (next && (next.afterSeq === undefined || activity.turn.seq === undefined || activity.turn.seq > next.afterSeq)) {
        this.followUps.delete(targetId);
        this.deps.store.resumeTarget(next.subscriberId, targetId, activity.turn.seq, true);
      }
    }
    if (activity.turn.state !== "ended") this.holding.delete(targetId);
    if (activity.turn.state === "active") {
      // A turn it's in again: what the last one's end was about to close goes on.
      if (activity.turn.seq !== undefined) this.stopSettling(targetId);
      for (const rec of this.active(targetId)) this.deps.store.markRunning(rec.delegationId, rec.attemptId);
    } else if (activity.turn.state === "waiting_human") {
      for (const rec of this.active(targetId)) this.deps.store.markWaitingHuman(rec.delegationId, rec.attemptId);
    }
    if (has("turn_completed") || has("errored")) {
      this.clearStopping(targetId);
      if (this.active(targetId).length === 0) return;
      this.deps.store.recordTargetTurn(targetId, isSettled(activity));
      this.settleIn(targetId, this.deps.settleMs ?? SETTLE_MS);
    } else if (activity.turn.state === "ended" && !this.settling.has(targetId) && this.due(targetId, activity).length > 0) {
      // Its end was never told as one: the state passed through unknown, or the app was closed.
      this.settleIn(targetId, this.deps.settleMs ?? SETTLE_MS);
    }
  }

  /** Goes by what each worker is doing now, not by what was seen happening: for when the app starts. */
  reconcile(): void {
    for (const targetId of new Set(this.deps.store.list({ activeOnly: true }).map((rec) => rec.targetId))) {
      const activity = this.deps.activityOf(targetId);
      if (activity && activity.life !== "closed") this.observe(targetId, activity);
    }
  }

  /**
   * An agent sent a worker a prompt. Its own finished delegation there opens
   * again; anyone else's, and one the person's own prompt wakes, stays closed.
   * `seqBefore` and `wasBusy` are from before the prompt went.
   */
  prompted(subscriberId: string, targetId: string, seqBefore: number | undefined, wasBusy: boolean): void {
    if (this.closed) return;
    this.clearStopping(targetId);
    if (wasBusy) {
      this.followUps.set(targetId, { subscriberId, afterSeq: seqBefore });
      return;
    }
    this.followUps.delete(targetId);
    const turnSeq = seqBefore === undefined ? undefined : seqBefore + 1;
    const turn = this.deps.activityOf(targetId)?.turn;
    // What it was about to finish is finished: this is the next piece of work.
    if (turn?.seq === undefined || turnSeq === undefined || turn.seq < turnSeq) {
      this.settle(targetId);
    }
    const open = this.deps.store.list({ subscriberId, targetId, activeOnly: true })[0];
    if (open) {
      if (open.state === "queued") this.deps.store.notePrompted(open.delegationId, turnSeq);
    } else {
      this.deps.store.resumeTarget(subscriberId, targetId, turnSeq);
    }
    // The turn can have started, or be over, by now.
    const now = this.deps.activityOf(targetId);
    if (now) this.observe(targetId, now);
  }

  /** Its process ended. One that's moving between its terminal and its chat hasn't. */
  exited(targetId: string, exitCode: number): void {
    if (this.closed || this.deps.activityOf(targetId)?.life === "moving") return;
    this.ended(targetId, {
      ok: exitCode === 0,
      exitCode,
      ...(exitCode !== 0 ? { error: `Worker exited with code ${exitCode}` } : {}),
    });
  }

  /**
   * Cancels a delegation and stops its worker. False when it had already
   * finished: its outcome stays.
   */
  cancel(delegationId: string, reason: string): boolean {
    const rec = this.deps.store.get(delegationId);
    if (!rec || !this.deps.store.cancelAttempt(delegationId, reason)) return false;
    if (rec.state !== "cancelled") this.stop(rec.targetId, rec.state !== "queued");
    return true;
  }

  /**
   * An agent is about to close a worker. Its process can end before the close
   * is answered, so this is said first: from here its end cancels the open
   * work instead of failing it. Work whose turn had already ended well is
   * finished, and other agents' work, unless a manager closes it, fails as
   * it would for any worker that goes away.
   */
  beginClose(targetId: string, by: string, manager: boolean): CloseInProgress {
    if (this.settling.has(targetId)) this.settle(targetId);
    const mine: Closing = { by, manager };
    this.closing.set(targetId, mine);
    const over = () => {
      if (this.closing.get(targetId) === mine) this.closing.delete(targetId);
    };
    return {
      done: () => {
        this.cancelClosed(targetId, mine);
        over();
      },
      failed: over,
    };
  }

  /** A limit was reached: the delegation has failed, and its worker is stopped. */
  guardrailTripped(trip: GuardrailTrip): void {
    this.deps.store.completeAttempt(trip.delegationId, trip.attemptId, { ok: false, error: trip.reason });
    this.stop(trip.targetId, true);
  }

  /** The person wrote to the worker themselves: what they start isn't stopped. */
  userPrompted(targetId: string): void {
    this.followUps.delete(targetId);
    this.clearStopping(targetId);
  }

  /** What the subscriber was told reached it. */
  delivered(items: ReadonlyArray<Pick<WakeItem, "subscriberId" | "targetId">>): void {
    for (const { subscriberId, targetId } of items) {
      if (!targetId) continue;
      // The news can be read before the delegation has settled.
      this.settle(targetId);
      this.deps.store.acknowledgeTarget(subscriberId, targetId);
    }
  }

  /** The app is quitting: exits from here on mean nothing, and what's running is reconciled at the next start. */
  close(): void {
    this.closed = true;
    for (const id of [...this.settling.keys()]) this.stopSettling(id);
    for (const id of [...this.stopping.keys()]) this.clearStopping(id);
    this.holding.clear();
    this.followUps.clear();
    this.closing.clear();
  }

  private closesFor(closing: Closing | undefined, rec: DelegationRecord): closing is Closing {
    return !!closing && (closing.manager || rec.subscriberId === closing.by);
  }

  private cancelClosed(targetId: string, closing: Closing): void {
    for (const rec of this.active(targetId)) if (this.closesFor(closing, rec)) this.cancelAsClosed(rec, closing);
  }

  private cancelAsClosed(rec: DelegationRecord, closing: Closing): void {
    this.deps.store.cancelAttempt(rec.delegationId, rec.subscriberId === closing.by ? "Closed by the agent that handed it the work." : "Closed by the workdesk's manager.", closing.by);
  }

  private active(targetId: string): DelegationRecord[] {
    return this.deps.store.list({ targetId, activeOnly: true });
  }

  /** The open attempts that the turn it last had is part of. */
  private due(targetId: string, activity: AgentActivity): DelegationRecord[] {
    const { seq } = activity.turn;
    return this.active(targetId).filter((rec) =>
      rec.turnSeq === undefined || seq === undefined ? rec.state !== "queued" : seq >= rec.turnSeq);
  }

  private ended(targetId: string, outcome: { ok: boolean; error?: string; exitCode?: number }): void {
    // A turn that had ended well isn't undone by the process closing after it.
    if (this.settling.has(targetId)) this.settle(targetId);
    this.stopSettling(targetId);
    this.clearStopping(targetId);
    this.holding.delete(targetId);
    this.followUps.delete(targetId);
    const closing = this.closing.get(targetId);
    if (closing) this.cancelClosed(targetId, closing);
    this.deps.store.completeByTarget(targetId, outcome);
  }

  private settleIn(targetId: string, ms: number): void {
    this.stopSettling(targetId);
    const timer = setTimeout(() => {
      void (async () => {
        await this.deps.refresh?.(targetId);
        // Gone when a new turn started meanwhile.
        if (this.settling.get(targetId) !== timer) return;
        if (!this.settle(targetId)) this.settleIn(targetId, this.deps.recheckMs ?? HOLDING_RECHECK_MS);
      })().catch((error) => {
        this.deps.log?.(`[delegations] couldn't look at ${targetId}: ${error instanceof Error ? error.message : String(error)}`);
        if (this.settling.get(targetId) === timer) this.settleIn(targetId, this.deps.recheckMs ?? HOLDING_RECHECK_MS);
      });
    }, ms);
    timer.unref?.();
    this.settling.set(targetId, timer);
  }

  /**
   * Completes the delegations its last turn belongs to, if nothing more is
   * coming. False only while work it left running is worth looking at again;
   * anything else shows as a change, and is looked at then.
   */
  private settle(targetId: string): boolean {
    const activity = this.deps.activityOf(targetId);
    const due = activity?.turn.state === "ended" ? this.due(targetId, activity) : [];
    if (!activity || due.length === 0) {
      this.stopSettling(targetId);
      return true;
    }
    let summary: string | undefined;
    if (!isSettled(activity)) {
      const { seq } = activity.turn;
      const held = this.holding.get(targetId);
      const since = held && held.seq === seq ? held.since : this.now();
      this.holding.set(targetId, { seq, since });
      if (this.now() - since < (this.deps.maxHoldMs ?? UNKNOWN_JOB_HOLD_MS)) return false;
      summary = "finished, left work running";
    }
    this.stopSettling(targetId);
    this.holding.delete(targetId);
    const { outcome, error } = activity.turn as { outcome?: string; error?: string };
    const result = outcome === "error"
      ? { ok: false, error: error ?? "Its turn ended with an error." }
      : outcome === "aborted"
        ? { ok: false, error: "Stopped before it finished." }
        : { ok: true, ...(summary ? { summary } : {}) };
    const closing = this.closing.get(targetId);
    for (const rec of due) {
      // Closing it cuts its turn short: that isn't a failure of its own.
      if (!result.ok && this.closesFor(closing, rec)) this.cancelAsClosed(rec, closing);
      else this.deps.store.completeAttempt(rec.delegationId, rec.attemptId, result);
    }
    return true;
  }

  private stop(targetId: string, begun: boolean): void {
    this.stopSettling(targetId);
    // Someone else's work on the same worker goes on.
    if (this.closed || this.active(targetId).length > 0) return;
    const activity = this.deps.activityOf(targetId);
    if (!activity || activity.life === "closed") {
      // Not followed by telemetry (a plain shell), or gone: ending it is all there is.
      if (!activity) this.deps.terminate(targetId);
      return;
    }
    // Unknown: a worker found again after a restart, which may well be mid-turn.
    if (activity.turn.state === "active" || activity.turn.state === "waiting_human" || (begun && activity.turn.state === "unknown")) this.interruptNow(targetId);
    else if (begun) this.stopping.set(targetId, { lateStartUntil: this.now() + LATE_START_MS });
  }

  private interruptNow(targetId: string): void {
    this.clearStopping(targetId);
    this.deps.interrupt(targetId);
    const timer = setTimeout(() => {
      this.stopping.delete(targetId);
      const turn = this.deps.activityOf(targetId)?.turn.state;
      if (turn === "unknown") this.stopping.set(targetId, { lateStartUntil: this.now() + LATE_START_MS });
      if (turn !== "active" && turn !== "waiting_human") return;
      this.deps.log?.(`[delegations] ${targetId} didn't stop when interrupted; ending its process`);
      this.deps.terminate(targetId);
    }, this.deps.stopGraceMs ?? STOP_GRACE_MS);
    timer.unref?.();
    this.stopping.set(targetId, { lateStartUntil: 0, timer });
  }

  private stopSettling(targetId: string): void {
    clearTimeout(this.settling.get(targetId));
    this.settling.delete(targetId);
  }

  private clearStopping(targetId: string): void {
    clearTimeout(this.stopping.get(targetId)?.timer);
    this.stopping.delete(targetId);
  }
}

/** What each delegator is told about workers that ended while the app was closed. */
export function restartWakes(summary: RestartReconcileSummary): Array<Omit<WakeItem, "at">> {
  const wake = (rec: DelegationRecord, why: string, text: string): Omit<WakeItem, "at"> => ({
    key: `${why}:${rec.attemptId}`,
    subscriberId: rec.subscriberId,
    workdesk: rec.workdeskId,
    source: "watch",
    targetId: rec.targetId,
    text,
    group: "watch",
    meta: {
      kind: why === "interrupted" ? "interrupted" : "daemon_exit",
      targetTitle: rec.targetTitle,
      delegationId: rec.delegationId,
      attemptId: rec.attemptId,
      ...(rec.cwd ? { targetFolder: rec.cwd } : {}),
      ...(rec.reportPath ? { reportPath: rec.reportPath } : {}),
    },
  });
  return [
    ...summary.completedWhileClosed.map((rec) =>
      wake(rec, "daemon-exit", rec.outcomeSummary ?? `${rec.targetTitle} finished while Feynest was closed.`)),
    ...summary.interrupted.map((rec) => {
      const where = rec.worktreePath ? ` Its worktree is ${rec.worktreePath}${rec.branch ? ` (branch ${rec.branch})` : ""}.` : "";
      return wake(
        rec,
        "interrupted",
        `${rec.targetTitle} (terminal ${rec.targetId}) was interrupted when Feynest restarted, before it finished (status: interrupted, not confirmed done).${where}`,
      );
    }),
  ];
}
