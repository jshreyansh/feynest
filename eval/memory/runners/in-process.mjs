// Node-only SQLite FTS5 + MiniLM control. No Python or hosted inference.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';

const root = path.resolve(process.env.FEYNEST_MEMORY_PILOT || path.join(os.homedir(), '.feynest-memory-pilot'));
const engine = path.join(root, 'engines/inproc');
const { positionals: [command], values: args } = parseArgs({ allowPositionals: true, options: {
  store: { type: 'string' }, corpus: { type: 'string' }, questions: { type: 'string' },
  k: { type: 'string', default: '10' }, out: { type: 'string' },
} });
function confined(value) {
  const p = path.resolve(value);
  const relative = path.relative(fs.realpathSync(root), p);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Writes must stay in pilot root');
  // Reject symlink ancestors as well as lexical escapes.
  let parent = p;
  while (!fs.existsSync(parent)) parent = path.dirname(parent);
  const real = path.relative(fs.realpathSync(root), fs.realpathSync(parent));
  if (real.startsWith('..') || path.isAbsolute(real)) throw new Error('Symlink escapes pilot root');
  return p;
}
function rows(file) { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(JSON.parse); }
if (!['index', 'search'].includes(command) || !args.store) throw new Error('Expected index|search --store');
const store = confined(args.store);
const { pipeline, env } = await import(pathToFileURL(path.join(engine, 'node_modules/@huggingface/transformers/dist/transformers.node.mjs')).href);
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = path.join(engine, 'models/');
env.cacheDir = path.join(engine, 'cache');
env.backends.onnx.wasm.numThreads = 2;
// Hard fail on accidental JS network attempts; the shell wrapper also denies native network.
globalThis.fetch = async () => { throw new Error('Pilot prohibits network'); };
const embed = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', { dtype: 'fp32', device: 'cpu', session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 } });
// FeatureExtractionPipeline forwards only pooling/normalize, so cap its tokenizer directly.
Object.defineProperty(embed.tokenizer, 'model_max_length', { get: () => 256 });
async function vector(text) {
  const output = await embed(text, { pooling: 'mean', normalize: true, truncation: true, max_length: 256 });
  return new Float32Array(output.data);
}
if (command === 'index') {
  const free = fs.statfsSync(root); if (free.bavail * free.bsize < 1.5 * 1024 ** 3) throw new Error('Below 1.5 GiB free-space floor');
  fs.mkdirSync(store, { recursive: true });
  const file = path.join(store, 'index.sqlite');
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE IF NOT EXISTS docs(id TEXT PRIMARY KEY, vector BLOB); CREATE VIRTUAL TABLE IF NOT EXISTS texts USING fts5(id UNINDEXED, text, tokenize='porter unicode61');");
  const put = db.prepare('INSERT INTO docs VALUES (?, ?)');
  const text = db.prepare('INSERT INTO texts(id, text) VALUES (?, ?)');
  const docs = rows(args.corpus).filter(d => d.source !== 'note' || (d.status ?? 'active') === 'active');
  db.exec('BEGIN; DELETE FROM docs; DELETE FROM texts;');
  for (let i = 0; i < docs.length; i++) {
    if (i % 50 === 0) {
      const free = fs.statfsSync(root);
      if (free.bavail * free.bsize < 1.5 * 1024 ** 3) throw new Error('Below 1.5 GiB free-space floor');
    }
    const doc = docs[i]; const content = doc.title + '\n' + doc.text;
    const v = await vector(content);
    put.run(doc.id, Buffer.from(v.buffer, v.byteOffset, v.byteLength)); text.run(doc.id, content);
    if (i % 50 === 0) console.error(`indexed ${i}/${docs.length}`);
  }
  db.exec('COMMIT; VACUUM;'); db.close();
  console.log(JSON.stringify({ documents: docs.length, network: 'denied' }));
} else {
  const db = new DatabaseSync(path.join(store, 'index.sqlite'), { readOnly: true });
  const docs = db.prepare('SELECT id, vector FROM docs').all().map(d => ({ id: d.id,
    vector: new Float32Array(Uint8Array.from(d.vector).buffer) }));
  const lexical = db.prepare('SELECT id FROM texts WHERE texts MATCH ? ORDER BY bm25(texts) LIMIT 60');
  const k = Number(args.k); if (!Number.isInteger(k) || k < 1) throw new Error('Invalid k');
  const out = confined(args.out); fs.mkdirSync(path.dirname(out), { recursive: true });
  const fd = fs.openSync(out, 'w');
  await vector('Local memory retrieval warmup.');
  for (const q of rows(args.questions)) {
    const start = performance.now(); const query = await vector(q.query);
    const semantic = docs.map(d => { let score = 0; for (let j = 0; j < query.length; j++) score += query[j] * d.vector[j]; return { id: d.id, score }; })
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, 60);
    const terms = q.query.match(/[\p{L}\p{N}_]+/gu) || [];
    const lex = terms.length ? lexical.all(terms.map(t => '"' + t + '"').join(' OR ')) : [];
    const scores = new Map();
    for (const list of [semantic, lex]) list.forEach((d, rank) => scores.set(d.id, (scores.get(d.id) || 0) + 1 / (60 + rank + 1)));
    const hits = [...scores].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, k).map(([doc, score]) => ({ doc, score }));
    fs.writeSync(fd, JSON.stringify({ id: q.id, hits, ms: performance.now() - start }) + '\n');
  }
  fs.closeSync(fd); db.close();
}
