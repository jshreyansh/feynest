/**
 * T-55 live checks: reads the isolated dev app's memory root from outside.
 *
 *   tsx live-memory.ts <memoryRoot> brief <cwd> [harness]   the worker brief text a terminal in <cwd> gets
 *   tsx live-memory.ts <memoryRoot> notes <cwd>              folder notes there, with their links and ledger
 *
 * The brief is built by the product's buildBrief from the same store, as
 * api-server memoryBriefFor does for a worker (lean, no manager digest).
 */
import path from "node:path";
import { MemoryStore } from "../../../../electron/memory-store.ts";
import { buildBrief } from "../../../../shared/memory.ts";

const [root, mode, cwd, harness] = process.argv.slice(2);
if (!root || !cwd || !["brief", "notes"].includes(mode)) throw new Error("usage: live-memory.ts <memoryRoot> brief|notes <cwd> [harness]");
const store = new MemoryStore(root);
const place = { workdeskId: null, ...store.placeOf(cwd) };

if (mode === "brief") {
  const notes = { you: store.list("you", place), workdesk: store.list("workdesk", place), folder: store.list("folder", place), worktree: store.list("worktree", place) };
  const brief = buildBrief({
    ...notes, harness: harness ?? "claude", role: "worker", lean: true, native: {},
    folderLabel: place.folder ? path.basename(place.folder) : null, worktreeLabel: place.worktree ? path.basename(place.worktree) : null,
  });
  console.log(JSON.stringify({ text: brief.text, included: brief.included, listed: brief.listed }));
} else {
  const notes = store.list("folder", place).map((n) => ({ name: n.name, status: n.status, supersedes: n.supersedes, replacedBy: n.replacedBy, author: n.author, description: n.description, body: n.body, version: n.version }));
  const names = new Set(notes.map((n) => n.name));
  // This folder's events only: the same note name in another folder is another note.
  const dir = store.dirFor("folder", place);
  const key = dir ? path.relative(root, dir).split(path.sep).join("/") : null;
  const ledger = store.readLedger().filter((e) => e.scope === "folder" && e.place === key && names.has(e.note)).map((e) => ({ type: e.type, note: e.note, by: e.by, detail: e.detail }));
  console.log(JSON.stringify({ folder: place.folder, notes, ledger }));
}
