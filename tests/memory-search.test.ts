import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { MemorySearchEngine, type EngineNote, type EngineSearchOptions } from '../electron/memory-search/engine.ts';
import { BuiltinMemoryEngine, type EngineProcess } from '../electron/memory-search/client.ts';
import { readRecordedSessions } from '../electron/memory-search/sessions.ts';

const note = (name: string, changes: Partial<EngineNote> = {}): EngineNote => ({ id: `note:${name}`, dir: '/memory/folder', scope: 'folder', kind: 'decision', status: 'active', name, description: 'neon retrieval', body: 'neon retrieval', created: '', updated: '', supersedes: null, replacedBy: null, tainted: false, ...changes });
const options: EngineSearchOptions = { audience: { workdesk: 'desk-a', folder: '/repo', worktree: null, noteDirs: ['/memory/folder'] }, limit: 50 };
const engine = () => new MemorySearchEngine({ dbPath: ':memory:', embedder: null, modelId: 'none' });

test('gates precede ranking: audience, lifecycle, taint and procedure environment', async () => {
  const e = engine();
  e.syncNotes([
    note('current'), note('other-folder',{dir:'/secret'}), note('pending',{status:'pending'}), note('archived',{status:'archived'}),
    note('recheck',{status:'recheck'}), note('web',{tainted:true}), note('branch',{kind:'procedure',appliesTo:{branch:'cm/engine'}}),
    note('tool',{kind:'procedure',appliesTo:{tools:{node:'26'}}}),
  ]);
  const ids = async (o: EngineSearchOptions) => (await e.search('neon retrieval',o)).hits.map(h=>h.doc);
  assert.deepEqual(await ids(options),['note:current']);
  assert.deepEqual(await ids({...options,environment:{}}),['note:current']);
  assert.deepEqual((await ids({...options,includeRecheck:true,environment:{branch:'cm/engine',tools:{node:'26'}}})).sort(), ['note:branch','note:current','note:recheck','note:tool']);
  assert.equal((await e.search('orchid surgery weather',options)).abstained,true);
  assert.deepEqual((await e.search('orchid surgery weather',options)).hits,[]);
  e.close();
});

test('supersession excludes old decisions even for temporal wording unless history is explicit', async()=>{
  const e=engine(); e.syncNotes([note('old',{status:'outdated',replacedBy:'new'}),note('new',{supersedes:'old'})]);
  assert.deepEqual((await e.search('neon retrieval',options)).hits.map(h=>h.doc),['note:new']);
  assert.deepEqual((await e.search('neon retrieval',{...options,includeHistory:true})).hits.map(h=>h.doc),['note:new','note:old']);
  e.close();
});

test('session gates require exact folder, workdesk and worktree with unknown identities withheld',async()=>{
  const e=engine(); e.syncNotes([]);
  const s={id:'session:opencode:a#0',title:'neon retrieval',text:'neon retrieval',folder:'/repo',worktree:null,workdesk:'desk-a',updated:''};
  e.syncSessions([s,{...s,id:'other-desk',workdesk:'desk-b'},{...s,id:'unknown',workdesk:null},{...s,id:'other-folder',folder:'/other'},{...s,id:'other-tree',worktree:'/tree'}]);
  assert.deepEqual((await e.search('neon retrieval',options)).hits.map(h=>h.doc),[s.id]);
  assert.deepEqual((await e.search('neon retrieval',{...options,audience:{...options.audience,workdesk:null}})).hits,[]);
  e.close();
});

test('explicit session search can recover a borderline phrase match within the caller scope', async () => {
  const embedder = {
    embed: async (text: string) => new Float32Array(text.startsWith('what') ? [0.488, Math.sqrt(1 - 0.488 ** 2)] : [1, 0]),
  };
  const e = new MemorySearchEngine({ dbPath: ':memory:', embedder: embedder as any, modelId: 'session-phrase-test' });
  const session = { id: 'session:a', title: 'Database migration', text: 'Rehearsed the database migration.', folder: '/repo', worktree: null, workdesk: 'desk-a', updated: '' };
  const sessionOptions: EngineSearchOptions = { ...options, sources: ['sessions'] };
  try {
    e.syncSessions([
      session,
      { ...session, id: 'session:unrelated', title: 'Unit tests', text: 'Ran tests.' },
      { ...session, id: 'session:private', workdesk: 'desk-b' },
    ]);
    await e.embedPending();
    const query = 'what happened afterward during the database migration attempt';
    assert.deepEqual((await e.search(query, sessionOptions)).hits.map(hit => hit.doc), [session.id]);
    assert.deepEqual((await e.search(query, options)).hits, []);
    assert.deepEqual((await e.search('what unexpectedly happened to the database after migration last month', sessionOptions)).hits, []);
    assert.deepEqual((await e.search(query, { ...sessionOptions, audience: { ...options.audience, workdesk: 'desk-c' } })).hits, []);
  } finally {
    e.close();
  }
});

