/** Retrieval-only adapter. Frozen corpus has no session scope metadata; it is a
 * single synthetic audience. Scope isolation is checked separately by fixtures. */
import path from 'node:path';
import fs from 'node:fs';
import { MemorySearchEngine, type EngineNote, type EngineSessionChunk } from '../../../../electron/memory-search/engine.ts';
import { bundledModelFiles, bundledRuntimeDir, loadModel, loadReranker, bundledRerankerFiles } from '../../../../electron/memory-search/load.ts';
import { parseNote } from '../../../../shared/memory.ts';
import type { MemoryDoc } from '../../engine-eval.ts';
import type { RetrievalEngine } from '../retrieval.ts';

export default function create(): RetrievalEngine {
  let engine: MemorySearchEngine;
  let dirs: string[] = [];
  const keyword = process.env.FEYNEST_ENGINE_MODE === 'keyword';
  return {
    name: keyword ? 'feynest-keyword' : 'feynest-hybrid',
    async index(docs: MemoryDoc[]) {
      const resources = path.resolve('resources/memory-engine');
      const model = keyword ? null : await loadModel({ runtimeDir: bundledRuntimeDir(resources), files: bundledModelFiles(resources) });
      const ranker = !keyword && process.env.FEYNEST_ENGINE_RERANKER === 'bundled' ? (await loadReranker({ runtimeDir: bundledRuntimeDir(resources), files: bundledRerankerFiles(resources) })).reranker : null;
      engine = new MemorySearchEngine({ reranker: ranker, dbPath: process.env.FEYNEST_ENGINE_EVAL_INDEX ?? ':memory:', embedder: model?.embedder ?? null, modelId: model?.modelId ?? 'none', embedderProblem: keyword ? 'keyword comparison' : null, tuning: { rerankOrder: false, ...(process.env.FEYNEST_ENGINE_TUNING ? JSON.parse(process.env.FEYNEST_ENGINE_TUNING) : {}) } });
      const notes: EngineNote[] = [], sessions: EngineSessionChunk[] = [];
      for (const d of docs) {
        if (d.source === 'note') {
          const note = parseNote(d.raw ?? '', { scope: d.scope!, fileName: path.basename(d.path), mtime: d.updated });
          if (!note) throw new Error(`invalid note ${d.id}`);
          notes.push({ ...note, id: d.id, dir: path.dirname(d.path) });
        } else sessions.push({ id: d.id, folder: '/eval', worktree: null, workdesk: 'eval', title: d.title, text: d.text, updated: d.updated });
      }
      dirs = [...new Set(notes.map(n => n.dir))];
      engine.syncNotes(notes); engine.syncSessions(sessions);
      await engine.embedPending();
    },
    async search(query, limit) {
      const result = await engine.search(query, { audience: { workdesk: 'eval', folder: '/eval', worktree: null, noteDirs: dirs }, limit });
      if (process.env.FEYNEST_ENGINE_SIGNALS) fs.appendFileSync(process.env.FEYNEST_ENGINE_SIGNALS, JSON.stringify({ query, ...result.signals, abstained: result.abstained }) + '\n', { mode: 0o600 });
      return result.hits.map(h => ({ doc: h.doc, score: h.score }));
    },
    close() { engine?.close(); },
  };
}
