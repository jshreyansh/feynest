import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { MemoryStore } from "../electron/memory-store.ts";
import {
  DefaultMemoryEngine,
  RunnerMemoryEngine,
  createMemoryEngine,
  fuseRecallHits,
  loadMemoryEngineConfig,
  memoryDocId,
  parseMemoryEngineConfig,
  type MemoryEngineConfig,
} from "../electron/memory-engine.ts";
import { searchNotes, type MemoryNote } from "../shared/memory.ts";
import type { RecallHit } from "../shared/recall.ts";

function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-engine-"));
  const store = new MemoryStore(path.join(base, "memory"), path.join(base, "claude-projects"), () => null);
  const desk = { workdeskId: "desk-1" };
  store.write("workdesk", desk, { name: "left-rail-layout", kind: "decision", description: "Rail layout A for the far-left rail", body: "Panel switches fill their icon; page tabs share one sliding highlight.", author: "you" });
  store.write("workdesk", desk, { name: "release-flow", kind: "howto", description: "How a version ships", body: "Bump the version and run release:mac --local.", author: "you" });
  store.write("you", {}, { name: "short-requests", kind: "preference", description: "Keep task requests compact", body: "Long requests block the manager chat.", author: "you" });
  return { base, store, desk };
}

/** A runner speaking the pilot contract: any-word overlap, so a reworded question still finds its note. */
function fakeRunner(base: string): string {
  const file = path.join(base, "runner.mjs");
  fs.writeFileSync(
    file,
    `import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
const opt = (n) => args[args.indexOf("--" + n) + 1];
const words = (t) => t.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
if (args[0] === "index") {
  const docs = fs.readFileSync(opt("corpus"), "utf8").split("\\n").filter(Boolean).map((l) => JSON.parse(l));
  fs.mkdirSync(opt("store"), { recursive: true });
  fs.writeFileSync(path.join(opt("store"), "docs.json"), JSON.stringify(docs));
} else if (args[0] === "search") {
  const docs = JSON.parse(fs.readFileSync(path.join(opt("store"), "docs.json"), "utf8"));
  const out = [];
  for (const line of fs.readFileSync(opt("questions"), "utf8").split("\\n").filter(Boolean)) {
    const q = JSON.parse(line);
    if (q.query.includes("BOOM")) process.exit(3);
    const qw = new Set(words(q.query));
    const hits = docs
      .map((d) => ({ doc: d.id, score: words(d.text).filter((w) => qw.has(w)).length }))
      .filter((h) => h.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, Number(opt("k")));
    out.push(JSON.stringify({ id: q.id, hits, ms: 1 }));
  }
  fs.writeFileSync(opt("out"), out.join("\\n") + "\\n");
}
`,
  );
  return file;
}

function runnerConfig(base: string, extra: Partial<Extract<MemoryEngineConfig, { engine: "runner" }>> = {}): Extract<MemoryEngineConfig, { engine: "runner" }> {
  return {
    engine: "runner",
    name: "fake",
    command: [process.execPath, fakeRunner(base)],
    store: path.join(base, "engine"),
    sessions: null,
    searchTimeoutMs: 10_000,
    indexTimeoutMs: 10_000,
    ...extra,
  };
}

function visible(store: MemoryStore, desk: { workdeskId: string }): MemoryNote[] {
  return [...store.list("you", desk), ...store.list("workdesk", desk)];
}

test("the default engine answers exactly as searchNotes did", async () => {
  const { store, desk } = setup();
  store.forget("workdesk", desk, "release-flow");
  const notes = visible(store, desk);
  const engine = new DefaultMemoryEngine();
  for (const query of ["", "rail", "layout rail", "release", "version ships", "nothing-matches"]) {
    const expected = searchNotes(notes, query, { limit: 30 });
    const got = await engine.search(query, { notes, limit: 30, sources: ["note"] });
    assert.deepEqual(
      got.map((h) => (h.source === "note" ? [h.note.name, h.score] : null)),
      expected.map((h) => [h.note.name, h.score]),
      query,
    );
  }
  assert.deepEqual(await engine.search("rail", { notes, sources: ["session"] }), []);
});

test("the setting defaults to today's search and refuses an index inside Feynest's or a CLI's data", () => {
  const home = "/home/me";
  assert.deepEqual(loadMemoryEngineConfig("/no/such/file.json", home), { config: { engine: "default" }, problem: null });
  assert.equal(parseMemoryEngineConfig({}, home).config.engine, "default");
  const runner = { engine: "runner", name: "mempalace", command: ["~/.feynest-memory-pilot/engines/mempalace/run"], store: "~/.feynest-memory-pilot/live/mempalace" };
  const ok = parseMemoryEngineConfig(runner, home);
  assert.equal(ok.problem, null);
  assert.deepEqual(ok.config.engine === "runner" && [ok.config.command[0], ok.config.store], [
    "/home/me/.feynest-memory-pilot/engines/mempalace/run",
    "/home/me/.feynest-memory-pilot/live/mempalace",
  ]);
  for (const store of ["~/.feynest/memory-index", "~/.feynest-dev/x", "~/.claude/projects/idx", "~/.codex"]) {
    const bad = parseMemoryEngineConfig({ ...runner, store }, home);
    assert.equal(bad.config.engine, "default", store);
    assert.match(bad.problem ?? "", /inside Feynest's or a CLI's data/);
  }
  assert.equal(parseMemoryEngineConfig({ ...runner, command: ["python3", "run.py"] }, home).config.engine, "default");
  assert.equal(parseMemoryEngineConfig({ ...runner, engine: "chroma" }, home).config.engine, "default");
  assert.equal(createMemoryEngine({ engine: "default" }, { allNotes: () => [] }).isDefault, true);
});