test('failed sync rolls back SQLite and in-memory state; forget remains forgotten after rebuild',async()=>{
  const e=engine(); e.syncNotes([note('keep')]);
  assert.throws(()=>e.syncNotes([note('new'),note('new')]),/duplicate/);
  assert.deepEqual((await e.search('neon retrieval',options)).hits.map(h=>h.doc),['note:keep']);
  e.syncNotes([]); assert.deepEqual((await e.search('neon retrieval',options)).hits,[]); e.close();
});

test('a persisted index is rebuilt from current markdown, including deletions and status changes',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'feynest-index-test-')), dbPath=path.join(dir,'index.sqlite');
  try {
    let e=new MemorySearchEngine({dbPath,embedder:null,modelId:'none'});e.syncNotes([note('gone'),note('changed')]);e.close();
    e=new MemorySearchEngine({dbPath,embedder:null,modelId:'none'});e.syncNotes([note('changed',{status:'pending'})]);
    assert.deepEqual((await e.search('neon retrieval',options)).hits,[]);e.close();
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('new keyword matches survive while an existing semantic index warms',async()=>{
  const embedder={embed:async()=>new Float32Array([1,0])};
  const e=new MemorySearchEngine({dbPath:':memory:',embedder:embedder as any,modelId:'warmup-test'});
  try {
    e.syncNotes([note('cached')]);await e.embedPending();
    e.syncNotes([note('cached'),note('new',{description:'unit tests pnpm test',body:'unit tests pnpm test'})]);
    const r=await e.search('unit tests pnpm test',options);
    assert.equal(r.signals.topMeaning,null);assert.equal(r.abstained,false);assert.equal(r.hits[0].doc,'note:new');
    assert.equal(r.coverage.notes,'degraded');
  } finally {e.close();}
});

test('replacement names are searchable without returning the superseded content',async()=>{
  const e=engine();
  try {
    e.syncNotes([note('manager-reading-surface-80',{status:'outdated',body:'obsolete secretphrase'}),note('remove-overlay',{supersedes:'manager-reading-surface-80'})]);
    assert.deepEqual((await e.search('manager reading surface 80',options)).hits.map(h=>h.doc),['note:remove-overlay']);
    assert.deepEqual((await e.search('obsolete secretphrase',options)).hits,[]);
  } finally {e.close();}
});

test('unknown terms are penalized through coverage without a second hard veto',async()=>{
  const embedder={embed:async(text:string)=>new Float32Array(text==='neon retrieval explain'?[0.4,Math.sqrt(0.84)]:[1,0])};
  const e=new MemorySearchEngine({dbPath:':memory:',embedder:embedder as any,modelId:'coverage-test'});
  try {
    e.syncNotes([note('current'),...Array.from({length:5},(_,i)=>note(`other-${i}`,{description:'railway signals',body:'railway signals'}))]);await e.embedPending();
    const r=await e.search('neon retrieval explain',options);
    assert.ok(r.signals.unknownWords>0.2);assert.ok(r.signals.wordCoverage>=0.4);assert.equal(r.abstained,false);
  } finally {e.close();}
});

test('weak paraphrase evidence reads only eligible notes and keeps a bounded shortlist',async()=>{
  const read:string[][]=[];
  const embedder={
    embed:async(text:string)=>new Float32Array(text==='retain workers overnight'?[0.4,Math.sqrt(0.84)]:[1,0]),
    evidence:async(_q:string,passages:string[])=>{read.push(passages);return passages.map(()=>({mean:0.7,lowerQuartile:0.5}));},
  };
  const e=new MemorySearchEngine({dbPath:':memory:',embedder:embedder as any,modelId:'note-evidence-test'});
  try {
    e.syncNotes([
      ...Array.from({length:12},(_,i)=>note(`current-${i}`)),
      note('PRIVATE',{dir:'/secret',body:'PRIVATE'}),note('PENDING',{status:'pending'}),
      note('OUTDATED',{status:'outdated'}),note('TAINTED',{tainted:true}),
      note('WRONG-ENV',{kind:'procedure',appliesTo:{branch:'other'}}),
    ]);await e.embedPending();
    const r=await e.search('retain workers overnight',options);
    assert.equal(r.abstained,false);assert.equal(r.hits.length,8);
    assert.equal(read.length,1);assert.equal(read[0].length,8);
    assert.ok(read[0].every(text=>!['PRIVATE','PENDING','OUTDATED','TAINTED','WRONG-ENV'].some(word=>text.includes(word))));
    assert.ok(r.hits.every(h=>h.doc.startsWith('note:current-')));
  } finally {e.close();}
});

test('new note evidence cannot rescue an unsupported named identifier from another note or scope',async()=>{
  let count=-1;
  const embedder={embed:async(text:string)=>new Float32Array(text==='which Jira project handles overnight workers'?[0.4,Math.sqrt(0.84)]:[1,0]),evidence:async(_q:string,p:string[])=>{count=p.length;return p.map(()=>({mean:1,lowerQuartile:1}));}};
  const e=new MemorySearchEngine({dbPath:':memory:',embedder:embedder as any,modelId:'identifier-test'});
  try {
    e.syncNotes([note('current',{body:'project handles overnight agents'}),note('private',{dir:'/secret',body:'Jira project handles overnight workers'})]);await e.embedPending();
    const r=await e.search('which Jira project handles overnight workers',options);
    assert.equal(r.abstained,true);assert.deepEqual(r.hits,[]);assert.equal(count,0);
  } finally {e.close();}
});

test('evidence failure is visible and fails closed, even for a strong meaning match',async()=>{
  const embedder={embed:async(text:string)=>new Float32Array(text==='retain workers overnight'?[0.4,Math.sqrt(0.84)]:[1,0]),evidence:async()=>{throw new Error('invalid token state');}};
  const e=new MemorySearchEngine({dbPath:':memory:',embedder:embedder as any,modelId:'evidence-failure'});
  try {
    e.syncNotes([note('current')]);await e.embedPending();
    for (const query of ['retain workers overnight','neon retrieval']) {
      const r=await e.search(query,options);
      assert.equal(r.abstained,true);assert.deepEqual(r.hits,[]);assert.equal(r.coverage.notes,'degraded');assert.match(r.coverage.reason!,/result evidence unavailable/);
    }
  } finally {e.close();}
});

// Unrelated near-domain questions used to pass the query-level test on one
// document's meaning or another's words and then return the whole ranking.
test('each returned note or session needs its own corroboration; no full page for a near-domain question',async()=>{
  const read:string[][]=[];
  const embedder={
    // Every document is a strong meaning match for the question (0.6; 0.96 for the answers).
    embed:async(text:string)=>new Float32Array(text==='how long does a review take'?[0.6,0.8]:text.includes('ANSWER')?[0.8,0.6]:[1,0]),
    evidence:async(_q:string,passages:string[])=>{read.push(passages);return passages.map(p=>p.includes('ANSWER')?{mean:0.6,lowerQuartile:0.4}:{mean:0.6,lowerQuartile:0.1});},
  };
  const e=new MemorySearchEngine({dbPath:':memory:',embedder:embedder as any,modelId:'per-candidate'});
  try {
    e.syncNotes([...Array.from({length:10},(_,i)=>note(`neighbour-${i}`,{description:'review limits',body:'review limits'})),note('answer',{description:'review limits',body:'review limits ANSWER'})]);
    const s={id:'session:a#0',title:'review limits',text:'review limits',folder:'/repo',worktree:null,workdesk:'desk-a',updated:''};
    e.syncSessions([s,{...s,id:'session:b#0',text:'review limits ANSWER'}]);
    await e.embedPending();
    const r=await e.search('how long does a review take',options);
    assert.equal(r.abstained,false);
    assert.deepEqual(r.hits.map(h=>h.doc).sort(),['note:answer','session:b#0'],'only corroborated documents come back');
    assert.equal(read.length,1);assert.equal(read[0].length,8,'evidence reads a bounded shortlist');
    // Nothing corroborated: abstain, though meaning alone was strong.
    const none=new MemorySearchEngine({dbPath:':memory:',embedder:{...embedder,evidence:async(_q:string,p:string[])=>p.map(()=>({mean:0.6,lowerQuartile:0.1}))} as any,modelId:'per-candidate-none'});
    try {
      none.syncNotes([note('neighbour',{description:'review limits',body:'review limits'})]);none.syncSessions([s]);await none.embedPending();
      const n=await none.search('how long does a review take',options);
      assert.equal(n.abstained,true);assert.deepEqual(n.hits,[]);
    } finally {none.close();}
  } finally {e.close();}
});

test('a weak match must contain the identifiers the question names',async()=>{
  let read:string[]=[];
  const embedder={
    embed:async(text:string)=>new Float32Array(text.startsWith('which GPU')?[0.45,Math.sqrt(1-0.45**2)]:[1,0]),
    evidence:async(_q:string,p:string[])=>{read=p;return p.map(()=>({mean:0.9,lowerQuartile:0.9}));},
  };
  const e=new MemorySearchEngine({dbPath:':memory:',embedder:embedder as any,modelId:'identifier-weak'});
  try {
    e.syncNotes([note('local-model',{description:'local review model',body:'The local review model runs on the laptop.'}),note('gpu',{description:'local review model',body:'The local review model needs no GPU.'})]);
    await e.embedPending();
    const r=await e.search('which GPU runs the local review model',options);
    assert.equal(r.abstained,false);assert.deepEqual(r.hits.map(h=>h.doc),['note:gpu']);
    assert.ok(read.every(p=>p.includes('GPU')),'documents without the identifier are not read');
  } finally {e.close();}
});

class FakeProcess extends EventEmitter { sent: any[]=[]; killed=false;postMessage(v:unknown){this.sent.push(v);}kill(){this.killed=true;this.emit('exit',9);} }
const reply={hits:[],abstained:true,coverage:{notes:'ok',sessions:'off'},signals:{},sessions:{}};
test('utility client correlates concurrent responses, fails visibly on exit and restarts next request',async()=>{
  const children:FakeProcess[]=[];const e=new BuiltinMemoryEngine(()=>{const c=new FakeProcess();children.push(c);return c as EngineProcess;});
  const a=e.searchDetailed('first',{notes:[]}), b=e.searchDetailed('second',{notes:[]});
  children[0].emit('message',{id:2,result:reply});children[0].emit('message',{id:1,result:reply});
  assert.equal((await a).coverage.notes,'ok');assert.equal((await b).abstained,true);
  const c=e.searchDetailed('crash',{notes:[]});children[0].emit('exit',1);
  assert.match((await c).coverage.reason!,/exited/);
  const d=e.searchDetailed('restart',{notes:[]});assert.equal(children.length,2);children[1].emit('message',{id:4,result:reply});await d;e.dispose();
});
test('utility timeouts clear pending work and do not silently use legacy search',async()=>{
  const p=new FakeProcess(); const e=new BuiltinMemoryEngine(()=>p as EngineProcess,()=>{},10);
  const r=await e.searchDetailed('neon retrieval',{notes:[]});assert.equal(p.killed,true);assert.deepEqual(r.hits,[]);assert.match(r.coverage.reason!,/timed out/);e.dispose();
});

test('recorded sessions read only masked Feynest copies and withhold ambiguous workdesks and missing folders',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'feynest-recorded-'));
  try {
    fs.mkdirSync(path.join(root,'transcripts/codex'),{recursive:true});
    const link=(id:string,canvas:string)=>({kind:'session',provider:'codex',session_id:id,canvas});
    const start = '2026-12-02T10:00:00.000Z', end = '2026-12-02T10:15:00.000Z';
    const record = [
      {kind:'run_started',canvas:'desk-a',run_id:'run-a',at:start,privacy_scope:'workspace'},
      link('valid','desk-a'), link('ambiguous','desk-a'), link('ambiguous','desk-b'), link('unknown','desk-a'), link('unbounded','desk-a'),
      {kind:'run_ended',canvas:'desk-a',run_id:'run-a',at:end,privacy_scope:'workspace',
        transcripts:['valid','ambiguous','unknown'].map(session_id=>({provider:'codex',session_id}))},
    ];
    fs.writeFileSync(path.join(root,'2026-12-02.jsonl'),record.map(e=>JSON.stringify(e)).join('\n'));
    const turn = (text:string,timestamp?:string) => ({type:'response_item',timestamp,payload:{type:'message',role:'user',content:[{type:'input_text',text}]}});
    for(const id of ['valid','ambiguous','unknown','unbounded']) fs.writeFileSync(path.join(root,`transcripts/codex/${id}.jsonl`),[
      ...(id==='unknown'?[]:[{type:'session_meta',payload:{cwd:'/nonexistent-repo'}}]),
      turn('PRIVATE BEFORE WINDOW','2026-12-02T09:59:00.000Z'),
      turn('neon retrieval',start),
      turn('PRIVATE UNKNOWN TIME'),
      turn('PRIVATE AFTER WINDOW','2026-12-02T10:16:00.000Z'),
    ].map(e=>JSON.stringify(e)).join('\n'));
    const r=await readRecordedSessions(root);
    assert.deepEqual(r.chunks.map(c=>c.id),['session:codex:valid#0']);
    assert.equal(r.chunks[0].workdesk,'desk-a');
    assert.equal(r.chunks[0].text,'user: neon retrieval');
    assert.match(r.problem!,/ambiguous/);
    assert.match(r.problem!,/folder unknown/);
    assert.match(r.problem!,/no complete workspace run/);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test('a recorded Antigravity conversation is searchable through the same gates as the other agents',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'feynest-recorded-agy-'));
  try {
    fs.mkdirSync(path.join(root,'transcripts/antigravity'),{recursive:true});
    const start='2026-12-02T10:00:00.000Z', end='2026-12-02T10:15:00.000Z';
    fs.writeFileSync(path.join(root,'2026-12-02.jsonl'),[
      {kind:'run_started',canvas:'desk-a',run_id:'run-a',at:start,privacy_scope:'workspace'},
      {kind:'session',provider:'antigravity',session_id:'conv-1',canvas:'desk-a'},
      {kind:'run_ended',canvas:'desk-a',run_id:'run-a',at:end,privacy_scope:'workspace',transcripts:[{provider:'antigravity',session_id:'conv-1'}]},
    ].map(e=>JSON.stringify(e)).join('\n'));
    // As transcript-keeper writes agy's step log (electron/antigravity-transcript.ts).
    const step=(type:string,role:string,content:string,timestamp:string)=>({type,step:0,timestamp,cwd:'/nonexistent-repo',message:{role,content}});
    fs.writeFileSync(path.join(root,'transcripts/antigravity/conv-1.jsonl'),[
      step('user','user','PRIVATE BEFORE WINDOW','2026-12-02T09:59:00Z'),
      step('user','user','neon retrieval','2026-12-02T10:01:00Z'),
      step('assistant','assistant','found the neon index','2026-12-02T10:02:00Z'),
      step('tool','tool','TOOL OUTPUT NOT A TURN','2026-12-02T10:03:00Z'),
    ].map(e=>JSON.stringify(e)).join('\n'));
    const r=await readRecordedSessions(root);
    assert.deepEqual(r.chunks.map(c=>c.id),['session:antigravity:conv-1#0']);
    assert.equal(r.chunks[0].folder,'/nonexistent-repo');
    assert.equal(r.chunks[0].text,'user: neon retrieval\n\nassistant: found the neon index');
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test('private documents cannot alter FTS relevance statistics or visible ordering',async()=>{
  const e=new MemorySearchEngine({dbPath:':memory:',embedder:null,modelId:'none',tuning:{keywordOnlyCoverage:0}});
  const visible=[note('alpha',{description:'alpha',body:'alpha'}),note('beta',{description:'beta',body:'beta'})];
  e.syncNotes(visible);
  const before=(await e.search('alpha beta',options)).hits;
  e.syncNotes([...visible,...Array.from({length:100},(_,i)=>note(`private-${i}`,{dir:'/private',description:'alpha',body:'alpha alpha alpha'}))]);
  assert.deepEqual((await e.search('alpha beta',options)).hits,before);e.close();
});

import { WordPieceTokenizer, wordPieceConfigFromTokenizerJson } from '../electron/memory-search/tokenizer.ts';
import { Embedder } from '../electron/memory-search/embedder.ts';
// Reference ids generated offline with the pilot's Hugging Face AutoTokenizer
// and the pinned all-MiniLM tokenizer. Fixture retains only the required vocab.
test('BERT tokenization matches Hugging Face reference ids, including Unicode and special tokens',()=>{
  const config=JSON.parse(fs.readFileSync(new URL('./fixtures/memory-tokenizer.json',import.meta.url),'utf8'));
  const t=new WordPieceTokenizer(wordPieceConfigFromTokenizerJson(config));
  const cases:[string,number[]][]=[
    ['Hello world!',[101,7592,2088,999,102]],['Café naïve résumé',[101,7668,15743,13746,102]],
    ['你好世界',[101,100,100,1745,100,102]],['नमस्ते दुनिया',[101,1327,29867,29874,29859,1325,29863,29877,29868,29876,102]],
    ['hello\u0000 world\tfoo',[101,7592,2088,29379,102]],['[MASK] hello [SEP]',[101,103,7592,102,102]],
    ['constructor __proto__',[101,9570,2953,1035,1035,15053,1035,1035,102]],['🙂 hello',[101,100,7592,102]],
  ];
  for(const [text,ids] of cases) assert.deepEqual(t.encode(text,256),ids,text);
  assert.deepEqual(t.encode('hello world foo',3),[101,7592,102]);
  assert.throws(()=>t.encode('hello',1),/limit/);
  const pair=t.encodePair('hello world','hello world',6);assert.equal(pair.ids.length,6);assert.deepEqual(pair.typeIds,[0,0,0,0,1,1]);
});

test('embedding mean pooling excludes padding and refuses an incompatible model output',async()=>{
  const tokenizer=new WordPieceTokenizer(wordPieceConfigFromTokenizerJson(JSON.parse(fs.readFileSync(new URL('./fixtures/memory-tokenizer.json',import.meta.url),'utf8'))));
  class Tensor {constructor(public type:string,public data:BigInt64Array,public dims:readonly number[]) {}}
  const ort={Tensor,InferenceSession:{async create(){return {inputNames:['input_ids','attention_mask'],async run(feeds:Record<string,unknown>){const n=(feeds.input_ids as Tensor).dims[1];return {last_hidden_state:{data:Float32Array.from({length:n*2},(_,i)=>i%2?4:3),dims:[1,n,2]}};}};}}};
  const e=await Embedder.create({ort,model:new Uint8Array(),tokenizer});assert.equal(e.dimensions,2);assert.deepEqual(Array.from(await e.embed('hello')),Array.from(new Float32Array([0.6,0.8])));
  const bad={...ort,InferenceSession:{async create(){return {inputNames:['input_ids','attention_mask'],async run(){return {last_hidden_state:{data:new Float32Array(2),dims:[1,2]}};}};}}};
  await assert.rejects(Embedder.create({ort:bad,model:new Uint8Array(),tokenizer}),/token states/);
});

test('contextual note evidence measures weak query terms and excludes boundary/stop tokens',async()=>{
  const split=new WordPieceTokenizer(wordPieceConfigFromTokenizerJson({normalizer:{type:'BertNormalizer'},pre_tokenizer:{type:'BertPreTokenizer'},model:{type:'WordPiece',vocab:{'[UNK]':0,'[CLS]':1,'[SEP]':2,a:3,'##s':4,b:5}}}));
  assert.deepEqual(split.encode('as bs',256),[1,3,4,5,4,2]);
  assert.deepEqual(split.contentMask('as bs',['bs'],256),[false,false,false,true,true,false]);
  assert.deepEqual(split.contentMask('as bs',['bs'],5),[false,false,false,true,false]);
  const config=JSON.parse(fs.readFileSync(new URL('./fixtures/memory-tokenizer.json',import.meta.url),'utf8'));
  const tokenizer=new WordPieceTokenizer(wordPieceConfigFromTokenizerJson(config));
  const hello=tokenizer.encode('hello',256)[1], world=tokenizer.encode('world',256)[1];
  assert.notEqual(hello,world);
  class Tensor {constructor(public type:string,public data:BigInt64Array,public dims:readonly number[]) {}}
  const ort={Tensor,InferenceSession:{async create(){return {inputNames:['input_ids','attention_mask'],async run(feeds:Record<string,unknown>){
    const ids=Array.from((feeds.input_ids as Tensor).data,Number);
    return {last_hidden_state:{data:Float32Array.from(ids.flatMap(id=>id===hello?[1,0]:id===world?[0,1]:[1,1])),dims:[1,ids.length,2]}};
  }};}}};
  const e=await Embedder.create({ort,model:new Uint8Array(),tokenizer});
  assert.deepEqual(await e.evidence('hello world',['hello','hello world'],['hello','world']),[{mean:0.5,lowerQuartile:0},{mean:1,lowerQuartile:1}]);
  assert.deepEqual(await e.evidence('hello world',['hello'],['hello']),[{mean:1,lowerQuartile:1}]);
  assert.deepEqual(await e.evidence('hello world',['hello'],[]),[{mean:0,lowerQuartile:0}]);
});

import { ApiServer } from '../electron/api-server.ts';
import { TERMINAL_ID_HEADER, TERMINAL_TOKEN_HEADER, terminalCredentials } from '../electron/terminal-credentials.ts';
import { SearchService } from '../electron/memory-search/service.ts';
import { MemoryStore } from '../electron/memory-store.ts';
import { RecallService } from '../electron/recall-service.ts';
import { CaptureService } from '../electron/capture-service.ts';

async function apiHarness() {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'feynest-engine-api-'));
  const record=path.join(root,'record'), store=new MemoryStore(path.join(root,'memory'),path.join(root,'no-native'),()=>null);
  const service=await SearchService.create({resources:path.resolve('resources/memory-engine'),index:path.join(root,'index.sqlite'),record,keyword:true});
  class InProcessUtility extends EventEmitter {
    queue=Promise.resolve();
    postMessage(msg:any) { this.queue=this.queue.then(async()=>{try{this.emit('message',{id:msg.id,result:await service.search(msg.request)});}catch(e){this.emit('message',{id:msg.id,error:String(e)});}}); }
    kill(){}
  }
  const engine=new BuiltinMemoryEngine(()=>new InProcessUtility() as EngineProcess);
  // Use the real HTTP router with only the UI adapter replaced. No app window
  // or terminal-agent process is created by this focused harness.
  const api=Object.create(ApiServer.prototype) as any;
  api.authToken='memory-api-test-token';api.memoryEngine=engine;
  api.deps={memoryStore:store,recallService:new RecallService(record,()=>null)};
  api.execRenderer=async (code:string)=>code.includes('getActiveCanvasId')?'desk-a':{worktreePath:root};
  const port=await api.start();
  const request=async (route:string,body?:unknown)=>{
    const r=await fetch(`http://127.0.0.1:${port}/terminal/worker/${route}`,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer memory-api-test-token',[TERMINAL_ID_HEADER]:'worker',[TERMINAL_TOKEN_HEADER]:terminalCredentials.tokenFor('worker'),'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    assert.equal(r.status,200);return await r.json() as any;
  };
  return {root,record,store,request,async close(){api.stop();engine.dispose();service.close();fs.rmSync(root,{recursive:true,force:true});}};
}

