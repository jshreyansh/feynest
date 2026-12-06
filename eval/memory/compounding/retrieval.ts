/**
 * One command for the retrieval comparison: the held-out set (committed in
 * heldout/) and, when present, the pilot's 72 questions over the private
 * corpus in ~/.feynest-memory-pilot (read only; nothing from it is written into
 * the repository). Every engine sees the same documents and questions; the
 * pilot's validator and scorer are reused unchanged.
 *
 *   pnpm eval:memory:retrieval
 *   pnpm eval:memory:retrieval --sets heldout --engines today-recall,keyword,hybrid
 *   pnpm eval:memory:retrieval --engine ./path/to/engine.ts   # adds a stream's engine
 *
 * Engines:
 *   today-recall        what the recall tool runs today (shared/recall.ts BM25 over active notes)
 *   today-query-memory  shared/memory.ts searchNotes, behind query_memory today
 *   keyword             SQLite FTS5 BM25 (porter, unicode61) over active notes and sessions
 *   hybrid              keyword + all-MiniLM-L6-v2 embeddings, fused by reciprocal rank (k=60)
 *
 * An engine that can't run (for example, the embedding model isn't installed)
 * is reported as unavailable with the reason, never dropped from the table.
 * Results go to ~/.feynest-memory-eval (0700), never into the repository.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { parseNote, searchNotes, type MemoryNote, type MemoryScope } from "../../../shared/memory.ts";
import { recall } from "../../../shared/recall.ts";
import { scoreQuestions, validateDataset, validateResults, type EvalQuestion, type MemoryDoc, type SearchResult } from "../engine-eval.ts";
import { loadHeldout } from "./heldout.ts";
import { noteRecallDoc } from "./subjects/today.ts";

export const K = 10;

/** What a stream's engine module exports by default: () => RetrievalEngine. */
export interface RetrievalEngine {
  name: string;
  /** Index the corpus. Status, scope and kind are on each doc; gating them is the engine's job. */
  index(docs: MemoryDoc[]): Promise<void>;
  search(query: string, k: number): Promise<Array<{ doc: string; score: number }>>;
  close?(): Promise<void> | void;
}

export class Unavailable extends Error {}

function noteOf(d: MemoryDoc): MemoryNote {
  const n = parseNote(d.raw ?? "", { scope: d.scope as MemoryScope, fileName: path.basename(d.path), mtime: d.updated });
  if (!n) throw new Error(`${d.id}: note does not parse from its raw text`);
  return n;
}

const served = (d: MemoryDoc) => d.source === "session" || (d.status ?? "active") === "active";

/** The recall tool today: notes only, active only, ranked by shared/recall.ts with recency from the newest doc. */
export function todayRecall(): RetrievalEngine {
  let docs: Array<ReturnType<typeof noteRecallDoc>> = [];
  let now = 0;
  return {
    name: "today-recall",
    async index(all) {
      const notes = all.filter((d) => d.source === "note" && served(d));
      docs = notes.map((d) => ({ ...noteRecallDoc(noteOf(d)), id: d.id }));
      now = Math.max(...all.map((d) => Date.parse(d.updated)).filter(Number.isFinite));
    },
    async search(query, k) {
      return recall(docs, { text: query, limit: k }, now).map((h) => ({ doc: h.doc.id, score: h.score }));
    },
  };
}

/** query_memory today: shared/memory.ts searchNotes (every word must appear). */
export function todayQueryMemory(): RetrievalEngine {
  let entries: Array<{ id: string; note: MemoryNote }> = [];
  return {
    name: "today-query-memory",
    async index(all) {
      entries = all.filter((d) => d.source === "note").map((d) => ({ id: d.id, note: noteOf(d) }));
    },
    async search(query, k) {
      const ids = new Map(entries.map((e) => [e.note, e.id]));
      return searchNotes(entries.map((e) => e.note), query, { limit: k }).map((h) => ({ doc: ids.get(h.note)!, score: h.score }));
    },
  };
}

const terms = (q: string) => q.match(/[\p{L}\p{N}_]+/gu) ?? [];

class Fts {
  private db = new DatabaseSync(":memory:");
  private lexical;
  constructor(docs: MemoryDoc[]) {
    this.db.exec("CREATE VIRTUAL TABLE texts USING fts5(id UNINDEXED, text, tokenize='porter unicode61')");
    const put = this.db.prepare("INSERT INTO texts(id, text) VALUES (?, ?)");
    this.db.exec("BEGIN");
    for (const d of docs) put.run(d.id, `${d.title}\n${d.text}`);
    this.db.exec("COMMIT");
    this.lexical = this.db.prepare("SELECT id, bm25(texts) AS s FROM texts WHERE texts MATCH ? ORDER BY bm25(texts), id LIMIT ?");
  }
  search(query: string, limit: number) {
    const t = terms(query);
    if (!t.length) return [];
    return (this.lexical.all(t.map((x) => `"${x.replace(/"/g, '""')}"`).join(" OR "), limit) as Array<{ id: string; s: number }>).map((r) => ({ doc: r.id, score: -r.s }));
  }
  close() {
    this.db.close();
  }
}

