import type { WatchBridgePort } from "../../src/watch/watchBridge";
interface NativeWatch {
  pushSnapshot(json:string):Promise<void>; isWatchPaired():boolean;
  addListener(event:"onCommand",fn:(event:{json:string})=>void):{remove():void};
  addListener(event:"onError",fn:(event:{message:string})=>void):{remove():void};
  drainCommands():void; claimCommand(id:string):Promise<boolean>; acknowledgeCommand(id:string,result:string):void;
  pingPhone(json:string):Promise<void>; startOrUpdateLiveActivity(json:string):Promise<string>;
}
let native:NativeWatch|null=null;
try { native=require("expo-modules-core").requireOptionalNativeModule("FeynestWatch") as NativeWatch|null; } catch { /* Older binaries and Node have no native Watch transport. */ }
export const isNativeWatchAvailable=()=>native!==null;
export const isWatchPaired=()=>native?.isWatchPaired()??false;
export function watchNativePort(onError:(error:unknown)=>void=console.warn):WatchBridgePort {
  if(!native)throw new Error("Install the Watch-enabled Feynest binary first");
  const n=native;
  return {pushSnapshot:j=>n.pushSnapshot(j),claimCommand:id=>n.claimCommand(id),acknowledgeCommand:(id,j)=>n.acknowledgeCommand(id,j),startOrUpdateLiveActivity:j=>n.startOrUpdateLiveActivity(j),
    addCommandListener(fn){const err=n.addListener("onError",e=>onError(new Error(e.message)));const sub=n.addListener("onCommand",e=>{try{fn(JSON.parse(e.json));}catch(error){onError(error);}});n.drainCommands();return {remove(){sub.remove();err.remove();}};}};
}
export async function pingWatchApprovalPhone(info:{macId:string;roomId:string;terminalId:string;requestId:string}):Promise<void>{if(!native)throw new Error("Watch bridge unavailable");await native.pingPhone(JSON.stringify(info));}