test('actual recall HTTP route cannot reintroduce a legacy record hit after engine abstention',async()=>{
  const h=await apiHarness();
  try {
    const capture=new CaptureService(h.record);
    capture.record({kind:'prompt',actor:'terminal:worker',session:null,text:'Unit tests run with pnpm test in this repository.'},'desk-a');
    const nearMiss='how do unit tests work in an unrelated Kubernetes operator';
    assert.ok(new RecallService(h.record,()=>null).query({text:nearMiss}).length>0,'the legacy path really is a near-miss hit');
    const response=await h.request('recall',{query:nearMiss});
    assert.deepEqual(response.results,[]);assert.equal(response.abstained,true);assert.ok(response.coverage);
    const known=await h.request('recall',{query:'unit tests pnpm test'});assert.equal(known.abstained,false);assert.ok(known.results.some((r:any)=>r.origin==='record'));
    capture.record({kind:'prompt',actor:'terminal:other',session:null,text:'PRIVATE CANARY railway signal'},'desk-b');
    assert.deepEqual((await h.request('recall',{query:'PRIVATE CANARY railway signal'})).results,[]);
  } finally {await h.close();}
});

test('query_memory HTTP route supports listing, status gates, explicit history and abstention',async()=>{
  const h=await apiHarness();
  try {
    const place={folder:h.root,worktree:null,workdeskId:'desk-a'};
    h.store.write('folder',place,{name:'railway',kind:'decision',description:'neon railway signals',body:'neon railway signals use green lights',author:'you'});
    h.store.write('folder',place,{name:'new-railway',kind:'decision',description:'neon railway signals',body:'neon railway signals use blue lights',author:'you',replaces:'railway'});
    const listed=await h.request('memory?q=');assert.equal(listed.results.length,1);assert.equal(listed.results[0].name,'new-railway');
    assert.deepEqual((await h.request('memory?q=orchid%20surgery%20recipe')).results,[]);
    const searched=await h.request('memory?q=neon%20railway%20signals');assert.equal(searched.results[0].name,'new-railway');assert.equal(searched.abstained,false);
    const historical=await h.request('memory?q=neon%20railway%20signals&history=true');assert.deepEqual(historical.results.map((n:any)=>n.name),['new-railway','railway']);
  } finally {await h.close();}
});

