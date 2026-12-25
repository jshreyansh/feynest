import type { MacLink, LinkState } from "../link/macLink";
import type { MobileThread } from "../../../../shared/mobile-protocol";
import { buildWatchSnapshot, isThreadWorking, validWatchID, watchAsks, watchBytes, watchThreads, watchText, type WatchDeviceSource, type WatchVoice } from "./watchSnapshot.ts";

export interface WatchCommand {
  id: string; type: "answer_question" | "allow_approval" | "deny_approval" | "confirm_on_phone" | "say" | "stop" | "createTask" | "startTask" | "voice_talk" | "voice_mute" | "voice_end" | "switch_workdesk" | "get_thread";
  issuedAt: number; macId?: string; workdeskId?: string; terminalId?: string; requestId?: string;
  text?: string; taskId?: string; answers?: Record<string,string[]>; other?: Record<string,string>;
  /** For `say`: typed on the Watch, or dictated (the default). */
  via?: "tap" | "voice";
}
export interface WatchMessage { id: string; role: "user" | "assistant"; text: string }
export interface WatchResult { id: string; ok: boolean; code: "sent" | "handoff" | "invalid" | "stale" | "offline" | "failed"; message: string;
  /** For `get_thread`: the last ones, oldest first. */
  messages?: WatchMessage[];
}
export type WatchLink = Pick<MacLink,"getState"|"subscribe"|"allowByTap"|"deny"|"answer"|"say"|"stop"|"createTask"|"startTask"> & Partial<Pick<MacLink,"openChat">>;
export interface WatchRouterDeps {
  linkFor(macId:string): WatchLink | null;
  /** `talk` says what it came to and `toggleMute` whether it did anything, so the wrist is never told "sent" for a tap that did nothing. */
  voice: { getView(): WatchVoice; talk():"live"|"setup"|"unavailable"; toggleMute():boolean; end():void };
  handoff(info:{macId:string;roomId:string;terminalId:string;requestId:string}):Promise<void>;
  now?:()=>number;
  /** Makes a paired Mac, then one of its workdesks, the open one on the iPhone. */
  switchDevice?(macId:string):boolean;
  selectWorkdesk?(workdeskId:string):void;
  /** How long `get_thread` waits for a conversation the iPhone hasn't loaded. The Watch gives up on a reply after 8 s. */
  threadWaitMs?:number;
  /** True when the iPhone app is active in the foreground (required by iOS to start microphone capture). */
  isForeground?():boolean;
}
/** The native side drops a result of 4096 bytes or more, so this stays clear of it. */
const RESULT_LIMIT=3800, THREAD_MESSAGES=8;
function lastMessages(s:LinkState,thread:MobileThread):WatchMessage[] {
  const said:WatchMessage[]=[];
  for(const m of [...(s.chats[thread.terminalId]?.messages??[])].reverse()) {
    if(said.length>=THREAD_MESSAGES)break;
    if(m.role==="note")continue;
    const text=watchText(m.role==="user"?m.text:m.parts.flatMap(p=>p.type==="text"?[p.text]:[]).join("\n\n"),220);
    if(text)said.push({id:validWatchID(m.id)?m.id:`m${said.length}`,role:m.role,text});
  }
  if(said.length)return said.reverse();
  const reply=watchText(thread.lastReply,220);
  return reply?[{id:"last-reply",role:"assistant",text:reply}]:[];
}
/** Waits for the Mac to send a conversation. Past `ms`, whatever is there has to do. */
function chatLoaded(link:WatchLink,terminalId:string,ms:number):Promise<void> {
  const loaded=()=>!!link.getState().chats[terminalId]?.loaded;
  return new Promise(resolve=>{
    let un=()=>{};
    const done=()=>{clearTimeout(timer);un();resolve();},timer=setTimeout(done,ms);
    un=link.subscribe(()=>{if(loaded())done();});
    link.openChat?.(terminalId);
    if(loaded())done();
  });
}
const TYPES = new Set(["answer_question","allow_approval","deny_approval","confirm_on_phone","say","stop","createTask","startTask","voice_talk","voice_mute","voice_end","switch_workdesk","get_thread"]);
const NOT_SENT="Your Mac isn't connected. Nothing was sent.";
const ASK_TYPES = ["answer_question","allow_approval","deny_approval","confirm_on_phone"];
export function createWatchRouter(deps:WatchRouterDeps) {
  const seen=new Map<string,Promise<WatchResult>>();
  async function run(raw:unknown):Promise<WatchResult> {
    const c=raw as WatchCommand, result=(ok:boolean,code:WatchResult["code"],message:string):WatchResult=>({id:validWatchID(c?.id)?c.id:"invalid",ok,code,message:watchText(message,160)});
    if(!c || typeof c!=="object" || !validWatchID(c.id) || !TYPES.has(c.type) || watchBytes(c)>8192) return result(false,"invalid","Invalid Watch command");
    const age=(deps.now?.()??Date.now())-c.issuedAt;
    if(!Number.isFinite(age)||age < -30_000 || age > (["say","createTask","answer_question"].includes(c.type)?300_000:60_000)) return result(false,"stale","This action expired. Refresh your Watch.");
    try {
      if(c.type.startsWith("voice_")) {
        const v=deps.voice.getView();
        if(c.type==="voice_talk") {
          if(!v.live) {
            if(deps.isForeground && !deps.isForeground()) return result(false,"offline","Open Feynest on your iPhone to talk");
            const came=deps.voice.talk();
            if(came==="setup")return result(false,"handoff","Finish voice setup on your iPhone, then tap Talk");
            if(came!=="live")return result(false,"failed","Voice isn't ready. Open Feynest on your iPhone and try again.");
          }
        }
        else if(c.type==="voice_mute") {
          if(!v.live)return result(false,"stale","No active call");
          if(!deps.voice.toggleMute())return result(false,"failed","Still connecting. Try again in a moment.");
        }
        else deps.voice.end();
        return result(true,"sent","Sent to iPhone");
      }
      if(!validWatchID(c.macId)||!validWatchID(c.workdeskId)) return result(false,"invalid","Missing Mac or workdesk");
      const link=deps.linkFor(c.macId),s=link?.getState();
      if(c.type==="switch_workdesk") {
        // Works while that Mac is away too, as on the iPhone: its workdesks show as they last were.
        if(!link||s?.paired?.macId!==c.macId)return result(false,"offline","That Mac isn't paired with this iPhone");
        if(!s.workdesks.some(w=>w.workdeskId===c.workdeskId))return result(false,"stale","That workdesk is gone. Refresh your Watch.");
        if(!deps.switchDevice||!deps.selectWorkdesk||!deps.switchDevice(c.macId))return result(false,"failed","Couldn't switch workdesk");
        deps.selectWorkdesk(c.workdeskId);
        return result(true,"sent","Switched workdesk");
      }
      if(!link || !s?.paired || s.paired.macId!==c.macId || !s.macOnline || s.connection.kind!=="live")return result(false,"offline","Reconnect your iPhone and Mac");
      if(c.type==="get_thread") {
        const find=(from:LinkState)=>watchThreads(from,c.workdeskId).find(t=>t.terminalId===c.terminalId);
        const thread=find(s);
        if(!thread)return result(false,"stale","This thread is gone. Refresh your Watch.");
        if(thread.chat&&!s.chats[thread.terminalId]?.loaded&&link.openChat)await chatLoaded(link,thread.terminalId,deps.threadWaitMs??2500);
        const latest=link.getState(),r:WatchResult={...result(true,"sent","Loaded"),messages:lastMessages(latest,find(latest)??thread)};
        while(watchBytes(r)>RESULT_LIMIT&&r.messages!.length)r.messages!.shift();
        return r;
      }
      const isAsk=ASK_TYPES.includes(c.type);
      // An ask may be in any workdesk on this Mac: it's checked against its own workdesk below.
      if(!isAsk&&s.activeWorkdeskId!==c.workdeskId)return result(false,"stale","Workdesk changed. Refresh your Watch.");
      const threads=watchThreads(s),thread=threads.find(t=>t.terminalId===c.terminalId);
      if(isAsk) {
        const placed=watchAsks(s).find(p=>p.ask.terminalId===c.terminalId&&p.ask.requestId===c.requestId);
        if(!placed)return result(false,"stale","This request is no longer waiting");
        if(c.workdeskId!==placed.workdeskId&&c.workdeskId!==s.activeWorkdeskId)return result(false,"stale","Workdesk changed. Refresh your Watch.");
        const a=placed.ask;
        if(a.kind==="approval") {
          if(c.type==="deny_approval"){if(!link.deny(a,"tap"))return result(false,"failed",NOT_SENT);}
          else if(c.type==="allow_approval"||c.type==="confirm_on_phone") {
            // Fail closed, including unknown future risk values and tap-ineligible requests.
            if(a.risk!==null || !a.allowVia.includes("tap") || c.type==="confirm_on_phone") {
              await deps.handoff({macId:c.macId,roomId:s.paired.roomId,terminalId:a.terminalId,requestId:a.requestId});
              return result(true,"handoff","Confirm on iPhone. Nothing was allowed.");
            }
            if(!await link.allowByTap(a))return result(false,"failed",NOT_SENT);
          } else return result(false,"invalid","Wrong request type");
        } else {
          if(c.type!=="answer_question" || a.secret || !c.answers || typeof c.answers!=="object")return result(false,"invalid","Answer this request on your Mac");
          const answerEntries:Array<[string,string[]]>=[];
          if(Object.keys(c.answers).some(id=>!a.questions.some(q=>q.id===id)) || Object.keys(c.other??{}).some(id=>!a.questions.some(q=>q.id===id)))return result(false,"invalid","Unknown question");
          for(const q of a.questions){
            const ids=c.answers[q.id]??[],other=c.other?.[q.id];
            if(!Array.isArray(ids)||ids.some(id=>typeof id!=="string")||new Set(ids).size!==ids.length||(!q.multiSelect&&ids.length+(other?1:0)>1))return result(false,"invalid","Choose an answer for each question");
            const labels:string[]=[];
            for(const id of ids){const match=/^o(0|[1-9]\d*)$/.exec(id),o=match?q.options?.[Number(match[1])]:undefined;if(!o)return result(false,"stale","Choices changed. Refresh your Watch.");labels.push(o.label);}
            if(other!==undefined){if(!q.allowOther||typeof other!=="string"||!other.trim()||other.length>2000)return result(false,"invalid","Invalid dictated answer");labels.push(other.trim());}
            if(!labels.length)return result(false,"invalid","Choose an answer for each question");
            answerEntries.push([q.id,labels]);
          }
          if(!link.answer(a,Object.fromEntries(answerEntries),"voice"))return result(false,"failed",NOT_SENT);
        }
      } else if(c.type==="say") {
        const id=c.terminalId??threads.find(t=>t.isManager&&t.chat)?.terminalId;
        if(!id||!threads.some(t=>t.terminalId===id&&t.chat))return result(false,"stale","No chat manager available");
        if(typeof c.text!=="string"||!c.text.trim()||c.text.length>4000)return result(false,"invalid","Dictate a shorter message");
        if(c.via!==undefined&&c.via!=="tap"&&c.via!=="voice")return result(false,"invalid","Invalid Watch command");
        if(!link.say(id,c.text.trim(),c.via??"voice"))return result(false,"failed","Message was not sent");
      } else if(c.type==="stop") {
        const active=!!thread && (isThreadWorking(thread) || !!s.chats[thread.terminalId]?.running);
        if(!thread||!active)return result(false,"stale","This turn is no longer running");
        // The Mac only interrupts chats; it would refuse this after the wrist had been told "sent".
        if(!thread.chat)return result(false,"failed","This agent runs in a terminal. Stop it on your Mac.");
        if(!link.stop(thread.terminalId))return result(false,"failed",NOT_SENT);
      } else if(c.type==="createTask") {
        if(typeof c.text!=="string"||!c.text.trim()||c.text.length>200)return result(false,"invalid","Keep the task title under 200 characters");
        if(!link.createTask(c.workdeskId,c.text.trim()))return result(false,"failed","Task was not sent");
      } else if(c.type==="startTask") {
        const task=s.tasksByWorkdesk[c.workdeskId]?.items.find(t=>t.id===c.taskId);
        if(!task||task.column!=="next")return result(false,"stale","This task is no longer Next");
        if(!link.startTask(c.workdeskId,task.id))return result(false,"failed","Task was not started");
      }
      return result(true,"sent","Sent to Mac");
    } catch(e) {return result(false,"failed",e instanceof Error?e.message:"Watch action failed");}
  }
  return (raw:unknown):Promise<WatchResult>=>{
    const id=(raw as WatchCommand)?.id;if(!validWatchID(id))return run(raw);
    const old=seen.get(id);if(old)return old;
    // Bounded in-memory coalescing; native claim ledger prevents re-execution across launches.
    if(seen.size>=256)seen.delete(seen.keys().next().value!);
    const promise=run(raw);seen.set(id,promise);return promise;
  };
}
export interface WatchBridgePort {
  pushSnapshot(json:string):Promise<void>;
  addCommandListener(fn:(command:unknown)=>void):{remove():void};
  claimCommand(id:string):Promise<boolean>;
  acknowledgeCommand(id:string,result:string):void;
  startOrUpdateLiveActivity(json:string):Promise<string>;
}
/** State changes are gathered for a second; a call's own changes (live, muted, phase, notice) go out almost at once. */
const GATHER_MS=1000, VOICE_MS=150, HEARTBEAT_MS=30_000, RETRY_MS=2000;
const cleanActivitySummary=(raw:string|undefined,fallback:string):string=>
  (raw??"").replace(/\s*\((?:task|terminal|run)-[a-z0-9_-]{3,}[^)]*\)/gi,"").replace(/\s+/g," ").trim()||fallback;
