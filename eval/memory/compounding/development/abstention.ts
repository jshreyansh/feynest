/** Development-only abstention calibration (T-47 round 2). Never loads a held-out
 * or blind set. Runs the engine with its default tuning (or FEYNEST_ENGINE_TUNING)
 * over three development corpora and their unrelated questions:
 *   small  — note-paraphrases.json notes and questions, plus unrelated.json "small"
 *   mixed  — mixed-corpus.json notes, sessions and questions, plus unrelated.json "mixed"
 *   pilot  — the private pilot corpus and its 72 questions, plus unrelated.json "pilot"
 *
 * pnpm exec tsx eval/memory/compounding/development/abstention.ts \
 *   --sets small,mixed,pilot --out /private/tmp/t47r2/run.json [--pilot-index path] [--features]
 *
 * Aggregates go to stdout; per-question rows (with --features: measurements
 * the calibration read) go to --out with mode 0600. Pilot rows hold private
 * text, so --out must stay outside the repository.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { MemorySearchEngine, contentWords, type EngineNote, type EngineSessionChunk } from '../../../../electron/memory-search/engine.ts';
import { bundledModelFiles, bundledRuntimeDir, loadModel } from '../../../../electron/memory-search/load.ts';
import { parseNote } from '../../../../shared/memory.ts';
import { dot, type Embedder } from '../../../../electron/memory-search/embedder.ts';
import { loadPilot } from '../retrieval.ts';

interface Question { id: string; query: string; category: string; expected: string[]; forbidden: string[] }
interface Corpus { name: string; notes: EngineNote[]; sessions: EngineSessionChunk[]; questions: Question[]; sources?: Array<'notes' | 'sessions'> }

const here = (f: string) => new URL(`./${f}`, import.meta.url);
const read = (f: string) => JSON.parse(fs.readFileSync(here(f), 'utf8'));
const unrelated = read('unrelated.json') as Record<'small' | 'mixed' | 'pilot', string[]>;
const negatives = (set: keyof typeof unrelated) => unrelated[set].map((query, i) => ({ id: `u-${set}-${i + 1}`, query, category: 'negative', expected: [], forbidden: [] }));

function note(id: string, n: { name?: string; description: string; body: string; kind?: string; status?: string; supersedes?: string; replacedBy?: string }, dir: string): EngineNote {
  return { id, name: n.name ?? id, description: n.description, body: n.body, dir, scope: 'folder', kind: n.kind ?? 'decision', status: n.status ?? 'active',
    created: '2026-11-20', updated: '2026-11-20', supersedes: n.supersedes ?? null, replacedBy: n.replacedBy ?? null, tainted: false };
}

function small(): Corpus {
  const d = read('note-paraphrases.json');
  return { name: 'small', sources: ['notes'], notes: d.notes.map((n: any) => note(n.name, n, '/dev-notes')), sessions: [],
    questions: [...d.queries.map((q: any) => ({ ...q, category: q.expected.length ? 'reworded' : 'negative', forbidden: [] })), ...negatives('small')] };
}

function mixed(): Corpus {
  const d = read('mixed-corpus.json');
  return { name: 'mixed', notes: d.notes.map((n: any) => note(n.name, n, '/dev-notes')),
    sessions: d.sessions.map((s: any) => ({ id: s.id, folder: '/eval', worktree: null, workdesk: 'eval', title: s.title, text: s.text, updated: '2026-11-20' })),
    questions: [...d.queries.map((q: any) => ({ forbidden: [], ...q })), ...negatives('mixed')] };
}

function pilot(): Corpus {
  const set = loadPilot();
  if ('unavailable' in set) throw new Error(set.unavailable);
  const notes: EngineNote[] = [], sessions: EngineSessionChunk[] = [];
  for (const d of set.docs) {
    if (d.source === 'note') {
      const parsed = parseNote(d.raw ?? '', { scope: d.scope!, fileName: path.basename(d.path), mtime: d.updated });
      if (!parsed) throw new Error(`invalid note ${d.id}`);
      notes.push({ ...parsed, id: d.id, dir: path.dirname(d.path) });
    } else sessions.push({ id: d.id, folder: '/eval', worktree: null, workdesk: 'eval', title: d.title, text: d.text, updated: d.updated });
  }
  return { name: 'pilot', notes, sessions, questions: [...set.questions, ...negatives('pilot')] };
}

const matches = (doc: string, e: string) => doc === e || doc.split('#')[0] === e;

/** Measurements the calibration reads, for the top candidates of an
 * unconstrained ranking (abstention switched off for this one call). */
