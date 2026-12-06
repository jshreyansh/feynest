/** Real HTTP routes and Electron utility, using only temporary data.
 * Bundle as CJS with Electron external and import.meta.url defined from __filename.
 * node_modules/.bin/electron /private/tmp/feynest-memory-api.cjs
 */
import { app, utilityProcess } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { ApiServer } from '../electron/api-server.ts';
import { MemoryStore } from '../electron/memory-store.ts';
import { RecallService } from '../electron/recall-service.ts';
import { CaptureService } from '../electron/capture-service.ts';
import { BuiltinMemoryEngine } from '../electron/memory-search/client.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feynest-memory-api-'));
app.setPath('userData', path.join(root, 'electron'));
app.whenReady().then(async () => {
  let child: ReturnType<typeof utilityProcess.fork> | undefined;
  const record = path.join(root, 'record');
  const engine = new BuiltinMemoryEngine(() => {
    child = utilityProcess.fork(process.env.FEYNEST_MEMORY_SMOKE_WORKER ?? path.resolve('dist-electron/memory-worker.cjs'), [JSON.stringify({ resources:process.env.FEYNEST_MEMORY_SMOKE_RESOURCES ?? path.resolve('resources/memory-engine'), index:path.join(root,'index.sqlite'), record })], { serviceName:'Memory API smoke', stdio:'pipe' });
    child.stderr?.on('data', b => process.stderr.write(b));
    return child;
  });
  const api = Object.create(ApiServer.prototype) as any;
  api.authToken = 'isolated-memory-smoke'; api.memoryEngine = engine;
  const store = new MemoryStore(path.join(root,'memory'),path.join(root,'no-native'),()=>null);
  api.deps = { memoryStore:store, recallService:new RecallService(record,()=>null) };
  api.execRenderer = async (code:string) => code.includes('getActiveCanvasId') ? 'desk-a' : {worktreePath:root};
  const timer = setTimeout(() => { engine.dispose();app.exit(1); }, 60000);
  try {
    const place = { folder:root, worktree:null, workdeskId:'desk-a' };
    store.write('folder',place,{name:'signals',kind:'decision',description:'neon railway signals',body:'neon railway signals use blue lights',author:'you'});
    const capture = new CaptureService(record);
    capture.record({kind:'prompt',actor:'terminal:worker',session:null,text:'Unit tests run with pnpm test in this repository.'},'desk-a');
    capture.record({kind:'prompt',actor:'terminal:other',session:null,text:'PRIVATE CANARY railway signal'},'desk-b');
    const port = await api.start();
    const request = async (route:string,body?:unknown) => {
      const start=performance.now();
      const r=await fetch(`http://127.0.0.1:${port}/terminal/worker/${route}`,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer isolated-memory-smoke','Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
      assert.equal(r.status,200);return {ms:performance.now()-start,data:await r.json() as any};
    };
    const cold = await request('memory?q=neon%20railway%20signals');
    let warm = cold;
    for (let i=0;i<100 && warm.data.coverage?.notes!=='ok';i++) {
      await new Promise(resolve=>setTimeout(resolve,50));
      warm=await request('memory?q=neon%20railway%20signals');
    }
    assert.equal(warm.data.coverage.notes,'ok');assert.equal(warm.data.results[0]?.name,'signals');
    const negatives = ['sourdough starter feeding temperature','orchid surgery recipe','Kubernetes operator deployment','capital gains tax calculator'];
    for (const query of negatives) {
      assert.deepEqual((await request(`memory?q=${encodeURIComponent(query)}`)).data.results,[]);
      assert.deepEqual((await request('recall',{query})).data.results,[]);
    }
    assert.deepEqual((await request('recall',{query:'PRIVATE CANARY railway signal'})).data.results,[]);
    const known=await request('recall',{query:'unit tests pnpm test'});
    assert.ok(known.data.results.some((r:any)=>r.origin==='record'));
    const times=[];
    for(let i=0;i<10;i++) times.push((await request('memory?q=neon%20railway%20signals')).ms);
    times.sort((a,b)=>a-b);
    assert.notEqual(child?.pid,process.pid);
    console.log(JSON.stringify({mainPid:process.pid,utilityPid:child?.pid,coldMs:cold.ms,coldCoverage:cold.data.coverage,warmP50Ms:times[5],warmP90Ms:times[9],negativesBothRoutes:negatives.length,workdeskCanaryExcluded:true,recordPositive:true,coverage:warm.data.coverage,tempRoot:root}));
  } catch (e) { console.error(e);process.exitCode=1; }
  finally { clearTimeout(timer);api.stop();engine.dispose();app.exit(process.exitCode?1:0); }
});