/** One subscription per phone lifetime; caller disposes it on root unmount. */
export function connectWatchBridge(deps:WatchRouterDeps & { currentLink():WatchLink|null; devices?():readonly WatchDeviceSource[]; subscribe(fn:()=>void):()=>void; subscribeVoice(fn:()=>void):()=>void; port:WatchBridgePort; onError(error:unknown):void }) {
  const route=createWatchRouter(deps);
  let stopped=false,timer:ReturnType<typeof setTimeout>|null=null,dueAt=0;
  let flushing:Promise<void>|null=null,again=false,failures=0;
  let last="",lastPush=0,workingSince:number|null=null;
  const now=()=>deps.now?.()??Date.now();
  /** The soonest request wins; a later one never pushes it back. */
  const flushIn=(ms:number)=>{
    const at=Date.now()+ms;
    if(stopped||(timer&&dueAt<=at))return;
    if(timer)clearTimeout(timer);
    dueAt=at;timer=setTimeout(()=>void flush(),ms);
  };
  const schedule=()=>flushIn(GATHER_MS);

  // The Live Activity runs beside the snapshots, newest state only: neither one failing or stalling holds up the other.
  let activity:string|null=null,activityBusy=false;
  const showActivity=async(json:string)=>{
    activity=json;
    if(activityBusy)return;
    activityBusy=true;
    while(activity!==null&&!stopped){
      const next=activity;activity=null;
      try{await deps.port.startOrUpdateLiveActivity(next);}catch(e){deps.onError(e);}
    }
    activityBusy=false;
  };
  const publish=async()=>{
    const s=buildWatchSnapshot(deps.currentLink()?.getState()??null,deps.voice.getView(),0,deps.devices?.()),content=JSON.stringify(s);
    if(!s.counts.working)workingSince=null;else workingSince??=now();
    const live=!!s.counts.needsYou || (workingSince!==null&&now()-workingSince>=15000);
    const leadWorking=s.agents.find(a=>a.status==="working"&&!a.isManager&&a.summary)??s.agents.find(a=>a.status==="working"&&a.summary)??s.agents.find(a=>a.status==="working");
    const firstAsk=s.needsYou[0];
    void showActivity(JSON.stringify({
      enabled:live,
      working:s.counts.working,
      needsYou:s.counts.needsYou,
      workdeskName:firstAsk?.workdeskName??s.workdeskName??"",
      agentName:firstAsk?.agentName??leadWorking?.name??"",
      summary:firstAsk
        ? cleanActivitySummary(firstAsk.prompt,"Waiting for your decision")
        : cleanActivitySummary(leadWorking?.summary,s.counts.working===1?"Working on your request":"Running across your workdesk")
    }));
    if(workingSince!==null&&!live)schedule();
    if(content===last&&now()-lastPush<HEARTBEAT_MS)return;
    s.updatedAt=now();
    await deps.port.pushSnapshot(JSON.stringify(s));
    last=content;lastPush=now();failures=0;
  };
  /** One at a time, so an older snapshot can't land after a newer one. Asked for during a push, it goes again. */
  const flush=():Promise<void>=>{
    if(timer)clearTimeout(timer);
    timer=null;
    if(flushing){again=true;return flushing;}
    flushing=(async()=>{
      do{
        again=false;
        if(stopped)break;
        try{await publish();}
        catch(e){
          // Said once per outage: with no Watch app installed every push fails.
          if(!failures)deps.onError(e);
          flushIn(Math.min(HEARTBEAT_MS,RETRY_MS*2**Math.min(failures++,5)));
        }
      }while(again);
      flushing=null;
    })();
    return flushing;
  };
  const listener=deps.port.addCommandListener(raw=>{void(async()=>{
    const id=(raw as WatchCommand)?.id;
    if(!validWatchID(id)||!await deps.port.claimCommand(id))return;
    const r=await route(raw);
    deps.port.acknowledgeCommand(id,JSON.stringify(r));
    // Push immediately after workdesk switches and voice commands, refused ones too, so the wrist updates in real time.
    const kind=(raw as WatchCommand).type;
    if((r.ok&&kind==="switch_workdesk")||String(kind).startsWith("voice_"))await flush();else schedule();
  })().catch(deps.onError);});
  const voiceKey=()=>{const v=deps.voice.getView();return JSON.stringify([v.live,v.muted,v.phase,v.notice??null]);};
  let voiceWas=voiceKey();
  const unLink=deps.subscribe(schedule),unVoice=deps.subscribeVoice(()=>{
    const is=voiceKey(),changed=is!==voiceWas;
    voiceWas=is;flushIn(changed?VOICE_MS:GATHER_MS);
  }),heartbeat=setInterval(schedule,HEARTBEAT_MS);
  schedule();
  return ()=>{stopped=true;clearInterval(heartbeat);if(timer)clearTimeout(timer);listener.remove();unLink();unVoice();};
}
