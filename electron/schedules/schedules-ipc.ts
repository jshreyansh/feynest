import type {IpcMainInvokeEvent} from 'electron';
import {ScheduleError,type CreateScheduleInput,type UpdateScheduleInput} from '../../shared/schedules.js';
import {ScheduleStore,segment,validateInput} from './store.js';
import {ScheduleRunner} from './scheduler.js';
export function registerSchedulesIpc({handle,allowed,store,runner}:{handle:(channel:string,fn:(event:IpcMainInvokeEvent,...args:unknown[])=>unknown)=>void;allowed:(event:IpcMainInvokeEvent)=>boolean;store:ScheduleStore;runner:ScheduleRunner}):void {
  const invalid=():never=>{throw new ScheduleError('Invalid schedule arguments.','invalid_arguments');};
  const on=(name:string,min:number,max:number,fn:(...args:unknown[])=>unknown)=>handle(`schedules:${name}`,async(event,...args)=>{
    if(!allowed(event)) return {ok:false,error:'Not allowed',code:'not_allowed'};
    try { if(args.length<min || args.length>max) invalid(); return {ok:true,value:await fn(...args)}; }
    catch(e) { return {ok:false,error:e instanceof Error?e.message:String(e),...(e instanceof ScheduleError?{code:e.code}:{})}; }
  });
  on('list',1,1,w=>store.list(segment(w)));
  on('get',2,2,(w,s)=>store.get(segment(w),segment(s)));
  on('create',1,1,input=>{validateInput(input,true);return store.create(input as CreateScheduleInput);});
  on('update',3,3,(w,s,patch)=>{validateInput(patch);return store.update(segment(w),segment(s),patch as UpdateScheduleInput);});
  on('remove',2,2,(w,s)=>({removed:store.remove(segment(w),segment(s))}));
  on('runs',2,3,(w,s,limit)=>{if(limit!==undefined && (!Number.isSafeInteger(limit) || Number(limit)<1 || Number(limit)>500)) invalid();return store.listRuns(segment(w),segment(s),limit as number|undefined);});
  on('read-log',3,3,(w,s,r)=>store.readLog(segment(w),segment(s),segment(r)));
  on('run-now',2,2,(w,s)=>runner.runNow(segment(w),segment(s)));
  on('discover-native',0,0,()=>runner.discoverNative());
  on('move-native',2,2,(w,n)=>runner.moveNativeToFeynest(segment(w),segment(n)));
}
