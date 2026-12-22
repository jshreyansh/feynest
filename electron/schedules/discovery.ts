import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {parseCronExpression,type DiscoveredNativeSchedule} from '../../shared/schedules.js';
type Source=DiscoveredNativeSchedule['source'];
export function discoverNativeSchedules(opts:{homeDir?:string;roots?:Partial<Record<Source,string[]>>}={}):DiscoveredNativeSchedule[] {
  const home=opts.homeDir ?? os.homedir(); const result:DiscoveredNativeSchedule[]=[];
  const defaults:Record<Source,string>={claude:'.claude',antigravity:'.gemini/antigravity',hermes:'.hermes',codex:'.codex'};
  for(const source of Object.keys(defaults) as Source[]) {
    const base=path.join(home,defaults[source]);
    const roots=opts.roots?.[source] ?? (fs.existsSync(base) ? fs.readdirSync(base).filter(n=>/^(schedules|routines)/.test(n)).map(n=>path.join(base,n)) : []);
    const inspect=(file:string,depth:number):void=>{
      if(depth>4) return;
      try {
        const stat=fs.lstatSync(file); if(stat.isSymbolicLink()) return;
        if(stat.isDirectory()) { for(const n of fs.readdirSync(file)) inspect(path.join(file,n),depth+1); return; }
        if(stat.size>1024*1024) return;
        const raw=JSON.parse(fs.readFileSync(file,'utf8'));
        const rows=Array.isArray(raw) ? raw : Array.isArray(raw.schedules) ? raw.schedules : Array.isArray(raw.routines) ? raw.routines : [raw];
        for(const r of rows) {
          if(!r || typeof r.prompt!=='string' || !r.prompt.trim() || typeof r.cron!=='string') continue;
          try { parseCronExpression(r.cron); } catch { continue; }
          result.push({id:createHash('sha256').update(`${source}:${file}:${JSON.stringify(r)}`).digest('hex').slice(0,24),source,title:typeof r.title==='string' ? r.title : typeof r.name==='string' ? r.name : `${source} schedule`,prompt:r.prompt,cron:r.cron,timezone:typeof r.timezone==='string'?r.timezone:undefined,folder:typeof r.folder==='string'?r.folder:undefined,sourcePath:file,disableHint:`Disable the original schedule in ${source}'s schedules or routines settings (${file}) before enabling the Feynest copy to prevent duplicate runs.`});
        }
      } catch { /* Native formats are untrusted and optional; missing or corrupt files are ignored. */ }
    };
    for(const root of roots) inspect(root,0);
  } return result;
}
