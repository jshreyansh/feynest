/**
 * A picture or recording an agent shows for a Done when line. The agent only
 * names a path, so what it names is checked here: a real picture or recording,
 * from its own folder, a temporary folder or Feynest's own captures, and never
 * somewhere else through a link. What passes is copied beside the task.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TaskError } from "../shared/task.js";
import type { ChatAttachment } from "../shared/chat-events";

const MAX_BYTES = 50 * 1024 * 1024;

const SHOWN: Record<string, { kind: ChatAttachment["kind"]; is: (head: Buffer) => boolean }> = {
  png: { kind: "image", is: (b) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) },
  jpg: { kind: "image", is: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  gif: { kind: "image", is: (b) => b.toString("latin1", 0, 4) === "GIF8" },
  webp: { kind: "image", is: (b) => b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP" },
  mp4: { kind: "file", is: (b) => b.toString("latin1", 4, 8) === "ftyp" },
  webm: { kind: "file", is: (b) => b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) },
};
SHOWN.jpeg = SHOWN.jpg;

const real = (p: string): string | null => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};

/** The file to keep, or why it can't be, in words for the agent. */
export function proofFile(dir: string, file: string, captures: readonly string[]): ChatAttachment {
  const found = real(path.resolve(dir, file));
  if (!found) throw new TaskError("it isn't there");
  const roots = [dir, ...captures, os.tmpdir(), "/tmp"].map(real).filter((r) => r !== null);
  if (!roots.some((r) => found.startsWith(r + path.sep))) throw new TaskError("it's outside your folder; save it there or in a temporary folder");
  const stat = fs.statSync(found);
  if (!stat.isFile()) throw new TaskError("it isn't a file");
  if (stat.size > MAX_BYTES) throw new TaskError("it's over 50 MB");
  const type = SHOWN[path.extname(found).slice(1).toLowerCase()];
  const head = Buffer.alloc(16);
  const fd = fs.openSync(found, "r");
  try {
    fs.readSync(fd, head, 0, 16, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (!type?.is(head)) throw new TaskError("only a picture (png, jpg, webp, gif) or a recording (mp4, webm) can be shown");
  return { name: path.basename(file), path: found, kind: type.kind };
}
