import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import * as S from '../../shared/schedules.js';

export function segment(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,127}$/.test(value)) throw new S.ScheduleError('Invalid identifier.', 'invalid_arguments');
  return value;
}
export function validateInput(raw: unknown, create = false): void {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new S.ScheduleError('Invalid schedule.', 'invalid_arguments');
  const r = raw as Record<string, unknown>;
  const keys = ['title','prompt','cron','timezone','folder','agent','enabled','workspaceMode','permissionProfile','timeoutMs','maxConsecutiveFailures','boardRule', ...(create ? ['workdeskId','hostId'] : ['pausedReason'])];
  const bad = () => { throw new S.ScheduleError('Invalid schedule arguments.', 'invalid_arguments'); };
  if (Object.keys(r).some(k => !keys.includes(k))) bad();
  for (const k of ['title','prompt','cron','timezone', ...(create ? ['workdeskId'] : [])]) {
    if ((create && ['title','prompt','cron','workdeskId'].includes(k)) || r[k] !== undefined) {
      if (typeof r[k] !== 'string' || !(r[k] as string).trim() || (r[k] as string).length > (k === 'prompt' ? 100000 : 4096)) bad();
    }
  }
  if (r.workdeskId !== undefined) segment(r.workdeskId);
  if (r.hostId !== undefined) segment(r.hostId);
  if (r.cron !== undefined) S.parseCronExpression(r.cron as string);
  if (r.timezone !== undefined) { try { new Intl.DateTimeFormat('en', { timeZone: r.timezone as string }); } catch { bad(); } }
  if (r.folder !== undefined && r.folder !== null && (typeof r.folder !== 'string' || !path.isAbsolute(r.folder) || r.folder.includes('\0'))) bad();
  if (r.pausedReason !== undefined && r.pausedReason !== null && typeof r.pausedReason !== 'string') bad();
  if (r.enabled !== undefined && typeof r.enabled !== 'boolean') bad();
  for (const [key, choices] of Object.entries({ workspaceMode: S.SCHEDULE_WORKSPACE_MODES, permissionProfile: S.SCHEDULE_PERMISSION_PROFILES, boardRule: S.SCHEDULE_BOARD_RULES })) if (r[key] !== undefined && !(choices as readonly unknown[]).includes(r[key])) bad();
  for (const key of ['timeoutMs','maxConsecutiveFailures']) if (r[key] !== undefined && (!Number.isSafeInteger(r[key]) || Number(r[key]) < (key === 'timeoutMs' ? 15000 : 1) || (key === 'timeoutMs' && Number(r[key]) > S.MAX_SCHEDULE_TIMEOUT_MS))) bad();
  if (r.agent !== undefined) {
    const a = r.agent as Record<string, unknown>;
    if (!a || typeof a !== 'object' || Array.isArray(a) || Object.keys(a).some(k => !['cli','model'].includes(k)) || typeof a.cli !== 'string' || !['manager','claude','codex','antigravity','opencode'].includes(a.cli) || (a.model !== undefined && typeof a.model !== 'string')) bad();
  }
}
export class ScheduleStore {
  private deleted = new Set<string>();
  private listeners = new Set<() => void>();
  constructor(readonly baseDir = path.join(os.homedir(), '.feynest', 'schedules')) {}
  private location(...parts: string[]): string {
    let current = this.baseDir;
    for (const part of parts) {
      current = path.join(current, segment(part));
      if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) throw new S.ScheduleError('Symbolic schedule paths are not allowed.', 'invalid_arguments');
    }
    return current;
  }
  private read<T>(file: string): T | null { try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T; } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; console.warn('Corrupt schedule file skipped:', file, e); return null; } }
  private write(file: string, value: unknown): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${randomUUID()}.tmp`;
    try { fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 }); fs.renameSync(tmp, file); } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
    for (const listener of this.listeners) listener();
  }
  private dirs(dir: string): string[] { return fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name) : []; }
  list(w: string): S.ScheduleDefinition[] { return this.dirs(this.location(w)).map(s => this.get(w,s)).filter((s): s is S.ScheduleDefinition => !!s).sort((a,b) => a.createdAt-b.createdAt); }
  listAll(): S.ScheduleDefinition[] { return this.dirs(this.baseDir).flatMap(w => this.list(w)); }
  get(w: string, s: string): S.ScheduleDefinition | null { return this.read(this.location(w,s,'schedule.json')); }
  create(input: S.CreateScheduleInput, now = Date.now()): S.ScheduleDefinition {
    validateInput(input, true);
    const def: S.ScheduleDefinition = { hostId:'self', timezone:S.defaultTimezone(), agent:{cli:'manager'}, enabled:true, workspaceMode:'read_only', permissionProfile:'read_only_report', timeoutMs:S.DEFAULT_SCHEDULE_TIMEOUT_MS, maxConsecutiveFailures:S.DEFAULT_MAX_CONSECUTIVE_FAILURES, boardRule:'quiet_unless_findings', ...input, id:randomUUID(), overlapPolicy:'skip', consecutiveFailures:0, nextRunAt:null, lastRunAt:null, createdAt:now, updatedAt:now };
    def.nextRunAt = def.enabled ? S.nextCronTime(def.cron, now, def.timezone) : null;
    if(def.workspaceMode === 'read_only' && def.permissionProfile !== 'read_only_report') throw new S.ScheduleError('Read-only workspace requires read-only permissions.');
    return this.saveDefinition(def);
  }
  update(w: string, s: string, patch: S.UpdateScheduleInput, now = Date.now()): S.ScheduleDefinition {
    validateInput(patch);
    const def = this.get(w,s); if (!def) throw new S.ScheduleError('Schedule not found.', 'not_found');
    const next = { ...def, ...patch, pausedReason:patch.pausedReason === null ? undefined : patch.pausedReason ?? def.pausedReason, updatedAt:now };
    if (patch.enabled === true && !def.enabled) { next.pausedReason = undefined; next.consecutiveFailures = 0; }
    if (['cron','timezone','enabled'].some(k => Object.hasOwn(patch,k))) next.nextRunAt = next.enabled ? S.nextCronTime(next.cron,now,next.timezone) : null;
    if(next.workspaceMode === 'read_only' && next.permissionProfile !== 'read_only_report') throw new S.ScheduleError('Read-only workspace requires read-only permissions.');
    return this.saveDefinition(next);
  }
  saveDefinition(def: S.ScheduleDefinition): S.ScheduleDefinition { if(this.deleted.has(`${def.workdeskId}/${def.id}`)) return def; this.write(this.location(def.workdeskId,def.id,'schedule.json'), def); return def; }
  remove(w: string,s: string): boolean { const dir=this.location(w,s); if (!fs.existsSync(dir)) return false; this.deleted.add(`${w}/${s}`); fs.rmSync(dir,{recursive:true}); const parent=this.location(w); if(fs.readdirSync(parent).length===0) fs.rmdirSync(parent); for(const l of this.listeners) l(); return true; }
  saveRun(run: S.ScheduleRun): S.ScheduleRun { if(!this.get(run.workdeskId,run.scheduleId)) return run; this.write(this.location(run.workdeskId,run.scheduleId,'runs',`${segment(run.id)}.json`),run); return run; }
  listRuns(w: string,s: string,limit=50): S.ScheduleRun[] { const dir=this.location(w,s,'runs'); return (fs.existsSync(dir) ? fs.readdirSync(dir).filter(f=>f.endsWith('.json')).map(f=>this.getRun(w,s,f.slice(0,-5))).filter((r): r is S.ScheduleRun=>!!r) : []).sort((a,b)=>b.startedAt-a.startedAt).slice(0,limit); }
  getRun(w: string,s: string,r: string): S.ScheduleRun | null { return this.read(this.location(w,s,'runs',`${segment(r)}.json`)); }
  logPathFor(w: string,s: string,r: string): string { return this.location(w,s,'runs',`${segment(r)}.log`); }
  appendLog(w: string,s: string,r: string,line: string): void { if(!this.get(w,s)) return; const file=this.logPathFor(w,s,r); fs.mkdirSync(path.dirname(file),{recursive:true}); fs.appendFileSync(file,`${new Date().toISOString()} ${line}\n`,{mode:0o600}); }
  readLog(w: string,s: string,r: string,maxBytes=256*1024): {runId:string;log:string;truncated:boolean} {
    if (!Number.isSafeInteger(maxBytes) || maxBytes<0) throw new S.ScheduleError('Invalid log limit.', 'invalid_arguments');
    const file=this.logPathFor(w,s,r); if(!fs.existsSync(file)) return {runId:r,log:'',truncated:false};
    const fd=fs.openSync(file,'r'); try { const size=fs.fstatSync(fd).size; const buffer=Buffer.alloc(Math.min(size,maxBytes)); fs.readSync(fd,buffer,0,buffer.length,Math.max(0,size-maxBytes)); return {runId:r,log:(size>maxBytes?'[... earlier log truncated ...]\n':'')+buffer.toString('utf8'),truncated:size>maxBytes}; } finally { fs.closeSync(fd); }
  }
  subscribe(listener:()=>void):()=>void { this.listeners.add(listener); return ()=>{this.listeners.delete(listener);}; }
}