test("the store says when notes change, and lists every note it holds", () => {
  const { store, desk } = setup();
  let changes = 0;
  const off = store.onChanged(() => (changes += 1));
  store.write("workdesk", desk, { name: "another", kind: "fact", description: "Another", body: "x", author: "you" });
  store.edit("workdesk", desk, "another", { body: "y" });
  store.forget("workdesk", desk, "another");
  assert.equal(changes, 3);
  off();
  store.forget("workdesk", desk, "release-flow");
  assert.equal(changes, 3);
  assert.deepEqual(store.all().map((n) => n.name).sort(), ["another", "left-rail-layout", "release-flow", "short-requests"]);
});

test("a runner engine indexes the notes, finds reworded questions, and never returns what the caller can't see", async () => {
  const { base, store, desk } = setup();
  const engine = new RunnerMemoryEngine(runnerConfig(base), { allNotes: () => store.all() });
  const notes = visible(store, desk);
  const query = "which icons does the sidebar highlight";
  // Today's search needs every word, so the reworded question misses.
  assert.deepEqual(searchNotes(notes, query), []);

  // No index yet: today's search answers while the index builds.
  assert.deepEqual(await engine.search(query, { notes }), []);
  await engine.rebuild();
  const firstIndex = engine.indexDir;
  assert.ok(firstIndex && fs.existsSync(firstIndex));

  const hits = await engine.search(query, { notes, limit: 5 });
  assert.equal(hits[0]?.source === "note" && hits[0].note.name, "left-rail-layout");
  assert.equal(hits[0]?.id, memoryDocId({ scope: "workdesk", name: "left-rail-layout", native: null }));

  // A terminal that can't see the workdesk gets none of its notes.
  const onlyYou = store.list("you", desk);
  const scoped = await engine.search("rail highlight requests manager", { notes: onlyYou });
  assert.deepEqual(scoped.map((h) => h.source === "note" && h.note.name), ["short-requests"]);

  // Listing (no words) is still today's listing.
  assert.equal((await engine.search("", { notes })).length, notes.length);

  // A change rebuilds into a fresh index and drops the old one.
  store.edit("workdesk", desk, "release-flow", { body: "Ship from the sidebar menu now." });
  await engine.rebuild();
  assert.notEqual(engine.indexDir, firstIndex);
  assert.equal(fs.existsSync(firstIndex!), false);
  const after = await engine.search("sidebar menu", { notes: visible(store, desk) });
  assert.equal(after[0]?.source === "note" && after[0].note.name, "release-flow");
  engine.dispose();
});

test("a failing runner falls back to today's search", async () => {
  const { base, store, desk } = setup();
  const logs: string[] = [];
  const engine = new RunnerMemoryEngine(runnerConfig(base), { allNotes: () => store.all(), log: (l) => logs.push(l) });
  await engine.rebuild();
  const notes = visible(store, desk);
  const hits = await engine.search("BOOM release", { notes });
  assert.deepEqual(hits, []);
  assert.ok(logs.some((l) => /search failed/.test(l)));
  const withWords = await engine.search("BOOM", { notes: [...notes, { ...notes[0], body: "BOOM" }] });
  assert.equal(withWords.length, 1);
  engine.dispose();

  const broken = new RunnerMemoryEngine(runnerConfig(base, { command: [path.join(base, "missing-runner")] }), { allNotes: () => store.all(), log: (l) => logs.push(l) });
  await broken.rebuild();
  assert.equal(broken.indexDir, null);
  assert.ok(logs.some((l) => /index failed/.test(l)));
  assert.equal((await broken.search("release", { notes }))[0]?.source === "note" && "found", "found");
  broken.dispose();
});

test("session chunks come back once per session, and only when asked for", async () => {
  const { base, store, desk } = setup();
  const corpus = path.join(base, "corpus.jsonl");
  const chunk = (n: number, text: string) =>
    JSON.stringify({ id: `session:claude:abc#${n}`, source: "session", title: "Rail work", text, updated: "2026-12-01T10:00:00Z", path: "/x/abc.jsonl" });
  fs.writeFileSync(corpus, [
    JSON.stringify({ id: "note:workdesk/ignored", source: "note", title: "x", text: "zebra", updated: "", path: "/x" }),
    chunk(0, "we tried the zebra crossing idea"),
    chunk(1, "zebra stripes again"),
  ].join("\n"));
  const engine = new RunnerMemoryEngine(runnerConfig(base, { sessions: corpus }), { allNotes: () => store.all() });
  await engine.rebuild();
  const notes = visible(store, desk);
  assert.deepEqual(await engine.search("zebra", { notes }), []);
  const hits = await engine.search("zebra", { notes, sources: ["note", "session"] });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].source === "session" && hits[0].session.sessionId, "abc");
  engine.dispose();
});

test("recall merges the record and an engine by rank", () => {
  const hit = (id: string, origin: "record" | "memory"): RecallHit => ({
    doc: { id, at: "2026-12-01T00:00:00Z", kind: origin === "memory" ? "note" : "prompt", origin, text: id, nodes: [], summary: id },
    score: 1,
    why: [],
  });
  const fused = fuseRecallHits([hit("r1", "record"), hit("r2", "record")], [hit("m1", "memory"), hit("m2", "memory")], 3);
  assert.deepEqual(fused.map((h) => h.doc.id), ["m1", "r1", "m2"]);
});