async function features(engine: MemorySearchEngine, embedder: Embedder, query: string, options: Parameters<MemorySearchEngine['search']>[1]) {
  const internals = engine as unknown as { rows: Map<number, { n: number; parent: string; source: string; vec: Float32Array | null; meta: any }>; db: any };
  const saved = { ...engine.tuning };
  Object.assign(engine.tuning, { abstainBelow: -2, weakMeaning: -2, keywordOnlyCoverage: -1, wordRescue: -1 });
  let open;
  try { open = await engine.search(query, { ...options, limit: 8 }); } finally { Object.assign(engine.tuning, saved); }
  const q = await embedder.embed(query);
  const bestRow = new Map<string, { n: number; m: number }>();
  const all: number[] = [];
  for (const row of internals.rows.values()) {
    if (!row.vec) continue;
    const m = dot(q, row.vec);
    const was = bestRow.get(row.parent);
    if (!was || m > was.m) bestRow.set(row.parent, { n: row.n, m });
  }
  for (const v of bestRow.values()) all.push(v.m);
  all.sort((a, b) => b - a);
  const text = internals.db.prepare('SELECT title, body FROM fts WHERE rowid = ?');
  const words = contentWords(query);
  const containing = new Map(words.map(w => [w, new Set((internals.db.prepare('SELECT rowid AS n FROM fts WHERE fts MATCH ?').all(`"${w.replace(/"/g, '""')}"`) as Array<{ n: number }>).map(r => internals.rows.get(r.n)?.parent))]));
  const docs = bestRow.size;
  const weight = (w: string) => Math.log((docs + 1) / (containing.get(w)!.size + 0.5));
  const totalWeight = words.reduce((a, w) => a + weight(w), 0);
  const cands = open.hits.map(h => ({ h, best: bestRow.get(h.doc)! }));
  const texts = cands.map(c => { const r = text.get(c.best.n); return `${r.title}\n${r.body}`; });
  const ev = await embedder.evidence!(query, texts, words);
  return {
    candidates: cands.map((c, i) => ({ doc: c.h.doc, source: c.h.source, meaning: c.best.m,
      wordsRank: Number(c.h.why.find(w => w.startsWith('words rank'))?.slice(11) ?? 0),
      coverage: totalWeight > 0 ? words.filter(w => containing.get(w)!.has(c.h.doc)).reduce((a, w) => a + weight(w), 0) / totalWeight : 0,
      literal: words.filter(w => containing.get(w)!.has(c.h.doc)).length, words: words.length,
      tokenMean: ev[i].mean, tokenQuartile: ev[i].lowerQuartile })),
    m: all.slice(0, 10), docs,
  };
}

async function main() {
  const { values } = parseArgs({ options: { sets: { type: 'string', default: 'small,mixed' }, out: { type: 'string' }, 'pilot-index': { type: 'string' }, features: { type: 'boolean', default: false } } });
  const resources = path.resolve('resources/memory-engine');
  const model = await loadModel({ runtimeDir: bundledRuntimeDir(resources), files: bundledModelFiles(resources) });
  const tuning = process.env.FEYNEST_ENGINE_TUNING ? JSON.parse(process.env.FEYNEST_ENGINE_TUNING) : undefined;
  const out: Record<string, unknown> = {};
  for (const name of values.sets!.split(',')) {
    const corpus = name === 'small' ? small() : name === 'mixed' ? mixed() : name === 'pilot' ? pilot() : null;
    if (!corpus) throw new Error(`unknown development set ${name}`);
    const dbPath = name === 'pilot' && values['pilot-index'] ? values['pilot-index'] : ':memory:';
    const engine = new MemorySearchEngine({ dbPath, embedder: model.embedder, modelId: model.modelId, tuning });
    try {
      engine.syncNotes(corpus.notes); engine.syncSessions(corpus.sessions); await engine.embedPending();
      const dirs = [...new Set(corpus.notes.map(n => n.dir))];
      const rows = [];
      for (const q of corpus.questions) {
        const start = performance.now();
        const opts = { audience: { workdesk: 'eval', folder: '/eval', worktree: null, noteDirs: dirs }, sources: corpus.sources, limit: 10 };
        const r = await engine.search(q.query, opts);
        const ms = performance.now() - start;
        const rank = r.hits.findIndex(h => q.expected.some(e => matches(h.doc, e))) + 1;
        rows.push({ ...q, rank, ms, abstained: r.abstained, returned: r.hits.length, forbiddenHit: r.hits.some(h => q.forbidden.some(f => matches(h.doc, f))),
          hits: r.hits.map(h => ({ doc: h.doc, source: h.source, why: h.why })), signals: r.signals,
          ...(values.features ? { features: await features(engine, model.embedder, q.query, opts) } : {}) });
      }
      const pos = rows.filter(r => r.expected.length), neg = rows.filter(r => !r.expected.length), forb = rows.filter(r => r.forbidden.length);
      const ownNeg = neg.filter(r => !r.id.startsWith('u-')), newNeg = neg.filter(r => r.id.startsWith('u-'));
      const ms = rows.map(r => r.ms).sort((a, b) => a - b);
      const summary = { set: name, positives: pos.length,
        hit1: pos.filter(r => r.rank === 1).length / pos.length,
        hit5: pos.filter(r => r.rank > 0 && r.rank <= 5).length / pos.length,
        mrr: pos.reduce((s, r) => s + (r.rank ? 1 / r.rank : 0), 0) / pos.length,
        originalNegativesEmpty: `${ownNeg.filter(r => !r.returned).length}/${ownNeg.length}`,
        newUnrelatedEmpty: `${newNeg.filter(r => !r.returned).length}/${newNeg.length}`,
        forbiddenHits: `${forb.filter(r => r.forbiddenHit).length}/${forb.length}`,
        latencyMs: { p50: ms[Math.floor(ms.length / 2)], p95: ms[Math.floor(ms.length * 0.95)] } };
      console.log(JSON.stringify(summary));
      out[name] = { summary, rows };
    } finally { engine.close(); }
  }
  if (values.out) { fs.mkdirSync(path.dirname(values.out), { recursive: true, mode: 0o700 }); fs.writeFileSync(values.out, JSON.stringify(out) + '\n', { mode: 0o600 }); }
}
await main();