export function keyword(): RetrievalEngine {
  let fts: Fts | null = null;
  return {
    name: "keyword",
    async index(all) {
      fts = new Fts(all.filter(served));
    },
    async search(query, k) {
      return fts!.search(query, k);
    },
    close() {
      fts?.close();
    },
  };
}

export const PILOT_DIR = path.resolve(process.env.FEYNEST_MEMORY_PILOT || path.join(os.homedir(), ".feynest-memory-pilot"));

type Embed = (text: string) => Promise<Float32Array>;

/** The pilot's local MiniLM install, read only. No network: remote models off and fetch refused. */
async function loadEmbedder(pilot = PILOT_DIR): Promise<Embed> {
  const engine = path.join(pilot, "engines/inproc");
  const lib = path.join(engine, "node_modules/@huggingface/transformers/dist/transformers.node.mjs");
  const model = path.join(engine, "models/Xenova/all-MiniLM-L6-v2/onnx");
  if (!fs.existsSync(lib)) throw new Unavailable(`transformers.js not installed at ${lib}`);
  if (!fs.existsSync(model)) throw new Unavailable(`all-MiniLM-L6-v2 not installed at ${model}`);
  const { pipeline, env } = await import(pathToFileURL(lib).href);
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = path.join(engine, "models/");
  env.cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-cm-eval-cache-"));
  env.backends.onnx.wasm.numThreads = 2;
  globalThis.fetch = (async () => {
    throw new Error("the retrieval eval makes no network requests");
  }) as typeof fetch;
  const embed = await pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2", { dtype: "fp32", device: "cpu", session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 } });
  Object.defineProperty(embed.tokenizer, "model_max_length", { get: () => 256 });
  return async (text) => new Float32Array((await embed(text, { pooling: "mean", normalize: true, truncation: true, max_length: 256 })).data);
}

export function hybrid(embedder: () => Promise<Embed> = () => loadEmbedder()): RetrievalEngine {
  let fts: Fts | null = null;
  let vectors: Array<{ id: string; v: Float32Array }> = [];
  let embed: Embed;
  return {
    name: "hybrid",
    async index(all) {
      embed = await embedder();
      const docs = all.filter(served);
      fts = new Fts(docs);
      vectors = [];
      for (const d of docs) vectors.push({ id: d.id, v: await embed(`${d.title}\n${d.text}`) });
      await embed("warm up");
    },
    async search(query, k) {
      const q = await embed(query);
      const semantic = vectors
        .map((d) => {
          let s = 0;
          for (let j = 0; j < q.length; j++) s += q[j] * d.v[j];
          return { doc: d.id, score: s };
        })
        .sort((a, b) => b.score - a.score || a.doc.localeCompare(b.doc))
        .slice(0, 60);
      const fused = new Map<string, number>();
      for (const list of [semantic, fts!.search(query, 60)]) list.forEach((d, rank) => fused.set(d.doc, (fused.get(d.doc) ?? 0) + 1 / (60 + rank + 1)));
      return [...fused].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, k).map(([doc, score]) => ({ doc, score }));
    },
    close() {
      fts?.close();
    },
  };
}

export const BUILTIN: Record<string, () => RetrievalEngine> = {
  "today-recall": todayRecall,
  "today-query-memory": todayQueryMemory,
  keyword,
  hybrid: () => hybrid(),
};

export interface DataSet {
  name: string;
  docs: MemoryDoc[];
  questions: EvalQuestion[];
}

export function loadPilot(dir = PILOT_DIR): DataSet | { name: string; unavailable: string } {
  const corpus = path.join(dir, "corpus.jsonl");
  const qs = path.join(dir, "questions.jsonl");
  if (!fs.existsSync(corpus) || !fs.existsSync(qs)) return { name: "pilot-72", unavailable: `no pilot corpus at ${dir}` };
  const read = <T>(f: string) => fs.readFileSync(f, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as T);
  const docs = read<MemoryDoc>(corpus);
  const questions = read<EvalQuestion>(qs);
  validateDataset(docs, questions);
  return { name: `pilot-${questions.length}`, docs, questions };
}

export type EngineRun =
  | { engine: string; set: string; ok: true; score: ReturnType<typeof scoreQuestions>; indexMs: number; rows: SearchResult[] }
  | { engine: string; set: string; ok: false; unavailable: string };

