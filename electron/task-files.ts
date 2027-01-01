/**
 * Files attached to a task (T-4). They're attached the way a chat message's
 * are, with the chat's own pieces (electron/manager-chat/chat-attachments.ts):
 * picked in the open dialog, dropped, or pasted, each held under an id. Here
 * the held files become the task's: a picked or dropped file is kept by its
 * path, where it is; a pasted one (or a screenshot) is copied into the task's
 * own folder, because the chat's pasted images are pruned after a week. A
 * small picture of each is saved beside it, so the task shows it after a
 * restart. The window names a task's file by its id, never by a path.
 */
import fs from "node:fs";
import path from "node:path";
import type { ChatAttachment } from "../shared/chat-events";
import { TaskError, addFiles, removeFile, type Actor, type Task, type TaskFile } from "../shared/task.js";
import { newId, type TaskStore } from "./task-store";

const inside = (file: string, dir: string) => path.resolve(file).startsWith(path.resolve(dir) + path.sep);
const extOf = (name: string) => /\.([A-Za-z0-9]{1,8})$/.exec(name)?.[1]?.toLowerCase() ?? "bin";

export class TaskFiles {
  constructor(
    private readonly deps: {
      store: TaskStore;
      /** Where the chat keeps pasted images for a week: what's in it is copied. */
      pastedDir: string;
      /** A picture of the file, as a data URL; undefined when there's none. */
      preview: (filePath: string) => Promise<string | undefined>;
    },
  ) {}

  /** Held files, added to the task. Returns the task and the task's files for them, in order. */
  async attach(workdesk: string, id: string, held: readonly ChatAttachment[], by: Actor, options: { /** Copied beside the task wherever it is, so it lasts as long as the task does. */ keep?: boolean } = {}): Promise<{ task: Task; files: TaskFile[] }> {
    const task = this.deps.store.get(workdesk, id);
    if (!task) throw new TaskError("That task isn't there", 404);
    if (held.length === 0) return { task, files: [] };
    const dir = this.deps.store.filesDir(workdesk, id);
    const made: Array<Omit<TaskFile, "at" | "by">> = [];
    const written: string[] = [];
    // Which file of the task each held one is: one already there is itself.
    const pathFor: string[] = [];
    try {
      for (const a of held) {
        const known = task.files.find((f) => f.path === a.path) ?? made.find((f) => f.path === a.path);
        if (known) {
          pathFor.push(known.path);
          continue;
        }
        const stat = fs.statSync(a.path, { throwIfNoEntry: false });
        if (!stat?.isFile()) throw new TaskError(`${a.name} isn't there any more; attach it again`, 409);
        const fileId = newId();
        let filePath = a.path;
        const keep = options.keep === true || inside(a.path, this.deps.pastedDir);
        if (keep) {
          fs.mkdirSync(dir, { recursive: true });
          filePath = path.join(dir, `${fileId}.${extOf(a.path)}`);
          fs.copyFileSync(a.path, filePath);
          written.push(filePath);
        }
        const preview = await this.savePreview(dir, fileId, filePath);
        if (preview) written.push(preview);
        made.push({ id: fileId, name: a.name, path: filePath, kind: a.kind, size: stat.size, ...(keep ? { kept: true } : {}), ...(preview ? { preview } : {}) });
        pathFor.push(filePath);
      }
      const saved = this.deps.store.change(workdesk, id, by, (t, ctx) => addFiles(t, ctx, made));
      const files = pathFor.map((p) => saved.files.find((f) => f.path === p)).filter((f): f is TaskFile => !!f);
      return { task: saved, files };
    } catch (err) {
      // Nothing half-attached: what was copied for it goes.
      for (const file of written) fs.rmSync(file, { force: true });
      throw err;
    }
  }

  /** Takes a file off the task. A copy Feynest kept is deleted; a picked file is left where it is. */
  remove(workdesk: string, id: string, fileId: string, by: Actor): Task {
    const dir = this.deps.store.filesDir(workdesk, id);
    const file = this.deps.store.get(workdesk, id)?.files.find((f) => f.id === fileId);
    const saved = this.deps.store.change(workdesk, id, by, (t, ctx) => removeFile(t, ctx, fileId));
    for (const p of [file?.kept ? file.path : null, file?.preview ?? null]) {
      if (p && inside(p, dir)) fs.rmSync(p, { force: true });
    }
    return saved;
  }

  /** The file behind a task's file id, or its picture: for the window's viewer and Quick Look. */
  pathOf(workdesk: string, id: string, fileId: string, which: "file" | "preview" = "file"): { file: TaskFile; served: string } | null {
    const file = this.deps.store.get(workdesk, id)?.files.find((f) => f.id === fileId);
    if (!file) return null;
    const served = which === "preview" ? (file.preview ?? (file.kind === "image" ? file.path : null)) : file.path;
    return served ? { file, served } : null;
  }

  private async savePreview(dir: string, fileId: string, filePath: string): Promise<string | undefined> {
    const url = await this.deps.preview(filePath).catch(() => undefined);
    const m = url ? /^data:image\/(png|jpeg);base64,(.+)$/.exec(url) : null;
    if (!m) return undefined;
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${fileId}.preview.${m[1] === "jpeg" ? "jpg" : "png"}`);
    fs.writeFileSync(file, Buffer.from(m[2], "base64"));
    return file;
  }
}
