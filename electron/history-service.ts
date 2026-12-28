import fs from 'node:fs';
import path from 'node:path';
import { normalizeCaptureEntry, transcriptPath, type CaptureEntry, type CaptureEntryView } from '../shared/capture';
import type { Episode } from '../shared/episodes';
import type { HistoryDetail, HistoryItem, HistoryParticipant, HistoryPlace, HistorySnapshot, HistoryStatus, HistoryStep, HistoryYouSnapshot } from '../shared/history';
import { columnOf, currentTries, type Task } from '../shared/task';
import type { MemoryScope } from '../shared/memory';
import type { EpisodeStore } from './episode-store';
import type { MemoryCuratorController } from './memory-curator';
import type { MemoryNote } from '../shared/memory';
import type { MemoryStore } from './memory-store';
import { summarize } from './recall-service';
import { writeFileAtomically } from './record-file';
import { HistoryPolicy, historyEpisodeFingerprint } from './history-policy';
import {
  isTranscriptSizeLimitError,
  readTranscriptText,
  resolveTranscriptPath,
  stripZstSuffix,
  toZstPath,
  writeTranscriptText,
} from './transcript-codec';

export const DEFAULT_HISTORY_MAX_CACHE_BYTES = 16 * 1024 * 1024;
export const DEFAULT_HISTORY_MAX_CACHE_ENTRIES = 50_000;
export const DEFAULT_HISTORY_MAX_SCAN_BYTES = 32 * 1024 * 1024;
export const DEFAULT_HISTORY_MAX_SCAN_ENTRIES = 50_000;

interface CachedDayFile {
  sig: string;
  bytes: number;
  entries: CaptureEntry[];
}

export interface HistoryRecordCacheStats {
  files: number;
  entries: number;
  bytes: number;
  maxBytes: number;
  maxEntries: number;
  lastScanTruncated: boolean;
}

