import type { MemoryEngine, MemoryEngineHit, MemorySearchOptions, MemorySearchResponse } from '../memory-engine.ts';
import type { ServiceConfig, SearchRequest, ServiceResult } from './service.ts';

export interface EngineProcess {
  postMessage(value: unknown): void;
  on(event: 'message', cb: (message: any) => void): unknown;
  on(event: 'exit', cb: (code: number) => void): unknown;
  kill(): unknown;
}
/** No Electron or SQLite import in main's client. Factory also permits a
 * deterministic transport test for crashes, timeouts, and concurrent calls. */
export class BuiltinMemoryEngine implements MemoryEngine {
  readonly name = 'feynest-hybrid';
  readonly isDefault = false;
  readonly ranksRecord = true;
  private child: EngineProcess | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private seq = 0;
  private disposed = false;
  private pending = new Map<number, { resolve: (r: ServiceResult) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  constructor(
    private readonly fork: () => EngineProcess,
    private readonly log: (s: string) => void = () => {},
    private readonly timeout = 120_000,
    private readonly idleTimeoutMs = 5 * 60_000,
  ) {}
  private clearIdleTimer() {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
  }
  private scheduleIdleShutdown() {
    this.clearIdleTimer();
    if (this.disposed || !this.child || this.pending.size > 0 || !(this.idleTimeoutMs > 0)) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.pending.size === 0 && this.child) {
        this.log('stopping idle memory utility process');
        this.stop('memory utility process idle shutdown');
      }
    }, this.idleTimeoutMs);
    this.idleTimer.unref?.();
  }
  private stop(reason: string, kill = true) {
    this.clearIdleTimer();
    const child = this.child; this.child = null;
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error(reason)); }
    this.pending.clear();
    if (kill) child?.kill();
  }
  private process() {
    if (this.disposed) throw new Error('memory engine disposed');
    this.clearIdleTimer();
    if (this.child) return this.child;
    const child = this.fork(); this.child = child;
    child.on('message', (msg: { id: number; result?: ServiceResult; error?: string }) => {
      if (this.child !== child) return;
      const p = this.pending.get(msg?.id); if (!p) return;
      clearTimeout(p.timer); this.pending.delete(msg.id);
      if (msg.error || !msg.result || !Array.isArray(msg.result.hits)) p.reject(new Error(msg.error ?? 'invalid engine response'));
      else p.resolve(msg.result);
      this.scheduleIdleShutdown();
    });
    child.on('exit', code => { if (this.child === child) this.stop(`memory utility process exited (${code})`, false); });
    return child;
  }
  private request(request: SearchRequest): Promise<ServiceResult> {
    return new Promise((resolve, reject) => {
      const child = this.process(), id = ++this.seq;
      const timer = setTimeout(() => this.stop('memory utility search timed out'), this.timeout);
      this.pending.set(id, { resolve, reject, timer });
      try { child.postMessage({ id, request }); } catch (e) { this.stop(`memory utility send failed: ${String(e)}`); }
    });
  }
  async searchDetailed(query: string, opts: MemorySearchOptions): Promise<MemorySearchResponse> {
    try {
      const r = await this.request({ query, notes: [...opts.notes], audience: opts.audience ?? { workdesk: null, folder: null, worktree: null }, limit: opts.limit, sources: (opts.sources ?? ['note']).map(s => s === 'note' ? 'notes' : 'sessions'), includeHistory: opts.includeOutdated, includeRecheck: opts.includeRecheck, records: opts.records?.map(h => ({ id: `record:${h.doc.id}`, text: h.doc.text, at: h.doc.at })) });
      const byId = new Map(opts.notes.map(n => [`note:${n.filePath ?? `${n.scope}/${n.native ?? ''}/${n.name}`}`, n]));
      const hits: MemoryEngineHit[] = r.hits.flatMap((h): MemoryEngineHit[] => {
        if (h.source === 'note') {
          const note = byId.get(h.doc); return note ? [{ source: 'note', id: h.doc, score: h.score, note }] : [];
        }
        const session = r.sessions[h.doc]; return session ? [{ source: 'session', id: h.doc, score: h.score, session }] : [];
      });
      const byRecord = new Map((opts.records ?? []).map(h => [`record:${h.doc.id}`, h]));
      const records = r.hits.flatMap(h => { const prior = byRecord.get(h.doc); return prior ? [{ ...prior, score: h.score, why: [...prior.why, ...h.why] }] : []; });
      return { hits, records, abstained: r.abstained, coverage: r.coverage };
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e); this.log(reason);
      // Fail closed and visible. Falling back to searchNotes would bypass
      // abstention and the new status/environment gates.
      return { hits: [], records: [], abstained: true, coverage: { notes: 'degraded', sessions: 'degraded', reason } };
    }
  }
  async search(query: string, opts: MemorySearchOptions) { return (await this.searchDetailed(query, opts)).hits; }
  async rebuild() { this.stop('memory index rebuild requested'); }
  onNotesChanged() { /* Every request resynchronizes the caller's markdown snapshot. */ }
  dispose() { this.disposed = true; this.stop('memory engine disposed'); }
}
export type { ServiceConfig };
