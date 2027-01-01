/**
 * The window's way to tasks. Only the app's own window, every argument
 * checked; a workdesk is named by its id and the store keeps to its own
 * folder. Changes from here are the person's.
 */
import type { IpcMainInvokeEvent } from "electron";
import { TaskError, type Task } from "../shared/task.js";
import { applyTaskOp, parseNewTask, parseTaskOp, type TaskResult } from "../shared/task-ops.js";
import type { TaskStore } from "./task-store";
import type { HandOver, TaskRunner } from "./task-runner";
import type { TaskFiles } from "./task-files";
import type { ChatAttachment } from "../shared/chat-events";

interface Deps {
  handle: (channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => void;
  allowed: (event: IpcMainInvokeEvent) => boolean;
  store: TaskStore;
  runner: TaskRunner;
  files: TaskFiles;
  /** Files attached in the window, by the ids the chat's attachments gave them; throws on one it doesn't hold. */
  held: (ids: unknown) => ChatAttachment[];
  /** Opens a file in Quick Look (or the app the system picks). */
  quickLook: (filePath: string, name: string) => Promise<void>;
}

const str = (v: unknown, max = 200): string => {
  if (typeof v !== "string" || v.length === 0 || v.length > max) throw new TaskError("That isn't right");
  return v;
};
const optional = (v: unknown, max: number): string | undefined => (v === undefined || v === null ? undefined : typeof v === "string" && v.length <= max ? v : str(null));

export function registerTaskIpc({ handle, allowed, store, runner, files, held, quickLook }: Deps): void {
  const on = (channel: string, fn: (...args: unknown[]) => unknown): void =>
    handle(channel, async (event, ...args): Promise<TaskResult<unknown>> => {
      if (!allowed(event)) return { ok: false, error: "Not allowed" };
      try {
        return { ok: true, value: await fn(...args) };
      } catch (err) {
        if (!(err instanceof TaskError)) console.error(`[tasks] ${channel} failed`, err);
        const code = (err as { code?: unknown }).code;
        return { ok: false, error: err instanceof Error ? err.message : String(err), ...(typeof code === "string" ? { code } : {}) };
      }
    });

  on("tasks:list", (): Task[] => store.all());
  // Made with files attached in the new task's box: they're added once it's there.
  on("tasks:create", async (workdesk, input, attachIds) => {
    const attached = held(attachIds);
    const task = store.create(str(workdesk), parseNewTask(input), "user");
    return attached.length ? (await files.attach(task.workdesk, task.id, attached, "user")).task : task;
  });
  on("tasks:change", (workdesk, id, raw, key) => {
    const op = parseTaskOp(raw);
    // What it's accepted on is said right, even when the files moved on a moment ago.
    if (op.op === "accept") return runner.checkProofFresh(str(workdesk), str(id)).then(() => runner.close(str(workdesk), str(id), "done", "user"));
    if (op.op === "drop") return runner.close(str(workdesk), str(id), "dropped", "user");
    return store.change(str(workdesk), str(id), "user", (t, ctx) => applyTaskOp(t, ctx, op), optional(key, 100));
  });
  on("tasks:remove", (workdesk, id) => {
    const task = store.get(str(workdesk), str(id));
    // Only what's already been let go of: nothing under way goes at one press.
    if (task && !task.closed) throw new TaskError("Drop it first", 409);
    store.remove(str(workdesk), str(id));
  });
  on("tasks:hand-over", (raw) => {
    const r = (raw ?? {}) as Record<string, unknown>;
    const how = r.how === "queue" || r.how === "interrupt" || r.how === "launch" ? r.how : undefined;
    const req: HandOver = {
      workdesk: str(r.workdesk), id: str(r.id), terminal: str(r.terminal), by: "user",
      part: optional(r.part, 100) ?? null,
      ...(how ? { how } : {}),
      ...(how === "launch" && r.as && typeof r.as === "object" ? { as: { name: str((r.as as Record<string, unknown>).name), worktree: str((r.as as Record<string, unknown>).worktree, 4096) } } : {}),
      ...(r.allowed === undefined ? {} : { allowed: optional(r.allowed, 2000) ?? "" }),
      ...(r.note === undefined ? {} : { note: optional(r.note, 2000) ?? "" }),
    };
    return runner.handOver(req);
  });
  on("tasks:send-now", (workdesk, id, tryId) => runner.sendNow(str(workdesk), str(id), str(tryId)));
  on("tasks:verify-again", (workdesk, id) => runner.verifyAgain(str(workdesk), str(id)));
  on("tasks:check-proof", (workdesk, id) => runner.checkProofFresh(str(workdesk), str(id)));
  on("tasks:stop", (workdesk, id, tryId) => runner.stopFor(str(workdesk), str(id), str(tryId), "user"));
  on("tasks:answer", (workdesk, id, request, text) => runner.answer(str(workdesk), str(id), str(request), str(text, 1000), "user"));
  // Files attached in the message box go on the task first, then with the message.
  on("tasks:say", async (workdesk, id, text, tryId, attachIds) => {
    const attached = held(attachIds);
    const words = attached.length ? (optional(text, 8000) ?? "") : str(text, 8000);
    const added = attached.length ? (await files.attach(str(workdesk), str(id), attached, "user")).files : [];
    return runner.say(str(workdesk), str(id), words, "user", "You", optional(tryId, 100), added.map((f) => f.id));
  });
  on("tasks:add-files", async (workdesk, id, attachIds) => (await files.attach(str(workdesk), str(id), held(attachIds), "user")).task);
  on("tasks:remove-file", (workdesk, id, fileId) => files.remove(str(workdesk), str(id), str(fileId, 100), "user"));
  // A reply that came to a task along a wire: the agent's words, kept with it.
  on("tasks:log", (workdesk, id, text, terminal, name) => runner.say(str(workdesk), str(id), str(text, 8000), `terminal:${str(terminal, 128)}`, str(name)));
  on("tasks:attach", (workdesk, id, name, data) => {
    if (!(data instanceof ArrayBuffer) && !(data instanceof Uint8Array)) throw new TaskError("That isn't a file");
    return store.saveAttachment(str(workdesk), str(id), str(name, 300), Buffer.from(data instanceof Uint8Array ? data : new Uint8Array(data)));
  });
  on("tasks:attachments", (workdesk, id) => store.attachmentsUrl(str(workdesk), str(id)));
  on("tasks:quick-look-file", async (workdesk, id, fileId) => {
    const found = files.pathOf(str(workdesk), str(id), str(fileId, 100));
    if (!found) throw new TaskError("That file isn't there any more", 404);
    await quickLook(found.served, found.file.name);
  });
  on("tasks:landed", (workdesk) => runner.refreshLanded(str(workdesk)));
}
