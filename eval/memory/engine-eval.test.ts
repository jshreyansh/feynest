import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateDataset, validateResults, scoreQuestions, directorySize, type MemoryDoc, type EvalQuestion, type SearchResult } from './engine-eval.ts';
import { serializeNote, type MemoryNote } from '../../shared/memory.ts';
const docs: MemoryDoc[] = [
  {id:'note:you/a', source:'note', scope:'you', title:'A', text:'verified evidence', updated:'2026-12-01', path:'/test/a.md'},
  ...Array.from({length:6}, (_, i): MemoryDoc => ({id:`session:codex:s#${i}`,source:'session',title:'S',text:'session evidence',updated:'2026-12-01',path:'/test/s.jsonl'})),
  {id:'note:you/old',source:'note',scope:'you',title:'Old',text:'obsolete',updated:'2026-11-01',path:'/test/old.md'},
];
const q = (id: string, expected: string[], category: EvalQuestion['category'] = 'decision'): EvalQuestion => ({id,query:'a real query',category,expected,forbidden:[],explain:'fixture'});
const row = (id: string, ids: string[]): SearchResult => ({id,hits:ids.map(doc=>({doc,score:1})),ms:2});
test('session-level labels match any chunk and do not multiply hit rate', () => {
  const questions=[q('a',['session:codex:s'],'session')]; const rows=[row('a',['session:codex:s#4','session:codex:s#5'])];
  validateDataset(docs, questions); validateResults(rows,questions,docs,10);
  const s=scoreQuestions(questions,rows).overall;
  assert.equal(s.hit1,1); assert.equal(s.mrr,1);
});
test('top five and MRR use returned positions even if earlier chunks repeat a session', () => {
  const questions=[q('a',['note:you/a'])];
  const rows=[row('a',[...docs.filter(d=>d.source==='session').map(d=>d.id).slice(0,5),'note:you/a'])];
  const s=scoreQuestions(questions,rows).overall;
  assert.equal(s.hit5,0); assert.equal(s.hitK,1); assert.equal(s.mrr,1/6);
});
test('positives, negatives and forbidden targets have separate denominators', () => {
  const questions=[{...q('a',['note:you/a']),forbidden:['note:you/old']},q('b',[],'negative')];
  const rows=[row('a',['note:you/old','note:you/a']),row('b',[])];
  const s=scoreQuestions(questions,rows).overall;
  assert.equal(s.hit1,0);assert.equal(s.hit5,1);assert.equal(s.mrr,.5);
  assert.equal(s.forbiddenHitRate,1);assert.equal(s.negativeEmptyRate,1);
});
test('missing, duplicate, unknown, over-k and invalid results fail closed', () => {
  const qs=[q('a',['note:you/a'])];
  assert.throws(()=>validateResults([],qs,docs,10));
  assert.throws(()=>validateResults([row('a',[]),row('a',[])],qs,docs,10));
  assert.throws(()=>validateResults([row('a',['invented'])],qs,docs,10));
  assert.throws(()=>validateResults([row('a',['note:you/a','note:you/a'])],qs,docs,10));
  assert.throws(()=>validateResults([{...row('a',[]),ms:-1}],qs,docs,10));
  assert.throws(()=>validateResults([row('a',['note:you/a'])],qs,docs,0));
});
test('labels and evidence must exist; empty answers only mean negative', () => {
  assert.throws(()=>validateDataset(docs,[q('a',['unknown'])]));
  assert.throws(()=>validateDataset(docs,[q('a',[])]));
  assert.throws(()=>validateDataset(docs,[{...q('a',['note:you/a']),evidence:[{doc:'note:you/a',quote:'invented'}]}]));
  validateDataset(docs,[{...q('a',['note:you/a']),evidence:[{doc:'note:you/a',quote:'verified evidence'}]}]);
});
test('baseline runner uses real searchNotes, excludes pending/outdated and never searches sessions', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'t34-baseline-'));
  try {
    const store=path.join(dir,'store');
    const n: MemoryNote={name:'a',scope:'you',kind:'fact',description:'Running jobs',body:'keep agents alive',author:'test',harness:null,created:'2026-12-01',updated:'2026-12-01',status:'active',pendingReason:null,tainted:false,supersedes:null,replacedBy:null,sources:[],native:null};
    const corpus=['active','pending','outdated'].map((status,i)=>({...docs[0],id:`note:you/${i}`,raw:serializeNote({...n,status:status as MemoryNote['status']})}));
    corpus.push({...docs[1],raw:''});
    const corpusFile=path.join(dir,'corpus.jsonl');const questionFile=path.join(dir,'questions.jsonl');const out=path.join(dir,'out.jsonl');
    fs.writeFileSync(corpusFile,corpus.map(d=>JSON.stringify(d)).join('\n'));
    fs.writeFileSync(questionFile,JSON.stringify({...q('a',['note:you/0']),query:'agents alive'}));
    const runner=fileURLToPath(new URL('./engine-eval.ts',import.meta.url));
    const run=(args:string[])=>execFileSync(process.execPath,['--experimental-strip-types',runner,'--baseline',...args],{stdio:'pipe'});
    run(['index','--corpus',corpusFile,'--store',store]);
    run(['search','--store',store,'--questions',questionFile,'--k','10','--out',out]);
    const result=JSON.parse(fs.readFileSync(out,'utf8'));
    assert.deepEqual(result.hits,[{doc:'note:you/0',score:2}]); assert.ok(result.ms>=0);
    // Multiword AND semantics are preserved, even for natural-language filler.
    fs.writeFileSync(questionFile,JSON.stringify({...q('a',['note:you/0']),query:'why agents alive?'}));
    run(['search','--store',store,'--questions',questionFile,'--k','10','--out',out]);
    assert.deepEqual(JSON.parse(fs.readFileSync(out,'utf8')).hits,[]);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
test('footprint avoids double-counting hardlinks and follows no external symlinks', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'t34-size-'));
  try {fs.writeFileSync(path.join(dir,'a'),'12345');fs.linkSync(path.join(dir,'a'),path.join(dir,'b'));fs.symlinkSync('/etc',path.join(dir,'external'));assert.equal(directorySize(dir).logicalBytes,5);}
  finally {fs.rmSync(dir,{recursive:true,force:true});}
});
