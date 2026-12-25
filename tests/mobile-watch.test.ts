import test from "node:test";
import assert from "node:assert/strict";
import { buildWatchSnapshot, watchBytes, watchText, WATCH_CAPS, WATCH_SNAPSHOT_LIMIT } from "../mobile/app/src/watch/watchSnapshot.ts";
import { createWatchRouter, connectWatchBridge, type WatchCommand, type WatchRouterDeps, type WatchLink } from "../mobile/app/src/watch/watchBridge.ts";
import { isNativeWatchAvailable, isWatchPaired } from "../mobile/app/modules/feynest-watch/index.ts";
import type { LinkState } from "../mobile/app/src/link/macLink.ts";
import type { MobileApprovalAsk, MobileQuestionAsk, MobileTaskSummary, MobileThread } from "../shared/mobile-protocol.ts";
const now=1_800_000_000_000;
const thread=(id="manager"):MobileThread=>({terminalId:id,workdeskId:"desk",workdeskName:"Studio",name:id,agent:"codex",isManager:id==="manager",chat:true,running:true,busy:true,openAsks:0,lastReply:"Building Watch"});
const question:MobileQuestionAsk={kind:"question",terminalId:"manager",requestId:"q1",at:"now",secret:false,questions:[{id:"q",header:"Target",question:"Which target?",multiSelect:false,allowOther:true,options:[{label:"Watch",recommended:true},{label:"Phone"}]}]};
const approval:MobileApprovalAsk={kind:"approval",terminalId:"manager",requestId:"a1",at:"now",toolName:"run",readBack:"Run checks",detail:"",risk:null,allowVia:["tap"]};
const task=(id="t"):MobileTaskSummary=>({id,n:1,workdeskId:"desk",title:"Test wrist flow",column:"next",priority:"normal",kind:"task",partsDone:0,partsTotal:0,doneWhenTotal:0,doneWhenChecked:0,openRequests:0,activeAgents:[],updatedAt:"now"});
function state():LinkState{return {paired:{macId:"mac",macName:"MacBook",macAgreeKey:"",roomId:"room",relayUrl:""},connection:{kind:"live"},macOnline:true,alertsEnabled:true,managers:[],workdesksLoaded:true,workdesks:[{workdeskId:"desk",name:"Studio",active:true,managerId:"manager",folders:[],threads:[thread()],taskCounts:{needs:0,working:1,next:1,done:0,total:2},artifactCount:0,noteCount:0,openAsks:2}],activeWorkdeskId:"desk",lastChatId:null,macSupportsV2:true,asks:[question,approval],chats:{},tasksByWorkdesk:{desk:{loaded:true,items:[task()]}},taskDetails:{},artifactsByWorkdesk:{},artifactPreviews:{},notesByWorkdesk:{},linksByWorkdesk:{},schedulesByWorkdesk:{},scheduleDetails:{},scheduleLogs:{},images:{},notice:null};}
function harness(){
 const s=state(),calls:Array<[string,...unknown[]]>=[];let live=false;
 const link:WatchLink={getState:()=>s,subscribe:()=>()=>{},allowByTap:async a=>{calls.push(["allow",a]);return true;},deny:(a,via)=>{calls.push(["deny",a,via]);return true;},answer:(a,answers,via)=>{calls.push(["answer",a,answers,via]);return true;},say:(...args)=>{calls.push(["say",...args]);return true;},stop:id=>{calls.push(["stop",id]);return true;},createTask:(...args)=>{calls.push(["create",...args]);return true;},startTask:(...args)=>{calls.push(["start",...args]);return true;}};
 const deps:WatchRouterDeps={linkFor:id=>id==="mac"?link:null,now:()=>now,voice:{getView:()=>({live,muted:false,phase:"off",caption:null}),talk:()=>{live=true;calls.push(["talk"]);return "live";},toggleMute:()=>{calls.push(["mute"]);return true;},end:()=>{live=false;calls.push(["end"]);}},handoff:async info=>{calls.push(["handoff",info]);}};
 let i=0;const route=createWatchRouter(deps),send=(type:WatchCommand["type"],extra:Partial<WatchCommand>={})=>route({id:`c${i++}`,type,issuedAt:now,macId:"mac",workdeskId:"desk",...extra});
 return {s,calls,link,deps,route,send};
}
test("snapshot: empty/offline is explicit, deterministic, no credentials",()=>{
 const empty=buildWatchSnapshot(null,null,now);assert.equal(empty.macOnline,false);assert.deepEqual(empty.counts,{working:0,needsYou:0,tasksNext:0});assert.equal(empty.macId,null);
 const s=state();s.macOnline=false;const a=buildWatchSnapshot(s,null,now);assert.deepEqual(a,buildWatchSnapshot(s,null,now));assert.equal(a.macOnline,false);assert.ok(!JSON.stringify(a).includes("relayUrl"));assert.equal(a.agents[0].isManager,true);
});
test("snapshot: strict UTF-8 <16KiB, bounded arrays, Unicode truncation and complete counts",()=>{
 const s=state();const long="🙂漢字\"\\".repeat(2000);s.workdesks[0].threads=Array.from({length:40},(_,i)=>({...thread(`agent${i}`),name:long,lastReply:long}));s.workdesks[0].threads.push(thread());
 s.asks=Array.from({length:30},(_,i)=>({...approval,requestId:`a${i}`,readBack:long}));s.tasksByWorkdesk={desk:{loaded:true,items:Array.from({length:40},(_,i)=>({...task(`t${i}`),title:long}))}};
 const snapshot=buildWatchSnapshot(s,{name:long,phase:"listening",caption:{text:long},live:true,muted:false},now);
 assert.ok(watchBytes(snapshot)<WATCH_SNAPSHOT_LIMIT);assert.equal(watchBytes(snapshot),Buffer.byteLength(JSON.stringify(snapshot)));assert.ok(snapshot.agents.length<=WATCH_CAPS.agents);assert.ok(snapshot.tasks.length<=WATCH_CAPS.tasks);assert.ok(snapshot.needsYou.length<=WATCH_CAPS.asks);assert.equal(snapshot.counts.needsYou,30);assert.equal(snapshot.counts.tasksNext,40);assert.ok(Array.from(snapshot.needsYou[0].prompt).length<=120);assert.ok(!snapshot.needsYou[0].prompt.includes("�"));
});
test("snapshot: asks need a known thread, private questions never copied, long IDs never truncated",()=>{
 const s=state();s.asks=[{...question,secret:true}, {...approval,terminalId:"other"}];const v=buildWatchSnapshot(s,null,now);assert.equal(v.needsYou.length,1);assert.equal(v.needsYou[0].onPhoneOnly,true);assert.equal(v.needsYou[0].questions,undefined);assert.ok(!JSON.stringify(v).includes("Which target?"));s.asks=[{...approval,requestId:"x".repeat(129)}];assert.equal(buildWatchSnapshot(s,null,now).needsYou.length,0);
});
test("snapshot: tap-ineligible approvals flagged, oversized question sets handed off",()=>{
 const s=state();s.asks=[{...approval,allowVia:["face_id"]},{...question,questions:Array(4).fill(question.questions[0])}];const v=buildWatchSnapshot(s,null,now);assert.equal(v.needsYou[0].risky,true);assert.equal(v.needsYou[1].onPhoneOnly,true);
});
test("router: question option IDs resolve full labels and use actual voice Via",async()=>{
 const h=harness();h.s.asks=[{...question,questions:[{...question.questions[0],options:[{label:"Long full option"}]}]}];assert.equal((await h.send("answer_question",{terminalId:"manager",requestId:"q1",answers:{q:["o0"]}})).ok,true);assert.deepEqual(h.calls[0],["answer",h.s.asks[0],{q:["Long full option"]},"voice"]);
});
test("router: multi-question multi-select and dictated other replies",async()=>{
 const h=harness();h.s.asks=[{...question,questions:[{...question.questions[0],multiSelect:true},{...question.questions[0],id:"otherQ",options:null}]}];const r=await h.send("answer_question",{terminalId:"manager",requestId:"q1",answers:{q:["o0","o1"]},other:{otherQ:"  Stage  "}});assert.equal(r.ok,true);assert.deepEqual(h.calls[0][2],{q:["Watch","Phone"],otherQ:["Stage"]});
});
test("router: rejects incomplete, unknown, secret and invalid choice answers",async()=>{
 const h=harness();for(const extra of [{answers:{q:[]}},{answers:{q:["o99"]}},{answers:{q:["o0","o1"]}},{answers:{q:["o0"],injected:["o0"]}}])assert.equal((await h.send("answer_question",{terminalId:"manager",requestId:"q1",...extra})).ok,false);
 h.s.asks=[{...question,secret:true}];assert.equal((await h.send("answer_question",{terminalId:"manager",requestId:"q1",answers:{q:["o0"]}})).ok,false);assert.equal(h.calls.length,0);
});
test("router: safe allow and all denies route through existing MacLink",async()=>{
 const h=harness();assert.equal((await h.send("allow_approval",{terminalId:"manager",requestId:"a1"})).code,"sent");h.s.asks=[{...approval,risk:"delete"}];assert.equal((await h.send("deny_approval",{terminalId:"manager",requestId:"a1"})).code,"sent");assert.deepEqual(h.calls.map(c=>c[0]),["allow","deny"]);
});
test("router: every risky approval is blocked and handed off; never calls Face ID/allow from Watch",async()=>{
 const h=harness();for(const risk of ["delete","push_main","deploy","payment","message","secret"] as const){h.s.asks=[{...approval,risk}];assert.equal((await h.send("allow_approval",{terminalId:"manager",requestId:"a1"})).code,"handoff");}
 h.s.asks=[{...approval,allowVia:["face_id"]}];await h.send("allow_approval",{terminalId:"manager",requestId:"a1"});assert.equal(h.calls.length,7);assert.ok(h.calls.every(c=>c[0]==="handoff"));assert.deepEqual(h.calls[0][1],{macId:"mac",roomId:"room",terminalId:"manager",requestId:"a1"});
});
test("router: failed phone handoff is an error, never permission fallback",async()=>{
 const h=harness();h.s.asks=[{...approval,risk:"deploy"}];h.deps.handoff=async()=>{throw new Error("Notifications disabled");};assert.equal((await h.send("allow_approval",{terminalId:"manager",requestId:"a1"})).code,"failed");assert.equal(h.calls.length,0);
});
test("router: scoped manager dictation, agent reply, stop and tasks use real signatures",async()=>{
 const h=harness();await h.send("say",{text:" Hello manager "});await h.send("say",{terminalId:"manager",text:"Reply"});await h.send("stop",{terminalId:"manager"});await h.send("createTask",{text:" Build widget "});await h.send("startTask",{taskId:"t"});assert.deepEqual(h.calls,[["say","manager","Hello manager","voice"],["say","manager","Reply","voice"],["stop","manager"],["create","desk","Build widget"],["start","desk","t"]]);
});
test("router: rejects unknown targets, terminal-mode replies, non-running stop, non-Next start",async()=>{
 const h=harness();assert.equal((await h.send("say",{terminalId:"foreign",text:"hello"})).ok,false);h.s.workdesks[0].threads[0].chat=false;assert.equal((await h.send("say",{terminalId:"manager",text:"hello"})).ok,false);h.s.workdesks[0].threads[0].chat=true;h.s.workdesks[0].threads[0].busy=false;assert.equal((await h.send("stop",{terminalId:"manager"})).ok,false);h.s.tasksByWorkdesk.desk.items[0].column="working";assert.equal((await h.send("startTask",{taskId:"t"})).ok,false);assert.equal(h.calls.length,0);
});
test("router: voice remote talk is idempotent while live, mute/end forwarded",async()=>{
 const h=harness();await h.send("voice_talk");await h.send("voice_talk");await h.send("voice_mute");await h.send("voice_end");assert.deepEqual(h.calls,[["talk"],["mute"],["end"]]);assert.equal((await h.send("voice_mute")).ok,false);
});
test("router: expired/replayed commands, changed scope, offline/stale asks cannot execute",async()=>{
 const h=harness();const c={id:"same",type:"createTask",issuedAt:now,macId:"mac",workdeskId:"desk",text:"Once"};await Promise.all([h.route(c),h.route(c)]);assert.equal(h.calls.length,1);
 assert.equal((await h.send("say",{text:"hello",issuedAt:now-300001})).code,"stale");assert.equal((await h.send("stop",{terminalId:"manager",issuedAt:now-60001})).code,"stale");assert.equal((await h.send("createTask",{text:"x",macId:"other"})).code,"offline");assert.equal((await h.send("createTask",{text:"x",workdeskId:"other"})).code,"stale");h.s.macOnline=false;assert.equal((await h.send("allow_approval",{terminalId:"manager",requestId:"a1"})).code,"offline");h.s.macOnline=true;h.s.asks=[];assert.equal((await h.send("allow_approval",{terminalId:"manager",requestId:"a1"})).code,"stale");assert.equal(h.calls.length,1);
});
test("router: bad payloads/oversized text/send failures surface explicit errors",async()=>{
 const h=harness();assert.equal((await h.route(null)).code,"invalid");assert.equal((await h.route({id:"x",type:"shell",issuedAt:now})).code,"invalid");assert.equal((await h.send("createTask",{text:"x".repeat(201)})).ok,false);h.link.say=()=>false;assert.equal((await h.send("say",{text:"hello"})).code,"failed");
});
test("bridge: subscribes, publishes, claims exactly once, ACKs and disposes",async()=>{
 const h=harness();let listener:(c:unknown)=>void=()=>{},pushes=0,acks=0,removed=0;const claims=new Set<string>(),errors:unknown[]=[];
 const dispose=connectWatchBridge({...h.deps,currentLink:()=>h.link,subscribe:()=>()=>{removed++;},subscribeVoice:()=>()=>{removed++;},onError:e=>errors.push(e),port:{pushSnapshot:async json=>{assert.ok(watchBytes(JSON.parse(json))<WATCH_SNAPSHOT_LIMIT);pushes++;},addCommandListener:fn=>{listener=fn;return{remove(){removed++;}};},claimCommand:async id=>{if(claims.has(id))return false;claims.add(id);return true;},acknowledgeCommand:()=>{acks++;},startOrUpdateLiveActivity:async()=>"not-configured"}});
 listener({id:"c",type:"voice_talk",issuedAt:now});listener({id:"c",type:"voice_talk",issuedAt:now});await new Promise(r=>setTimeout(r,1150));assert.equal(acks,1);assert.equal(pushes,1);assert.deepEqual(errors,[]);dispose();assert.equal(removed,3);
});
test("native wrapper: Node/older binary remains unavailable without crashing",()=>{assert.equal(isNativeWatchAvailable(),false);assert.equal(isWatchPaired(),false);});

