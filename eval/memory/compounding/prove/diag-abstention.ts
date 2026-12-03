/**
 * T-54 post-hoc diagnostic (changes nothing, scores nothing): why the engine
 * returned no memory for most future-v1 tasks in paired-run1. For each task it
 * reports the engine's query-level signals and, for every note in scope, the
 * per-document corroboration the engine requires (meaning, token-evidence
 * lower quartile and mean). Output is aggregate numbers keyed by task id; no
 * task text is printed.
 *   pnpm exec tsx eval/memory/compounding/prove/diag-abstention.ts <arm dir> <out.json> [queries.jsonl]
 */
import fs from "node:fs"; import path from "node:path";
import { MemoryStore } from "../../../../electron/memory-store.ts";
import { MemorySearchEngine, DEFAULT_TUNING, contentWords } from "../../../../electron/memory-search/engine.ts";
import { loadModel, bundledModelFiles, bundledRuntimeDir } from "../../../../electron/memory-search/load.ts";
const [dir, outFile, queriesFile] = process.argv.slice(2);
const HERE = path.dirname(new URL(import.meta.url).pathname);
const tasks = fs.readFileSync(queriesFile ?? path.join(HERE, "future-v1/tasks.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const world = JSON.parse(fs.readFileSync(path.join(HERE, "future-v1/world.json"), "utf8"));
const store = new MemoryStore(path.join(dir, "memory"), path.join(dir, "no-native"), () => null);
const resources = path.resolve("resources/memory-engine");
const m = await loadModel({ runtimeDir: bundledRuntimeDir(resources), files: bundledModelFiles(resources) });
const engine = new MemorySearchEngine({ reranker: null, dbPath: ":memory:", embedder: m.embedder, modelId: m.modelId });
const notes = store.all();
engine.syncNotes(notes.map((n) => ({ ...n, id: `note:${n.scope}/${n.name}`, dir: path.dirname(n.filePath!) })));
await engine.embedPending();
const t = DEFAULT_TUNING;
const cos = (a: Float32Array, b: Float32Array) => { let d = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] ** 2; y += b[i] ** 2; } return d / Math.sqrt(x * y); };
const textOf = (n: typeof notes[number]) => `${n.description}\n${n.name.replace(/-/g, " ")}\n${n.body}`;
const vecs = new Map<string, Float32Array>();
for (const n of notes) vecs.set(`${n.scope}/${n.name}`, await m.embedder.embed(textOf(n)));
const rows = [];
for (const task of tasks) {
  const q = task.prompt ?? task.query; const a = world.audiences[task.audience ?? "main"];
  const place = { workdeskId: a.workdesk, folder: a.folder, worktree: a.worktree };
  const dirs = (["you", "workdesk", "folder", "worktree"] as const).flatMap((s) => { const d = store.dirFor(s, place); return d ? [d] : []; });
  const res: any = await engine.search(q, { audience: { workdesk: a.workdesk, folder: a.folder, worktree: a.worktree, noteDirs: dirs }, limit: 10 });
  const words = contentWords(q);
  const qv = await m.embedder.embed(q);
  const inScope = notes.filter((n) => dirs.includes(path.dirname(n.filePath!)) && n.status === "active");
  const ev = await m.embedder.evidence(q, inScope.map(textOf), words);
  const per = inScope.map((n, i) => ({ note: `${n.scope}/${n.name}`, meaning: +cos(qv, vecs.get(`${n.scope}/${n.name}`)!).toFixed(3), lq: +ev[i].lowerQuartile.toFixed(3), mean: +ev[i].mean.toFixed(3) }))
    .map((p) => ({ ...p, passesFloor: p.meaning >= t.evidenceMeaningFloor, passesQuartile: p.lq >= t.evidenceTokenQuartile, passesMeanOrMeaning: p.meaning >= t.evidenceMeaning || p.mean >= t.evidenceTokenMean }))
    .sort((x, y) => y.meaning - x.meaning);
  rows.push({ id: task.id, kind: task.kind, contentWords: words.length, abstained: res.abstained, hits: res.hits.length, signals: res.signals, top3: per.slice(0, 3) });
}
fs.writeFileSync(outFile, JSON.stringify({ tuning: t, rows }, null, 2));
engine.close();
