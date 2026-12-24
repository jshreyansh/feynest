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
  stopGraceMs?: number;
  log?: (line: string) => void;
}

interface Stopping {
  /** A turn starting before this is part of what was stopped. */
  lateStartUntil: number;
  timer?: ReturnType<typeof setTimeout>;
}

export class DelegationLifecycle {
  private readonly settling = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly stopping = new Map<string, Stopping>();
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
      if (this.active(targetId).length === 0) this.deps.store.resumeTarget(targetId);
    }
    if (activity.turn.state === "active") {
      for (const rec of this.active(targetId)) this.deps.store.markRunning(rec.delegationId, rec.attemptId);
    } else if (activity.turn.state === "waiting_human") {
      for (const rec of this.active(targetId)) this.deps.store.markWaitingHuman(rec.delegationId, rec.attemptId);
    }
    if (has("turn_completed") || has("errored")) {
      this.clearStopping(targetId);
      if (this.active(targetId).length === 0) return;
      this.deps.store.recordTargetTurn(targetId, isSettled(activity));
      this.settleIn(targetId, this.deps.settleMs ?? SETTLE_MS);
    }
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

  /** A limit was reached: the delegation has failed, and its worker is stopped. */
  guardrailTripped(trip: GuardrailTrip): void {
    this.deps.store.completeAttempt(trip.delegationId, trip.attemptId, { ok: false, error: trip.reason });
    this.stop(trip.targetId, true);
  }

  /** The person wrote to the worker themselves: what they start isn't stopped. */
  userPrompted(targetId: string): void {
    this.clearStopping(targetId);
  }

  /** What the subscriber was told reached it. */
  delivered(items: ReadonlyArray<Pick<WakeItem, "subscriberId" | "targetId">>): void {
    for (const { subscriberId, targetId } of items) {
      if (!targetId) continue;
      // The news can be read before the delegation has settled.
      if (this.settling.has(targetId)) this.settle(targetId);
      this.deps.store.acknowledgeTarget(subscriberId, targetId);
    }
  }

  /** The app is quitting: exits from here on mean nothing, and what's running is reconciled at the next start. */
  close(): void {
    this.closed = true;
    for (const id of [...this.settling.keys()]) this.stopSettling(id);
    for (const id of [...this.stopping.keys()]) this.clearStopping(id);
  }

  private active(targetId: string): DelegationRecord[] {
    return this.deps.store.list({ targetId, activeOnly: true });
  }

  private ended(targetId: string, outcome: { ok: boolean; error?: string; exitCode?: number }): void {
    // A turn that had ended well isn't undone by the process closing after it.
    if (this.settling.has(targetId)) this.settle(targetId);
    this.stopSettling(targetId);
    this.clearStopping(targetId);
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

  /** Completes its delegations if nothing more is coming. True when there's nothing left to wait for. */
  private settle(targetId: string): boolean {
    if (this.active(targetId).length === 0) {
      this.stopSettling(targetId);
      return true;
    }
    const activity = this.deps.activityOf(targetId);
    if (!activity || activity.turn.state !== "ended" || !isSettled(activity)) return false;
    this.stopSettling(targetId);
    const { outcome, error } = activity.turn as { outcome?: string; error?: string };
    this.deps.store.completeByTarget(
      targetId,
      outcome === "error"
        ? { ok: false, error: error ?? "Its turn ended with an error." }
        : outcome === "aborted"
          ? { ok: false, error: "Stopped before it finished." }
          : { ok: true },
    );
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
    if (activity.turn.state === "active" || activity.turn.state === "waiting_human") this.interruptNow(targetId);
    else if (begun) this.stopping.set(targetId, { lateStartUntil: this.now() + LATE_START_MS });
  }

  private interruptNow(targetId: string): void {
    this.clearStopping(targetId);
    this.deps.interrupt(targetId);
    const timer = setTimeout(() => {
      this.stopping.delete(targetId);
      const turn = this.deps.activityOf(targetId)?.turn.state;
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