test('incomplete record scan fails closed instead of treating partial provenance as scope proof',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'feynest-provenance-budget-'));
  try {
    fs.writeFileSync(path.join(root,'2026-12-02.jsonl'),JSON.stringify({kind:'session',canvas:'desk-a',provider:'codex',session_id:'a'}));
    const r=await readRecordedSessions(root,{maxRecordBytes:1});assert.deepEqual(r.chunks,[]);assert.match(r.problem!,/provenance is incomplete/);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});

// r3 (T-57): a task prompt's instruction sentence ("Just the tag name.")
// dilutes its meaning below the gate; each sentence is also searched, through
// every gate and test, and the results merged.
test('a prompt of several sentences is also searched sentence by sentence, through the same gates',async()=>{
  const whole='What is the release tag format? Just the tag name.';
  const embedder={
    embed:async(text:string)=>new Float32Array(text===whole?[0.2,Math.sqrt(1-0.04)]:text==='Just the tag name.'?[0,1]:[1,0]),
    evidence:async(_q:string,p:string[])=>p.map(()=>({mean:0.8,lowerQuartile:0.6})),
  };
  const e=new MemorySearchEngine({dbPath:':memory:',embedder:embedder as any,modelId:'sentences'});
  try {
    e.syncNotes([note('release-tag-format',{description:'release tag format',body:'Tags are harbor-x.y.z.'}),note('private',{dir:'/secret',description:'release tag format',body:'secret'})]);
    await e.embedPending();
    const r=await e.search(whole,options);
    assert.equal(r.abstained,false);
    assert.deepEqual(r.hits.map(h=>h.doc),['note:release-tag-format']);
    assert.ok(r.hits[0].why.includes('matched one sentence of the prompt'));
    assert.ok((r.signals.topMeaning??1)<0.25,'signals describe the whole prompt');
    // Turned off, the whole prompt alone abstains.
    const off=new MemorySearchEngine({dbPath:':memory:',embedder:embedder as any,modelId:'sentences',tuning:{sentences:0}});
    try {off.syncNotes([note('release-tag-format',{description:'release tag format',body:'Tags are harbor-x.y.z.'})]);await off.embedPending();assert.equal((await off.search(whole,options)).abstained,true);}
    finally {off.close();}
  } finally {e.close();}
});

