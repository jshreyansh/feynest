import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {segment} from './store.js';
export type ExecGit=(args:string[],cwd:string)=>Promise<{stdout:string;stderr:string}>;
const git:ExecGit=(args,cwd)=>promisify(execFile)('git',args,{cwd,env:{...process.env,GIT_AUTHOR_NAME:'Feynest',GIT_AUTHOR_EMAIL:'schedules@feynest.local',GIT_COMMITTER_NAME:'Feynest',GIT_COMMITTER_EMAIL:'schedules@feynest.local'}});
function safe(repo:string,target:string):void { if(path.dirname(path.resolve(target))!==path.join(path.resolve(repo),'.worktrees') || !path.basename(target).startsWith('schedule-')) throw new Error('Invalid schedule worktree path.'); }
export async function prepareScheduleWorktree(repoDir:string,scheduleId:string,runId:string,execGit:ExecGit=git):Promise<{worktreePath:string;branch:string}> {
  const root=(await execGit(['rev-parse','--show-toplevel'],repoDir)).stdout.trim();
  const name=`schedule-${segment(scheduleId)}-${segment(runId)}`; const worktreePath=path.join(root,'.worktrees',name);
  fs.mkdirSync(path.dirname(worktreePath),{recursive:true});
  await execGit(['worktree','add','-b',name,worktreePath,'HEAD'],root);
  return {worktreePath,branch:name};
}
export async function cleanupScheduleWorktree(repoDir:string,worktreePath:string,execGit:ExecGit=git,title='Recovered work',runId=path.basename(worktreePath)):Promise<{branch:string;commit:string;preserved:boolean}> {
  const root=(await execGit(['rev-parse','--show-toplevel'],repoDir)).stdout.trim(); safe(root,worktreePath);
  const branch=(await execGit(['symbolic-ref','--short','HEAD'],worktreePath)).stdout.trim();
  if (!branch.startsWith('schedule-')) throw new Error('Unexpected worktree branch.');
  const dirty=!!(await execGit(['status','--porcelain','--untracked-files=all'],worktreePath)).stdout.trim();
  if(dirty) {
    await execGit(['add','--all'],worktreePath);
    await execGit(['commit','-m',`feynest schedule: ${title} (run ${runId})`],worktreePath);
  }
  const commit=(await execGit(['rev-parse','HEAD'],worktreePath)).stdout.trim();
  const ahead=Number((await execGit(['rev-list','--count',`HEAD..${branch}`],root)).stdout.trim());
  const preserved=dirty || ahead>0;
  await execGit(['worktree','remove',worktreePath],root);
  if(!preserved) await execGit(['branch','-d',branch],root);
  await execGit(['worktree','prune'],root);
  return {branch,commit,preserved};
}
export async function pruneOrphanedScheduleWorktrees(repoDirs:readonly string[],execGit:ExecGit=git):Promise<{pruned:string[]}> {
  const pruned:string[]=[];
  for(const repo of repoDirs) {
    try {
      const root=(await execGit(['rev-parse','--show-toplevel'],repo)).stdout.trim(); const dir=path.join(root,'.worktrees'); if(!fs.existsSync(dir)) continue;
      for(const entry of fs.readdirSync(dir,{withFileTypes:true})) if(entry.isDirectory() && entry.name.startsWith('schedule-')) {
        const target=path.join(dir,entry.name);
        try { await cleanupScheduleWorktree(root,target,execGit); pruned.push(target); } catch(error) { console.warn('Schedule worktree preserved:',target,error); }
      }
    } catch(error) { console.warn('Schedule pruning skipped folder:',repo,error); }
  } return {pruned};
}
