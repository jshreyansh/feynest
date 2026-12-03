import fs from 'node:fs';
import path from 'node:path';
import { normalizeCaptureEntry, transcriptPath, type CaptureEntry, type CaptureEntryView } from '../shared/capture';
import type { Episode } from '../shared/episodes';
import type { HistoryDetail, HistoryItem, HistorySnapshot } from '../shared/history';
import type { Task } from '../shared/task';
import type { EpisodeStore } from './episode-store';
import type { MemoryCuratorController } from './memory-curator';
import type { MemoryNote } from '../shared/memory';
import type { MemoryStore } from './memory-store';
import { summarize } from './recall-service';
import { writeFileAtomically } from './record-file';
import { HistoryPolicy, historyEpisodeFingerprint } from './history-policy';

export class HistoryService {
  readonly policy: HistoryPolicy;
  private request: { tasks: Task[]; curator: ReturnType<MemoryCuratorController['snapshot']>; notes: Map<string,MemoryNote[]>; runs: Map<string,CaptureEntry[]>; nodes: Map<string,CaptureEntry[]>; records: Map<string,CaptureEntry> } | null = null;
  private tasks(workdesk: string) { return this.request?.tasks ?? this.deps.tasks(workdesk); }
  private snapshot() { return this.request?.curator ?? this.deps.curator().snapshot(); }
  private withRequest<T>(workdesk: string, fn: () => T): T {
    this.policy.refresh();
    this.request = {tasks:this.deps.tasks(workdesk),curator:this.deps.curator().snapshot(),notes:new Map(),runs:new Map(),nodes:new Map(),records:new Map()};
    try { return fn(); } finally { this.request=null; }
  }
  constructor(private deps: {
    recordDir: string; episodes: EpisodeStore; tasks: (workdesk: string) => Task[];
    curator: () => MemoryCuratorController; memory: MemoryStore;
    cancel: (workdesk: string) => void; whenIdle: () => Promise<void>;
  }) { this.policy = new HistoryPolicy(deps.recordDir); this.recover(); }
  private record(): CaptureEntry[] {
    if (!fs.existsSync(this.deps.recordDir)) return [];
    const entries: CaptureEntry[] = [];
    for (const file of fs.readdirSync(this.deps.recordDir).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))) {
      for (const line of fs.readFileSync(path.join(this.deps.recordDir, file), 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try { const e = normalizeCaptureEntry(JSON.parse(line)); if (this.policy.entryAllowed(e)) entries.push(e); } catch { /* incomplete tail */ }
      }
    }
    entries.sort((a,b) => a.at.localeCompare(b.at));
    if (this.request) for (const e of entries) {
      if (e.privacy_scope !== 'workspace') continue;
      this.request.records.set(`record:${e.event_id}`,e);
      const run = e.task_id ?? ('run_id' in e ? e.run_id : null);
      if (run) { const key = `${e.canvas}:${run}`; const rows = this.request.runs.get(key) ?? []; rows.push(e); this.request.runs.set(key,rows); }
      for (const node of new Set([e.node_ref,e.actor_identity.ref])) if(node) {
        const key = `${e.canvas}:${node}`; const rows = this.request.nodes.get(key) ?? []; rows.push(e); this.request.nodes.set(key,rows);
      }
    }
    return entries;
  }
  private selected(workdesk: string, id: string, entries: CaptureEntry[], episodes: Episode[]): CaptureEntry[] {
    const scoped = entries.filter(e => e.canvas === workdesk && e.privacy_scope === 'workspace');
    if (id.startsWith('run:') && this.request) return this.request.runs.get(`${workdesk}:${id.slice(4)}`) ?? [];
    if (id.startsWith('run:')) return scoped.filter(e => e.task_id === id.slice(4) || ('run_id' in e && e.run_id === id.slice(4)));
    const task = this.tasks(workdesk).find(t => `task:${t.id}` === id);
    if (!task) return [];
    const peers = this.tasks(workdesk);
    const refs = new Set(episodes.filter(e => e.task?.id === task.id).flatMap(e => e.evidence));
    const indexed = this.request ? [...new Set([
      ...[...refs].flatMap(r => { const e=this.request!.records.get(r); return e?.canvas === workdesk ? [e] : []; }),
      ...task.tries.flatMap(t => this.request!.nodes.get(`${workdesk}:terminal:${t.terminal}`) ?? []),
    ])].sort((a,b)=>a.at.localeCompare(b.at)) : scoped;
    return indexed.filter(e => {
      if (refs.has(`record:${e.event_id}`)) return true;
      return task.tries.some(t => {
        const node = `terminal:${t.terminal}`;
        const to = t.ended ?? task.closed?.at ?? new Date().toISOString();
        const ambiguous = peers.some(p => p.id !== task.id && p.tries.some(a => a.terminal === t.terminal && a.at <= to && (a.ended ?? p.closed?.at ?? new Date().toISOString()) >= t.at));
        return !ambiguous && e.at >= t.at && e.at <= to && (e.node_ref === node || e.actor_identity.ref === node);
      });
    });
  }
  private episodesFor(id: string, selected: CaptureEntry[], episodes: Episode[]): Episode[] {
    if (id.startsWith('task:')) return episodes.filter(e => e.task?.id === id.slice(5));
    const refs = new Set(selected.map(e => `record:${e.event_id}`));
    return episodes.filter(e => e.evidence.some(r => refs.has(r)));
  }
  list(workdesk: string): HistorySnapshot { return this.withRequest(workdesk, () => this.listRequest(workdesk)); }
  private listRequest(workdesk: string): HistorySnapshot {
    const entries = this.record().filter(e => e.canvas === workdesk);
    const episodes = this.deps.episodes.list(workdesk).filter(e => this.policy.episodeAllowed(e));
    const ids = [...this.tasks(workdesk).map(t => `task:${t.id}`), ...new Set(entries.flatMap(e => e.task_id ? [`run:${e.task_id}`] : 'run_id' in e ? [`run:${e.run_id}`] : []))];
    const times = new Map(entries.filter(e => e.task_id).map(e => [`run:${e.task_id}`,e.at]));
    for (const t of this.tasks(workdesk)) times.set(`task:${t.id}`,t.tries[0]?.at ?? t.created);
    const candidates = ids.filter(id => !this.policy.sourceDenied(workdesk,id)).sort((a,b) => (times.get(b) ?? '').localeCompare(times.get(a) ?? ''));
    const items = candidates.slice(0,200).map(id => this.item(workdesk,id,entries,episodes)).filter((i): i is HistoryItem => !!i);
    if (candidates.length > 200) for (const item of items) item.gaps.push('History list limited to the latest 200 sources; detail and forget use complete source evidence');
    return { paused: this.policy.paused(workdesk), items };
  }
  private item(workdesk: string, id: string, entries: CaptureEntry[], allEpisodes: Episode[]): HistoryItem | null {
    const selected = this.selected(workdesk,id,entries,allEpisodes);
    const episodes = this.episodesFor(id, selected, allEpisodes);
    const task = id.startsWith('task:') ? this.tasks(workdesk).find(t => t.id === id.slice(5)) : null;
    if (!task && !selected.length) return null;
    const heading = [...selected].reverse().find(e => (e.kind === 'run_named' || e.kind === 'run_started') && e.goal);
    const ended = [...selected].reverse().find(e => e.kind === 'run_ended');
    const snapshot = this.snapshot();
    const evidence = new Set(episodes.flatMap(e => e.evidence));
    const related = snapshot.batches.filter(s => s.place.workdeskId === workdesk).flatMap(s => s.batch.items.filter(i => {
      const p = i.validation.proposal;
      return p && (episodes.some(e => e.id === p.episode) || p.evidence.some(r => evidence.has(r)));
    }));
    const waiting = related.filter(i => i.state === 'held' || i.state === 'conflict').length;
    const saved = related.filter(i => i.state === 'admitted').length;
    const ordinary = this.ordinaryNotes(workdesk,id,selected,episodes);
    const curatorKeys = new Set(related.flatMap(i => i.validation.proposal ? [`${i.validation.proposal.scope}:${i.validation.proposal.name}`] : []));
    const extra = ordinary.filter(n => !curatorKeys.has(`${n.scope}:${n.name}`));
    const reviewed = episodes.length > 0 && episodes.every(e => this.policy.reviewed(e) || snapshot.batches.some(s => s.place.workdeskId === workdesk && s.episodes.some(x => x.id === e.id && historyEpisodeFingerprint(x) === historyEpisodeFingerprint(e))));
    return { id, kind: task ? 'task' : 'run', title: task?.title ?? (heading && 'goal' in heading ? heading.goal : null) ?? 'Recorded session',
      startedAt: task?.tries[0]?.at ?? task?.created ?? selected[0]?.at ?? '', endedAt: task?.closed?.at ?? ended?.at ?? null,
      ...(task ? { task: { id: task.id, n: task.n } } : {}), agents: [...new Set(episodes.flatMap(e => e.agents.map(a => a.name)))],
      learning: { state: reviewed ? 'reviewed' : episodes.length ? 'unreviewed' : 'unknown', waiting: waiting + extra.filter(n => n.state === 'waiting').length, saved: saved + extra.filter(n => n.state === 'saved').length },
      gaps: [...new Set(episodes.flatMap(e => e.gaps))],
    };
  }
  private ordinaryNotes(workdesk: string, id: string, selected: CaptureEntry[], episodes: Episode[]): HistoryDetail['notes'] {
    const refs = new Set([...selected.map(e => `record:${e.event_id}`), ...episodes.flatMap(e => e.evidence)]);
    const places = [{workdeskId:workdesk,folder:null as string|null,worktree:null as string|null}, ...episodes.map(e => ({workdeskId:workdesk,folder:e.scope.folder,worktree:e.scope.worktree}))];
    const task = id.startsWith('task:') ? this.tasks(workdesk).find(t => t.id === id.slice(5)) : null;
    if (task?.folder) { const p = this.deps.memory.placeOf(task.folder); places.push({workdeskId:workdesk,folder:p.folder,worktree:p.worktree}); }
    const out: HistoryDetail['notes'] = [];
    for (const place of places) for (const scope of ['you','workdesk','folder','worktree'] as const) {
      const key = JSON.stringify([scope,place]);
      let candidates = this.request?.notes.get(key);
      if (!candidates) { candidates = this.deps.memory.list(scope,place); this.request?.notes.set(key,candidates); }
      for (const n of candidates) {
        if (!n.filePath || !['active','pending'].includes(n.status)) continue;
        const linked = [...n.evidence,...n.sources].some(ref => refs.has(ref) || (task && ref.startsWith(`task:${task.id}#`)));
        if (linked && !out.some(x => x.filePath === n.filePath)) out.push({filePath:n.filePath,scope:n.scope,name:n.name,title:n.description,place:{folder:place.folder,worktree:place.worktree},state:n.status === 'pending' ? 'waiting' : 'saved'});
      }
    }
    return out;
  }
  detail(workdesk: string, id: string): HistoryDetail | null { return this.withRequest(workdesk, () => this.detailRequest(workdesk,id)); }
  private detailRequest(workdesk: string, id: string): HistoryDetail | null {
    if (this.policy.sourceDenied(workdesk,id)) return null;
    const entries = this.record(), all = this.deps.episodes.list(workdesk).filter(e => this.policy.episodeAllowed(e));
    const item = this.item(workdesk,id,entries,all); if (!item) return null;
    const selected = this.selected(workdesk,id,entries,all), episodes = this.episodesFor(id,selected,all);
    const refs = new Set(episodes.flatMap(e => e.evidence));
    const notes: HistoryDetail['notes'] = this.ordinaryNotes(workdesk,id,selected,episodes);
    for (const s of this.snapshot().batches) {
      if (s.place.workdeskId !== workdesk) continue;
      for (const i of s.batch.items) {
        const p = i.validation.proposal;
        if (!p || !(episodes.some(e => e.id === p.episode) || p.evidence.some(r => refs.has(r))) || !['held','conflict','admitted'].includes(i.state)) continue;
        const note = this.deps.memory.get(p.scope,s.place,p.name);
        const dir = this.deps.memory.dirFor(p.scope,s.place);
        if (!dir) continue;
        const filePath = note?.filePath ?? path.join(dir,`${p.name}.md`);
        if (!notes.some(n => n.filePath === filePath)) notes.push({filePath,scope:p.scope,name:p.name,title:p.description,place:{folder:s.place.folder ?? null,worktree:s.place.worktree ?? null},state:i.state === 'admitted' ? 'saved' : 'waiting'});
      }
    }
    const raw: CaptureEntryView[] = selected.map(e => ({id:e.event_id,at:e.at,kind:e.kind,summary:summarize(e),nodes:e.node_ref ? [e.node_ref] : [],intent:e.intent,canvas:e.canvas,actorKind:e.actor_identity.kind,taskId:e.task_id}));
    const timeline: HistoryDetail['timeline'] = raw.map(e => ({at:e.at,text:e.summary,actor:selected.find(x => x.event_id === e.id)?.actor_identity.ref,ref:`record:${e.id}`}));
    for (const e of episodes) {
      for (const d of [...e.decisions,...e.corrections]) timeline.push({at:d.at,text:d.text,ref:d.ref});
    }
    if (id.startsWith('task:')) {
      const task = this.tasks(workdesk).find(t => t.id === id.slice(5));
      for (const h of task?.history ?? []) timeline.push({at:h.at,text:h.text,actor:h.by,ref:`task-history:${task!.id}:${h.at}`});
      for (const m of task?.messages ?? []) timeline.push({at:m.at,text:m.text,actor:m.byName,ref:`task-message:${task!.id}:${m.id}`});
    }
    const seen = new Set<string>();
    const unique = timeline.filter(e => { const key = `${e.at}:${e.text}`; if(seen.has(key)) return false; seen.add(key); return true; });
    unique.sort((a,b) => a.at.localeCompare(b.at));
    if (unique.length > 1000 || raw.length > 1000) item.gaps.push('Timeline and raw details limited to the latest 1000 entries; forget uses complete source evidence');
    return {...item,timeline:unique.slice(-1000),notes,raw:raw.slice(-1000)};
  }
  setPaused(workdesk: string, paused: boolean): HistorySnapshot {
    this.policy.setPaused(workdesk,paused); if (paused) this.deps.cancel(workdesk); return this.list(workdesk);
  }
  /** Finish an interrupted forget on launch, before any reader can use copies. */
  private recover(): void {
    if (!fs.existsSync(path.join(this.deps.recordDir,'.history.json'))) return;
    this.deps.episodes.purgeUnavailable();
    this.deps.curator().snapshot();
    for (const name of fs.readdirSync(this.deps.recordDir).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))) {
      const file=path.join(this.deps.recordDir,name), text=fs.readFileSync(file,'utf8');
      let removed=false;
      const kept=text.split('\n').filter(line => {
        if (!line.trim()) return false;
        try { const allowed=this.policy.entryAllowed(normalizeCaptureEntry(JSON.parse(line))); if(!allowed) removed=true; return allowed; } catch { return true; }
      });
      if (removed) { writeFileAtomically(file,kept.length ? `${kept.join('\n')}\n` : ''); fs.chmodSync(file,0o600); }
    }
    const copies=path.join(this.deps.recordDir,'transcripts');
    if (!fs.existsSync(copies)) return;
    for (const provider of fs.readdirSync(copies)) {
      const dir=path.join(copies,provider);
      if (!fs.lstatSync(dir).isDirectory() || fs.lstatSync(dir).isSymbolicLink()) continue;
      for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.jsonl'))) {
        const id=name.slice(0,-6), relative=transcriptPath(provider,id);
        if (!relative || this.policy.sessionAllowed(provider,id)) continue;
        const file=path.join(this.deps.recordDir,relative);
        fs.rmSync(file,{force:true}); fs.rmSync(file.replace(/\.jsonl$/,''),{recursive:true,force:true});
      }
    }
  }
  async forget(workdesk: string, id: string): Promise<{ok:boolean;reason?:string}> {
    this.policy.refresh();
    const entries = this.record(), episodes = this.deps.episodes.list(workdesk);
    if (!this.item(workdesk,id,entries,episodes)) return {ok:false,reason:'History source unavailable'};
    const task = id.startsWith('task:') ? this.tasks(workdesk).find(t => t.id === id.slice(5)) : null;
    if (task && !task.closed && task.tries.some(t => !t.ended)) return {ok:false,reason:'End the active task before forgetting its history'};
    const selected = this.selected(workdesk,id,entries,episodes);
    if (id.startsWith('run:') && !selected.some(e => e.kind === 'run_ended')) return {ok:false,reason:'End the active recording before forgetting its history'};
    const affected = this.episodesFor(id,selected,episodes);
    const refs = selected.map(e => `record:${e.event_id}`);
    const sessions = new Map<string,{provider:string;id:string}>();
    const add = (provider:string,id:string) => { if (transcriptPath(provider,id)) sessions.set(`${provider}:${id}`,{provider,id}); };
    for (const e of selected) {
      if (e.kind === 'session') add(e.provider,e.session_id);
      if (e.kind === 'prompt' && e.harness && e.session_id) add(e.harness,e.session_id);
      if (e.kind === 'run_ended') for (const t of e.transcripts ?? []) add(t.provider,t.session_id);
    }
    for (const e of affected) for (const ref of e.evidence) { const m = /^transcript:([^:]+):([^#]+)#/.exec(ref); if(m) add(m[1],m[2]); }
    // Shared session copies are removed whole: keeping another run must never
    // reimport this run's text. Original CLI files are never opened or changed.
    const siblingEpisodes = episodes.filter(e => e.evidence.some(ref => [...sessions.keys()].some(s => ref.startsWith(`transcript:${s}#`))));
    this.policy.deny([`source:${workdesk}:${id}`,...refs,...[...affected,...siblingEpisodes].map(e => `episode:${e.id}`),...[...sessions.keys()].map(s => `session:${s}`)]);
    this.deps.cancel(workdesk);
    await this.deps.whenIdle();
    this.deps.curator().snapshot(); // durable barrier scrubs derivative proposals
    for (const e of [...affected,...siblingEpisodes]) this.deps.episodes.remove(workdesk,e.id);
    this.recover();
    return {ok:true};
  }
}
