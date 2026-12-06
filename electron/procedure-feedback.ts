import type { Task } from "../shared/task";
import { isLive } from "../shared/task";
import { eligibleProcedure, procedureEnvironmentProblem, type ProcedureEnvironment } from "../shared/procedure-serving";
import type { MemoryScope } from "../shared/memory";
import type { MemoryPlace, MemoryStore } from "./memory-store";
import { procedureAudience, recheckProcedureDrift } from "./procedure-serving";

export interface AppliedProcedure {
  scope: MemoryScope; name: string; version: number; receipt: string; task: string; attempt: string;
}

/** An agent may claim use, never success. Task and audience come from Feynest. */
export function reportProcedureApplied(store: MemoryStore, place: MemoryPlace, terminal: string,
  input: AppliedProcedure, task: Task | null, environment: ProcedureEnvironment) {
  const attempt = task?.tries.find(t => t.id === input.attempt);
  if (!task || task.workdesk !== place.workdeskId || !attempt || attempt.terminal !== terminal ||
    attempt.ended || !isLive(attempt.state) || !attempt.worktree || !task.folder) {
    return { ok: false, reason: "unknown or inactive task try" };
  }
  const owned = store.placeOf(attempt.worktree);
  if (owned.folder !== place.folder || owned.worktree !== (place.worktree ?? null) ||
    store.placeOf(task.folder).folder !== place.folder) return { ok: false, reason: "task audience mismatch" };
  const note = store.get(input.scope, place, input.name);
  if (!note || note.version !== input.version) return { ok: false, reason: "procedure missing or version changed" };
  if (recheckProcedureDrift(store, place, note, environment) || !eligibleProcedure(note, environment)) {
    return { ok: false, reason: "procedure environment or lifecycle is not eligible" };
  }
  const served = store.readLedger().find(e => e.type === "served" && e.detail?.receipt === input.receipt &&
    e.by === `terminal:${terminal}` && e.at >= attempt.at);
  if (!served) return { ok: false, reason: "procedure was not served during this task try" };
  return store.procedureFeedback(input.scope, place, { ...input, terminal, type: "applied" });
}

/** Main-process adapter, invoked when durable task evidence changes and on restart.
 * No body field, agent summary, run state or unchecked claim can assert success.
 */
export function reconcileProcedureOutcomes(store: MemoryStore, task: Task): void {
  if (!task.report || task.report.stale || task.closed?.as === "dropped") return;
  const report = task.report;
  const attempt = task.tries.find(t => t.id === report.try);
  if (!attempt?.worktree || !task.folder) return;
  const owned = store.placeOf(attempt.worktree);
  if (store.placeOf(task.folder).folder !== owned.folder) return;
  const place = { workdeskId: task.workdesk, ...owned };
  for (const applied of store.readLedger().filter(e => e.type === "applied" && e.task === task.id &&
    e.detail?.attempt === attempt.id && e.by === `terminal:${attempt.terminal}` &&
    JSON.stringify(e.detail.audience) === JSON.stringify(procedureAudience(place)))) {
    if (report.at < applied.at || report.at < attempt.at || (attempt.ended && report.at > attempt.ended)) continue;
    // A timestamped main-process observation must follow this claimed use.
    // Legacy prose-only reports remain unknown, even when they say "passed".
    const observed = report.observedTests;
    if (!observed?.at || !Number.isFinite(Date.parse(observed.at)) || observed.at < applied.at || observed.at < attempt.at || observed.at > report.at || !observed.after) continue;
    const note = store.get(applied.scope, place, applied.note);
    if (!note || note.version !== applied.version) continue;
    if (recheckProcedureDrift(store, place, note, observed.environment ?? {}) ||
      procedureEnvironmentProblem(note.appliesTo, observed.environment) !== null) continue;
    const failed = observed.passed === false;
    const checks = task.doneWhen.filter(l => l.proof?.src === "saw" && l.proof.at >= applied.at && l.proof.at <= report.at);
    const passed = observed.passed && task.doneWhen.length > 0 && checks.length === task.doneWhen.length;
    if (!failed && !passed) continue;
    const receipt = applied.detail?.receipt;
    if (typeof receipt !== "string") continue;
    const evidence = [`task:${task.id}#${attempt.id}`, ...checks.map(l => `check:${task.id}#${l.id}`)];
    const result = store.procedureFeedback(applied.scope, place, { name: applied.note, version: applied.version,
      receipt, terminal: attempt.terminal, task: task.id, attempt: attempt.id, type: "outcome", ok: !failed, evidence });
    // Edits, forget and withdrawals deliberately reject stale evidence. Other
    // store errors remain visible rather than recording an invented outcome.
    if (!result.ok && !["conflict", "state", "missing", "invalid"].includes(result.reason)) {
      throw new Error(`procedure outcome could not be recorded: ${result.reason}`);
    }
  }
}
