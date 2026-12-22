import {randomUUID} from 'node:crypto';
import * as S from '../../shared/schedules.js';
import type {TaskStore} from '../task-store.js';
import {ScheduleStore} from './store.js';
import {runSchedulePreflight,type PreflightDeps} from './preflight.js';
import {prepareScheduleWorktree,cleanupScheduleWorktree} from './worktree.js';
import {discoverNativeSchedules} from './discovery.js';
export interface ScheduleRunnerDeps extends PreflightDeps {
  store:ScheduleStore; hostId?:string;
  taskStore?:Pick<TaskStore,'create'> & Partial<Pick<TaskStore,'change'>>;
  executeFreshSession:(ctx:{schedule:S.ScheduleDefinition;runId:string;cwd:string|null;log:(line:string)=>void;signal:AbortSignal})=>Promise<{status:'clean'|'needs_review'|'failed';report:S.ScheduleRunReport}>;
  prepareWorktree?:typeof prepareScheduleWorktree; cleanupWorktree?:typeof cleanupScheduleWorktree;
  discoverNative?:()=>S.DiscoveredNativeSchedule[];
  onChanged?:()=>void; onRunChanged?:(run:S.ScheduleRun)=>void; now?:()=>number; newId?:()=>string;
}
export class ScheduleRunner {
  private controllers=new Set<AbortController>();
  readonly activeRuns=new Set<string>();
  private timer:ReturnType<typeof setInterval>|undefined;
  constructor(private deps:ScheduleRunnerDeps) {}
  private now():number { return this.deps.now?.() ?? Date.now(); }
  start(intervalMs=30000):void { if(this.timer) return; for(const s of this.deps.store.listAll()) for(const r of this.deps.store.listRuns(s.workdeskId,s.id,Number.MAX_SAFE_INTEGER)) if(r.status==='running') this.publish({...r,status:'failed',finishedAt:this.now(),durationMs:this.now()-r.startedAt,report:{summary:'Interrupted when Feynest closed.'}}); this.timer=setInterval(()=>{void this.tick().catch(e=>{ console.error('Schedule tick failed:',e); });},intervalMs); this.timer.unref?.(); }
  stop():void { for(const c of this.controllers) c.abort(); if(this.timer) clearInterval(this.timer); this.timer=undefined; }
  async tick():Promise<void> {
    const now=this.now(); const pending:Promise<S.ScheduleRun>[]=[];
    for(const schedule of this.deps.store.listAll()) {
      if(!schedule.enabled || schedule.hostId!==(this.deps.hostId ?? 'self') || schedule.nextRunAt===null || schedule.nextRunAt>now || this.activeRuns.has(`${schedule.workdeskId}/${schedule.id}`)) continue;
      const missed=schedule.nextRunAt;
      this.deps.store.saveDefinition({...schedule,nextRunAt:S.nextCronTime(schedule.cron,now,schedule.timezone),updatedAt:now}); this.deps.onChanged?.();
      if(now-missed>S.CATCH_UP_WINDOW_MS) continue;
      pending.push(this.run(schedule,now-missed>120000?'catch_up':'cron',now-missed>120000?missed:undefined));
    }
    await Promise.all(pending);
  }
  async runNow(w:string,s:string):Promise<S.ScheduleRun> {
    const schedule=this.deps.store.get(w,s); if(!schedule) throw new S.ScheduleError('Schedule not found.','not_found');
    if(schedule.hostId!==(this.deps.hostId ?? 'self')) throw new S.ScheduleError('Schedule belongs to another host.','wrong_host');
    return this.run(schedule,'manual_run_now');
  }
  private publish(run:S.ScheduleRun):void { this.deps.store.saveRun(run); this.deps.onRunChanged?.(run); }
  private async run(schedule:S.ScheduleDefinition,trigger:S.ScheduleRunTrigger,ranLateFrom?:number):Promise<S.ScheduleRun> {
    const key=`${schedule.workdeskId}/${schedule.id}`;
    if(this.activeRuns.has(key)) throw new S.ScheduleError('Schedule is already running.','already_running');
    this.activeRuns.add(key);
    const run:S.ScheduleRun={id:this.deps.newId?.() ?? randomUUID(),scheduleId:schedule.id,workdeskId:schedule.workdeskId,hostId:schedule.hostId,trigger,startedAt:this.now(),finishedAt:null,durationMs:null,status:'running',report:null,logPath:'',...(ranLateFrom===undefined?{}:{ranLateFrom})};
    const controller=new AbortController(); this.controllers.add(controller); let timeout:ReturnType<typeof setTimeout>|undefined; let worktree:string|undefined; let execution:ReturnType<ScheduleRunnerDeps['executeFreshSession']>|undefined;
    const log=(line:string)=>this.deps.store.appendLog(schedule.workdeskId,schedule.id,run.id,line);
    try {
      run.logPath=this.deps.store.logPathFor(schedule.workdeskId,schedule.id,run.id); this.publish(run); log('Preflight started.');
      const preflight=await runSchedulePreflight(schedule,this.deps);
      if(!preflight.ok) { run.status='preflight_skipped'; run.preflightReason=preflight.reason; run.report={summary:preflight.reason,tokensUsed:0}; log(preflight.reason); }
      else {
        try {
          let cwd=schedule.folder ?? null;
          if(schedule.workspaceMode==='worktree') { const prepared=await (this.deps.prepareWorktree ?? prepareScheduleWorktree)(schedule.folder!,schedule.id,run.id); worktree=prepared.worktreePath; cwd=worktree; }
          const timedOut=new Promise<never>((_,reject)=>{ timeout=setTimeout(()=>{run.status='timed_out'; controller.abort(); reject(new Error('Schedule timed out.'));},schedule.timeoutMs); });
          const aborted=new Promise<never>((_,reject)=>{ if(controller.signal.aborted) reject(new Error('Schedule stopped.')); else controller.signal.addEventListener('abort',()=>reject(new Error('Schedule stopped.')),{once:true}); });
          if(controller.signal.aborted) throw new Error('Schedule stopped.');
          execution=this.deps.executeFreshSession({schedule,runId:run.id,cwd,log,signal:controller.signal});
          const result=await Promise.race([execution,timedOut,aborted]);
          run.status=result.status; run.report=result.report;
        } catch(e) { if(run.status!=='timed_out') run.status='failed'; run.report={summary:e instanceof Error?e.message:String(e)}; log(run.report.summary); }
        finally { if(timeout) clearTimeout(timeout); if(controller.signal.aborted && execution) { let grace:ReturnType<typeof setTimeout>|undefined; await Promise.race([execution.catch(()=>{}),new Promise<void>(resolve=>{grace=setTimeout(resolve,3000);})]); if(grace) clearTimeout(grace); } if(worktree) { try { const saved=await (this.deps.cleanupWorktree ?? cleanupScheduleWorktree)(schedule.folder!,worktree,undefined,schedule.title,run.id); if(saved?.preserved) { run.report={...run.report,summary:`${run.report?.summary ?? ''} Saved ${saved.commit} on ${saved.branch}.`,diffRef:`${saved.branch} ${saved.commit}`}; if(run.status==='clean') run.status='needs_review'; } } catch(e) { run.status='failed'; log(`Worktree cleanup failed: ${String(e)}`); run.report={summary:`Worktree cleanup failed: ${String(e)}`}; } } }
      }
      const current=this.deps.store.get(schedule.workdeskId,schedule.id);
      let paused=false;
      if(current) {
        if(run.status==='failed' || run.status==='timed_out') { current.consecutiveFailures++; if(current.consecutiveFailures>=current.maxConsecutiveFailures) { current.enabled=false; current.nextRunAt=null; current.pausedReason=`Auto-paused after ${current.consecutiveFailures} consecutive failures`; paused=true; } }
        else if(run.status==='clean' || run.status==='needs_review') current.consecutiveFailures=0;
        current.lastRunAt=run.startedAt; current.lastRunStatus=run.status; current.updatedAt=this.now(); this.deps.store.saveDefinition(current);
      }
      if(this.deps.taskStore && (paused || schedule.boardRule==='always_post' || ['failed','timed_out','needs_review'].includes(run.status) || (run.status==='clean' && (run.report?.findings?.length || run.report?.diffRef)))) {
        const task=this.deps.taskStore.create(schedule.workdeskId,{title:`${schedule.title}: ${paused?'Auto-paused':run.status==='clean'?'Report ready':run.status.replaceAll('_',' ')}`,body:[run.report?.summary,...(run.report?.findings ?? []),run.report?.diffRef,paused?current?.pausedReason:undefined].filter(Boolean).join('\n'),folder:schedule.folder},'schedule');
        if(this.deps.taskStore.change) this.deps.taskStore.change(schedule.workdeskId,task.id,'schedule',(t,ctx)=>({...t,requests:[...t.requests,{id:ctx.newId(),at:ctx.at,kind:'decide',by:'schedule',byName:'Scheduled task',text:'Review this scheduled run.',options:[]}]}));
        run.linkedTaskId=task.id;
      }
      run.finishedAt=this.now(); run.durationMs=run.finishedAt-run.startedAt; log(`Finished: ${run.status}`); this.publish(run); this.deps.onChanged?.(); return run;
    } finally { if(timeout) clearTimeout(timeout); this.activeRuns.delete(key); this.controllers.delete(controller); }
  }
  discoverNative():S.DiscoveredNativeSchedule[] { return (this.deps.discoverNative ?? discoverNativeSchedules)(); }
  moveNativeToFeynest(workdeskId:string,nativeId:string):{schedule:S.ScheduleDefinition;disableHint:string} {
    const native=this.discoverNative().find(n=>n.id===nativeId); if(!native) throw new S.ScheduleError('Native schedule not found.','not_found');
    const schedule=this.deps.store.create({workdeskId,title:native.title,prompt:native.prompt,cron:native.cron,timezone:native.timezone,folder:native.folder,agent:{cli:native.source},hostId:this.deps.hostId ?? 'self',enabled:false},this.now());
    this.deps.onChanged?.(); return {schedule,disableHint:native.disableHint};
  }
}
