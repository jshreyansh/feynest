/** Local retrieval pilot. node --experimental-strip-types eval/memory/engine-eval.ts
 * Private corpus/questions/results live outside git in ~/.feynest-memory-pilot.
 * Config: [{name, command: [executable, ...args], installDir?: absolutePath}].
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { parseNote, searchNotes, type MemoryScope } from '../../shared/memory.ts';

export interface MemoryDoc {
  id: string; source: 'note' | 'session'; scope?: MemoryScope; kind?: string;
  title: string; text: string; updated: string; path: string;
  status?: string; name?: string; raw?: string;
}
export interface EvalQuestion {
  id: string; query: string;
  category: 'reworded' | 'decision' | 'superseded' | 'temporal' | 'howto' | 'session' | 'negative' | 'pending' | 'scope';
  expected: string[]; forbidden: string[]; explain?: string;
  /** Who asks: their workdesk, folder and worktree. Runners default to the corpus's own. */
  audience?: {workdesk?: string | null; folder?: string | null; worktree?: string | null};
  evidence?: Array<{doc: string; quote: string}>;
}
export interface SearchResult { id: string; hits: Array<{doc: string; score: number}>; ms: number }
interface Runner { name: string; command: string[]; installDir?: string }
const categories = new Set(['reworded', 'decision', 'superseded', 'temporal', 'howto', 'session', 'negative', 'pending', 'scope']);
/** Questions whose right answer may be nothing: unrelated, waiting for approval, or another folder's. */
const mayBeEmpty = new Set(['negative', 'pending', 'scope']);
const self = fileURLToPath(import.meta.url);
const home = path.join(os.homedir(), '.feynest-memory-pilot');
function jsonl<T>(file: string): T[] {
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(l => l.trim()).map((l, i) => {
    try { return JSON.parse(l) as T; } catch { throw new Error(`${file}:${i + 1}: invalid JSON`); }
  });
}
function writeLines(file: string, rows: unknown[]) { fs.writeFileSync(file, rows.map(x => JSON.stringify(x)).join('\n') + '\n', {mode: 0o600}); }
function unique(values: string[], label: string) {
  if (new Set(values).size !== values.length) throw new Error(`Duplicate ${label}`);
}
function matches(doc: string, expected: string) {
  return doc === expected || (expected.startsWith('session:') && !expected.includes('#') && doc.split('#')[0] === expected);
}
export function validateDataset(docs: MemoryDoc[], questions: EvalQuestion[]) {
  if (!docs.length || !questions.length) throw new Error('Empty corpus or question set');
  unique(docs.map(d => d.id), 'corpus id'); unique(questions.map(q => q.id), 'question id');
  const ids = new Set(docs.map(d => d.id));
  const sessions = new Set(docs.filter(d => d.source === 'session').map(d => d.id.split('#')[0]));
  const exists = (id: string) => ids.has(id) || sessions.has(id);
  for (const d of docs) {
    if (typeof d.id !== 'string' || !['note', 'session'].includes(d.source) ||
        ![d.title, d.text, d.updated, d.path].every(v => typeof v === 'string')) throw new Error('Invalid corpus document');
  }
  for (const q of questions) {
    if (!q.id || typeof q.query !== 'string' || !q.query.trim() || !categories.has(q.category) ||
        !Array.isArray(q.expected) || !Array.isArray(q.forbidden) || (q.explain !== undefined && typeof q.explain !== 'string')) throw new Error('Invalid question');
    if (q.category === 'negative' && q.expected.length) throw new Error(`${q.id}: a negative question has no answer`);
    if (!mayBeEmpty.has(q.category) && !q.expected.length) throw new Error(`${q.id}: only negative, pending and scope questions may have no answer`);
    for (const id of [...q.expected, ...q.forbidden]) if (typeof id !== 'string' || !exists(id)) throw new Error(`${q.id}: unknown label ${id}`);
    if (q.expected.some(id => q.forbidden.includes(id))) throw new Error(`${q.id}: conflicting labels`);
    for (const e of q.evidence ?? []) {
      const d = docs.find(d => d.id === e.doc);
      if (!d || !e.quote.trim() || !d.text.toLowerCase().includes(e.quote.toLowerCase()) || !q.expected.some(id => matches(e.doc, id))) throw new Error(`${q.id}: invalid evidence`);
    }
  }
}
export function validateResults(rows: SearchResult[], questions: EvalQuestion[], docs: MemoryDoc[], k: number) {
  const qids = new Set(questions.map(q => q.id)); const ids = new Set(docs.map(d => d.id));
  unique(rows.map(r => r.id), 'result id');
  if (rows.length !== questions.length) throw new Error(`Expected ${questions.length} result rows, received ${rows.length}`);
  for (const r of rows) {
    if (!qids.has(r.id) || !Number.isFinite(r.ms) || r.ms < 0 || !Array.isArray(r.hits) || r.hits.length > k) throw new Error(`Invalid result ${r.id}`);
    unique(r.hits.map(h => h.doc), `hits in ${r.id}`);
    for (const h of r.hits) if (!ids.has(h.doc) || !Number.isFinite(h.score)) throw new Error(`${r.id}: unknown document or invalid score`);
  }
}
function percentile(values: number[], p: number) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}
export function scoreQuestions(questions: EvalQuestion[], rows: SearchResult[], k = 10) {
  const byId = new Map(rows.map(r => [r.id, r]));
  function group(qs: EvalQuestion[]) {
    const positive = qs.filter(q => q.expected.length); const negative = qs.filter(q => !q.expected.length);
    const rank = (q: EvalQuestion) => {
      const hits = byId.get(q.id)!.hits;
      return hits.findIndex(h => q.expected.some(e => matches(h.doc, e))) + 1;
    };
    const ranks = positive.map(rank);
    const forbiddenQueries = qs.filter(q => q.forbidden.length);
    const forbidden = (q: EvalQuestion) => byId.get(q.id)!.hits.some(h => q.forbidden.some(f => matches(h.doc, f)));
    const ratio = (n: number, d: number) => d ? n / d : null;
    return {questions: qs.length, positive: positive.length, negative: negative.length,
      hit1: ratio(ranks.filter(r => r === 1).length, positive.length),
      hit5: ratio(ranks.filter(r => r > 0 && r <= 5).length, positive.length),
      hitK: ratio(ranks.filter(r => r > 0 && r <= k).length, positive.length),
      mrr: ratio(ranks.reduce((s, r) => s + (r ? 1 / r : 0), 0), positive.length),
      forbiddenQueries: forbiddenQueries.length,
      forbiddenHitRate: ratio(forbiddenQueries.filter(forbidden).length, forbiddenQueries.length),
      negativeEmptyRate: ratio(negative.filter(q => byId.get(q.id)!.hits.length === 0).length, negative.length),
      latencyMs: {p50: percentile(qs.map(q => byId.get(q.id)!.ms), .5), p95: percentile(qs.map(q => byId.get(q.id)!.ms), .95)}};
  }
  return {overall: group(questions), byCategory: Object.fromEntries([...categories].map(c => [c, group(questions.filter(q => q.category === c))]))};
}
export function directorySize(dir: string): {logicalBytes: number; allocatedBytes: number} {
  const seen = new Set<string>(); let logicalBytes = 0, allocatedBytes = 0;
  const walk = (p: string) => {
    const s = fs.lstatSync(p);
    if (s.isSymbolicLink()) return; // Don't accidentally count dependencies outside the isolated install.
    if (s.isDirectory()) { for (const name of fs.readdirSync(p)) walk(path.join(p, name)); return; }
    const key = `${s.dev}:${s.ino}`; if (seen.has(key)) return; seen.add(key);
    logicalBytes += s.size; allocatedBytes += s.blocks * 512;
  };
  if (fs.existsSync(dir)) walk(dir);
  return {logicalBytes, allocatedBytes};
}
function arg(args: string[], key: string, fallback?: string) {
  const i = args.indexOf(key); return i < 0 ? fallback : args[i + 1];
}
function baseline(args: string[]) {
  const store = arg(args, '--store'); if (!store) throw new Error('--store required');
  fs.mkdirSync(store, {recursive: true});
  if (args[0] === 'index') {
    const docs = jsonl<MemoryDoc>(arg(args, '--corpus')!);
    // Use actual searchNotes and parseNote; sessions have never been part of today's recall.
    const entries = docs.filter(d => d.source === 'note').map(d => {
      const note = parseNote(d.raw ?? '', {scope: d.scope!, fileName: d.path, mtime: d.updated});
      if (!note) throw new Error(`Baseline needs original note raw frontmatter: ${d.id}`);
      return {id: d.id, note};
    });
    fs.writeFileSync(path.join(store, 'notes.json'), JSON.stringify(entries), {mode: 0o600});
  } else if (args[0] === 'search') {
    const entries = JSON.parse(fs.readFileSync(path.join(store, 'notes.json'), 'utf8')) as Array<{id: string; note: NonNullable<ReturnType<typeof parseNote>>}>;
    const notes = entries.map(e => e.note); const ids = new Map(entries.map(e => [e.note, e.id]));
    const k = Number(arg(args, '--k', '10'));
    const rows = jsonl<EvalQuestion>(arg(args, '--questions')!).map(q => {
      const start = performance.now();
      const hits = searchNotes(notes, q.query, {limit: k}).map(h => ({doc: ids.get(h.note)!, score: h.score}));
      return {id: q.id, hits, ms: performance.now() - start};
    });
    writeLines(arg(args, '--out')!, rows);
  } else throw new Error('Unknown baseline operation');
}
function readResources(stderr: string) {
  if (process.platform === 'darwin') {
    const cpu = stderr.match(/([\d.]+)\s+real\s+([\d.]+)\s+user\s+([\d.]+)\s+sys/);
    const rss = stderr.match(/(\d+)\s+maximum resident set size/);
    return {userSeconds: cpu ? Number(cpu[2]) : null, systemSeconds: cpu ? Number(cpu[3]) : null, peakRssBytes: rss ? Number(rss[1]) : null};
  }
  const user = stderr.match(/User time \(seconds\):\s*([\d.]+)/);
  const sys = stderr.match(/System time \(seconds\):\s*([\d.]+)/);
  const rss = stderr.match(/Maximum resident set size \(kbytes\):\s*(\d+)/);
  return {userSeconds: user ? Number(user[1]) : null, systemSeconds: sys ? Number(sys[1]) : null, peakRssBytes: rss ? Number(rss[1]) * 1024 : null};
}
async function run(command: string[], args: string[], log: string) {
  const timed = ['darwin', 'linux'].includes(process.platform) && fs.existsSync('/usr/bin/time');
  const exe = timed ? '/usr/bin/time' : command[0];
  const argv = timed ? [process.platform === 'darwin' ? '-l' : '-v', ...command, ...args] : [...command.slice(1), ...args];
  const fd = fs.openSync(log, 'w', 0o600); const start = performance.now();
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(exe, argv, {stdio: ['ignore', fd, fd], env: {...process.env, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', DO_NOT_TRACK: '1'}});
      child.on('error', reject); child.on('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`Runner failed (${code ?? signal}); see ${log}`)));
    });
  } finally { fs.closeSync(fd); }
  const wallMs = performance.now() - start;
  return {wallMs, ...readResources(fs.readFileSync(log, 'utf8'))};
}
async function main(args: string[]) {
  if (args[0] === '--baseline') { baseline(args.slice(1)); return; }
  const data = path.resolve(arg(args, '--data', home)!);
  const k = Number(arg(args, '--k', '10')); if (!Number.isInteger(k) || k < 5) throw new Error('--k must be an integer >= 5');
  const corpus = path.join(data, 'corpus.jsonl'), questionsFile = path.resolve(arg(args, '--questions', path.join(data, 'questions.jsonl'))!);
  // Results for another question set (the held-out one) are kept apart by a tag.
  const tag = arg(args, '--tag', ''); if (tag && !/^[a-z0-9-]+$/.test(tag)) throw new Error('--tag: lowercase letters, digits and dashes');
  const docs = jsonl<MemoryDoc>(corpus), questions = jsonl<EvalQuestion>(questionsFile);
  validateDataset(docs, questions);
  const config = arg(args, '--config');
  const runners: Runner[] = config ? JSON.parse(fs.readFileSync(config, 'utf8')) : [{name: 'baseline', command: [process.execPath, '--experimental-strip-types', self, '--baseline']}];
  if (!Array.isArray(runners) || !runners.length) throw new Error('Config must be a nonempty runner array');
  unique(runners.map(r => r.name), 'runner name');
  for (const runner of runners) {
    if (!/^[a-zA-Z0-9_-]+$/.test(runner.name) || !Array.isArray(runner.command) || !runner.command.length || !runner.command.every(x => typeof x === 'string')) throw new Error('Invalid runner config');
    const results = path.join(data, 'results'); fs.mkdirSync(results, {recursive: true, mode: 0o700});
    const store = path.join(data, 'engines', runner.name, 'index'); fs.mkdirSync(store, {recursive: true, mode: 0o700});
    const index = await run(runner.command, ['index', '--corpus', corpus, '--store', store], path.join(results, `${runner.name}-index.log`));
    const out = path.join(results, `${runner.name}${tag ? '-' + tag : ''}.jsonl`);
    const search = await run(runner.command, ['search', '--store', store, '--questions', questionsFile, '--k', String(k), '--out', out], path.join(results, `${runner.name}-search.log`));
    const rows = jsonl<SearchResult>(out); validateResults(rows, questions, docs, k);
    const install = runner.installDir ? path.resolve(runner.installDir) : null;
    const report = {engine: runner.name, generatedAt: new Date().toISOString(), k,
      corpusSha256: createHash('sha256').update(fs.readFileSync(corpus)).digest('hex'),
      questionsSha256: createHash('sha256').update(fs.readFileSync(questionsFile)).digest('hex'),
      corpusDocs: docs.length, questions: questions.length, command: runner.command,
      index, search, indexSize: directorySize(store), installSize: install ? directorySize(install) : runner.command.includes('--baseline') ? {logicalBytes: 0, allocatedBytes: 0} : null,
      installDir: install, runtime: {node: process.version, platform: process.platform, arch: process.arch},
      ...scoreQuestions(questions, rows, k),
      limits: ['RSS is OS time maximum resident set size, not summed simultaneous process-tree RSS; CPU is user/system time, not energy.',
        'Query latency is runner-reported, warm single-pass in file order; process startup is in search.wallMs. No cold-cache or sustained-load claim.',
        'Install size is null unless installDir is configured; symlinks are excluded and hardlinks counted once. No incremental dependency bytes for baseline; shared Node runtime excluded.',
        'Negative empty rate measures abstention only; nearest-neighbor nonempty hits are not automatically judged relevant.',
        'hit@k is any expected document within k returned hits; MRR uses raw returned rank. Session labels match any chunk; each question contributes at most one success.',
        'Existing stores are rebuilt by each runner without harness deletion; index.wallMs may include warm-cache effects. Offline environment flags are not a network sandbox.']};
    fs.writeFileSync(path.join(results, `${runner.name}${tag ? '-' + tag : ''}.json`), JSON.stringify(report, null, 2) + '\n', {mode: 0o600});
    console.log(JSON.stringify({engine: runner.name, index, search, indexSize: report.indexSize, installSize: report.installSize, overall: report.overall, byCategory: report.byCategory}, null, 2));
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === self) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
