/** Development-only paraphrase calibration. Never loads either held-out set.
 * pnpm exec tsx eval/memory/compounding/development/notes.ts [output.json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { MemorySearchEngine, type EngineNote } from '../../../../electron/memory-search/engine.ts';
import { bundledModelFiles, bundledRuntimeDir, loadModel } from '../../../../electron/memory-search/load.ts';

async function main() {
  const data = JSON.parse(fs.readFileSync(new URL('./note-paraphrases.json',import.meta.url),'utf8')) as {
    notes: {name:string;description:string;body:string}[];
    queries: {id:string;query:string;expected:string[]}[];
  };
  const resources=path.resolve('resources/memory-engine');
  const model=await loadModel({runtimeDir:bundledRuntimeDir(resources),files:bundledModelFiles(resources)});
  const e=new MemorySearchEngine({dbPath:':memory:',embedder:model.embedder,modelId:model.modelId,tuning:process.env.FEYNEST_ENGINE_TUNING?JSON.parse(process.env.FEYNEST_ENGINE_TUNING):undefined});
  const notes: EngineNote[]=data.notes.map(n=>({...n,id:n.name,dir:'/dev-notes',scope:'folder',kind:'decision',status:'active',created:'2026-12-02',updated:'2026-12-02',supersedes:null,replacedBy:null,tainted:false}));
  try {
    e.syncNotes(notes);await e.embedPending();
    const rows=[];
    for(const q of data.queries){
      const r=await e.search(q.query,{audience:{workdesk:'development',folder:'/development',worktree:null,noteDirs:['/dev-notes']},sources:['notes'],limit:10});
      rows.push({...q,...r,hit5:q.expected.some(id=>r.hits.slice(0,5).some(h=>h.doc===id))});
    }
    const positive=rows.filter(r=>r.expected.length), negative=rows.filter(r=>!r.expected.length);
    const summary={positive:positive.length,hit5:positive.filter(r=>r.hit5).length/positive.length,negative:negative.length,negativeEmpty:negative.filter(r=>!r.hits.length).length/negative.length};
    console.log(JSON.stringify(summary));
    for(const r of rows) console.log(JSON.stringify({id:r.id,query:r.query,hit5:r.hit5,negative:!r.expected.length,...r.signals,abstained:r.abstained,hits:r.hits.slice(0,3)}));
    if(process.argv[2])fs.writeFileSync(process.argv[2],JSON.stringify({summary,rows},null,2)+'\n',{mode:0o600});
  } finally {e.close();}
}
await main();
