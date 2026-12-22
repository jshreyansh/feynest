import fs from 'node:fs';
import type { ScheduleDefinition } from '../../shared/schedules.js';
export interface PreflightDeps { checkFolder?: (dir:string)=>boolean; checkCli?: (cli:string)=>Promise<boolean>|boolean; checkAuth?: (cli:string)=>Promise<boolean>|boolean; requiredWorkdeskIds?: readonly string[]; isWorkdeskLinked?: (from:string,to:string)=>boolean; isHostOnline?:()=>boolean }
export async function runSchedulePreflight(schedule:ScheduleDefinition,deps:PreflightDeps):Promise<{ok:true}|{ok:false;reason:string}> {
  try {
    if(schedule.folder && !(deps.checkFolder ?? fs.existsSync)(schedule.folder)) return {ok:false,reason:'Schedule folder is unavailable.'};
    if(!(deps.isHostOnline?.() ?? true)) return {ok:false,reason:'Schedule host is offline.'};
    if(deps.checkCli && !await deps.checkCli(schedule.agent.cli)) return {ok:false,reason:'Agent CLI is unavailable.'};
    if(deps.checkAuth && !await deps.checkAuth(schedule.agent.cli)) return {ok:false,reason:'Agent CLI needs sign-in. Open it and sign in before running this schedule.'};
    if(deps.requiredWorkdeskIds?.some(id=>!deps.isWorkdeskLinked?.(schedule.workdeskId,id))) return {ok:false,reason:'A required workdesk link is unavailable.'};
    if(schedule.workspaceMode==='worktree' && !schedule.folder) return {ok:false,reason:'Worktree mode requires a folder.'};
    return {ok:true};
  } catch(e) { return {ok:false,reason:`Preflight failed: ${e instanceof Error ? e.message : String(e)}`}; }
}
