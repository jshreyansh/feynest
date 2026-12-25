import type { Task } from "./task";

export function belongsTo(task: Task, input: { chat: string; workers: ReadonlySet<string> }): boolean {
  if (task.closed) return false;
  // Making a task holds it only until someone takes it: then it's in the tray
  // of the chat that works on it or handed it out, not also its maker's.
  if (task.madeFrom?.target === input.chat && task.tries.length === 0) return true;
  const mine = `terminal:${input.chat}`;
  return task.tries.some((t) => t.terminal === input.chat || input.workers.has(t.terminal) || t.by === mine);
}
