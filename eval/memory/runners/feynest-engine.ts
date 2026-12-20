/**
 * Eval runner for Feynest's own memory engine (electron/memory-search), the
 * code the app runs, driven the way eval/memory/engine-eval.ts drives every
 * runner: `index --corpus --store` then `search --store --questions --k --out`.
 *
 *   FEYNEST_ENGINE_MODE=keyword|hybrid (default hybrid)
 *   FEYNEST_ENGINE_MODEL=<dir with model.onnx|model_quantized.onnx + tokenizer.json> (default: the bundled int8 model)
 *   FEYNEST_ENGINE_RESOURCES=<resources/memory-engine> (default: this checkout's)
 *   FEYNEST_ENGINE_RERANKER=<dir with onnx/model_quantized.onnx + tokenizer.json>|none (default: the bundled one)
 *   FEYNEST_ENGINE_SIGNALS=<file>: also write each question's abstention signals there
 *   FEYNEST_ENGINE_TUNING=<json>: override thresholds (development questions only)
 *
 * Questions may carry `audience: {workdesk, folder, worktree}`; the default is
 * the workdesk and folder the corpus was taken from. Run under
 * in-process.sh's network sandbox or plain node --experimental-strip-types.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { claudeProjectDirName, parseNote, type MemoryScope } from "../../../shared/memory.ts";
import { MemorySearchEngine, type EngineNote, type EngineSessionChunk } from "../../../electron/memory-search/engine.ts";
import { bundledModelFiles, bundledRerankerFiles, bundledRuntimeDir, loadModel, loadReranker } from "../../../electron/memory-search/load.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const resources = path.resolve(process.env.FEYNEST_ENGINE_RESOURCES || path.join(repo, "resources", "memory-engine"));
const mode = process.env.FEYNEST_ENGINE_MODE || "hybrid";
if (!["keyword", "hybrid"].includes(mode)) throw new Error("FEYNEST_ENGINE_MODE must be keyword or hybrid");
const memoryRoot = path.join(os.homedir(), ".feynest", "memory");
const DEFAULT_AUDIENCE = {
  workdesk: process.env.FEYNEST_EVAL_WORKDESK || "canvas-mwf1cwa8-2",
  folder: process.env.FEYNEST_EVAL_FOLDER || repo,
  worktree: null as string | null,
};

const { positionals: [command], values: args } = parseArgs({
  allowPositionals: true,
  options: { keep: { type: "boolean", default: false }, store: { type: "string" }, corpus: { type: "string" }, questions: { type: "string" }, k: { type: "string", default: "10" }, out: { type: "string" } },
});
if (!["index", "search"].includes(command) || !args.store) throw new Error("Expected index|search --store");
// Nothing reaches the network from here: the model and runtime are local files.
globalThis.fetch = async () => {
  throw new Error("the memory engine eval prohibits network access");
};

function rows<T>(file: string): T[] {
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as T);
}

const placeCache = new Map<string, { folder: string; worktree: string | null }>();
/** The repository main folder and linked worktree of a directory, as MemoryStore.placeOf finds them. */
function placeOf(cwd: string) {
  const cached = placeCache.get(cwd);
  if (cached) return cached;
  let place = { folder: path.resolve(cwd), worktree: null as string | null };
  try {
    const [top, common] = execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel", "--git-common-dir"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n");
    const commonDir = path.resolve(cwd, common);
    const main = path.basename(commonDir) === ".git" ? path.dirname(commonDir) : top;
    place = { folder: main, worktree: path.resolve(top) === path.resolve(main) ? null : path.resolve(top) };
  } catch {
    // Not a repository (or gone): the folder is the directory itself.
  }
  placeCache.set(cwd, place);
  return place;
}

function noteDirsFor(audience: { workdesk: string | null; folder: string | null; worktree: string | null }): string[] {
  const dirs = [path.join(memoryRoot, "you")];
  if (audience.workdesk) dirs.push(path.join(memoryRoot, "workdesks", audience.workdesk.replace(/[^A-Za-z0-9._-]/g, "-")));
  if (audience.folder) {
    const folder = path.join(memoryRoot, "folders", claudeProjectDirName(audience.folder));
    dirs.push(folder);
    if (audience.worktree) dirs.push(path.join(folder, "worktrees", claudeProjectDirName(audience.worktree)));
  }
  return dirs;
}