// Watch v2: plain words, every Mac and workdesk, asks from all workdesks, and reading a thread.
const desk2=(threads:MobileThread[]=[{...thread("remote"),isManager:false,workdeskId:"desk2",workdeskName:"Garage",name:"Remote agent"}])=>({...state().workdesks[0],workdeskId:"desk2",name:"Garage",active:false,threads,openAsks:0});
const MARKDOWN=/`|\*\*|\]\(|(^|\s)#{1,6}\s/;
test("text: markdown is gone before the cut, whatever the reply's shape",()=>{
 for(const [from,to] of [["Done (`task-95... ","Done (task-95..."],["**Done:** all *good* and _fine_","Done: all good and fine"],["### Head\n- one\n- [x] two\n* three","Head one two three"],["## Summary All good ### Next go","Summary All good Next go"],["see [the docs](https://a.b/c_(d)) now","see the docs now"],["cut [the docs](https://a.b/lo…","cut the docs"],["before ```ts\nconst a=1;\n``` after","before after"],["before ```ts const a","before"],["```\nonly code\n```","only code"],["**never closed…","never closed…"],["这是**重点**内容","这是重点内容"]] as const)assert.equal(watchText(from,220),to);
 // Not markdown: names, globs, sums, languages.
 for(const same of ["snake_case_name and src/*.ts a/*.js","2 * 3 * 4 = 24","C# and F# #5","src/**/*.ts"])assert.equal(watchText(same,220),same);
 assert.equal(watchText("**abcdef**",4),"abc…");assert.equal(Array.from(watchText("**🙂🙂🙂🙂**",3)).length,3);
});
test("text: an approval's command is never changed, only its backticks",()=>{
 const s=state();s.asks=[{...approval,readBack:"Run the command: rm *a* __x__ `cat list` # go"}];assert.equal(buildWatchSnapshot(s,null,now).needsYou[0].prompt,"Run the command: rm *a* __x__ 'cat list' # go");
});
test("text: no markdown in any field of a snapshot",()=>{
 const s=state(),md="## Hi **bold** `code` [link](https://x.y) ```ts a```";s.workdesks[0].name=md;s.workdesks[0].threads=[{...thread(),name:md,lastReply:md}];s.tasksByWorkdesk={desk:{loaded:true,items:[{...task(),title:md}]}};
 s.asks=[{...question,questions:[{...question.questions[0],question:md,options:[{label:md}]}]}];const v=buildWatchSnapshot(s,{name:md,live:true,muted:false,phase:"speaking",caption:{text:md}},now);
 const walk=(x:unknown):void=>{if(typeof x==="string")assert.doesNotMatch(x,MARKDOWN);else if(x&&typeof x==="object")Object.values(x).forEach(walk);};walk(v);
});
test("snapshot: agents carry a brand and fold when quiet, manager then waiting, working, quiet",()=>{
 const s=state(),t=(id:string,x:Partial<MobileThread>)=>({...thread(id),busy:false,...x});
 s.workdesks[0].threads=[t("quiet",{agent:"opencode"}),t("work",{agent:"claude",busy:true}),t("wait",{agent:"antigravity",openAsks:1}),t("shell",{agent:"terminal",chat:false}),t("manager",{})];s.asks=[];
 const a=buildWatchSnapshot(s,null,now).agents;assert.deepEqual(a.map(x=>[x.terminalId,x.brand,x.quiet]),[["manager","manager",false],["wait","antigravity",false],["work","claude",false],["quiet","opencode",true],["shell","shell",true]]);
});
test("snapshot: v1 callers keep their shape; devices come from the 4th argument or the state, open Mac first",()=>{
 const s=state();s.workdesks=[...s.workdesks,desk2()];s.asks=[question,{...approval,terminalId:"remote"}];
 assert.equal("devices" in buildWatchSnapshot(s,null,now),false);assert.equal("avatar" in buildWatchSnapshot(s,null,now).companion,false);
 const devices=[{macId:"other",macName:"Mini",online:false,workdesks:[],asks:[]},{macId:"mac",macName:"MacBook",displayName:"Work Mac",online:true,workdesks:s.workdesks,asks:s.asks}];
 const v=buildWatchSnapshot(s,{live:false,muted:false,phase:"off",caption:null,avatar:"her2"},now,devices);
 assert.deepEqual(v.devices,[{macId:"mac",name:"Work Mac",online:true,workdesks:[{workdeskId:"desk",name:"Studio",working:1,needsYou:1},{workdeskId:"desk2",name:"Garage",working:1,needsYou:1}]},{macId:"other",name:"Mini",online:false,workdesks:[]}]);
 assert.equal(v.macName,"Work Mac");assert.equal(v.companion.avatar,"her2");assert.equal(v.schemaVersion,1);assert.deepEqual(buildWatchSnapshot({...s,devices} as LinkState,null,now).devices,v.devices);
});
test("snapshot: full v2 content stays under the limit and always keeps the open workdesk",()=>{
 const s=state(),long="🙂漢字\"".repeat(200);s.workdesks[0].threads=Array.from({length:40},(_,i)=>({...thread(`agent${i}`),name:long,lastReply:long}));
 const many=[...Array.from({length:30},(_,i)=>({...desk2([]),workdeskId:`w${i}`.padEnd(100,"x"),name:long})),s.workdesks[0]];s.workdesks=many;s.asks=Array.from({length:9},(_,i)=>({...question,terminalId:"agent1",requestId:`q${i}`,questions:Array(3).fill({...question.questions[0],question:long,options:Array(5).fill({label:long})})}));
 const v=buildWatchSnapshot(s,null,now,Array.from({length:9},(_,i)=>({macId:i?`m${i}`:"mac",macName:long,online:true,workdesks:many,asks:[]})));
 assert.ok(watchBytes(v)<WATCH_SNAPSHOT_LIMIT);assert.ok(v.devices![0].workdesks.some(w=>w.workdeskId==="desk"));assert.ok(v.needsYou.length>0);assert.equal(v.counts.needsYou,9);
});
test("asks: every workdesk's are listed, the open one's first, and answered where they are",async()=>{
 const h=harness();h.s.workdesks=[...h.s.workdesks,desk2()];const far={...approval,terminalId:"remote",requestId:"far"};h.s.asks=[far,question];
 const v=buildWatchSnapshot(h.s,null,now);assert.deepEqual(v.needsYou.map(a=>[a.requestId,a.workdeskId,a.workdeskName,a.agentName]),[["q1","desk","Studio","manager"],["far","desk2","Garage","Remote agent"]]);assert.equal(v.counts.needsYou,2);
 const at={terminalId:"remote",requestId:"far"};
 assert.equal((await h.send("allow_approval",at)).code,"sent");assert.equal((await h.send("deny_approval",{...at,workdeskId:"desk2"})).code,"sent");
 assert.equal((await h.send("allow_approval",{...at,workdeskId:"elsewhere"})).code,"stale");assert.equal((await h.send("allow_approval",{...at,macId:"other"})).code,"offline");assert.equal((await h.send("allow_approval",{...at,terminalId:"manager"})).code,"stale");
 h.s.asks=[{...far,risk:"deploy"}];assert.equal(buildWatchSnapshot(h.s,null,now).needsYou[0].risky,true);assert.equal((await h.send("allow_approval",{...at,workdeskId:"desk2"})).code,"handoff");
 h.s.asks=[{...far,risk:undefined as never}];assert.equal((await h.send("allow_approval",at)).code,"handoff");
 assert.deepEqual(h.calls.map(c=>c[0]),["allow","deny","handoff","handoff"]);assert.equal((await h.send("stop",{terminalId:"remote",workdeskId:"desk2"})).code,"stale");
});
test("router: switch_workdesk opens the Mac, then the workdesk; unknown ones change nothing",async()=>{
 const h=harness();h.s.workdesks=[...h.s.workdesks,desk2()];h.deps.switchDevice=id=>{h.calls.push(["mac",id]);return true;};h.deps.selectWorkdesk=id=>{h.calls.push(["desk",id]);};
 assert.equal((await h.send("switch_workdesk",{workdeskId:"nope"})).code,"stale");assert.equal((await h.send("switch_workdesk",{macId:"other"})).code,"offline");assert.equal(h.calls.length,0);
 const r=await h.send("switch_workdesk",{workdeskId:"desk2"});assert.equal(r.ok,true);assert.equal(r.code,"sent");assert.deepEqual(h.calls,[["mac","mac"],["desk","desk2"]]);
 h.deps.switchDevice=()=>false;assert.equal((await h.send("switch_workdesk",{workdeskId:"desk2"})).code,"failed");assert.equal(h.calls.length,2);
});
const chat=(messages:LinkState["chats"][string]["messages"],loaded=true):LinkState["chats"][string]=>({messages,running:false,asks:[],activity:null,pending:[],loaded});
test("router: get_thread gives the last eight messages, plain, and always fits a result",async()=>{
 const h=harness(),big="**漢字🙂** `x` \"".repeat(80);
 h.s.chats={manager:chat([...Array.from({length:12},(_,i)=>({role:"user" as const,id:`u${i}`,at:"now",text:`msg ${i}`})),{role:"note",id:"n",kind:"notice",text:"hidden"},{role:"assistant",id:"a",done:true,parts:[{type:"thinking",key:"t",text:"secret thought",done:true},{type:"text",key:"p",text:"**Done** with `it`",done:true}]}])};
 const r=await h.send("get_thread",{terminalId:"manager"});assert.equal(r.ok,true);assert.equal(r.messages!.length,8);assert.deepEqual(r.messages!.at(-1),{id:"a",role:"assistant",text:"Done with it"});assert.equal(r.messages![0].text,"msg 5");
 h.s.chats={manager:chat(Array.from({length:12},(_,i)=>({role:"user" as const,id:`${i}`.padEnd(128,"z"),at:"now",text:big})))};const full=await h.send("get_thread",{terminalId:"manager"});assert.ok(Buffer.byteLength(JSON.stringify(full))<4096);assert.ok(full.messages!.length>0);assert.ok(full.messages!.at(-1)!.id.startsWith("11"));
 assert.equal((await h.send("get_thread",{terminalId:"gone"})).code,"stale");assert.equal(h.calls.length,0);
});
test("router: get_thread loads a conversation the phone doesn't have, or falls back to the last reply",async()=>{
 const h=harness();h.deps.threadWaitMs=10;h.s.workdesks=[...h.s.workdesks,desk2()];let asked=0,tell=()=>{},left=0;h.link.subscribe=fn=>{tell=fn;return()=>{left++;};};h.link.openChat=()=>{asked++;};
 const at={terminalId:"remote",workdeskId:"desk2"};assert.deepEqual((await h.send("get_thread",at)).messages,[{id:"last-reply",role:"assistant",text:"Building Watch"}]);assert.equal(asked,1);assert.equal(left,1);
 h.deps.threadWaitMs=5000;h.link.openChat=()=>{setTimeout(()=>{h.s.chats={remote:chat([{role:"user",id:"u",at:"now",text:"Hi"}])};tell();},5);};
 assert.deepEqual((await h.send("get_thread",at)).messages,[{id:"u",role:"user",text:"Hi"}]);assert.equal(left,2);
});
test("router: say is dictated unless the Watch says it was typed",async()=>{
 const h=harness();await h.send("say",{text:"a"});await h.send("say",{text:"b",via:"voice"});await h.send("say",{text:"c",via:"tap"});assert.deepEqual(h.calls.map(c=>c[3]),["voice","voice","tap"]);assert.equal((await h.send("say",{text:"d",via:"shell" as never})).code,"invalid");assert.equal(h.calls.length,3);
});
test("bridge: a switch puts the other workdesk on the Watch at once, with its Macs",async()=>{
 const h=harness();h.s.workdesks=[...h.s.workdesks,desk2()];h.deps.switchDevice=()=>true;h.deps.selectWorkdesk=id=>{h.s.activeWorkdeskId=id;};
 let listener:(c:unknown)=>void=()=>{};const pushed:Array<ReturnType<typeof buildWatchSnapshot>>=[],errors:unknown[]=[];
 const dispose=connectWatchBridge({...h.deps,currentLink:()=>h.link,devices:()=>[{macId:"mac",macName:"MacBook",online:true,workdesks:h.s.workdesks,asks:h.s.asks}],subscribe:()=>()=>{},subscribeVoice:()=>()=>{},onError:e=>errors.push(e),port:{pushSnapshot:async json=>{pushed.push(JSON.parse(json));},addCommandListener:fn=>{listener=fn;return{remove(){}};},claimCommand:async()=>true,acknowledgeCommand:()=>{},startOrUpdateLiveActivity:async()=>"not-configured"}});
 listener({id:"s",type:"switch_workdesk",issuedAt:now,macId:"mac",workdeskId:"desk2"});await new Promise(r=>setTimeout(r,50));dispose();
 assert.equal(pushed.length,1);assert.equal(pushed[0].workdeskId,"desk2");assert.equal(pushed[0].devices![0].workdesks.length,2);assert.deepEqual(errors,[]);
});
test("watch index: the bridge gets the companion's look, every Mac, and the switch",()=>{
 const index=readFileSync("mobile/app/src/watch/index.ts","utf8");assert.match(index,/avatar:glassesConfig\(\)\.companionAvatar/);assert.match(index,/devices:\(\)=>link\.getState\(\)\.devices/);assert.match(index,/switchDevice:id=>link\.switchDevice\(id\),selectWorkdesk:id=>link\.selectWorkdesk\(id\)/);
});

