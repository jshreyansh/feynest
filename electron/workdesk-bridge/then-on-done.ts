import type { Task } from "../../shared/task.js";

interface ThenDeps {
  get: (workdesk: string, id: string) => Task | null | undefined;
  /** Marks proof that no longer stands for the files there now. */
  checkProofFresh: (workdesk: string, id: string) => Promise<unknown>;
  evaluate: (task: Task) => unknown;
}

/**
 * Starts a closed task's follow-ups, each time it changes: one that waits on a
 * check still running gets its turn when that settles. They fire on what's
 * there now, not on what was there when it was checked.
 */
export async function thenOnDone(deps: ThenDeps, task: Task): Promise<void> {
  if (task.closed?.as !== "done" || !task.then?.some((c) => !c.createdTaskRef && c.outcome !== "dismissed")) return;
  try {
    await deps.checkProofFresh(task.workdesk, task.id);
    const current = deps.get(task.workdesk, task.id);
    if (current?.closed?.as === "done") deps.evaluate(current);
  } catch (error) {
    console.warn("[workdesk-links] couldn't evaluate follow-ups", error);
  }
}