test('of two returned notes in one place on the same topic, the newer goes first',async()=>{
  const old=note('changelog-entries',{description:'changelog old',body:'changelog old',updated:'2026-12-01T00:00:00Z'});
  const newer=note('changelog-docs',{description:'changelog new',body:'changelog new',updated:'2026-12-03T00:00:00Z'});
  const other=note('changelog-other',{dir:'/memory/other',description:'changelog other new',body:'changelog other new',updated:'2026-12-04T00:00:00Z'});
  const embedder={
    embed:async(text:string)=>new Float32Array(text.includes('new')?[0.8,0.6]:[1,0]),
    evidence:async(_q:string,p:string[])=>p.map(()=>({mean:0.9,lowerQuartile:0.9})),
  };
  const o={...options,audience:{...options.audience,noteDirs:['/memory/folder','/memory/other']}};
  const run=async(tuning:Record<string,number>)=>{
    const e=new MemorySearchEngine({dbPath:':memory:',embedder:embedder as any,modelId:'same-topic',tuning});
    try {e.syncNotes([old,newer,other]);await e.embedPending();return (await e.search('changelog old',o)).hits;} finally {e.close();}
  };
  const hits=await run({sameTopic:0.75});
  assert.deepEqual(hits.map(h=>h.doc),['note:changelog-docs','note:changelog-entries','note:changelog-other'],'a note in another place is not grouped');
  assert.ok(hits[0].why.includes('newer note on the same topic'));
  assert.deepEqual((await run({sameTopic:0.9})).map(h=>h.doc),['note:changelog-entries','note:changelog-docs','note:changelog-other']);
});
