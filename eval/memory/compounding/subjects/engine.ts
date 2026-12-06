/** Contract-3 acceptance adapter; fixtures and their environment are inputs,
 * never inferred from expected answers. Uses the same core as the utility. */
import path from 'node:path';
import { TodaySubject } from './today.ts';
import { MemoryStore } from '../../../../electron/memory-store.ts';
import { MemorySearchEngine } from '../../../../electron/memory-search/engine.ts';
import { loadModel, bundledModelFiles, bundledRuntimeDir, loadReranker, bundledRerankerFiles } from '../../../../electron/memory-search/load.ts';
import type { Capability, Fixture, SearchOptions, SearchResponse } from '../contracts.ts';

export class EngineSubject extends TodaySubject {
  readonly name = 'feynest-engine';
  readonly capabilities: ReadonlySet<Capability> = new Set(['notes','search','search.sessions','search.history','search.environment']);
  private data!: Fixture;
  private storeV2!: MemoryStore;
  private engine!: MemorySearchEngine;
  async setUp(fixture: Fixture, dir: string) {
    await super.setUp(fixture,dir); this.data=fixture;
    this.storeV2=new MemoryStore(path.join(dir,'memory'),path.join(dir,'no-native'),()=>null);
    const resources=path.resolve('resources/memory-engine');
    const m=process.env.FEYNEST_ENGINE_MODE==='keyword'?null:await loadModel({runtimeDir:bundledRuntimeDir(resources),files:bundledModelFiles(resources)});
    const ranker=m && process.env.FEYNEST_ENGINE_RERANKER==='bundled' ? (await loadReranker({runtimeDir:bundledRuntimeDir(resources),files:bundledRerankerFiles(resources)})).reranker : null;
    this.engine=new MemorySearchEngine({reranker:ranker,dbPath:':memory:',embedder:m?.embedder??null,modelId:m?.modelId??'none'});
  }
  async search(query: string, opts: SearchOptions): Promise<SearchResponse> {
    this.engine.syncNotes(this.storeV2.all().map(n=>({...n,id:`note:${n.scope}/${n.name}`,dir:path.dirname(n.filePath!)})));
    this.engine.syncSessions(this.data.sessions.map(s=>{
      const a=this.data.world.audiences[s.where];
      return {id:s.doc,folder:a.folder,worktree:a.worktree,workdesk:a.workdesk,title:s.title,text:s.text,updated:s.updated};
    }));
    await this.engine.embedPending();
    const place={workdeskId:opts.audience.workdesk,folder:opts.audience.folder,worktree:opts.audience.worktree};
    const dirs=['you','workdesk','folder','worktree'].flatMap(scope=>{
      const d=this.storeV2.dirFor(scope as 'you'|'workdesk'|'folder'|'worktree',place);return d?[d]:[];
    });
    const env=Object.values(this.data.world.audiences).find(a=>a.workdesk===opts.audience.workdesk&&a.folder===opts.audience.folder&&a.worktree===opts.audience.worktree)?.environment;
    return await this.engine.search(query,{audience:{...opts.audience,noteDirs:dirs},kinds:opts.kinds,sources:opts.sources,limit:opts.limit,includeHistory:opts.history,includeRecheck:opts.includeRecheck,environment:env}) as SearchResponse;
  }
  async dispose(){this.engine?.close();}
}
export default function create(){return new EngineSubject();}
