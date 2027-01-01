import {
  planCapMessage,
  workerCapMessage,
  type WorkerCaps,
  type WorkerKind,
} from "../shared/worker-cap";

/**
 * The gate every agent spawn passes through (T3.4). The count and the spawn
 * happen one at a time per kind, so two requests arriving together at 7 of 8
 * can't both get the last slot. Terminals and browsers queue separately: a
 * browser spawn can wait on the person choosing a profile, and that must not
 * hold up terminals.
 *
 * It also holds a manager to the plan the person approved: as many agents as
 * that plan named, counted as they're opened, so closing one and opening
 * another is one more. Kept for this run of the app only.
 */

export interface WorkerAdmissionDeps {
  caps: WorkerCaps;
  /** Retained workers any agent started across the app, per kind. */
  count: () => Promise<WorkerCaps>;
  recordRefusal: (input: { kind: WorkerKind; managerId: string; open: number; limit: number }) => void;
}

interface PlanCap {
  workers: number;
  opened: number;
}

export class WorkerAdmission {
  private readonly queues: Record<WorkerKind, Promise<unknown>> = {
    terminals: Promise.resolve(),
    browsers: Promise.resolve(),
  };

  private readonly plans = new Map<string, PlanCap>();

  constructor(private readonly deps: WorkerAdmissionDeps) {}

  /** The person approved a plan: this many workers, or null for one that names none. It replaces the last one's. */
  planApproved(managerId: string, workers: number | null): void {
    if (workers === null) this.plans.delete(managerId);
    else this.plans.set(managerId, { workers, opened: 0 });
  }

  /** That plan's work is over, or its manager is gone. */
  planEnded(managerId: string): void {
    this.plans.delete(managerId);
  }

  /** It has opened every worker its plan has. */
  planFull(managerId: string): boolean {
    const plan = this.plans.get(managerId);
    return !!plan && plan.opened >= plan.workers;
  }

  /** `planned`: an agent the manager opens on its own say, which the plan it was given counts. */
  admit<T>(kind: WorkerKind, managerId: string, spawn: () => Promise<T>, { planned = false }: { planned?: boolean } = {}): Promise<T> {
    const run = this.queues[kind].then(async () => {
      const open = (await this.deps.count())[kind];
      const limit = this.deps.caps[kind];
      if (open >= limit) {
        this.deps.recordRefusal({ kind, managerId, open, limit });
        throw Object.assign(new Error(workerCapMessage(kind, open, limit)), {
          status: 409,
          code: "worker_cap_reached",
        });
      }
      const plan = planned ? this.plans.get(managerId) : undefined;
      if (plan && plan.opened >= plan.workers) {
        this.deps.recordRefusal({ kind, managerId, open: plan.opened, limit: plan.workers });
        throw Object.assign(new Error(planCapMessage(plan.workers)), { status: 409, code: "plan_cap_reached" });
      }
      const opened = await spawn();
      if (plan && (opened as { ok?: boolean } | null)?.ok !== false) plan.opened += 1;
      return opened;
    });
    // The next request waits for this one, success or not.
    this.queues[kind] = run.catch(() => undefined);
    return run;
  }
}
