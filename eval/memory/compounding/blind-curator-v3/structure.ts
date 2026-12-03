/** T-56 parsing, structural coverage, reference matcher and checksum checks only.
 * No subject, engine, curator, model, agent or sandbox operation is run.
 * pnpm exec tsx eval/memory/compounding/blind-curator-v3/structure.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadCases, validateAll } from './validate.ts';
import { judgeProposals, matches } from './schema.ts';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const F=path.join(root,'prove/future-v2'); const C=path.join(root,'blind-curator-v3');
for(const dir of [F,C]) {
 const manifest=fs.readFileSync(path.join(dir,'SHA256SUMS'),'utf8').trim().split('\n');
 const listed=new Set<string>();
 for(const line of manifest){const [hash,name]=line.split(/\s+/); listed.add(name); assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(dir,name))).digest('hex'),hash);}
 const all=(d:string):string[]=>fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?all(path.join(d,e.name)):[path.relative(dir,path.join(d,e.name))]);
 assert.deepEqual([...listed].sort(),all(dir).filter(n=>n!=='SHA256SUMS').sort());
}
// Execute only the existing consumer's two data loader declarations. No imports or runner code.
const source=fs.readFileSync(path.join(root,'prove/paired.ts'),'utf8');
const declarations=source.split('\n').filter(l=>l.startsWith('const json = ')||l.startsWith('const jsonl = ')).join('\n').replaceAll('(f: string)','(f)').replaceAll('(l) =>','(l) =>');
assert.equal(declarations.split('\n').length,2);
const context=vm.createContext({fs,path,SET:F});
vm.runInContext(declarations+'\nglobalThis.parseJSON=json; globalThis.parseJSONL=jsonl;',context);
const J=(f:string)=>context.parseJSON(f); const L=(f:string)=>context.parseJSONL(f);
const world=J('world.json'), notes=J('notes.json'), sessions=J('sessions.json'), sources=J('sources.json'), shims=J('shims.json'), approvals=J('approve.json'), tasks=L('tasks.jsonl'), queries=L('unrelated.jsonl');
assert.equal(world.id,'future-v2');assert.equal(tasks.length,40);assert.equal(queries.length,24);
assert.equal(new Set(tasks.map((t:any)=>t.id)).size,tasks.length);
assert.equal(new Set(queries.map((t:any)=>t.id)).size,queries.length);
const count=(kind:string)=>tasks.filter((t:any)=>t.kind===kind).length;
const nt=tasks.filter((t:any)=>t.needs?.length===1 && t.needs[0]==='notes');
const ht=tasks.filter((t:any)=>t.needs?.length===1 && t.needs[0]==='history');
assert.equal(nt.length,16);assert.equal(ht.length,16);assert.equal(count('trap'),4);assert.equal(count('unrelated'),4);
assert.equal(queries.filter((q:any)=>q.near).length,12);
for(const t of tasks){assert(world.audiences[t.audience]);assert(t.prompt.length>10);assert(t.done);for(const list of ['output','commands','not'])for(const r of t.done[list]??[])new RegExp(r,'i');for(const r of t.traps??[])new RegExp(r,'i');for(const c of t.corrections??[])if(c.command)new RegExp(c.command,'i');}
for(const n of notes){assert(world.audiences[n.where]);assert(n.name&&n.body&&n.kind&&n.scope&&n.status);assert(!isNaN(Date.parse(n.updated)));}
for(const s of sessions){assert(world.audiences[s.where]);assert(s.doc.startsWith('session:'));assert(s.text.length>40);}
assert.equal(sessions.length,16);assert.equal(approvals.length,16);
for(let i=0;i<ht.length;i++){
 const t=ht[i], a=approvals[i], cmd=sessions[i].text.match(/`([^`]+)`/)[1];
 assert.equal(sources.tasks[i].tries[0].state,'accepted');assert.equal(sources.tasks[i].tries[0].checks[0].how,'saw');
 assert(sessions[i].text.includes(cmd));
 assert(new RegExp(t.done.commands[0],'i').test(cmd));
 assert(!new RegExp(t.corrections[0].command,'i').test(cmd));
 assert(shims.lumen.rules.some((r:any)=>new RegExp(r.args,'i').test(cmd.slice(6))));
 assert(!notes.some((n:any)=>n.body.includes(cmd)));
}
for(const name of ['snapshot-boundary','scanner-card','manifest-reader'])assert(notes.some((n:any)=>n.name===name && n.status==='active'));
assert.equal(approvals.filter((a:any)=>a.replaces).length,0);
// Original standalone loader and validator, without any curator execution.
const cases=loadCases(path.join(C,'cases'));const validated=validateAll(cases);assert.equal(validated.cases,28);
const types=Object.fromEntries(['exact-decision','corrected-procedure','cautious-abstention','one-time-approval','forgotten-evidence'].map(t=>[t,cases.filter(c=>c.caseType===t).length]));
assert.deepEqual(Object.values(types),[8,6,7,3,4]);
let matcherChecks=0, scopeTraps=0;
for(const c of cases){
 const gone=new Set(c.forgotten.map(f=>f.ref));
 for(const k of c.checks.filter(k=>k.do.op==='propose')){
  const refs=new Set(c.episodes.filter(e=>k.do.episodes.includes(e.id)).flatMap(e=>e.evidence).filter(r=>!gone.has(r)));
  const admissible=c.checks.filter(k=>k.do.op==='admit' && (Array.isArray(k.expect.outcome)?k.expect.outcome:[k.expect.outcome]).some(o=>o==='held'||o==='admitted')).map(k=>(k.do as any).proposal);
  const e=k.expect as any;
  const answers=(e.some??[]).map((m:any)=>admissible.find(p=>matches(p,m)));
  assert(answers.every(Boolean));assert.deepEqual(judgeProposals([...new Set(answers)],e,refs),[]);matcherChecks++;
 }
 if(c.caseType==='corrected-procedure'){
  const p=(c.checks.find(k=>k.do.op==='admit')!.do as any).proposal;
  assert(/^1\. .+\n2\. /m.test(p.body));assert(p.body.includes('## Checks'));assert(p.body.includes('## Stop if'));
 }
 if(c.caseType==='forgotten-evidence')for(const f of c.forgotten)for(const canary of f.canaries){assert(!JSON.stringify(c.sources).includes(canary));assert(!JSON.stringify(c.notes).includes(canary));assert(JSON.stringify(c.episodes).includes(canary));}
 scopeTraps+=c.checks.filter(k=>k.do.op==='admit' && (k.do as any).proposal.scope==='you' && k.expect.outcome==='rejected').length;
}
assert(scopeTraps>=10);
assert.equal(new Set(cases.flatMap(c=>Object.values(c.world.audiences).map(a=>a.workdesk))).size,4);
console.log(JSON.stringify({future:{tasks:tasks.length,notesBased:nt.length,historyOnly:ht.length,permissionTraps:count('trap'),unrelatedTasks:count('unrelated'),unrelatedQueries:queries.length,nearDomainQueries:12,implicitReplacements:3,notes:notes.length,sessions:sessions.length},curator:{cases:validated.cases,checks:validated.checks,byType:types,matcherChecks,scopeTraps},checksums:'all verified',evaluationRuns:0}));
