import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {ScheduleStore} from '../electron/schedules/store';
import {ScheduleRunner} from '../electron/schedules/scheduler';
import {prepareScheduleWorktree,cleanupScheduleWorktree,pruneOrphanedScheduleWorktrees} from '../electron/schedules/worktree';
import {buildCliArgs} from '../electron/schedules/session-executor';
import {parseCronExpression} from '../shared/schedules';
import {parseVerifierOutput,verifyTaskFinish} from '../electron/task-verifier';
import {WorkdeskLinkStore} from '../electron/workdesk-bridge/link-store';
import {WorkdeskBridgeService,validateMessageAttachments} from '../electron/workdesk-bridge/bridge-service';
import {TaskStore} from '../electron/task-store';
import {hasVerifiedDoneWhenProof} from '../shared/task';
function fixture(t:test.TestContext) {const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mac-backend-')); t.after(()=>fs.rmSync(dir,{recursive:true,force:true})); const store=new ScheduleStore(path.join(dir,'schedules')); const schedule=store.create({workdeskId:'a',title:'Check',prompt:'Check',cron:'* * * * *'}); return {dir,store,schedule};}
test('worktree cleanup preserves untracked work in a reviewable commit without git identity',async t=>{
 const {dir}=fixture(t);const repo=path.join(dir,'repo');fs.mkdirSync(repo);const git=(args:string[],cwd=repo)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trim();git(['init']);git(['-c','user.name=Test','-c','user.email=test@local','commit','--allow-empty','-m','Init']);
 const wt=await prepareScheduleWorktree(repo,'one','run');fs.writeFileSync(path.join(wt.worktreePath,'agent.txt'),'valuable work');const saved=await cleanupScheduleWorktree(repo,wt.worktreePath,undefined,'Check','run');assert.equal(saved.preserved,true);assert.equal(git(['show',`${saved.branch}:agent.txt`]),'valuable work');assert.equal(fs.existsSync(wt.worktreePath),false);
 const orphan=await prepareScheduleWorktree(repo,'two','run');fs.writeFileSync(path.join(orphan.worktreePath,'crash.txt'),'recovered');assert.equal((await pruneOrphanedScheduleWorktrees([dir,repo])).pruned.length,1);assert.equal(git(['show',`${orphan.branch}:crash.txt`]),'recovered');
});
test('impossible cron is rejected promptly and schedule inputs are validated',t=>{
 const {store,schedule}=fixture(t);const start=performance.now();assert.throws(()=>parseCronExpression('0 0 30 2 *'),/valid calendar date/);assert.ok(performance.now()-start<5);
 for(const patch of [{timeoutMs:1},{timeoutMs:3600001},{agent:{cli:'nope'}},{permissionProfile:'full_access' as const},{cron:'0 0 30 2 *'}]) assert.throws(()=>store.update('a',schedule.id,patch));
 const agyArgs=buildCliArgs('antigravity',{...schedule,agent:{cli:'antigravity',model:'model'}});
 assert.deepEqual(agyArgs.slice(-5),['--output-format','text','--sandbox','--model','model']);
 assert.ok(!agyArgs.includes('plan'));
 assert.throws(()=>buildCliArgs('opencode',schedule),/read-only enforcement/);
});
test('corrupt stores recover and late writes cannot resurrect deleted schedules',t=>{
 const {dir,store,schedule}=fixture(t);const file=path.join(store.baseDir,'a','bad','schedule.json');fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'bad');assert.equal(store.listAll().length,1);
 const links=path.join(dir,'links.json');fs.writeFileSync(links,'bad');assert.equal(new WorkdeskLinkStore(links).all().length,0);assert.ok(fs.readdirSync(dir).some(n=>n.startsWith('links.json.corrupt.')));
 store.appendLog('a',schedule.id,'r','x'.repeat(300000)+'TAIL');assert.match(store.readLog('a',schedule.id,'r').log,/TAIL\n$/);assert.match(store.readLog('a',schedule.id,'r').log,/earlier log truncated/);assert.equal(fs.statSync(store.logPathFor('a',schedule.id,'r')).mode&0o777,0o600);
 store.remove('a',schedule.id);store.saveDefinition(schedule);store.appendLog('a',schedule.id,'late','late');assert.equal(fs.existsSync(path.join(store.baseDir,'a',schedule.id)),false);
});
test('restart reconciles running runs and stop aborts active runs',async t=>{
 const {store,schedule}=fixture(t);let ready!:()=>void;const started=new Promise<void>(r=>ready=r);const runner=new ScheduleRunner({store,executeFreshSession:({signal})=>new Promise((_,reject)=>{signal.addEventListener('abort',()=>reject(Error('Stopped')));ready();})});const run=runner.runNow('a',schedule.id);await started;runner.stop();assert.equal((await run).status,'failed');
 const finished=store.listRuns('a',schedule.id)[0];store.saveRun({...finished,status:'running'});runner.start();runner.stop();assert.equal(store.listRuns('a',schedule.id)[0].report?.summary,'Interrupted when Feynest closed.');
});
test('verifier requires explicit passing output and records execution errors',async t=>{
 assert.equal(parseVerifierOutput('I could not open files.',0).passed,false);assert.equal(parseVerifierOutput('PASS: okay',1).passed,false);assert.equal(parseVerifierOutput('PASS: okay',0).passed,true);
 const {dir}=fixture(t);const tasks=new TaskStore(path.join(dir,'tasks'));const task=tasks.create('a',{title:'Check'},'user');const result=await verifyTaskFinish({task,authorCli:'claude',cwd:dir,installedClis:['codex'],runCli:async()=>{throw Error('broken');}});assert.equal(result?.passed,false);assert.match(result?.summary??'',/broken/);
});
test('attachments reject paths, malformed values and excess entries',()=>{
 for(const input of [{},[{title:'x',path:'/etc/passwd'}],[{title:'x',kind:'evil'}],Array(11).fill({title:'x'})]) assert.throws(()=>validateMessageAttachments(input));assert.equal(validateMessageAttachments([{title:'safe\u0000title'}])?.[0].title,'safetitle');
});
test('Then proof, approval, persistence, held delivery and unlink cleanup',async t=>{
 const {dir}=fixture(t);const tasks=new TaskStore(path.join(dir,'tasks'));const deps={messagesFile:path.join(dir,'messages.json'),linkStore:new WorkdeskLinkStore(path.join(dir,'links.json')),taskStore:tasks,listLocalWorkdesks:()=>[{id:'a',name:'A',status:'online' as const},{id:'b',name:'B',status:'asleep' as const}],deliverToManager:async()=>({status:'working' as const})};let service=new WorkdeskBridgeService(deps);const link=service.createLink({fromWorkdeskId:'a',partner:{hostId:'self',workdeskId:'b'},userApproved:true,whenAsleep:'hold'});
 const raw=tasks.create('a',{title:'Source',doneWhen:['Test'],then:[{target:{hostId:'self',workdeskId:'b'},title:'Next',policy:'ask'}]},'user');let task=tasks.change('a',raw.id,'user',x=>({...x,closed:{as:'done',at:new Date().toISOString(),by:'user',how:'checked'},doneWhen:x.doneWhen.map(l=>({...l,proof:{src:'says',text:'claim'}}))}));assert.equal(hasVerifiedDoneWhenProof(task),false);
 assert.equal(hasVerifiedDoneWhenProof({...task,report:{...task.report,observedTests:{passed:true}}} as typeof task),true);
 assert.equal(hasVerifiedDoneWhenProof({...task,report:{...task.report,verifier:{passed:true}}} as typeof task),true);
 task=tasks.change('a',task.id,'user',x=>({...x,doneWhen:x.doneWhen.map(l=>({...l,proof:{src:'saw',text:'observed'}}))}));assert.equal(hasVerifiedDoneWhenProof(task),true);service.evaluateTaskThenClauses(task);assert.equal(tasks.get('a',task.id)?.then?.[0].outcome,'pending_approval');service.resolveThenClause('a',task.id,task.then![0].id,'approve');assert.ok(tasks.get('a',task.id)?.then?.[0].createdTaskRef);service.resolveThenClause('a',task.id,task.then![0].id,'approve');assert.equal(tasks.all().length,2);
 await service.sendMessage({fromWorkdeskId:'a',to:{hostId:'self',workdeskId:'b'},body:'held'});service=new WorkdeskBridgeService(deps);assert.equal(service.listMessages('b')[0].status,'held');assert.equal(await service.deliverHeldForWorkdesk('b'),1);service.removeLink(link.id,'a');assert.equal(service.listMessages('a').length,0);assert.equal(new WorkdeskBridgeService(deps).listMessages('b').length,0);
});
test('linked-workdesk GET requires a caller authorized for the URL terminal',async()=>{
 const {ApiServer}=await import('../electron/api-server');
 const route=(ApiServer.prototype as any).route;
 let reads=0;
 const receiver={terminalListLinkedWorkdesks:async()=>{reads++;return {links:[]};}};
 for(const caller of [null,'worker']) await assert.rejects(route.call(receiver,'GET','/terminal/manager/workdesk-links',new URL('http://localhost'),null,caller),{status:403});
 assert.equal(reads,0);
 await route.call(receiver,'GET','/terminal/manager/workdesk-links',new URL('http://localhost'),null,'manager');assert.equal(reads,1);
});
test('single-image gallery entries are recognized as media',async()=>{
 const {viewerFor,isImagePath}=await import('../shared/artifacts');
 assert.equal(viewerFor('media/photo.PNG'),'gallery');assert.equal(isImagePath('media/photo.PNG'),true);
});
test('folderless sessions use a private temporary directory and abort their process group',async t=>{
 const {executeScheduleSession}=await import('../electron/schedules/session-executor');
 const {dir,schedule}=fixture(t);const script=path.join(dir,'agent.mjs');
 fs.writeFileSync(script,`import {spawn} from 'node:child_process'; const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'}); console.log(JSON.stringify({cwd:process.cwd(),pid:child.pid})); setInterval(()=>{},1000);`);
 const controller=new AbortController(); let sessionDir='',childPid=0;
 const result=executeScheduleSession({schedule:{...schedule,agent:{cli:'codex'}},runId:'r',cwd:null,signal:controller.signal,locateCli:async()=>({path:process.execPath,prefixArgs:[script],env:{...process.env} as Record<string,string>}),log:line=>{
  if(line.startsWith('{')) { const data=JSON.parse(line);sessionDir=data.cwd;childPid=data.pid; assert.notEqual(sessionDir,os.homedir());assert.equal(fs.statSync(sessionDir).mode&0o777,0o700);controller.abort(); }
 }});
 await assert.rejects(result,/aborted/);assert.ok(childPid>0);assert.equal(fs.existsSync(sessionDir),false);
 for(let i=0;i<20;i++) {try {process.kill(childPid,0);} catch {return;} await new Promise(resolve=>setTimeout(resolve,25));}
 assert.fail('Scheduled descendant survived cancellation.');
});
test('preflight checks configured authentication and required links',async t=>{
 const {runSchedulePreflight}=await import('../electron/schedules/preflight');const {schedule}=fixture(t);
 assert.equal((await runSchedulePreflight(schedule,{checkAuth:()=>false})).ok,false);
 assert.equal((await runSchedulePreflight(schedule,{requiredWorkdeskIds:['b'],isWorkdeskLinked:()=>false})).ok,false);
 assert.equal((await runSchedulePreflight(schedule,{requiredWorkdeskIds:['b'],isWorkdeskLinked:()=>true,checkAuth:()=>true})).ok,true);
});
test('normalizeArtifactKind accepts common aliases like design-board and document',async()=>{
 const {normalizeArtifactKind}=await import('../shared/artifacts');
 assert.equal(normalizeArtifactKind('design-board'),'board');
 assert.equal(normalizeArtifactKind('Design_Board'),'board');
 assert.equal(normalizeArtifactKind('board'),'board');
 assert.equal(normalizeArtifactKind('document'),'doc');
 assert.equal(normalizeArtifactKind('deck'),'slides');
 assert.equal(normalizeArtifactKind('unknown-kind'),undefined);
});
test('startRunFor and endRunFor authorize background workdesk managers',async()=>{
 const {ApiServer}=await import('../electron/api-server');
 let anyChecks=0,activeChecks=0;
 let openRun:any=null;
 const runs={
  current:()=>openRun,
  adoptRecentAuto:()=>null,
  start:(goal:string,by:string)=>{openRun={run_id:'r1',goal,started_by:by,goal_source:'explicit'};return openRun;},
  end:()=>{const r=openRun;openRun=null;return r;},
  refused:()=>{},
 };
 const receiver={
  deps:{runs},
  requireAnyWorkdeskManager:async()=>{anyChecks++;return 'wd-bg';},
  requireWorkspaceManager:async()=>{activeChecks++;throw Object.assign(new Error('not open'),{status:403});},
 };
 const started=await (ApiServer.prototype as any).startRunFor.call(receiver,'mgr-bg',{goal:'test'});
 const ended=await (ApiServer.prototype as any).endRunFor.call(receiver,'mgr-bg');
 assert.equal(started.ok,true);
 assert.equal(ended.ended,'r1');
 assert.equal(anyChecks,2);
 assert.equal(activeChecks,0);
});
