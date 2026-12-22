import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import * as S from '../shared/schedules.js';
import {ScheduleStore} from '../electron/schedules/store.js';
import {ScheduleRunner,type ScheduleRunnerDeps} from '../electron/schedules/scheduler.js';
import {runSchedulePreflight} from '../electron/schedules/preflight.js';
import {discoverNativeSchedules} from '../electron/schedules/discovery.js';
import {prepareScheduleWorktree,cleanupScheduleWorktree,pruneOrphanedScheduleWorktrees} from '../electron/schedules/worktree.js';
import {registerSchedulesIpc} from '../electron/schedules/schedules-ipc.js';
import {TaskStore} from '../electron/task-store.js';
import {columnOf} from '../shared/task.js';
const epoch=Date.UTC(2026,11,22,12);
function setup(t:test.TestContext) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'schedules-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const store=new ScheduleStore(path.join(dir,'store'));
  const create=(patch:Partial<S.CreateScheduleInput>={})=>store.create({workdeskId:'desk',title:'Check',prompt:'Report',cron:'* * * * *',timezone:'UTC',...patch},epoch);
  const runner=(deps:Partial<ScheduleRunnerDeps>={})=>new ScheduleRunner({store,now:()=>epoch,executeFreshSession:async()=>({status:'clean',report:{summary:'All good'}}),...deps});
  return {dir,store,create,runner};
}
test('cron supports five fields, steps, ranges, lists, Sunday, timezone and rejects invalid expressions',()=>{
  assert.equal(S.parseCronExpression('*/15 9-17 * * 0,7').minute.size,4);
  assert.equal(S.parseCronExpression('0 0 * * 7').dayOfWeek.has(0),true);
  assert.equal(S.nextCronTime('* * * * *',epoch,'UTC'),epoch+60000);
  assert.equal(S.nextCronTime('0 13 * * *',epoch,'UTC'),epoch+3600000);
  assert.equal(S.describeCronExpression('*/5 * * * *'),'Every 5 minutes');
  assert.equal(S.describeCronExpression('0 9 * * 1-5'),'Weekdays at 09:00');
  for(const expr of ['* * *','60 * * * *','*/0 * * * *','a * * * *','0 24 * * *']) assert.throws(()=>S.parseCronExpression(expr));
});
test('store persists definitions, atomic run files and bounded logs, validates paths and updates',t=>{
  const {store,create}=setup(t);let changed=0;const unsub=store.subscribe(()=>changed++);
  const s=create();assert.equal(s.hostId,'self');assert.equal(s.permissionProfile,'read_only_report');
  assert.ok(fs.existsSync(path.join(store.baseDir,'desk',s.id,'schedule.json')));
  const reloaded=new ScheduleStore(store.baseDir);assert.deepEqual(reloaded.get('desk',s.id),s);
  const run:S.ScheduleRun={id:'run',scheduleId:s.id,workdeskId:'desk',hostId:'self',trigger:'cron',startedAt:epoch,finishedAt:epoch,status:'clean',durationMs:0,report:null,logPath:store.logPathFor('desk',s.id,'run')};
  store.saveRun(run);store.saveRun({...run,id:'newer',startedAt:epoch+1});store.appendLog('desk',s.id,'run','Hello world');
  assert.equal(store.listRuns('desk',s.id,1)[0].id,'newer');assert.deepEqual(store.getRun('desk',s.id,'run'),run);
  assert.match(store.readLog('desk',s.id,'run').log,/Hello world/);assert.equal(store.readLog('desk',s.id,'run',5).truncated,true);
  assert.ok(fs.existsSync(path.join(store.baseDir,'desk',s.id,'runs','run.json')));
  assert.equal(store.update('desk',s.id,{enabled:false}).nextRunAt,null);
  store.saveDefinition({...s,enabled:false,pausedReason:'Failed',consecutiveFailures:3});
  const resumed=store.update('desk',s.id,{enabled:true},epoch);assert.equal(resumed.consecutiveFailures,0);assert.equal(resumed.pausedReason,undefined);assert.ok(resumed.nextRunAt!>epoch);
  assert.equal(store.listAll().length,1);assert.throws(()=>store.list('../escape'));assert.throws(()=>store.get('desk','..'));assert.throws(()=>create({cron:'bad'}));assert.throws(()=>store.update('desk',s.id,{timezone:'Bad/Zone'}));
  unsub();assert.ok(changed>0);assert.equal(store.remove('desk',s.id),true);assert.equal(store.remove('desk',s.id),false);
});
test('preflight skips without executing sessions or incrementing failures',async t=>{
  const {store,create,runner}=setup(t);const s=create({folder:'/missing'});let executions=0;
  const r=runner({checkFolder:()=>false,executeFreshSession:async()=>{executions++;throw Error('Unexpected');}});
  const run=await r.runNow('desk',s.id);assert.equal(run.status,'preflight_skipped');assert.equal(run.report?.tokensUsed,0);assert.equal(executions,0);assert.equal(store.get('desk',s.id)?.consecutiveFailures,0);
  assert.equal((await runSchedulePreflight({...s,folder:null,workspaceMode:'worktree'},{})).ok,false);
  assert.equal((await runSchedulePreflight({...s,folder:null},{isHostOnline:()=>false})).ok,false);
  assert.equal((await runSchedulePreflight({...s,folder:null},{checkCli:async()=>false})).ok,false);
});
test('quiet runs stay in history; review, findings, diffs and always-post create Needs you cards',async t=>{
  const {dir,create,runner}=setup(t);const tasks=new TaskStore(path.join(dir,'tasks'));
  const quiet=create();assert.equal((await runner({taskStore:tasks}).runNow('desk',quiet.id)).linkedTaskId,undefined);
  for(const scenario of [{status:'needs_review',report:{summary:'Review'}},{status:'clean',report:{summary:'Findings',findings:['Found item']}},{status:'clean',report:{summary:'Diff',diffRef:'HEAD'}},{status:'clean',report:{summary:'Always'}}] as const) {
    const s=create({boardRule:scenario.report.summary==='Always'?'always_post':'quiet_unless_findings'});
    const run=await runner({taskStore:tasks,executeFreshSession:async()=>({status:scenario.status,report:{...scenario.report,findings:'findings' in scenario.report?[...scenario.report.findings]:undefined}})}).runNow('desk',s.id);
    assert.ok(run.linkedTaskId);assert.equal(columnOf(tasks.get('desk',run.linkedTaskId!)!),'needs');
  }
});
test('overlap rejects run now and tick skips active execution',async t=>{
  const {store,create,runner}=setup(t);const s=create();store.saveDefinition({...s,nextRunAt:epoch});
  let resolve!:(v:{status:'clean';report:{summary:string}})=>void;let calls=0;
  const r=runner({executeFreshSession:()=>{calls++;return new Promise(res=>{resolve=res;});}});
  const first=r.runNow('desk',s.id);await new Promise(res=>setImmediate(res));
  await assert.rejects(r.runNow('desk',s.id),{code:'already_running'});await r.tick();assert.equal(calls,1);
  resolve({status:'clean',report:{summary:'Done'}});await first;assert.equal(r.activeRuns.size,0);
});
test('timeout aborts and repeated failures pause once with a notice',async t=>{
  const {store,create,runner,dir}=setup(t);const s=create({timeoutMs:15000});let aborted=false;
  const r=runner({executeFreshSession:({signal})=>new Promise(()=>{signal.addEventListener('abort',()=>{aborted=true;});})});
  assert.equal((await r.runNow('desk',s.id)).status,'timed_out');assert.equal(aborted,true);
  const tasks=new TaskStore(path.join(dir,'tasks'));const failing=runner({taskStore:tasks,executeFreshSession:async()=>{throw Error('Crash');}});
  await failing.runNow('desk',s.id);const final=await failing.runNow('desk',s.id);
  assert.equal(final.status,'failed');assert.ok(final.linkedTaskId);assert.equal(store.get('desk',s.id)?.enabled,false);assert.match(store.get('desk',s.id)?.pausedReason ?? '',/3 consecutive failures/);
  store.update('desk',s.id,{enabled:true},epoch);await runner().runNow('desk',s.id);assert.equal(store.get('desk',s.id)?.consecutiveFailures,0);
});
test('wake coalesces two days into one run, drops stale backlog and respects host pinning',async t=>{
  const {store,create,runner}=setup(t);const missed=epoch-2*86400000;const s=create();store.saveDefinition({...s,nextRunAt:missed});
  const stale=create();store.saveDefinition({...stale,nextRunAt:epoch-S.CATCH_UP_WINDOW_MS-1});const other=create({hostId:'other'});store.saveDefinition({...other,nextRunAt:epoch});
  const r=runner();await r.tick();await r.tick();const runs=store.listRuns('desk',s.id);assert.equal(runs.length,1);assert.equal(runs[0].trigger,'catch_up');assert.equal(runs[0].ranLateFrom,missed);assert.ok(store.get('desk',s.id)?.nextRunAt!>epoch);assert.equal(store.listRuns('desk',stale.id).length,0);assert.equal(store.listRuns('desk',other.id).length,0);
  await assert.rejects(r.runNow('desk',other.id),{code:'wrong_host'});
});
test('real git worktree isolation, cleanup and orphan pruning with fallback',async t=>{
  const {dir}=setup(t);const repo=path.join(dir,'repo');fs.mkdirSync(repo);const git=(args:string[])=>execFileSync('git',args,{cwd:repo,encoding:'utf8',stdio:['ignore','pipe','pipe']});
  git(['init']);git(['-c','user.name=Test','-c','user.email=test@example.com','commit','--allow-empty','-m','Initial']);
  const prepared=await prepareScheduleWorktree(repo,'one','run');assert.ok(fs.existsSync(prepared.worktreePath));await cleanupScheduleWorktree(repo,prepared.worktreePath);assert.equal(fs.existsSync(prepared.worktreePath),false);
  const orphan=await prepareScheduleWorktree(repo,'two','run');const stray=path.join(repo,'.worktrees','schedule-stray');fs.mkdirSync(stray);const keep=path.join(repo,'.worktrees','keep');fs.mkdirSync(keep);
  const pruned=await pruneOrphanedScheduleWorktrees([repo]);assert.equal(pruned.pruned.length,1);assert.equal(fs.existsSync(orphan.worktreePath),false);assert.ok(fs.existsSync(keep));
  await assert.rejects(cleanupScheduleWorktree(repo,keep),/Invalid/);
});
test('native discovery is read only and migration returns disable instructions with copy paused',t=>{
  const {dir,store,runner}=setup(t);const root=path.join(dir,'.claude','schedules');fs.mkdirSync(root,{recursive:true});const file=path.join(root,'daily.json');const content=JSON.stringify([{title:'Daily',prompt:'Check',cron:'0 9 * * *'}]);fs.writeFileSync(file,content);fs.writeFileSync(path.join(root,'corrupt.yaml'),'broken');
  const native=discoverNativeSchedules({homeDir:dir});assert.equal(native.length,1);assert.match(native[0].disableHint,/Disable the original/);
  const moved=runner({discoverNative:()=>native}).moveNativeToFeynest('desk',native[0].id);assert.equal(moved.schedule.enabled,false);assert.equal(moved.disableHint,native[0].disableHint);assert.equal(store.list('desk').length,1);assert.equal(fs.readFileSync(file,'utf8'),content);
  assert.equal(discoverNativeSchedules({roots:{claude:[file],antigravity:[],hermes:[],codex:[]}}).length,1);
});
test('IPC denies unauthorized callers and rejects invalid fields, traversal and arity',async t=>{
  const {store,runner}=setup(t);const handlers=new Map<string,(event:any,...args:any[])=>any>();
  registerSchedulesIpc({handle:(c,fn)=>{handlers.set(c,fn);},allowed:e=>(e as any).trusted===true,store,runner:runner()});
  const call=(name:string,...args:unknown[])=>handlers.get(`schedules:${name}`)!({trusted:true},...args);
  assert.equal((await handlers.get('schedules:list')!({},'desk')).ok,false);
  for(const [name,args] of [['list',['../escape']],['create',[{title:'Missing'}]],['update',['desk','id',{unexpected:true}]],['runs',['desk','id',-1]],['get',['desk']],['discover-native',['extra']]] as const) assert.equal((await call(name,...args)).ok,false);
  const created=await call('create',{workdeskId:'desk',title:'Test',prompt:'Check',cron:'* * * * *'});assert.equal(created.ok,true);assert.equal((await call('list','desk')).value.length,1);assert.equal((await call('run-now','desk',created.value.id)).value.status,'clean');assert.equal((await call('runs','desk',created.value.id)).value.length,1);assert.equal((await call('read-log','desk',created.value.id,(await call('runs','desk',created.value.id)).value[0].id)).ok,true);
});
