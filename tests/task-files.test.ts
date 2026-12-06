import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TaskStore } from "../electron/task-store.ts";
import { TaskFiles } from "../electron/task-files.ts";
import { TaskRunner, type TaskTerminal } from "../electron/task-runner.ts";
import { parseNewTask, readTask } from "../shared/task-ops.ts";
import * as T from "../shared/task.ts";
import type { ChatAttachment } from "../shared/chat-events.ts";

/* ---------- the model ---------- */

let n = 0;
const ctx = (by = "user"): T.Ctx => ({ at: new Date(1_800_000_000_000 + n++ * 1000).toISOString(), by, newId: () => `i${n++}` });
const file = (over: Partial<T.TaskFile> = {}): Omit<T.TaskFile, "at" | "by"> => ({ id: `f${n++}`, name: "a.png", path: `/x/a${n}.png`, kind: "image", size: 3, ...over });

function blank(): T.Task {
  const at = ctx().at;
  return readTask({ id: "t", n: 1, workdesk: "w", title: "Fix it", created: at })!;
}

test("a task read back from before it had files has none", () => {
  assert.deepEqual(blank().files, []);
  const broken = readTask({ id: "t", n: 1, workdesk: "w", title: "x", files: [{ id: "a" }, { id: "b", path: "/p", name: "p" }, "junk"] })!;
  assert.deepEqual(broken.files.map((f) => f.id), ["b"]);
});

test("files are added once, say who added them, and come off again with their message's mention", () => {
  let task = blank();
  const a = file({ path: "/x/one.png" });
  task = T.addFiles(task, ctx(), [a, { ...a, id: "dup" }]);
  assert.equal(task.files.length, 1);
  assert.equal(task.files[0].by, "user");
  assert.match(task.history.at(-1)!.text, /attached a\.png/);
  // The same path again adds nothing.
  assert.equal(T.addFiles(task, ctx(), [{ ...a, id: "again" }]), task);
  task = T.post(task, ctx(), "You", "", undefined, [a.id, "unknown"]);
  assert.deepEqual(task.messages.at(-1)!.files, [a.id]);
  assert.equal(task.files[0].message, task.messages.at(-1)!.id);
  task = T.removeFile(task, ctx(), a.id);
  assert.deepEqual(task.files, []);
  assert.deepEqual(task.messages.at(-1)!.files, []);
  assert.throws(() => T.removeFile(task, ctx(), a.id), /isn't there/);
});

test("a message needs words or files, and a task holds a hundred files at most", () => {
  const task = blank();
  assert.throws(() => T.post(task, ctx(), "You", "  "), /needs words/);
  const many = Array.from({ length: T.MAX_TASK_FILES + 1 }, (_, i) => file({ path: `/x/${i}` }));
  assert.throws(() => T.addFiles(task, ctx(), many), /100 files/);
});

test("the brief lists the task's files by their whole paths", () => {
  let task = T.addFiles(blank(), ctx(), [file({ name: "shot.png", path: "/data/tasks/t.attachments/f.png" }), file({ name: "spec.pdf", path: "/Users/me/spec.pdf", kind: "file" })]);
  task = T.handOver(task, ctx(), { terminal: "a", name: "A" });
  const brief = T.briefText(task, task.tries[0].id);
  assert.match(brief, /Files attached to the task/);
  assert.match(brief, /- Image shot\.png: \/data\/tasks\/t\.attachments\/f\.png/);
  assert.match(brief, /- File spec\.pdf: \/Users\/me\/spec\.pdf/);
  const bare = T.handOver(blank(), ctx(), { terminal: "a", name: "A" });
  assert.doesNotMatch(T.briefText(bare, bare.tries[0].id), /Files attached/);
});

/* ---------- kept with the task ---------- */

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);

function place(t: { after: (fn: () => void) => void }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-files-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tasks = path.join(root, "tasks");
  const pasted = path.join(root, "chat-attachments");
  const elsewhere = path.join(root, "home");
  fs.mkdirSync(pasted, { recursive: true });
  fs.mkdirSync(elsewhere, { recursive: true });
  const store = new TaskStore(tasks);
  const files = new TaskFiles({ store, pastedDir: pasted, preview: async (p) => (p.endsWith(".txt") ? undefined : `data:image/png;base64,${PNG.toString("base64")}`) });
  const write = (dir: string, name: string, data: Buffer | string = PNG): ChatAttachment => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, data);
    return { id: name, name, path: p, kind: name.endsWith(".png") ? "image" : "file" };
  };
  return { root, tasks, pasted, elsewhere, store, files, write };
}

test("a pasted picture is copied into the task's folder; a picked file stays where it is", async (t) => {
  const x = place(t);
  const task = x.store.create("w", parseNewTask({ title: "Look" }), "user");
  const pastedPic = x.write(x.pasted, "paste.png");
  const picked = x.write(x.elsewhere, "notes.txt", "hello");
  const { task: saved, files } = await x.files.attach("w", task.id, [pastedPic, picked], "user");
  assert.equal(files.length, 2);
  const [kept, ref] = files;
  assert.equal(kept.kept, true);
  assert.ok(kept.path.startsWith(x.store.filesDir("w", task.id) + path.sep));
  assert.deepEqual(fs.readFileSync(kept.path), PNG);
  assert.ok(kept.preview && fs.existsSync(kept.preview));
  assert.equal(ref.path, picked.path);
  assert.equal(ref.kept, undefined);
  assert.equal(ref.preview, undefined);
  assert.equal(saved.files.length, 2);

  // The chat's weekly prune takes its own copy; the task's lasts, and so does the task after a restart.
  fs.rmSync(pastedPic.path);
  const again = new TaskStore(x.tasks).get("w", task.id)!;
  assert.deepEqual(again.files.map((f) => f.id), [kept.id, ref.id]);
  assert.ok(fs.existsSync(again.files[0].path));

  // The same picked file again is the one already there.
  const twice = await x.files.attach("w", task.id, [picked], "user");
  assert.equal(twice.task.files.length, 2);
  assert.equal(twice.files[0].id, ref.id);
});

