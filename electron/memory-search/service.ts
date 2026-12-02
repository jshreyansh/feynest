/** The utility process owns SQLite, tokenization and ONNX. Main sends only
 * caller-visible notes; session scope is checked again before ranking. */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { MemoryNote } from '../../shared/memory.ts';
import { MemorySearchEngine, type EngineAudience, type EngineSearchResult, type EngineEnvironment } from './engine.ts';
import { bundledModelFiles, bundledRuntimeDir, loadModel } from './load.ts';
import { readRecordedSessions } from './sessions.ts';
import type { MemorySessionHit } from '../memory-engine.ts';

export interface ServiceConfig { resources: string; index: string; record: string; keyword?: boolean }
export interface SearchRequest {
  query: string;
  notes: MemoryNote[];
  audience: Omit<EngineAudience, 'noteDirs'>;
  sources?: ('notes' | 'sessions')[];
  limit?: number;
  includeHistory?: boolean;
  includeRecheck?: boolean;
  records?: { id: string; text: string; at: string }[];
}
export interface ServiceResult extends EngineSearchResult { sessions: Record<string, MemorySessionHit> }
export const noteId = (n: MemoryNote) => `note:${n.filePath ?? `${n.scope}/${n.native ?? ''}/${n.name}`}`;

export class SearchService {
  private constructor(private readonly engine: MemorySearchEngine, private readonly config: ServiceConfig) {}
  static async create(config: ServiceConfig) {
    let model = null, problem = config.keyword ? 'keyword-only mode selected' : null;
    if (!config.keyword) {
      try { model = await loadModel({ runtimeDir: bundledRuntimeDir(config.resources), files: bundledModelFiles(config.resources) }); }
      catch (e) { problem = `bundled meaning model unavailable: ${e instanceof Error ? e.message : String(e)}`; }
    }
    fs.mkdirSync(path.dirname(config.index), { recursive: true, mode: 0o700 });
    const engine = new MemorySearchEngine({ dbPath: config.index, embedder: model?.embedder ?? null, modelId: model?.modelId ?? 'none', embedderProblem: problem });
    return new SearchService(engine, config);
  }
  async search(req: SearchRequest): Promise<ServiceResult> {
    if (!req || typeof req.query !== 'string' || req.query.length > 16000 || !Array.isArray(req.notes) || !req.audience || ![req.audience.workdesk, req.audience.folder, req.audience.worktree].every(v => v === null || typeof v === 'string')) throw new Error('invalid memory search request');
    const notes = req.notes.map(n => ({ ...n, id: noteId(n), dir: n.filePath ? path.dirname(n.filePath) : `scope:${n.scope}` }));
    const recordDir = `record:${req.audience.workdesk}`;
    if (req.audience.workdesk) for (const r of req.records ?? []) {
      if (typeof r.id !== 'string' || typeof r.text !== 'string' || typeof r.at !== 'string') throw new Error('invalid recall candidate');
      notes.push({ id:r.id, dir:recordDir, scope:'workdesk', kind:'event', status:'active', name:r.id, description:'', body:r.text, created:r.at, updated:r.at, supersedes:null, replacedBy:null, tainted:false } as typeof notes[number]);
    }
    this.engine.syncNotes(notes);
    const wantsSessions = req.sources?.includes('sessions') === true;
    const recorded: Awaited<ReturnType<typeof readRecordedSessions>> = wantsSessions ? await readRecordedSessions(this.config.record) : { chunks: [], hits: {}, problem: null };
    if (wantsSessions) this.engine.syncSessions(recorded.chunks, recorded.problem);
    // Searches remain responsive while the rebuild warms; coverage reports
    // pending vectors. Markdown changes synchronously invalidate old vectors.
    void this.engine.embedPending();
    const environment: EngineEnvironment = {};
    const cwd = req.audience.worktree ?? req.audience.folder;
    if (cwd) {
      try { environment.branch = execFileSync('git', ['-C', cwd, 'branch', '--show-current'], { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* unknown: branch-gated procedures are withheld */ }
    }
    // Tool versions are not asserted by the caller. Unknown versions withhold
    // a constrained procedure until the serving stream has reliable evidence.
    const result = await this.engine.search(req.query, { audience: { ...req.audience, noteDirs: [...new Set(notes.map(n => n.dir))] }, sources: req.sources, limit: req.limit, includeHistory: req.includeHistory, includeRecheck: req.includeRecheck, environment });
    return { ...result, sessions: Object.fromEntries(result.hits.filter(h => h.source === 'session').flatMap(h => recorded.hits[h.doc] ? [[h.doc, recorded.hits[h.doc]]] : [])) };
  }
  close() { this.engine.close(); }
}