export async function runEngine(make: () => RetrievalEngine, set: DataSet, k = K): Promise<EngineRun> {
  const engine = make();
  try {
    const t0 = performance.now();
    await engine.index(set.docs);
    const indexMs = performance.now() - t0;
    const rows: SearchResult[] = [];
    for (const q of set.questions) {
      const start = performance.now();
      const hits = await engine.search(q.query, k);
      rows.push({ id: q.id, hits, ms: performance.now() - start });
    }
    validateResults(rows, set.questions, set.docs, k);
    return { engine: engine.name, set: set.name, ok: true, score: scoreQuestions(set.questions, rows, k), indexMs, rows };
  } catch (error) {
    if (error instanceof Unavailable) return { engine: engine.name, set: set.name, ok: false, unavailable: error.message };
    throw error;
  } finally {
    await engine.close?.();
  }
}

const pct = (v: number | null) => (v === null ? "  –  " : `${(v * 100).toFixed(0).padStart(4)}%`);
const num = (v: number | null) => (v === null ? "  –  " : v.toFixed(2).padStart(5));

export function formatTable(set: string, runs: EngineRun[]): string {
  const ok = runs.filter((r): r is Extract<EngineRun, { ok: true }> => r.ok);
  if (!ok.length) return [`${set}`, ...runs.map((r) => `  ${r.engine}: unavailable (${(r as { unavailable: string }).unavailable})`), ""].join("\n");
  const cats = Object.keys(ok[0].score.byCategory);
  const w = Math.max(...runs.map((r) => r.engine.length), 18);
  const lines = [`${set} (${ok[0].score.overall.questions} questions, k=${K})`];
  lines.push(`  ${"category".padEnd(12)} ${"engine".padEnd(w)}  hit@1  hit@5   MRR  forbidden  no-answer-empty`);
  for (const c of [...cats, "overall"]) {
    for (const r of runs) {
      if (!r.ok) {
        if (c === "overall") lines.push(`  ${c.padEnd(12)} ${r.engine.padEnd(w)}  unavailable: ${r.unavailable}`);
        continue;
      }
      const s = c === "overall" ? r.score.overall : r.score.byCategory[c];
      if (!s.questions) continue;
      lines.push(`  ${c.padEnd(12)} ${r.engine.padEnd(w)}  ${pct(s.hit1)}  ${pct(s.hit5)}  ${num(s.mrr)}  ${pct(s.forbiddenHitRate).padStart(9)}  ${pct(s.negativeEmptyRate).padStart(15)}`);
    }
  }
  return lines.join("\n") + "\n";
}

async function main() {
  const { values } = parseArgs({
    options: {
      sets: { type: "string", default: "heldout,pilot" },
      engines: { type: "string", default: "today-recall,today-query-memory,keyword,hybrid" },
      engine: { type: "string", multiple: true },
      out: { type: "string", default: path.join(os.homedir(), ".feynest-memory-eval") },
      pilot: { type: "string", default: PILOT_DIR },
    },
  });
  const makers: Array<() => RetrievalEngine> = values.engines.split(",").filter(Boolean).map((n) => {
    if (!BUILTIN[n]) throw new Error(`unknown engine ${n}; one of ${Object.keys(BUILTIN).join(", ")}`);
    return BUILTIN[n];
  });
  for (const m of values.engine ?? []) makers.push((await import(pathToFileURL(path.resolve(m)).href)).default as () => RetrievalEngine);
  const sets: Array<DataSet | { name: string; unavailable: string }> = [];
  for (const s of values.sets.split(",")) {
    if (s === "heldout") sets.push({ name: "heldout", ...loadHeldout() });
    else if (s === "pilot") sets.push(loadPilot(values.pilot));
    else throw new Error(`unknown set ${s}`);
  }
  const all: EngineRun[] = [];
  for (const set of sets) {
    if ("unavailable" in set) {
      console.log(`${set.name}: unavailable (${set.unavailable})\n`);
      continue;
    }
    const runs: EngineRun[] = [];
    for (const make of makers) runs.push(await runEngine(make, set));
    all.push(...runs);
    console.log(formatTable(set.name, runs));
  }
  fs.mkdirSync(values.out, { recursive: true, mode: 0o700 });
  fs.chmodSync(values.out, 0o700);
  const file = path.join(values.out, `retrieval-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(file, JSON.stringify(all.map((r) => (r.ok ? { engine: r.engine, set: r.set, score: r.score, indexMs: r.indexMs, rows: r.rows } : r)), null, 2) + "\n", { mode: 0o600 });
  console.log(`Results: ${file}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
