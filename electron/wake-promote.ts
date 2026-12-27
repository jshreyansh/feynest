/**
 * "Save as task" on a result: puts work an agent did outside the board on it.
 * The chat only offers it where it applies, from what it last saw; this is
 * where that's made sure of.
 */
import type { DelegationRecord } from "../shared/delegation";
import { taskOfTerminal, type Task } from "../shared/task";
import type { NewTask } from "../shared/task-ops";
import { humanWakeSummary, isNoticeKind, type PromoteWakeToTaskResult } from "../shared/wake-visibility";
import type { WakeOutbox } from "./wake-outbox";

export interface PromoteWakeDeps {
  outbox: Pick<WakeOutbox, "snapshot" | "markPromoted">;
  tasks: { list(workdesk: string): Task[]; create(workdesk: string, input: NewTask, by: "user"): Task };
  delegation(id: string): DelegationRecord | null;
  /** The folder its agent works in, when the wake doesn't say. */
  folderOf(terminalId: string): string | undefined;
}

const MAX_TITLE = 120;

/** Who did it and the first thing it said, short enough for a card. */
export function promotedTaskTitle(summary: string, agent: string | undefined): string {
  const first = summary.split("\n").find((line) => line.trim())?.replace(/\s+/g, " ").trim() ?? "";
  const title = agent && !first.startsWith(agent) ? `${agent}: ${first}` : first;
  return title.length <= MAX_TITLE ? title : `${title.slice(0, MAX_TITLE - 1).replace(/\s+\S*$/, "")}…`;
}

export function promoteWake(deps: PromoteWakeDeps, subscriberId: string, key: string): PromoteWakeToTaskResult {
  const subscriber = deps.outbox.snapshot(subscriberId).bySubscriber[subscriberId];
  const recent = subscriber?.recent.find((item) => item.key === key);
  const wake = subscriber?.held.find((item) => item.key === key) ?? recent;
  if (!wake) return { ok: false, error: "Wake not found" };
  // It's on the board already: that task is the answer, not a second one.
  const existing = recent?.promotedTaskId ?? wake.taskId ?? (wake.targetId ? taskOfTerminal(deps.tasks.list(wake.workdesk), wake.targetId)?.id : undefined);
  if (existing) {
    deps.outbox.markPromoted(subscriberId, key, existing);
    return { ok: true, taskId: existing };
  }
  if (isNoticeKind(wake.kind)) return { ok: false, error: "There's no finished work in it to save." };
  const rec = wake.delegationId ? deps.delegation(wake.delegationId) : null;
  const folder = wake.targetFolder ?? (wake.targetId ? deps.folderOf(wake.targetId) : undefined);
  const reportPath = wake.reportPath ?? rec?.reportPath;
  const summary = humanWakeSummary(wake.summary, wake.targetId);
  const task = deps.tasks.create(
    wake.workdesk,
    {
      title: promotedTaskTitle(summary, wake.targetTitle),
      body: [
        summary,
        ...(wake.targetId ? [`Worker terminal: ${wake.targetId}`] : []),
        ...(folder ? [`Folder: ${folder}`] : []),
        ...(rec?.branch ? [`Branch: ${rec.branch}`] : []),
        ...(reportPath ? [`Report: ${reportPath}`] : []),
      ].join("\n"),
      ...(folder ? { folder } : {}),
    },
    "user",
  );
  deps.outbox.markPromoted(subscriberId, key, task.id);
  return { ok: true, taskId: task.id };
}