test("taking a file off deletes Feynest's copy and its picture, never the person's own file", async (t) => {
  const x = place(t);
  const task = x.store.create("w", parseNewTask({ title: "Look" }), "user");
  const picked = x.write(x.elsewhere, "mine.png");
  const { files } = await x.files.attach("w", task.id, [x.write(x.pasted, "p.png"), picked], "user");
  x.files.remove("w", task.id, files[0].id, "user");
  assert.ok(!fs.existsSync(files[0].path));
  assert.ok(!fs.existsSync(files[0].preview!));
  const after = x.files.remove("w", task.id, files[1].id, "user");
  assert.ok(fs.existsSync(picked.path), "the picked file is still there");
  assert.ok(!fs.existsSync(files[1].preview!), "its picture, Feynest's own, is gone");
  assert.deepEqual(after.files, []);
});

test("a file that's gone fails the whole attach, and leaves nothing behind", async (t) => {
  const x = place(t);
  const task = x.store.create("w", parseNewTask({ title: "Look" }), "user");
  const ok = x.write(x.pasted, "ok.png");
  const gone: ChatAttachment = { id: "g", name: "gone.png", path: path.join(x.elsewhere, "gone.png"), kind: "image" };
  await assert.rejects(x.files.attach("w", task.id, [ok, gone], "user"), /isn't there any more/);
  assert.deepEqual(x.store.get("w", task.id)!.files, []);
  const dir = x.store.filesDir("w", task.id);
  assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir) : [], []);
});

test("the window reads a file by ids; an image without a picture shows itself", async (t) => {
  const x = place(t);
  const task = x.store.create("w", parseNewTask({ title: "Look" }), "user");
  const { files } = await x.files.attach("w", task.id, [x.write(x.elsewhere, "doc.txt", "words")], "user");
  assert.equal(x.files.pathOf("w", task.id, files[0].id)!.served, files[0].path);
  assert.equal(x.files.pathOf("w", task.id, files[0].id, "preview"), null);
  assert.equal(x.files.pathOf("w", task.id, "nope"), null);
  // Removing the task removes Feynest's copies with it.
  const kept = (await x.files.attach("w", task.id, [x.write(x.pasted, "k.png")], "user")).files[0];
  x.store.remove("w", task.id);
  assert.ok(!fs.existsSync(kept.path));
});

/* ---------- to the agent ---------- */

test("an agent gets the files' paths in its brief and messages, and pictures as pictures", async (t) => {
  const x = place(t);
  const terminal: TaskTerminal = { id: "a", name: "A", type: "codex", workdesk: "w", worktree: "/p", running: true, agent: true, manager: false, here: true };
  const sent: Array<{ text: string; images: readonly string[] }> = [];
  const runner = new TaskRunner({
    store: x.store,
    terminal: async (id) => (id === "a" ? terminal : null),
    send: async (_to, text, _tag, images = []) => (sent.push({ text, images }), { status: "delivered" }),
    unsend: () => {},
    flush: async () => {},
    hasMail: () => false,
    busy: () => false,
    interrupt: () => true,
    snapshot: () => null,
    tokens: () => null,
    observe: async () => ({ files: [], known: true, shared: false }),
    landed: async () => null,
    inChat: () => false,
    awaits: () => false,
    cantOpen: async () => null,
    reaches: async () => false,
    reach: async () => "",
    now: () => Date.now(),
  });
  t.after(() => runner.stop());
  const task = x.store.create("w", parseNewTask({ title: "Look" }), "user");
  const first = await x.files.attach("w", task.id, [x.write(x.pasted, "shot.png"), x.write(x.elsewhere, "spec.txt", "s")], "user");
  const shot = first.files[0];
  await runner.handOver({ workdesk: "w", id: task.id, terminal: "a", by: "user" });
  assert.match(sent[0].text, new RegExp(`Image shot\\.png: ${shot.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.match(sent[0].text, /File spec\.txt: /);
  assert.deepEqual(sent[0].images, [shot.path]);

  const more = await x.files.attach("w", task.id, [x.write(x.pasted, "later.png")], "user");
  const tryId = x.store.get("w", task.id)!.tries[0].id;
  const saved = await runner.say("w", task.id, "", "user", "You", tryId, more.files.map((f) => f.id));
  assert.match(sent[1].text, /The user sent files\./);
  assert.match(sent[1].text, /Image later\.png: /);
  assert.deepEqual(sent[1].images, [more.files[0].path]);
  assert.deepEqual(saved.messages.at(-1)!.files, [more.files[0].id]);

  // get_task lists them, with their whole paths.
  const got = (await runner.agentGet("a", task.id)) as { task: T.Task };
  assert.deepEqual(got.task.files.map((f) => f.name), ["shot.png", "spec.txt", "later.png"]);
});
