import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { CaptureEntry } from '../shared/capture';
import type { Episode } from '../shared/episodes';
import { writeFileAtomically } from './record-file';
interface State { paused: string[]; denied: string[]; reviewed: string[] }
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
/** One durable barrier shared by capture, episode assembly and transcript retention.
 * Denial contains opaque identities only, never the forgotten text. */
export class HistoryPolicy {
  private static cache = new Map<string, State>();
  private static signatures = new Map<string,string>();
  private static sets = new WeakMap<string[], Set<string>>();
  private includes(values: string[], key: string) { let set=HistoryPolicy.sets.get(values); if(!set) { set=new Set(values); HistoryPolicy.sets.set(values,set); } return set.has(key); }
  constructor(readonly recordDir: string) { this.refresh(); }
  /** Refresh once at a request boundary, never once per evidence reference. */
  refresh(): void {
    const file = path.join(this.recordDir, '.history.json');
    const stat=fs.existsSync(file) ? fs.statSync(file) : null;
    const signature=stat ? `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}` : 'missing';
    if (HistoryPolicy.signatures.get(this.recordDir) === signature) return;
    HistoryPolicy.cache.set(this.recordDir, stat ? JSON.parse(fs.readFileSync(file, 'utf8')) : { paused: [], denied: [], reviewed: [] });
    HistoryPolicy.signatures.set(this.recordDir,signature);
  }
  private read(): State {
    return HistoryPolicy.cache.get(this.recordDir)!;
  }
  private write(state: State) {
    HistoryPolicy.cache.set(this.recordDir,state);
    const file = path.join(this.recordDir, '.history.json');
    writeFileAtomically(file, JSON.stringify(state)); fs.chmodSync(file, 0o600);
    const stat=fs.statSync(file); HistoryPolicy.signatures.set(this.recordDir,`${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`);
  }
  paused(workdesk: string | null): boolean { return !!workdesk && this.read().paused.includes(workdesk); }
  setPaused(workdesk: string, paused: boolean) {
    const state = this.read(); state.paused = state.paused.filter(w => w !== workdesk);
    if (paused) state.paused.push(workdesk); this.write(state);
  }
  denied(key: string): boolean { return this.includes(this.read().denied,hash(key)); }
  deny(keys: string[]) {
    const state = this.read(); state.denied = [...new Set([...state.denied, ...keys.map(hash)])]; this.write(state);
  }
  reviewed(episode: Episode): boolean { return this.includes(this.read().reviewed,historyEpisodeFingerprint(episode)); }
  markReviewed(episodes: readonly Episode[]) {
    const state = this.read(); state.reviewed = [...new Set([...state.reviewed, ...episodes.map(e => historyEpisodeFingerprint(e))])]; this.write(state);
  }
  sourceDenied(workdesk: string, id: string): boolean { return this.denied(`source:${workdesk}:${id}`); }
  entryAllowed(e: CaptureEntry): boolean {
    return !this.denied(`record:${e.event_id}`) && !(e.canvas && e.task_id && this.sourceDenied(e.canvas, `run:${e.task_id}`));
  }
  episodeAllowed(e: Pick<Episode, 'id' | 'scope' | 'task' | 'evidence'>): boolean {
    return !this.denied(`episode:${e.id}`) && !(e.task && this.sourceDenied(e.scope.workdesk, `task:${e.task.id}`)) && !e.evidence.some(ref => this.denied(ref) || (() => { const m = /^transcript:([^:]+):([^#]+)#/.exec(ref); return !!m && !this.sessionAllowed(m[1],m[2]); })());
  }
  sessionAllowed(provider: string, id: string): boolean { return !this.denied(`session:${provider}:${id}`); }
}
export function historyEpisodeFingerprint({ assembled_at: _at, ...episode }: Episode): string { return hash(JSON.stringify(episode)); }