// Phase 1C: exercise the real plugin graph builder, not a text imitation of its output.
import { createRequire } from "node:module";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { configureWatchMetadata, configureWatchProject, writeWatchFiles, WATCH_TARGETS, WATCH_GROUP } from "../mobile/app/plugins/withFeynestWatch.js";
const appRequire=createRequire(new URL("../mobile/app/package.json",import.meta.url));
const xcode=appRequire("xcode"),plist=appRequire("@expo/plist").default;
const watchConfig=()=>({name:"Feynest",version:"0.2.0",ios:{bundleIdentifier:"com.feynest.mobile",buildNumber:"26",appleTeamId:"D8AXZ593ZM",entitlements:{"com.apple.security.application-groups":["group.existing"]}},extra:{eas:{projectId:"keep",build:{experimental:{ios:{appExtensions:[{targetName:"Other",bundleIdentifier:"com.feynest.other"},{targetName:"FeynestWatch",bundleIdentifier:"com.feynest.mobile.watchkitapp",entitlements:{"com.apple.security.application-groups":["group.watch.existing"]}}]}}}}}});
function nativeProject(){
 const p=xcode.project("Feynest.xcodeproj/project.pbxproj");
 p.hash={project:{rootObject:"ROOT",objects:{PBXProject:{ROOT:{isa:"PBXProject",mainGroup:"MAIN",productRefGroup:"PRODUCTS",targets:[{value:"PHONE",comment:"Feynest"}],attributes:{}}},PBXGroup:{MAIN:{isa:"PBXGroup",children:[{value:"PRODUCTS",comment:"Products"}]},PRODUCTS:{isa:"PBXGroup",children:[],name:"Products"}},PBXNativeTarget:{PHONE:{isa:"PBXNativeTarget",name:"Feynest",productType:'"com.apple.product-type.application"',buildConfigurationList:"CONFIGS",buildPhases:[],dependencies:[]}},XCConfigurationList:{CONFIGS:{isa:"XCConfigurationList",buildConfigurations:[{value:"DEBUG",comment:"Debug"},{value:"RELEASE",comment:"Release"}]}},XCBuildConfiguration:{DEBUG:{isa:"XCBuildConfiguration",name:"Debug",buildSettings:{MARKETING_VERSION:"0.3.0",CURRENT_PROJECT_VERSION:"42"}},RELEASE:{isa:"XCBuildConfiguration",name:"Release",buildSettings:{MARKETING_VERSION:"0.3.0",CURRENT_PROJECT_VERSION:"42"}}}}}};
 return p;
}
test("watch plugin: metadata is idempotent, preserves groups/extensions/project ID and declares three signing targets",()=>{
 const c=watchConfig();configureWatchMetadata(c);const once=JSON.stringify(c);configureWatchMetadata(c);assert.equal(JSON.stringify(c),once);
 assert.equal(c.extra.eas.projectId,"keep");assert.deepEqual(c.ios.entitlements["com.apple.security.application-groups"],["group.existing",WATCH_GROUP]);assert.equal(c.ios.infoPlist.NSSupportsLiveActivities,true);assert.equal(c.ios.infoPlist.NSSupportsLiveActivitiesFrequentUpdates,false);
 const extensions=c.extra.eas.build.experimental.ios.appExtensions;assert.equal(extensions.length,4);assert.equal(extensions.find(e=>e.targetName==="FeynestWatchWidgets").parentBundleIdentifier,"com.feynest.mobile.watchkitapp");assert.deepEqual(extensions.filter(e=>e.targetName!=="Other").map(e=>e.bundleIdentifier),["com.feynest.mobile.watchkitapp","com.feynest.mobile.watchkitapp.widgets","com.feynest.mobile.widgets"]);assert.ok(extensions.find(e=>e.targetName==="FeynestWatch").entitlements["com.apple.security.application-groups"].includes("group.watch.existing"));
});
test("watch plugin: graph is exactly idempotent with strict source membership and synchronized version settings",()=>{
 const c=configureWatchMetadata(watchConfig()),p=nativeProject(),ids=configureWatchProject(p,c);const first=JSON.stringify(p.hash);configureWatchProject(p,c);assert.equal(JSON.stringify(p.hash),first);
 const o=p.hash.project.objects;
 for(const spec of WATCH_TARGETS){const t=o.PBXNativeTarget[ids[spec.name]],phase=t.buildPhases.find(r=>o.PBXSourcesBuildPhase[r.value]),sources=o.PBXSourcesBuildPhase[phase.value].files.map(r=>JSON.parse(o.PBXFileReference[o.PBXBuildFile[r.value].fileRef].path));assert.deepEqual(sources.map(f=>path.basename(f)),spec.sources);assert.equal(sources.filter(f=>f.endsWith("FeynestWatchModule.swift")).length,0);
   for(const r of o.XCConfigurationList[t.buildConfigurationList].buildConfigurations){const b=o.XCBuildConfiguration[r.value].buildSettings;assert.equal(b.MARKETING_VERSION,"0.3.0");assert.equal(b.CURRENT_PROJECT_VERSION,"42");assert.equal(b.SKIP_INSTALL,"YES");assert.equal(b.SWIFT_VERSION,"5.9");assert.equal(b.DEVELOPMENT_TEAM,"D8AXZ593ZM");assert.equal(b.SDKROOT,spec.watch?"watchos":"iphoneos");assert.equal(b.TARGETED_DEVICE_FAMILY,spec.watch?"4":'"1,2"');if(spec.watch)assert.equal(b.IPHONEOS_DEPLOYMENT_TARGET,undefined);}
 }
 o.XCBuildConfiguration.RELEASE.buildSettings.CURRENT_PROJECT_VERSION="43";configureWatchProject(p,c);for(const id of Object.values(ids)){const release=o.XCConfigurationList[o.PBXNativeTarget[id].buildConfigurationList].buildConfigurations.find(r=>r.comment==="Release");assert.equal(o.XCBuildConfiguration[release.value].buildSettings.CURRENT_PROJECT_VERSION,"43");}
});
test("watch plugin: parent-child embedding and dependencies are exact and do not put Watch widgets into the phone",()=>{
 const p=nativeProject(),ids=configureWatchProject(p,configureWatchMetadata(watchConfig())),o=p.hash.project.objects;
 const deps=id=>o.PBXNativeTarget[id].dependencies.map(r=>o.PBXTargetDependency[r.value].target).sort();assert.deepEqual(deps("PHONE"),[ids.FeynestWatch,ids.FeynestLiveActivity].sort());assert.deepEqual(deps(ids.FeynestWatch),[ids.FeynestWatchWidgets]);
 const copies=id=>o.PBXNativeTarget[id].buildPhases.filter(r=>o.PBXCopyFilesBuildPhase[r.value]).map(r=>o.PBXCopyFilesBuildPhase[r.value]);const phone=copies("PHONE");assert.equal(phone.length,2);assert.ok(phone.some(p=>p.dstSubfolderSpec===16&&p.dstPath==='"$(CONTENTS_FOLDER_PATH)/Watch"'));assert.ok(phone.some(p=>p.dstSubfolderSpec===13&&p.dstPath==='""'));const watch=copies(ids.FeynestWatch);assert.equal(watch.length,1);assert.equal(watch[0].dstSubfolderSpec,13);assert.equal(o.PBXBuildFile[watch[0].files[0].value].fileRef,o.PBXNativeTarget[ids.FeynestWatchWidgets].productReference);
});
test("watch plugin: generated plists, App Groups, icon bytes and target files are valid",()=>{
 const root=path.resolve("mobile/app"),dir=mkdtempSync(path.join(os.tmpdir(),"feynest-watch-plugin-"));try{
  writeWatchFiles(root,dir,configureWatchMetadata(watchConfig()));
  for(const spec of WATCH_TARGETS){const folder=path.join(dir,spec.name),info=plist.parse(readFileSync(path.join(folder,"Info.plist"),"utf8")),ent=plist.parse(readFileSync(path.join(folder,spec.name+".entitlements"),"utf8"));assert.equal(info.CFBundleVersion,"$(CURRENT_PROJECT_VERSION)");assert.equal(info.CFBundleShortVersionString,"$(MARKETING_VERSION)");assert.ok(ent["com.apple.security.application-groups"].includes(WATCH_GROUP));for(const source of spec.sources)assert.ok(readFileSync(path.join(folder,source)).length>0);if(spec.app){assert.equal(info.WKApplication,true);assert.equal(info.WKRunsIndependentlyOfCompanionApp,false);assert.equal(info.WKCompanionAppBundleIdentifier,"com.feynest.mobile");const icons=path.join(folder,"Assets.xcassets/AppIcon.appiconset");assert.deepEqual(readFileSync(path.join(icons,"AppIcon.png")),readFileSync(path.join(root,"assets/icon.png")));const image=JSON.parse(readFileSync(path.join(icons,"Contents.json"),"utf8")).images[0];assert.equal(image.size,"1024x1024");assert.equal(image.platform,"watchos");}else{assert.equal(info.NSExtension.NSExtensionPointIdentifier,"com.apple.widgetkit-extension");}}
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test("watch integration: plugin is registered once, fingerprint retained, and root bridge handles async unmount",()=>{
 const config=JSON.parse(readFileSync("mobile/app/app.json","utf8")).expo;assert.equal(config.plugins.filter(p=>p==="./plugins/withFeynestWatch").length,1);assert.deepEqual(config.runtimeVersion,{policy:"fingerprint"});const root=readFileSync("mobile/app/src/app/_layout.tsx","utf8");assert.equal((root.match(/startWatchBridge\(console.warn\)/g)??[]).length,1);assert.match(root,/if \(disposed\) cleanup\(\)/);assert.match(root,/disposed = true; stop\?\.\(\)/);
});
test("watch native safety: frame index avoids arm64_32 Int overflow and live activity carries clean context",async()=>{
 const stage=readFileSync("mobile/app/targets/watch/CompanionHomeView.swift","utf8");
 assert.doesNotMatch(stage,/Int\(\s*time\s*\*/);
 assert.match(stage,/truncatingRemainder\(dividingBy:/);
 const chatView=readFileSync("mobile/app/targets/watch/AgentMiniChatView.swift","utf8");
 assert.match(chatView,/TextFieldLink\(prompt:/);
 const h=harness();h.s.asks=[];h.s.workdesks[0].threads=[thread("manager"),{...thread("claude-1"),name:"Claude",agent:"claude",lastReply:"The dev app (task-95abc) is running cleanly"}];
 const payloads:Array<Record<string,unknown>>=[];
 const dispose=connectWatchBridge({...h.deps,currentLink:()=>h.link,subscribe:()=>()=>{},subscribeVoice:()=>()=>{},onError:e=>{throw e;},port:{pushSnapshot:async()=>{},addCommandListener:()=>({remove(){}}),claimCommand:async()=>true,acknowledgeCommand:()=>{},startOrUpdateLiveActivity:async json=>{payloads.push(JSON.parse(json));return "active";}}});
 await new Promise(r=>setTimeout(r,1100));dispose();
 assert.ok(payloads.length>=1);
 assert.equal(payloads[0].workdeskName,"Studio");
 assert.equal(payloads[0].agentName,"Claude");
 assert.equal(payloads[0].summary,"The dev app is running cleanly");
});
test("watch accuracy: open idle tabs do not inflate working count or show Stop; background voice_talk reports offline",async()=>{
 const s=state();s.asks=[];
 s.workdesks[0].threads=Array.from({length:16},(_,i)=>({...thread(i===0?"manager":`t${i}`),running:true,busy:false}));
 const snap=buildWatchSnapshot(s,null,now);
 assert.equal(snap.counts.working,0);
 assert.ok(snap.agents.every(a=>a.running===false));
 assert.equal(snap.agents.filter(a=>!a.isManager).every(a=>a.quiet===true),true);
 const h=harness();h.deps.isForeground=()=>false;
 const r=await createWatchRouter(h.deps)({id:"bg-voice",type:"voice_talk",issuedAt:now});
 assert.equal(r.ok,false);assert.equal(r.code,"offline");assert.match(r.message,/Open Feynest on your iPhone/);
 assert.equal(h.calls.length,0);
});

// Build #32 closed at launch, and the wrist said "sent" for taps that did nothing.
test("watch index: React Native is never imported dynamically (importAll reads PushNotificationIOS, a fatal error)",()=>{
 const root="mobile/app/src",files=readdirSync(root,{recursive:true,encoding:"utf8"}).filter(f=>/\.tsx?$/.test(f));assert.ok(files.length>50);
 for(const f of files)assert.doesNotMatch(readFileSync(path.join(root,f),"utf8"),/\bimport\(\s*["']react-native["']/,f);
 assert.doesNotMatch(readFileSync("mobile/app/src/watch/index.ts","utf8").replace(/\/\*[\s\S]*?\*\//g,""),/\bimport\s*\(/);
});
test("router: Talk says what it came to, never sent for a tap that only opened setup or did nothing",async()=>{
 const h=harness();h.deps.isForeground=()=>true;
 h.deps.voice.talk=()=>"setup";let r=await h.send("voice_talk");assert.deepEqual([r.ok,r.code],[false,"handoff"]);assert.match(r.message,/voice setup on your iPhone/);
 h.deps.voice.talk=()=>"unavailable";r=await h.send("voice_talk");assert.deepEqual([r.ok,r.code],[false,"failed"]);
 h.deps.voice.talk=()=>"live";assert.equal((await h.send("voice_talk")).ok,true);
});
test("router: mute before the call has a microphone fails; a live call can be muted and ended from the background",async()=>{
 const h=harness();h.deps.isForeground=()=>true;await h.send("voice_talk");h.deps.isForeground=()=>false;
 assert.equal((await h.send("voice_talk")).ok,true);assert.equal((await h.send("voice_mute")).ok,true);
 h.deps.voice.toggleMute=()=>false;assert.equal((await h.send("voice_mute")).code,"failed");assert.equal((await h.send("voice_end")).ok,true);
});
test("router: an allow, deny, answer or stop that couldn't leave the phone is a failure",async()=>{
 const h=harness();h.link.allowByTap=async()=>false;h.link.deny=()=>false;h.link.answer=()=>false;h.link.stop=()=>false;
 const a={terminalId:"manager",requestId:"a1"};
 for(const r of [await h.send("allow_approval",a),await h.send("deny_approval",a),await h.send("answer_question",{terminalId:"manager",requestId:"q1",answers:{q:["o0"]}}),await h.send("stop",{terminalId:"manager"})]){assert.deepEqual([r.ok,r.code],[false,"failed"]);assert.match(r.message,/Nothing was sent/);}
});
test("router: confirm_on_phone always hands off, even a safe one; a terminal agent's Stop is refused, as the Mac would",async()=>{
 const h=harness();assert.equal((await h.send("confirm_on_phone",{terminalId:"manager",requestId:"a1"})).code,"handoff");assert.deepEqual(h.calls.map(c=>c[0]),["handoff"]);
 h.s.workdesks[0].threads.push({...thread("tty"),chat:false,terminalActivity:"working"});const r=await h.send("stop",{terminalId:"tty"});assert.equal(r.code,"failed");assert.match(r.message,/on your Mac/);assert.equal(h.calls.length,1);
});
/** A bridge whose port and voice the test drives. */
function bridge(over:{push?:(json:string)=>Promise<void>;activity?:()=>Promise<string>}={}){
 const h=harness();h.s.asks=[];const pushed:Array<ReturnType<typeof buildWatchSnapshot>>=[],errors:unknown[]=[],activities:string[]=[];
 const view={live:false,muted:false,phase:"off",caption:null as {text:string}|null,notice:null as string|null};h.deps.voice.getView=()=>({...view});
 let command:(c:unknown)=>void=()=>{},linkChanged=()=>{},voiceChanged=()=>{};
 const dispose=connectWatchBridge({...h.deps,now:()=>Date.now(),currentLink:()=>h.link,subscribe:fn=>{linkChanged=fn;return()=>{};},subscribeVoice:fn=>{voiceChanged=fn;return()=>{};},onError:e=>errors.push(e),port:{
  pushSnapshot:async json=>{await over.push?.(json);pushed.push(JSON.parse(json));},addCommandListener:fn=>{command=fn;return{remove(){}};},claimCommand:async()=>true,acknowledgeCommand:()=>{},
  startOrUpdateLiveActivity:async json=>{activities.push(json);return over.activity?over.activity():"active";}}});
 return {h,view,pushed,errors,activities,dispose,command:(c:unknown)=>command(c),linkChanged:()=>linkChanged(),voiceChanged:()=>voiceChanged()};
}
const wait=(ms:number)=>new Promise(r=>setTimeout(r,ms));
test("bridge: a call's phase reaches the wrist well before the one-second gather; captions wait for it",async()=>{
 const b=bridge();try{
  b.view.live=true;b.view.phase="connecting";b.voiceChanged();await wait(400);assert.equal(b.pushed.length,1);assert.deepEqual([b.pushed[0].companion.live,b.pushed[0].companion.phase],[true,"connecting"]);
  b.view.caption={text:"Hello"};b.voiceChanged();await wait(400);assert.equal(b.pushed.length,1);await wait(900);assert.equal(b.pushed.at(-1)!.companion.caption,"Hello");
 }finally{b.dispose();}
});
test("bridge: a refused Talk still pushes at once, with the notice that explains it",async()=>{
 const b=bridge();try{b.h.deps.voice.talk=()=>{b.view.notice="Finish voice setup on your iPhone";return "setup";};b.command({id:"t",type:"voice_talk",issuedAt:Date.now()});await wait(100);assert.equal(b.pushed.length,1);assert.match(b.pushed[0].companion.notice!,/voice setup/);}finally{b.dispose();}
});
test("bridge: one push at a time, the newest state last",async()=>{
 let open=0,most=0;const b=bridge({push:async()=>{most=Math.max(most,++open);await wait(120);open--;}});try{
  b.command({id:"1",type:"voice_end",issuedAt:Date.now()});await wait(30);b.view.live=true;b.view.phase="listening";b.command({id:"2",type:"voice_talk",issuedAt:Date.now()});await wait(400);
  assert.equal(most,1);assert.equal(b.pushed.length,2);assert.equal(b.pushed[1].companion.phase,"listening");
 }finally{b.dispose();}
});
test("bridge: a failed push is retried, reported once, and doesn't stop the Live Activity; a stuck Live Activity doesn't stop pushes",async()=>{
 let fail=2;const b=bridge({push:async()=>{if(fail-->0)throw new Error("no watch");},activity:()=>new Promise(()=>{})});try{
  b.command({id:"1",type:"voice_end",issuedAt:Date.now()});await wait(100);assert.equal(b.pushed.length,0);assert.equal(b.activities.length,1);
  b.linkChanged();await wait(1200);assert.equal(b.errors.length,1);await wait(4200);assert.equal(b.pushed.length,1);assert.equal(b.errors.length,1);
 }finally{b.dispose();}
});
test("watch home: the active manager's chat is the page under it, and one scroll view keeps the pager's hands off the messages",()=>{
 const read=(f:string)=>readFileSync(`mobile/app/targets/watch/${f}`,"utf8"),home=read("CompanionHomeView.swift"),chat=read("AgentMiniChatView.swift"),models=read("SharedModels.swift");
 assert.match(home,/@State private var page:Page=Page\.home/);assert.match(home,/TabView\(selection:\$page\)\{\s*homePage\.tag\(Page\.home\)/);assert.match(home,/if pose != \.voice \{chatPage\.tag\(Page\.chat\)\}/);assert.match(home,/\.tabViewStyle\(\.verticalPage\)/);
 assert.match(home,/store\.snapshot\.activeChat \{[\s\S]*?AgentMiniChatView\(agent:agent,home:pageHome\)\.id\(agent\.terminalId\)/);assert.match(home,/NoChatView\(/);
 assert.match(models,/var activeChat:Agent\?[\s\S]*?guard macOnline[\s\S]*?\$0\.isManager && \$0\.chat[\s\S]*?\?\? agents\.first\{\$0\.chat\}/);
 // With a sideways ScrollView inside it, swipes from the middle of the messages turned the page.
 assert.equal(chat.match(/\bScrollView\b\s*[({]/g)?.length,1);assert.doesNotMatch(chat,/ScrollView\(\.horizontal/);assert.match(chat,/WrapLayout\(spacing:6\)/);
});
test("watch chat: the mic asks for dictation, the keyboard stays a text field link, and Home's mic still starts the call",()=>{
 const chat=readFileSync("mobile/app/targets/watch/AgentMiniChatView.swift","utf8"),home=readFileSync("mobile/app/targets/watch/CompanionHomeView.swift","utf8");
 assert.match(chat,/presentTextInputController\(withSuggestions:nil,allowedInputMode:\.plain\)/);assert.match(chat,/symbol:"mic\.fill",label:"Dictate a reply"[^\n]*action:dictate/);assert.match(chat,/TextFieldLink\(prompt:/);
 assert.match(home,/symbol:"mic\.fill",label:"Talk",action:startVoice/);
});
test("watch home: she reaches the bottom edge; only the voice pose is feathered",()=>{
 const home=readFileSync("mobile/app/targets/watch/CompanionHomeView.swift","utf8");
 assert.match(home,/full\s*=\s*pose == \.home/);assert.match(home,/Color\.black\.opacity\(full \? 1 : 0\)/);
});

test("Watch chat dock: her whole face shows, and the newest message stops above it", () => {
 const read=(f:string)=>readFileSync(`mobile/app/targets/watch/${f}`,"utf8"),home=read("CompanionHomeView.swift"),chat=read("AgentMiniChatView.swift");
 const mini=home.slice(home.indexOf("struct CompanionMini"),home.indexOf("struct CompanionHomeView"));
 const num=(re:RegExp)=>Number(mini.match(re)?.[1]);
 const tall=num(/orb \? 1\.75 : ([\d.]+)/),middle=num(/orb \? 0\.36 : ([\d.]+)/);
 // Hair starts at y 35 and the neck ends at 215 in the 390-tall frames.
 const at=(y:number)=>0.5+(y/390-middle)*tall;
 assert.ok(at(35)>=0 && at(215)<=1,`the face runs ${at(35)} to ${at(215)} of the circle`);
 assert.ok(Math.abs((at(35)+at(198))/2-0.5)<0.06,"and it's centred");
 assert.ok(Number(chat.match(/dockRoom:CGFloat=(\d+)/)?.[1])>=56);
 assert.match(chat,/Color\.clear\.frame\(height:Self\.dockRoom\)\.id\("bottom"\)/);
 assert.match(chat,/\.overlay\(alignment:\.bottom\)\{dockScrim\}\s*\.ignoresSafeArea\(edges:\.bottom\)/,"the shade starts from the screen's edge");
 assert.match(chat,/\.clear,location:0\).*\.black\.opacity\(0\.92\).*\.black,location/);
 assert.match(chat,/dockScrim:some View \{[\s\S]*?allowsHitTesting\(false\)/);
});

test("Watch questions: every answer is a left-aligned card that can wrap, never a pill", () => {
 const radar=readFileSync("mobile/app/targets/watch/RadarHomeView.swift","utf8");
 const card=radar.slice(radar.indexOf("struct WatchOptionStyle"),radar.indexOf("struct WatchAskCard"));
 assert.match(card,/RoundedRectangle\(cornerRadius:16,style:\.continuous\)/);
 assert.match(card,/size:13,weight:\.medium/);assert.match(card,/multilineTextAlignment\(\.leading\)/);
 assert.match(card,/lineLimit\(5\)\.fixedSize\(horizontal:false,vertical:true\)/);
 assert.doesNotMatch(card,/Capsule|\.blue|\.cyan/);
 assert.equal(radar.match(/label:\{WatchOptionLabel\(text:o(?:ption)?\.label/g)?.length,2,"the quick card and the form");
 assert.match(radar,/TextFieldLink\([\s\S]*?WatchOptionStyle\(selected:!typed\.isEmpty\)/);
 for(const line of radar.split("\n").filter(l=>l.includes("WatchPillStyle"))) assert.match(line,/Allow|Deny|deny_approval|Send answers|lock\.shield|confirm_on_phone|handGestureShortcut|store\.command\(ask\.risky/,line);
});
