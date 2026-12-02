/**
 * The held-out retrieval set: a synthetic corpus (heldout/notes/**.md in
 * today's note format, heldout/sessions.jsonl) and questions written before
 * any engine ran on it (heldout/HOW-WRITTEN.md). Builds the pilot's
 * MemoryDoc shape so engine-eval's validator and scorer apply unchanged.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseNote, type MemoryScope } from "../../../shared/memory.ts";
import { validateDataset, type EvalQuestion, type MemoryDoc } from "../engine-eval.ts";

export const HELDOUT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "heldout");

function jsonl<T>(file: string): T[] {
  return fs.readFileSync(file, "utf8").split("\n").filter((l) => l.trim()).map((l, i) => {
    try {
      return JSON.parse(l) as T;
    } catch {
      throw new Error(`${file}:${i + 1}: invalid JSON`);
    }
  });
}

export function loadHeldout(dir = HELDOUT_DIR): { docs: MemoryDoc[]; questions: EvalQuestion[] } {
  const docs: MemoryDoc[] = [];
  for (const scope of fs.readdirSync(path.join(dir, "notes")).sort()) {
    const folder = path.join(dir, "notes", scope);
    for (const file of fs.readdirSync(folder).filter((f) => f.endsWith(".md")).sort()) {
      const raw = fs.readFileSync(path.join(folder, file), "utf8");
      const note = parseNote(raw, { scope: scope as MemoryScope, fileName: file });
      if (!note) throw new Error(`heldout note ${scope}/${file} does not parse`);
      docs.push({ id: `note:${note.scope}/${note.name}`, source: "note", scope: note.scope, kind: note.kind, title: note.description, text: note.body, updated: note.updated, path: `notes/${scope}/${file}`, status: note.status, name: note.name, raw });
    }
  }
  for (const s of jsonl<{ doc: string; cli: string; title: string; updated: string; text: string }>(path.join(dir, "sessions.jsonl"))) {
    docs.push({ id: s.doc, source: "session", title: s.title, text: s.text, updated: s.updated, path: `sessions.jsonl#${s.doc}` });
  }
  const questions = jsonl<EvalQuestion>(path.join(dir, "questions.jsonl"));
  validateDataset(docs, questions);
  return { docs, questions };
}
