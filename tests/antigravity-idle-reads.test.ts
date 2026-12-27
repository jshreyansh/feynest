import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readAntigravitySummary } from "../electron/antigravity-session.ts";
import { antigravityTranscriptFile, readAntigravityUserPrompts } from "../electron/antigravity-transcript.ts";

function folder(t: { after(fn: () => void): void }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-idle-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function stepLog(dir: string): { db: string; file: string } {
  const db = path.join(dir, "conversation_summaries.db");
  const file = antigravityTranscriptFile(db, "c1");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return { db, file };
}

const said = (text: string, step?: number) =>
  JSON.stringify({ ...(step === undefined ? {} : { step_index: step }), type: "USER_INPUT", content: `<USER_REQUEST>${text}</USER_REQUEST>` });
const texts = (db: string) => readAntigravityUserPrompts(db, "c1").map((p) => `${p.step}:${p.text}`);

test("an unchanged step log isn't opened again, and a grown one is read from where it ended", (t) => {
  const { db, file } = stepLog(folder(t));
  const filler = `${JSON.stringify({ type: "GENERIC", content: "x".repeat(200_000) })}\n`;
  fs.writeFileSync(file, `${said("première ✓", 0)}\n${filler}`);
  assert.deepEqual(texts(db), ["0:première ✓"]);

  let bytes = 0;
  const readSync = fs.readSync;
  t.mock.method(fs, "readSync", ((...args: Parameters<typeof readSync>) => {
    const count = readSync(...args);
    bytes += count;
    return count;
  }) as typeof readSync);
  assert.deepEqual(texts(db), ["0:première ✓"]);
  assert.equal(bytes, 0);

  const more = `${said("deuxième", 2)}\n`;
  fs.appendFileSync(file, more);
  assert.deepEqual(texts(db), ["0:première ✓", "2:deuxième"]);
  assert.equal(bytes, Buffer.byteLength(more));
});

test("a line caught half written is read whole once it's finished", (t) => {
  const { db, file } = stepLog(folder(t));
  const line = Buffer.from(said("naïve é"));
  const cut = line.indexOf(Buffer.from("é")) + 1; // inside a character
  fs.writeFileSync(file, Buffer.concat([Buffer.from('{"type":"GENERIC"}\n'), line.subarray(0, cut)]));
  assert.deepEqual(texts(db), []);
  fs.appendFileSync(file, line.subarray(cut));
  assert.deepEqual(texts(db), ["1:naïve é"], "a finished step without its newline counts");
  fs.appendFileSync(file, `\n${said("next")}\n`);
  assert.deepEqual(texts(db), ["1:naïve é", "2:next"], "and only once");
});

test("a step log that was cut short or replaced is read from the start", (t) => {
  const { db, file } = stepLog(folder(t));
  fs.writeFileSync(file, `${said("one", 0)}\n${said("two", 1)}\n`);
  assert.equal(texts(db).length, 2);
  fs.writeFileSync(file, `${said("new", 0)}\n`);
  assert.deepEqual(texts(db), ["0:new"]);
  const other = `${file}.new`;
  fs.writeFileSync(other, `${said("replaced", 0)}\n${said("again", 1)}\n${said("more", 2)}\n`);
  fs.renameSync(other, file);
  assert.deepEqual(texts(db), ["0:replaced", "1:again", "2:more"]);
  fs.rmSync(file);
  assert.deepEqual(texts(db), []);
});

// Opened for writing, each read ended by deleting agy's -wal file. The folder
// watch saw that and read again, for as long as an agy terminal was open.
test("reading agy's summaries leaves its files in place, so a read can't set off the next", (t) => {
  const db = path.join(folder(t), "conversation_summaries.db");
  const agy = new DatabaseSync(db);
  agy.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE conversation_summaries (conversation_id TEXT, status TEXT, title TEXT, preview TEXT, step_count INTEGER,
      not_fully_idle INTEGER, last_modified_time TEXT, last_user_input_time TEXT);
    INSERT INTO conversation_summaries (conversation_id, title) VALUES ('c1', 'First');`);
  agy.close();

  assert.equal(readAntigravitySummary(db, "c1")?.title, "First");
  const wal = fs.statSync(`${db}-wal`);
  for (let i = 0; i < 3; i++) readAntigravitySummary(db, "c1");
  assert.equal(fs.statSync(`${db}-wal`).ino, wal.ino);
  assert.equal(fs.statSync(`${db}-wal`).mtimeMs, wal.mtimeMs);

  // agy can still write, and what it writes is seen.
  const again = new DatabaseSync(db);
  again.exec("UPDATE conversation_summaries SET title = 'Second'");
  assert.equal(readAntigravitySummary(db, "c1")?.title, "Second");
  again.close();
  assert.equal(readAntigravitySummary(db, "c1")?.title, "Second");
});
