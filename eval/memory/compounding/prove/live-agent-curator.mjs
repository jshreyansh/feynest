#!/usr/bin/env node
// T-59: real Claude process in an app-owned PTY, using its own terminal-scoped bridge.
// App HOME/user data/memory are isolated. CLI HOME is the signed-in user's solely
// for existing Claude authentication; settings/tools are restricted and sessions not persisted.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { until, wait, freePort, evaluate, inMain } from '../../../../tests/browser-e2e/lib.mjs';
// T-60: if the curator's Claude hit the account's usage limit, the run stops and is invalid, never a failure.
import { guardUsageLimit, usageLimitLine, UsageLimitHit, verdict } from './usage-limit.ts';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const RUN = path.join(os.homedir(), 'Library/Caches/feynest-cm-e2e/live-agent-curator', new Date().toISOString().replace(/[:.]/g,'-'));
const home = path.join(RUN,'home'), userdata = path.join(RUN,'userdata'), folder = path.join(RUN,'harbor-notes');
const memory = path.join(home,'.feynest-dev/memory');
// macOS Unix socket paths must fit 104 bytes; keep the cache temp path short.
const scratch = path.join(os.homedir(),'Library/Caches/feynest-cm-e2e',`s${process.pid}`);
for (const dir of [home,userdata,folder,scratch]) fs.mkdirSync(dir,{recursive:true,mode:0o700});
const clean = {...process.env};
for (const key of Object.keys(clean)) if (key.startsWith('FEYNEST_') || key.startsWith('CLAUDE_CODE') || key === 'CLAUDECODE') delete clean[key];
const save = (file, value) => fs.writeFileSync(path.join(RUN,file),typeof value === 'string' ? value : JSON.stringify(value,null,2),{mode:0o600});
const vite = await freePort(), debug = await freePort();
let app, log = '', results = [], ended;
const ui = expr => evaluate(debug,`:${vite}`,expr);
const claudeOutput = () => ['claude.jsonl','claude.stderr'].map(f=>{try{return fs.readFileSync(path.join(RUN,f),'utf8');}catch{return '';}});
let agentStarted = -1; // results.length when the curator's Claude was started
const check = (name,ok,detail) => { results.push({name,ok:!!ok,detail}); if (!ok) throw Error(name+': '+JSON.stringify(detail)); console.log('PASS '+name); };
const review = (mode,...args) => JSON.parse(execFileSync('pnpm',['exec','tsx','eval/memory/compounding/prove/live-curator.ts',memory,mode,...args],{cwd:ROOT,env:clean,encoding:'utf8'}));
try {
 fs.writeFileSync(path.join(home,'.zshrc'),'');
 fs.writeFileSync(path.join(folder,'README.md'),'# Harbor notes\nRelease notes and changelog.\n');
 fs.writeFileSync(path.join(folder,'CHANGELOG.md'),'# Changelog\n');
 for (const args of [['init','-q','-b','main'],['add','.'],['-c','user.name=e2e','-c','user.email=e2e@example.invalid','commit','-qm','init']]) execFileSync('git',args,{cwd:folder,stdio:'ignore'});
 app = spawn('npx',['vite','--port',String(vite),'--strictPort'],{cwd:ROOT,env:{...clean,HOME:home,TMPDIR:scratch,FEYNEST_DEV_USER_DATA:userdata,FEYNEST_SKIP_LOCK:'1',FEYNEST_DEV_UI_CDP_PORT:String(debug),NODE_OPTIONS:'--inspect=0'},detached:true,stdio:['ignore','pipe','pipe']});
 for(const stream of [app.stdout,app.stderr])stream.on('data',d=>{log+=d;fs.appendFileSync(path.join(RUN,'app.log'),d);});
 await until('isolated window',async()=>{try{return(await(await fetch(`http://127.0.0.1:${debug}/json/list`)).json()).some(t=>t.url.includes(`:${vite}`));}catch{return false;}},240000,1000);
 await until('renderer ready',()=>ui('!!window.__tcApi'),90000);
 const portFile = path.join(home,'.feynest-dev/port');
 await until('isolated API',()=>fs.existsSync(portFile),90000);
 const [port,,auth] = fs.readFileSync(portFile,'utf8').trim().split('\n');
 const api = async(method,p,body)=>{const r=await fetch(`http://127.0.0.1:${port}${p}`,{method,headers:{'content-type':'application/json',Authorization:`Bearer ${auth}`},...(body?{body:JSON.stringify(body)}:{})});const t=await r.text();if(!r.ok)throw Error(`${p}: ${r.status} ${t}`);return JSON.parse(t);};
 const project = await api('POST','/project/add',{path:folder});
 const worktree = (project.worktrees??project.project?.worktrees)?.[0]?.path??folder;
 await until('folder registered on workdesk',async()=> (await ui('window.__tcApi.getProjects()')).some(p=>p.worktrees.some(w=>w.path===worktree)),30000);
 await wait(2000);
 const initial = await ui('window.feynest.curator.status()'); save('initial-status.json',initial);
 check('unconfigured off; local unavailable',!initial.configured && initial.capabilities.local===false,initial.choice);
 // A per-app CLI override starts a bounded real Claude process in the normal PTY.
 // The normal terminal:create IPC injects its MCP config and credential.
 const wrapper = path.join(RUN,'claude-curator.cjs');
 const realClaude = execFileSync('/bin/zsh',['-lc','command -v claude'],{encoding:'utf8',env:clean}).trim();
 fs.writeFileSync(wrapper,`#!/usr/bin/env node\nconst fs=require('node:fs'),cp=require('node:child_process');\nconst a=process.argv.slice(2),at=a.indexOf('--mcp-config');\nif(at<0)throw Error('Missing production bridge config');\nfs.writeFileSync(${JSON.stringify(path.join(RUN,'terminal-token'))},process.env.FEYNEST_TERMINAL_TOKEN,{mode:0o600});\nconst timer=setInterval(()=>{if(!fs.existsSync(${JSON.stringify(path.join(RUN,'start'))}))return;clearInterval(timer);\nconst env={PATH:process.env.PATH,USER:process.env.USER,LANG:process.env.LANG,TERM:'xterm-256color',HOME:${JSON.stringify(os.homedir())}};delete env.CLAUDECODE;for(const k of Object.keys(env))if(k.startsWith('CLAUDE_CODE'))delete env[k];\nconst out=fs.openSync(${JSON.stringify(path.join(RUN,'claude.jsonl'))},'w',0o600),err=fs.openSync(${JSON.stringify(path.join(RUN,'claude.stderr'))},'w',0o600);\nconst child=cp.spawn(${JSON.stringify(realClaude)},['-p','Call curation_job now. Follow each returned judgment prompt and strict schema using only the supplied evidence. Submit one result per requested episode with submit_curation. Do not use other tools. Propose any durable correction supported by the evidence; all proposals are held for review.','--model','claude-sonnet-5-5','--debug-file',${JSON.stringify(path.join(RUN,'claude-debug.log'))},'--output-format','stream-json','--verbose','--strict-mcp-config','--mcp-config',a[at+1],'--setting-sources','project','--no-session-persistence','--tools','','--allowedTools','mcp__feynest__curation_job,mcp__feynest__submit_curation'],{cwd:${JSON.stringify(folder)},env,stdio:['ignore',out,err]});\nconst timeout=setTimeout(()=>child.kill('SIGTERM'),180000);child.on('exit',code=>{clearTimeout(timeout);fs.writeFileSync(${JSON.stringify(path.join(RUN,'claude-exit.json'))},JSON.stringify({code}));process.exit(code??1);});\n},200);\n`,{mode:0o700});
 await ui(`(async()=>{const {usePreferencesStore}=await import('/src/stores/preferencesStore.ts');usePreferencesStore.getState().setCli('claude',${JSON.stringify({command:wrapper,args:[]})});return true;})()`);
 const created = await api('POST','/terminal/create',{worktree,type:'claude'});
 const id=created.id;
 const pty = await until('Claude terminal PTY',()=>ui(`window.__tcApi.getTerminal(${JSON.stringify(id)})?.ptyId`),60000);
 save('terminal.json',{id,pty,type:'claude',realClaude});
 const chosen = await ui(`window.feynest.curator.choose(${JSON.stringify({runner:'agent',terminal:id,cli:'claude'})})`);save('chosen.json',chosen); const choice=chosen.status;
 check('Claude terminal assigned',choice.configured && choice.choice.terminal===id,choice.choice);
 await ui('window.feynest.run.start("Changelog line format")');
 const inspectors = [...log.matchAll(/Debugger listening on (ws:\/\/\S+)/g)].map(m=>m[1]).reverse();
 const socket = await inMain(inspectors,'process.getBuiltinModule("os").tmpdir().replace(/\\/$/, "") + "/feynest-" + process.pid + ".sock"');
 const post = event => new Promise((resolve,reject)=>{const c=net.createConnection(socket,()=>c.end(JSON.stringify(event)));c.on('close',resolve);c.on('error',reject);});
 const correction="That's wrong, those changelog lines are far too long. Instead, keep each changelog line under 80 characters and end it with the task id in brackets.";
 await post({terminal_id:id,session_id:'live-curator-evidence',hook_event_name:'UserPromptSubmit',prompt:correction,cwd:worktree});
 await wait(1500);
 await post({terminal_id:id,session_id:'live-curator-evidence',hook_event_name:'Stop',cwd:worktree});
 await wait(1500);
 save('run-ended.json',await ui('window.feynest.run.end()'));
 await until('agent judgment job',async()=> {
   const tokenFile=path.join(RUN,'terminal-token'); if(!fs.existsSync(tokenFile))return false;
   const response=await fetch(`http://127.0.0.1:${port}/terminal/${id}/curation`,{headers:{Authorization:`Bearer ${auth}`,'x-feynest-terminal':id,'x-feynest-terminal-token':fs.readFileSync(tokenFile,'utf8')}});
   return response.ok && (await response.json()).job;
 },60000);
 agentStarted = results.length;
 fs.writeFileSync(path.join(RUN,'start'),'go');
 await until('Claude completion',()=>fs.existsSync(path.join(RUN,'claude-exit.json')),190000);
 guardUsageLimit('claude curator',...claudeOutput());
 const exit=JSON.parse(fs.readFileSync(path.join(RUN,'claude-exit.json'),'utf8'));
 check('Claude exits successfully',exit.code===0,exit);
 const held = await until('held proposal',()=>{const rows=review('list');return rows.some(r=>r.state==='held')?rows:null;},180000,2000);
 save('held.json',held);const item=held.find(r=>r.state==='held');
 check('proposal held, no automatic admission',!!item && !held.some(r=>r.state==='admitted'),held.map(r=>r.state));
 // Fresh recipient tiles exercise production brief serving without starting another model.
 await ui(`(async()=>{const {usePreferencesStore}=await import('/src/stores/preferencesStore.ts');usePreferencesStore.getState().setCli('claude',{command:'/usr/bin/true',args:[]});return true;})()`);
 const fresh = async()=>{const t=await api('POST','/terminal/create',{worktree,type:'claude'});return t.id;};
 const beforeId=await fresh();
 const before = await until('fresh launch brief',()=>ui(`window.feynest.memory.launchBrief(${JSON.stringify(beforeId)})`),30000); save('before-approval.json',before);
 check('held proposal not served',!before.items.some(i=>i.name===item.proposal.name),before.items.map(i=>i.name));
 const approved=review('approve','--match','80 char|task id');save('approval.json',approved);
 check('explicit approval admits',approved.some(r=>r.result?.status==='active') && review('list').some(r=>r.id===item.id && r.state==='admitted'),approved.map(r=>r.result?.action));
 await wait(2000);
 const afterId=await fresh();
 const after=await until('approved launch brief',()=>ui(`window.feynest.memory.launchBrief(${JSON.stringify(afterId)})`),30000);save('after-approval.json',after);
 check('approved proposal served',after.items.some(i=>i.name===item.proposal.name),after.items.map(i=>i.name));
 await until('Claude exits',()=>fs.existsSync(path.join(RUN,'claude-exit.json')),30000);
 guardUsageLimit('claude curator',...claudeOutput());
 const transcript=fs.readFileSync(path.join(RUN,'claude.jsonl'),'utf8');
 check('real Claude used both bridge tools',transcript.includes('mcp__feynest__curation_job') && transcript.includes('mcp__feynest__submit_curation'),JSON.parse(fs.readFileSync(path.join(RUN,'claude-exit.json'),'utf8')));
} catch(e) { ended=e; console.error(e); }
finally {
 if(app){try{process.kill(-app.pid,'SIGTERM');}catch{}await wait(4000);try{process.kill(-app.pid,'SIGKILL');}catch{}await wait(1500);}
 // A check that failed after the curator's Claude started, when its output says the account hit its
 // limit, failed because no agent ran: the run is invalid and those rows are kept apart, unscored.
 let unscored=[];
 if(agentStarted>=0 && !(ended instanceof UsageLimitHit)){const line=usageLimitLine(...claudeOutput());if(line){ended=new UsageLimitHit('claude curator',line);}}
 if(ended instanceof UsageLimitHit && agentStarted>=0){unscored=results.slice(agentStarted).filter(r=>!r.ok);results=results.filter((r,i)=>i<agentStarted||r.ok);}
 const v=verdict(results,ended);
 if(ended && v.status!=='invalid')results.push({name:'run',ok:false,detail:String(ended.stack??ended)});
 save('results.json',{run:RUN,home,userdata,memory,status:v.status,invalid:v.invalid,results,unscored,stopped:true});console.log(JSON.stringify({run:RUN,status:v.status,invalid:v.invalid,results}));
 process.exitCode=v.exitCode;
}
