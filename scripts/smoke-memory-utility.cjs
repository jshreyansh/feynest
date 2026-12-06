/** Runs in Electron, isolated from the app, no windows and no user data.
 * node_modules/.bin/electron scripts/smoke-memory-utility.cjs */
const { app, utilityProcess } = require('electron');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feynest-memory-utility-'));
app.setPath('userData', path.join(root, 'electron'));
app.whenReady().then(() => {
  const child = utilityProcess.fork(path.resolve('dist-electron/memory-worker.cjs'), [JSON.stringify({ resources: path.resolve('resources/memory-engine'), index: path.join(root,'index.sqlite'), record: path.join(root,'record') })], { serviceName: 'Memory utility smoke', stdio: 'pipe' });
  child.stderr.on('data', b => process.stderr.write(b));
  let n=0;
  const timer = setTimeout(()=>{ console.error('utility smoke timed out');child.kill();app.exit(1); }, 60000);
  const request=()=>child.postMessage({id: ++n,request:{ query:'neon railway', audience:{workdesk:'smoke',folder:root,worktree:null}, notes:[{name:'rail',scope:'folder',kind:'decision',status:'active',description:'neon railway',body:'neon railway uses green signals',created:'',updated:'',supersedes:null,replacedBy:null,tainted:false,appliesTo:null,native:null,author:'you',harness:null,pendingReason:null,sources:[],filePath:path.join(root,'rail.md')}],sources:['notes'],limit:5}});
  child.on('message', msg=>{
    if(msg.error){console.error(msg.error);clearTimeout(timer);child.kill();app.exit(1);return;}
    if(msg.result.coverage.notes !== 'ok' && n<30){setTimeout(request,100);return;}
    console.log(JSON.stringify({utilityPid:child.pid,mainPid:process.pid,...msg.result}));
    const ok=child.pid!==process.pid && msg.result.hits.length===1 && msg.result.coverage.notes==='ok';
    clearTimeout(timer);child.kill();app.exit(ok?0:1);
  });
  request();
});