export class HistoryService {
  readonly policy: HistoryPolicy;
  private readonly maxCacheBytes: number;
  private readonly maxCacheEntries: number;
  private readonly maxScanBytes: number;
  private readonly maxScanEntries: number;
  /** Bounded LRU cache of parsed daily record files so repeated queries avoid re-reading without bloating RAM. */
  private readonly dayFileCache = new Map<string, CachedDayFile>();
  private cachedBytes = 0;
  private cachedEntries = 0;
  private lastScanTruncated = false;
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
    currentRun?: (workdesk: string) => string | null;
    /** Every workdesk with tasks, for the You history; workdesks the record names are added. */
    workdesks?: () => string[];
    /** Upper bound on cached parsed daily record bytes in main-process RAM (default 16 MiB). */
    maxRecordCacheBytes?: number;
    /** Upper bound on cached parsed daily record entries in main-process RAM (default 50,000). */
    maxRecordCacheEntries?: number;
    /** Upper bound on total decoded daily record bytes scanned per request (default 32 MiB). */
    maxRecordScanBytes?: number;
    /** Upper bound on total decoded daily record entries scanned per request (default 50,000). */
    maxRecordScanEntries?: number;
  }) {
    this.maxCacheBytes = Math.max(0, deps.maxRecordCacheBytes ?? DEFAULT_HISTORY_MAX_CACHE_BYTES);
    this.maxCacheEntries = Math.max(0, deps.maxRecordCacheEntries ?? DEFAULT_HISTORY_MAX_CACHE_ENTRIES);
    this.maxScanBytes = Math.max(1, deps.maxRecordScanBytes ?? DEFAULT_HISTORY_MAX_SCAN_BYTES);
    this.maxScanEntries = Math.max(1, deps.maxRecordScanEntries ?? DEFAULT_HISTORY_MAX_SCAN_ENTRIES);
    this.policy = new HistoryPolicy(deps.recordDir);
    this.recover();
  }

  /** Diagnostics for memory-budget verification and tests. */
  cacheStats(): HistoryRecordCacheStats {
    return {
      files: this.dayFileCache.size,
      entries: this.cachedEntries,
      bytes: this.cachedBytes,
      maxBytes: this.maxCacheBytes,
      maxEntries: this.maxCacheEntries,
      lastScanTruncated: this.lastScanTruncated,
    };
  }

  clearCache(): void {
    this.dayFileCache.clear();
    this.cachedBytes = 0;
    this.cachedEntries = 0;
  }

  /** Transparently reads a kept session transcript (plain `.jsonl` or `.jsonl.zst` + restored blobs). */
  readTranscript(provider: string, sessionId: string): string | null {
    this.policy.refresh();
    if (!this.policy.sessionAllowed(provider, sessionId)) return null;
    const relative = transcriptPath(provider, sessionId);
    if (!relative) return null;
    const resolved = resolveTranscriptPath(path.join(this.deps.recordDir, relative));
    if (!resolved) return null;
    return readTranscriptText(resolved, { recordDir: this.deps.recordDir });
  }

  private evictLruCache(): void {
    while (
      this.dayFileCache.size > 0 &&
      (this.cachedBytes > this.maxCacheBytes || this.cachedEntries > this.maxCacheEntries)
    ) {
      const oldestKey = this.dayFileCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.dayFileCache.get(oldestKey);
      this.dayFileCache.delete(oldestKey);
      if (oldest) {
        this.cachedBytes = Math.max(0, this.cachedBytes - oldest.bytes);
        this.cachedEntries = Math.max(0, this.cachedEntries - oldest.entries.length);
      }
    }
  }

  private setDayCache(key: string, entry: CachedDayFile): void {
    const prev = this.dayFileCache.get(key);
    if (prev) {
      this.dayFileCache.delete(key);
      this.cachedBytes = Math.max(0, this.cachedBytes - prev.bytes);
      this.cachedEntries = Math.max(0, this.cachedEntries - prev.entries.length);
    }
    if (entry.bytes > this.maxCacheBytes || entry.entries.length > this.maxCacheEntries) {
      return; // Never pin an oversized day file into RAM.
    }
    this.dayFileCache.set(key, entry);
    this.cachedBytes += entry.bytes;
    this.cachedEntries += entry.entries.length;
    this.evictLruCache();
  }

  private listDailyRecordFiles(): string[] {
    const seenDays = new Set<string>();
    const days: string[] = [];
    for (const name of fs.readdirSync(this.deps.recordDir)) {
      if (!/^\d{4}-\d{2}-\d{2}\.jsonl(?:\.zst)?$/.test(name)) continue;
      const day = name.slice(0, 10);
      if (seenDays.has(day)) continue;
      seenDays.add(day);
      days.push(day);
    }
    days.sort((a, b) => b.localeCompare(a)); // Newest days first for bounded scans.
    const files: string[] = [];
    for (const day of days) {
      const resolved = resolveTranscriptPath(path.join(this.deps.recordDir, `${day}.jsonl`));
      if (resolved) files.push(resolved);
    }
    return files;
  }

  /** Set while one call reads several workdesks, so the record is parsed once. */
  private recordCache: CaptureEntry[] | null = null;
  private record(): CaptureEntry[] {
    if (!fs.existsSync(this.deps.recordDir)) return [];
    const entries: CaptureEntry[] = this.recordCache ? [...this.recordCache] : [];
    if (!this.recordCache) {
      this.lastScanTruncated = false;
      const files = this.listDailyRecordFiles();
      const liveKeys = new Set(files);
      for (const cachedKey of [...this.dayFileCache.keys()]) {
        if (!liveKeys.has(cachedKey)) {
          const gone = this.dayFileCache.get(cachedKey);
          this.dayFileCache.delete(cachedKey);
          if (gone) {
            this.cachedBytes = Math.max(0, this.cachedBytes - gone.bytes);
            this.cachedEntries = Math.max(0, this.cachedEntries - gone.entries.length);
          }
        }
      }

      let scannedBytes = 0;
      for (const filePath of files) {
        if (entries.length >= this.maxScanEntries || scannedBytes >= this.maxScanBytes) {
          this.lastScanTruncated = true;
          break;
        }
        let stat: fs.Stats;
        try {
          stat = fs.statSync(filePath);
        } catch {
          continue;
        }
        const sig = `${stat.mtimeMs}:${stat.size}`;
        const remainingScanBytes = scannedBytes > 0 ? this.maxScanBytes - scannedBytes : this.maxScanBytes;
        let dayData = this.dayFileCache.get(filePath);
        if (dayData && dayData.sig === sig) {
          if (scannedBytes > 0 && dayData.bytes > remainingScanBytes) {
            this.lastScanTruncated = true;
            break;
          }
          // Touch LRU entry.
          this.dayFileCache.delete(filePath);
          this.dayFileCache.set(filePath, dayData);
        } else {
          let text: string;
          try {
            text = readTranscriptText(filePath, {
              recordDir: this.deps.recordDir,
              maxOutputBytes: remainingScanBytes,
            });
          } catch (error) {
            if (isTranscriptSizeLimitError(error)) {
              this.lastScanTruncated = true;
              if (scannedBytes > 0) break;
              continue;
            }
            continue;
          }
          const bytes = Buffer.byteLength(text, 'utf8');
          if (scannedBytes > 0 && bytes > remainingScanBytes) {
            this.lastScanTruncated = true;
            break;
          }
          const parsed: CaptureEntry[] = [];
          for (const line of text.split('\n')) {
            if (!line.trim()) continue;
            try {
              parsed.push(normalizeCaptureEntry(JSON.parse(line)));
            } catch {
              /* incomplete tail */
            }
          }
          dayData = { sig, bytes, entries: parsed };
          this.setDayCache(filePath, dayData);
        }

        scannedBytes += dayData.bytes;

        const allowed = dayData.entries.filter(e => this.policy.entryAllowed(e));
        const remainingEntries = this.maxScanEntries - entries.length;
        if (allowed.length > remainingEntries) {
          // Keep the newest slice when a single day exceeds the remaining entry budget.
          entries.push(...allowed.slice(allowed.length - remainingEntries));
          this.lastScanTruncated = true;
          break;
        }
        entries.push(...allowed);
      }
      entries.sort((a,b) => a.at.localeCompare(b.at));
    }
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
    const entries = this.record().filter(e => e.canvas === workdesk && e.privacy_scope === 'workspace');
    const episodes = this.deps.episodes.list(workdesk).filter(e => this.policy.episodeAllowed(e));
    const ids = [...this.tasks(workdesk).map(t => `task:${t.id}`), ...new Set(entries.flatMap(e => e.task_id ? [`run:${e.task_id}`] : 'run_id' in e ? [`run:${e.run_id}`] : []))];
    const times = new Map(entries.filter(e => e.task_id).map(e => [`run:${e.task_id}`,e.at]));
    for (const t of this.tasks(workdesk)) times.set(`task:${t.id}`,t.tries[0]?.at ?? t.created);
    const candidates = ids.filter(id => !this.policy.sourceDenied(workdesk,id)).sort((a,b) => (times.get(b) ?? '').localeCompare(times.get(a) ?? ''));
    const items = candidates.slice(0,200).map(id => this.item(workdesk,id,entries,episodes)).filter((i): i is HistoryItem => !!i);
    return { paused: this.policy.paused(workdesk), items, total:candidates.length, truncated:candidates.length > 200 || this.lastScanTruncated };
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
    const steps = this.steps(selected, episodes, task ?? null);
    const reviewed = episodes.length > 0 && episodes.every(e => this.policy.reviewed(e) || snapshot.batches.some(s => s.place.workdeskId === workdesk && s.episodes.some(x => x.id === e.id && historyEpisodeFingerprint(x) === historyEpisodeFingerprint(e))));
    return { id, kind: task ? 'task' : 'run', title: task?.title ?? (heading && 'goal' in heading ? heading.goal : null) ?? 'Recorded session',
      startedAt: task?.tries[0]?.at ?? task?.created ?? selected[0]?.at ?? '', endedAt: task?.closed?.at ?? ended?.at ?? null,
      ...(task ? { task: { id: task.id, n: task.n } } : {}), agents: [...new Set(episodes.flatMap(e => e.agents.map(a => a.name)))],
      learning: { state: reviewed ? 'reviewed' : episodes.length ? 'unreviewed' : 'unknown', waiting: waiting + extra.filter(n => n.state === 'waiting').length, saved: saved + extra.filter(n => n.state === 'saved').length },
      gaps: [...new Set(episodes.flatMap(e => e.gaps))],
      workdesk, place: this.placeOf(task ?? null, episodes), status: this.statusOf(workdesk, id, task ?? null, ended),
      participants: this.participants(selected, episodes, task ?? null),
      steps: { recent: steps.slice(-3), total: steps.length },
      learnedScopes: [...new Set<MemoryScope>([...related.filter(i => ['held','conflict','admitted'].includes(i.state)).flatMap(i => i.validation.proposal ? [i.validation.proposal.scope] : []), ...ordinary.map(n => n.scope)])],
      corrections: episodes.reduce((n,e) => n + e.corrections.length, 0),
    };
  }
  /** Where it ran, only from what is recorded: the task's folder, the worktree a try worked in, then the episodes' scope. */
  private placeOf(task: Task | null, episodes: Episode[]): HistoryPlace | null {
    const where = task?.folder ?? [...(task?.tries ?? [])].reverse().find(t => t.worktree)?.worktree ?? null;
    if (where) { const p = this.deps.memory.placeOf(where); return {folder:p.folder,worktree:p.worktree}; }
    const scoped = [...episodes].reverse().find(e => e.scope.folder);
    return scoped?.scope.folder ? {folder:scoped.scope.folder,worktree:scoped.scope.worktree} : null;
  }
  /** The board's column for a task; for a run, its end entry, or open while it is the current one. */
  private statusOf(workdesk: string, id: string, task: Task | null, ended: CaptureEntry | undefined): HistoryStatus {
    if (task) {
      const column = columnOf(task);
      if (column === 'done' || column === 'dropped') return column;
      if (column === 'needs') return 'waiting';
      if (column === 'working') return 'live';
      return currentTries(task).some(t => t.state === 'failed' || t.state === 'limit') ? 'failed' : 'open';
    }
    if (ended) return 'ended';
    return this.deps.currentRun?.(workdesk) === id.slice(4) ? 'live' : 'unfinished';
  }
  /** Who the record shows taking part: actors and nodes of its entries, the episodes' agents, the task's tries, and you. */
  private participants(selected: CaptureEntry[], episodes: Episode[], task: Task | null): HistoryParticipant[] {
    const out = new Map<string,HistoryParticipant>();
    const add = (key: string, p: Omit<HistoryParticipant,'acted'|'asked'>, acted = 0, asked = false) => {
      const was = out.get(key);
      if (!was) { out.set(key,{...p,acted,asked}); return; }
      was.acted += acted; was.asked ||= asked; was.name ??= p.name; was.cli ??= p.cli;
    };
    // The episodes' and tries' names and CLIs first: the record's stamps fill what they leave out.
    for (const ep of episodes) for (const a of ep.agents) add(`terminal:${a.terminal}`,{kind:'agent',ref:`terminal:${a.terminal}`,name:a.name,cli:a.cli || null});
    for (const t of task?.tries ?? []) add(`terminal:${t.terminal}`,{kind:'agent',ref:`terminal:${t.terminal}`,name:t.name,cli:null});
    for (const e of selected) {
      const actor = e.actor_identity.ref, prompt = e.kind === 'prompt';
      if (e.actor_identity.kind === 'user' || actor === 'user') add('you',{kind:'you',ref:null,name:null,cli:null},1,prompt);
      else if (actor.startsWith('terminal:')) add(actor,{kind:'agent',ref:actor,name:null,cli:e.actor_harness ?? null},1,prompt);
      else if (actor === 'system' || e.actor_identity.kind === 'app' || e.actor_identity.kind === 'system') add('feynest',{kind:'feynest',ref:null,name:null,cli:null},1);
      if (e.node_ref?.startsWith('terminal:')) add(e.node_ref,{kind:'agent',ref:e.node_ref,name:null,cli:(e.kind === 'spawn' ? e.node_type : null) ?? e.harness ?? null});
    }
    if (task && (task.madeFrom?.kind === 'you' || task.history.some(h => h.by === 'user' || h.by === 'you'))) add('you',{kind:'you',ref:null,name:null,cli:null},0,task.madeFrom?.kind === 'you');
    // Shells and agents that only appear as a target keep their place; agents that acted come first.
    return [...out.values()].sort((a,b) => (a.kind === 'you' ? -1 : 0) - (b.kind === 'you' ? -1 : 0) || b.acted - a.acted);
  }
  /** Every step, oldest first: the record's entries, the episodes' decisions and corrections, and the task's own history and messages. */
  private steps(selected: CaptureEntry[], episodes: Episode[], task: Task | null): HistoryStep[] {
    const out: HistoryStep[] = selected.map(e => ({id:`record:${e.event_id}`,at:e.at,kind:e.kind,text:summarize(e),actor:e.actor_identity.ref,actorKind:e.actor_identity.kind,harness:e.actor_harness ?? e.harness ?? null,nodes:e.node_ref ? [e.node_ref] : [],intent:e.intent}));
    for (const ep of episodes) {
      for (const d of ep.decisions) out.push({id:d.ref,at:d.at,kind:'decision',text:d.text,actor:null,actorKind:null,harness:null,nodes:[],intent:'decision'});
      for (const c of ep.corrections) out.push({id:c.ref,at:c.at,kind:'correction',text:c.text,actor:'user',actorKind:'user',harness:null,nodes:[],intent:'correction'});
    }
    for (const h of task?.history ?? []) out.push({id:`task-history:${task!.id}:${h.at}`,at:h.at,kind:'task',text:h.text,actor:h.by,actorKind:h.by === 'user' || h.by === 'you' ? 'user' : null,harness:null,nodes:[],intent:null});
    for (const m of task?.messages ?? []) out.push({id:`task-message:${task!.id}:${m.id}`,at:m.at,kind:'message',text:m.text,actor:m.by,actorKind:m.by === 'user' || m.by === 'you' ? 'user' : null,harness:null,nodes:[],intent:null});
    const seen = new Set<string>();
    return out.filter(s => { const key = `${s.at}:${s.text}`; if (seen.has(key)) return false; seen.add(key); return true; }).sort((a,b) => a.at.localeCompare(b.at));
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
    const task = id.startsWith('task:') ? this.tasks(workdesk).find(t => t.id === id.slice(5)) ?? null : null;
    return {...item,timeline:unique.slice(-1000),notes,raw:raw.slice(-1000),allSteps:this.steps(selected,episodes,task).slice(-1000)};
  }
  /**
   * Where Memory learned about you, on every workdesk: work that saved, or
   * waits to save, a You note, and work that carries your corrections.
   */
  you(): HistoryYouSnapshot {
    this.recordCache = null;
    this.policy.refresh();
    this.recordCache = this.record();
    try {
      const desks = new Set(this.deps.workdesks?.() ?? []);
      for (const e of this.recordCache) if (e.canvas && /^[A-Za-z0-9._-]{1,128}$/.test(e.canvas)) desks.add(e.canvas);
      const items: HistoryItem[] = [];
      for (const desk of desks) {
        const snapshot = this.list(desk);
        items.push(...snapshot.items.filter(i => i.learnedScopes.includes('you') || i.corrections > 0));
      }
      items.sort((a,b) => b.startedAt.localeCompare(a.startedAt));
      return { items: items.slice(0,200), workdesks: [...desks] };
    } finally { this.recordCache = null; }
  }
  setPaused(workdesk: string, paused: boolean): HistorySnapshot {
    this.policy.setPaused(workdesk,paused); if (paused) this.deps.cancel(workdesk); return this.list(workdesk);
  }
  /** Finish an interrupted forget on launch, before any reader can use copies. */
  private recover(): void {
    this.clearCache();
    if (!fs.existsSync(path.join(this.deps.recordDir,'.history.json'))) return;
    this.deps.episodes.purgeUnavailable();
    this.deps.curator().snapshot();
    for (const name of fs.readdirSync(this.deps.recordDir).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl(?:\.zst)?$/.test(f))) {
      const file = path.join(this.deps.recordDir, name);
      const text = readTranscriptText(file, { recordDir: this.deps.recordDir });
      let removed = false;
      const kept = text.split('\n').filter(line => {
        if (!line.trim()) return false;
        try { const allowed = this.policy.entryAllowed(normalizeCaptureEntry(JSON.parse(line))); if (!allowed) removed = true; return allowed; } catch { return true; }
      });
      if (removed) {
        const nextText = kept.length ? `${kept.join('\n')}\n` : '';
        if (name.endsWith('.zst')) {
          writeTranscriptText(stripZstSuffix(file), nextText, {
            compress: true,
            dedupe: false,
            recordDir: this.deps.recordDir,
            fileMode: 0o600,
            removeSiblingFormat: false,
          });
        } else {
          writeFileAtomically(file, nextText);
          fs.chmodSync(file, 0o600);
        }
      }
    }
    const copies = path.join(this.deps.recordDir, 'transcripts');
    if (!fs.existsSync(copies)) return;
    for (const provider of fs.readdirSync(copies)) {
      if (provider === 'blobs') continue;
      const dir = path.join(copies, provider);
      const dirStat = fs.lstatSync(dir);
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) continue;
      for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.jsonl') || n.endsWith('.jsonl.zst'))) {
        const plainName = stripZstSuffix(name);
        const id = plainName.slice(0, -6), relative = transcriptPath(provider, id);
        if (!relative || this.policy.sessionAllowed(provider, id)) continue;
        const file = path.join(this.deps.recordDir, relative);
        fs.rmSync(file, { force: true });
        fs.rmSync(toZstPath(file), { force: true });
        fs.rmSync(file.replace(/\.jsonl$/, ''), { recursive: true, force: true });
      }
    }
  }
  /**
   * Streams daily record files one at a time WITHOUT the UI scan cap and
   * WITHOUT caching into `dayFileCache`, so `forget()` keeps peak RAM bounded
   * to a single day file while never missing older entries or session links.
   */
  private selectCompleteForForget(workdesk: string, id: string, episodes: Episode[]): CaptureEntry[] {
    if (!fs.existsSync(this.deps.recordDir)) return [];
    const isRun = id.startsWith('run:');
    const runId = isRun ? id.slice(4) : null;
    const task = !isRun ? this.tasks(workdesk).find(t => `task:${t.id}` === id) ?? null : null;
    if (!isRun && !task) return [];
    const peers = task ? this.tasks(workdesk) : [];
    const episodeRefs = task
      ? new Set(episodes.filter(e => e.task?.id === task.id).flatMap(e => e.evidence))
      : new Set<string>();

    const matches = (e: CaptureEntry): boolean => {
      if (e.canvas !== workdesk || e.privacy_scope !== 'workspace') return false;
      if (!this.policy.entryAllowed(e)) return false;
      if (isRun) {
        return e.task_id === runId || ('run_id' in e && e.run_id === runId);
      }
      if (!task) return false;
      if (episodeRefs.has(`record:${e.event_id}`)) return true;
      return task.tries.some(t => {
        const node = `terminal:${t.terminal}`;
        const to = t.ended ?? task.closed?.at ?? new Date().toISOString();
        const ambiguous = peers.some(p => p.id !== task.id && p.tries.some(a => a.terminal === t.terminal && a.at <= to && (a.ended ?? p.closed?.at ?? new Date().toISOString()) >= t.at));
        return !ambiguous && e.at >= t.at && e.at <= to && (e.node_ref === node || e.actor_identity.ref === node);
      });
    };

    const selected: CaptureEntry[] = [];
    for (const filePath of this.listDailyRecordFiles()) {
      let text: string;
      try {
        text = readTranscriptText(filePath, { recordDir: this.deps.recordDir });
      } catch {
        continue;
      }
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
          const e = normalizeCaptureEntry(JSON.parse(line));
          if (matches(e)) selected.push(e);
        } catch {
          /* incomplete tail */
        }
      }
    }
    return selected.sort((a, b) => a.at.localeCompare(b.at));
  }

  async forget(workdesk: string, id: string): Promise<{ok:boolean;reason?:string}> {
    this.policy.refresh();
    if (this.policy.sourceDenied(workdesk, id)) return {ok:false,reason:'History source unavailable'};
    const episodes = this.deps.episodes.list(workdesk);
    const task = id.startsWith('task:') ? this.tasks(workdesk).find(t => t.id === id.slice(5)) : null;
    const selected = this.selectCompleteForForget(workdesk, id, episodes);
    if (!task && !selected.length) return {ok:false,reason:'History source unavailable'};
    if (task && !task.closed && task.tries.some(t => !t.ended)) return {ok:false,reason:'End the active task before forgetting its history'};
    if (id.startsWith('run:') && this.deps.currentRun?.(workdesk) === id.slice(4)) return {ok:false,reason:'End the active recording before forgetting its history'};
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