async function engine(store: string) {
  let embedder = null;
  let modelId = "none";
  let problem: string | null = null;
  if (mode === "hybrid") {
    const modelDir = process.env.FEYNEST_ENGINE_MODEL;
    const files = modelDir
      ? { model: fs.existsSync(path.join(modelDir, "onnx", "model.onnx")) ? path.join(modelDir, "onnx", "model.onnx") : path.join(modelDir, "onnx", "model_quantized.onnx"), tokenizer: path.join(modelDir, "tokenizer.json") }
      : bundledModelFiles(resources);
    const loaded = await loadModel({ runtimeDir: bundledRuntimeDir(resources), files });
    embedder = loaded.embedder;
    modelId = loaded.modelId;
    console.error(`model ${files.model} loaded in ${loaded.loadMs.toFixed(0)} ms`);
  } else {
    problem = "keyword-only run";
  }
  let reranker = null;
  const rerankerDir = process.env.FEYNEST_ENGINE_RERANKER;
  if (mode === "hybrid" && command === "search" && rerankerDir && rerankerDir !== "none") {
    const files = rerankerDir ? { model: path.join(rerankerDir, "onnx", "model_quantized.onnx"), tokenizer: path.join(rerankerDir, "tokenizer.json") } : bundledRerankerFiles(resources);
    const loaded = await loadReranker({ runtimeDir: bundledRuntimeDir(resources), files });
    reranker = loaded.reranker;
    console.error(`relevance model ${files.model} loaded in ${loaded.loadMs.toFixed(0)} ms`);
  }
  const tuning = process.env.FEYNEST_ENGINE_TUNING ? JSON.parse(process.env.FEYNEST_ENGINE_TUNING) : undefined;
  return new MemorySearchEngine({ dbPath: path.join(store, "index.sqlite"), embedder, modelId, embedderProblem: problem, reranker, tuning });
}

interface CorpusDoc {
  id: string;
  source: "note" | "session";
  scope?: MemoryScope;
  title: string;
  text: string;
  updated: string;
  path: string;
  raw?: string;
  status?: string;
  cwd?: string;
}

const store = path.resolve(args.store);
fs.mkdirSync(store, { recursive: true });

if (command === "index") {
  // --keep updates an existing index in place (what changed is re-read, the rest kept).
  if (!args.keep) fs.rmSync(path.join(store, "index.sqlite"), { force: true });
  const e = await engine(store);
  const docs = rows<CorpusDoc>(args.corpus!);
  const notes: EngineNote[] = [];
  const sessions: EngineSessionChunk[] = [];
  for (const d of docs) {
    if (d.source === "note") {
      const note = parseNote(d.raw ?? "", { scope: d.scope!, fileName: path.basename(d.path), mtime: d.updated });
      if (!note) throw new Error(`unparseable note ${d.id}`);
      notes.push({
        id: d.id,
        dir: path.dirname(d.path),
        scope: note.scope,
        kind: note.kind,
        status: note.status,
        name: note.name,
        description: note.description,
        body: note.body,
        created: note.created,
        updated: note.updated,
        supersedes: note.supersedes,
        replacedBy: note.replacedBy,
        tainted: note.tainted,
        appliesTo: note.appliesTo,
      });
    } else {
      const place = d.cwd ? placeOf(d.cwd) : { folder: null, worktree: null };
      sessions.push({ id: d.id, folder: place.folder, worktree: place.worktree, workdesk: null, title: d.title, text: d.text, updated: d.updated });
    }
  }
  const started = performance.now();
  e.syncNotes(notes);
  e.syncSessions(sessions);
  await e.embedPending();
  const counts = e.documentCount;
  e.close();
  console.log(JSON.stringify({ mode, ...counts, indexMs: Math.round(performance.now() - started) }));
} else {
  const e = await engine(store);
  const k = Number(args.k);
  const out = fs.openSync(path.resolve(args.out!), "w", 0o600);
  const signalsFile = process.env.FEYNEST_ENGINE_SIGNALS ? fs.openSync(process.env.FEYNEST_ENGINE_SIGNALS, "w", 0o600) : null;
  await e.search("warm up", { audience: { ...DEFAULT_AUDIENCE, noteDirs: noteDirsFor(DEFAULT_AUDIENCE) }, limit: 1 });
  for (const q of rows<{ id: string; query: string; audience?: typeof DEFAULT_AUDIENCE }>(args.questions!)) {
    const audience = { ...DEFAULT_AUDIENCE, ...(q.audience ?? {}) };
    const started = performance.now();
    const result = await e.search(q.query, { audience: { ...audience, noteDirs: noteDirsFor(audience) }, limit: k });
    const ms = performance.now() - started;
    fs.writeSync(out, JSON.stringify({ id: q.id, hits: result.hits.map((h) => ({ doc: h.doc, score: h.score })), ms }) + "\n");
    if (signalsFile !== null) fs.writeSync(signalsFile, JSON.stringify({ id: q.id, abstained: result.abstained, signals: result.signals, coverage: result.coverage, top: result.hits.slice(0, 3).map((h) => [h.doc, h.why]) }) + "\n");
  }
  fs.closeSync(out);
  if (signalsFile !== null) fs.closeSync(signalsFile);
  e.close();
}
