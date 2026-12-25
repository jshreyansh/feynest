import { AppState } from "react-native";
import { isNativeWatchAvailable, pingWatchApprovalPhone, watchNativePort } from "../../modules/feynest-watch";
import { macLink } from "../link/app";
import { glassesConfig, subscribeGlassesConfig } from "../voice/glassesConfig";
import { glassesSession } from "../voice/glassesSession";
import { connectWatchBridge } from "./watchBridge";
export * from "./watchSnapshot";
export * from "./watchBridge";
/**
 * Static imports only. A dynamic `import()` of React Native compiles to Metro's `importAll`, which reads every
 * export: `PushNotificationIOS` then throws while loading (its native module isn't in this app), and Metro reports
 * that as a fatal error no `catch` here can stop. It closed Build #32 at launch.
 * Node tests load watchSnapshot.ts and watchBridge.ts directly, never this file.
 */
export async function startWatchBridge(onError:(error:unknown)=>void=console.warn):Promise<()=>void> {
  if(!isNativeWatchAvailable())return ()=>{};
  const link=macLink(),voice=glassesSession();
  // talk() goes live before it returns, or it only opened the first-time setup, or the stage isn't mounted.
  const talk=()=>{voice.talk();return voice.getView().live?"live":glassesConfig().setupDone?"unavailable":"setup";};
  let taskScope="";
  const refreshTasks=()=>{const s=link.getState(),scope=s.macOnline&&s.connection.kind==="live"&&s.macSupportsV2&&s.activeWorkdeskId&&s.activeDeviceId ? `${s.activeDeviceId}:${s.activeWorkdeskId}`:"";if(scope!==taskScope){taskScope=scope;if(scope)link.loadTasks(s.activeWorkdeskId!,s.activeDeviceId!);}};
  refreshTasks();
  return connectWatchBridge({linkFor:id=>link.linkFor(id),currentLink:()=>link.activeLink(),devices:()=>link.getState().devices,
    switchDevice:id=>link.switchDevice(id),selectWorkdesk:id=>link.selectWorkdesk(id),subscribe:fn=>link.subscribe(()=>{refreshTasks();fn();}),
    subscribeVoice:fn=>{const a=voice.subscribe(fn),b=subscribeGlassesConfig(fn);return()=>{a();b();};},
    isForeground:()=>AppState.currentState==="active",
    voice:{getView:()=>{const v=voice.getView();return {...v,name:glassesConfig().companionName,avatar:glassesConfig().companionAvatar,notice:v.notice??(v.setupOpen?"Finish voice setup on your iPhone":null)};},talk,toggleMute:()=>voice.toggleMute(),end:()=>voice.end()},
    handoff:pingWatchApprovalPhone,port:watchNativePort(onError),onError});
}
