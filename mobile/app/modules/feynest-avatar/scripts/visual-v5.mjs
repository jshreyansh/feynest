/** Deterministic real-model motion check: the page's clock is stepped at 60 fps, so
 * every frame is measured and two bundles can be compared frame for frame.
 *   node scripts/visual-v5.mjs [--bundle DIR] [--out DIR] [--trace-only] [--video]  */
import {chromium} from '/Users/openclaw/tacit/node_modules/playwright/index.mjs';
import fs from 'node:fs/promises';import path from 'node:path';import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';
const arg=(n,d)=>{const i=process.argv.indexOf('--'+n);return i<0?d:process.argv[i+1];},has=n=>process.argv.includes('--'+n);
const scratch='/Users/openclaw/.gemini/antigravity-cli/brain/e718889f-2597-4995-ac4f-eae374ece25c/scratch';
const bundle=path.resolve(arg('bundle','ios/Resources')),out=path.resolve(arg('out',scratch+'/vrm-v5-smooth'));await fs.mkdir(out,{recursive:true});
const models={her:'her-minimal.vrm',her2:'her-editorial.vrm',him:'him-streetwear.vrm'},only=arg('model',null),just=arg('scenario',null),FPS=60;
// [seconds, what happens]. 'gesture:x' plays one; anything else is a state.
const scenarios={
 conversation:[[0,'idle'],[4,'listening'],[8,'working'],[10,'speaking'],[17,'listening'],[21,'idle'],[25,null]],
 flips:[[0,'listening'],[2,'speaking'],[2.15,'listening'],[2.3,'speaking'],[2.6,'working'],[2.75,'speaking'],[3.2,'listening'],[3.35,'working'],[3.5,'listening'],[3.6,'speaking'],[5.5,'listening'],[5.75,'speaking'],[8,'idle'],[8.2,'speaking'],[8.3,'idle'],[11,null]],
 gestures:[[0,'idle'],[1.5,'gesture:wave'],[2.6,'speaking'],[5.5,'gesture:nod'],[6,'gesture:nod'],[6.4,'listening'],[9.5,'gesture:shrug'],[10.1,'gesture:wave'],[14,'gesture:spin'],[20,null]],
};
const browser=await chromium.launch({headless:true,channel:'chrome'}),errors=[],summary={};
async function open(who){
 const page=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:1});page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(()=>{
  let seed=7;Math.random=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296;};
  window.__events=[];window.webkit={messageHandlers:{feynestAvatar:{postMessage:e=>window.__events.push(e)}}};
  let queue=new Map(),id=0,now=1000;window.requestAnimationFrame=f=>{queue.set(++id,f);return id;};window.cancelAnimationFrame=i=>queue.delete(i);
  window.__step=ms=>{now+=ms;const q=queue;queue=new Map();for(const f of q.values())f(now);};
 });
 await page.route('https://**/*',async route=>{const u=new URL(route.request().url());try{let data,mime;if(u.host==='models'){data=await fs.readFile(scratch+'/build23-models/'+models[u.pathname.slice(1).split('-')[0]]);mime='model/gltf-binary';}else{const file=path.join(bundle,u.pathname);data=await fs.readFile(file);mime=file.endsWith('.html')?'text/html':file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'application/octet-stream';if(mime==='text/html'||mime==='application/javascript')data=Buffer.from(data.toString().replaceAll('feynest-asset:','https:'));}await route.fulfill({body:data,contentType:mime,headers:{'access-control-allow-origin':'*'}});}catch(e){errors.push(String(e));await route.abort();}});
 await page.goto('https://app/index.html');await page.waitForFunction(()=>window.FeynestAvatar);
 await page.evaluate(async url=>{let done=false;const p=window.FeynestAvatar.loadModel(url).then(()=>{done=true;});while(!done){window.__step(16);await new Promise(r=>setTimeout(r,5));}await p;},'https://models/'+who+'-000000000000.vrm');
 return page;
}
/** Steps `frames`, applying due events, and returns one row per frame. */
const run=(page,from,frames,events)=>page.evaluate(({from,frames,events,FPS})=>{const A=window.FeynestAvatar,rows=[];
 for(let f=from;f<from+frames;f++){const t=f/FPS;for(const [at,what] of events)if(what&&Math.round(at*FPS)===f)what.startsWith('gesture:')?A.triggerGesture(what.slice(8)):A.setState(what);
  // A voice: phrases with syllables and a pause, delivered at 30 Hz as the app does.
  if(f%2===0){const talking=events.filter(e=>e[1]&&!e[1].startsWith('gesture')&&e[0]<=t).at(-1)?.[1]==='speaking',v=talking&&t%2.6<2.1?Math.max(0,.45+.4*Math.sin(t*23)+.15*Math.sin(t*37)):0;A.setAudioLevel(Math.min(1,v));A.setVisemes({aa:v*.6,ih:v*.1,ou:v*.05,ee:v*.2,oh:v*.05});}
  window.__step(1000/FPS);const d=A.getDiagnostics(),r=d.rig,at=(l,n)=>l.find(b=>b.bone===n).position;
  rows.push({t,state:r.state,clip:r.baseClip,gesture:r.gesture,L:at(r.hands,'leftHand'),R:at(r.hands,'rightHand'),FL:at(r.hands,'leftFoot'),FR:at(r.hands,'rightFoot'),head:at(r.landmarks,'head'),chest:at(r.landmarks,'chest'),hips:at(r.landmarks,'hips'),weights:Object.fromEntries(r.actions.filter(a=>a.weight>1e-4).map(a=>[a.name,a.weight])),h:d.metrics.height});}
 return rows;},{from,frames,events,FPS});
const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
function measure(rows){const m={};for(const k of ['L','R','head','hips','FL','FR']){let step=0,stepAt=0,kick=0,kickAt=0;const kicks=[];for(let i=2;i<rows.length;i++){const s=dist(rows[i][k],rows[i-1][k])*100,a=[0,1,2].map(j=>rows[i][k][j]-2*rows[i-1][k][j]+rows[i-2][k][j]),j=Math.hypot(...a)*100;kicks.push(j);if(s>step){step=s;stepAt=rows[i].t;}if(j>kick){kick=j;kickAt=rows[i].t;}}
 m[k]={maxStepCm:+step.toFixed(2),at:+stepAt.toFixed(2),maxKickCm:+kick.toFixed(2),kickAt:+kickAt.toFixed(2),over3mm:kicks.filter(x=>x>.3).length};}
 m.weightSum=[Math.min(...rows.map(r=>Object.values(r.weights).reduce((a,b)=>a+b,0))),Math.max(...rows.map(r=>Object.values(r.weights).reduce((a,b)=>a+b,0)))].map(x=>+x.toFixed(3));return m;}
function posture(rows){const o={};for(const s of ['idle','listening','working','speaking']){const x=rows.filter((r,i)=>r.state===s&&rows[i-90]?.state===s);if(!x.length)continue;const y=x.flatMap(r=>[(r.L[1]-r.hips[1])/r.h,(r.R[1]-r.hips[1])/r.h]),mean=y.reduce((a,b)=>a+b)/y.length;
 const speed=k=>{let d=0,n=0;for(let i=1;i<x.length;i++)if(x[i].t-x[i-1].t<.02){d+=dist(x[i][k],x[i-1][k]);n++;}return +(d/n*FPS*100).toFixed(2);};
 o[s]={handHeightPctOfBody:+(mean*100).toFixed(1),handCmPerS:speed('L'),headCmPerS:speed('head'),hipsCmPerS:speed('hips')};}return o;}
try{for(const who of Object.keys(models)){if(only&&only!==who)continue;summary[who]={};
 for(const [name,events] of Object.entries(scenarios)){if(just&&just!==name)continue;const page=await open(who),total=Math.round(events.at(-1)[0]*FPS);let rows=[];const video=has('video')&&(name==='conversation'||name==='flips'),every=has('trace-only')?0:video?2:name==='conversation'?15:30,dir=out+'/frames-'+who+'-'+name;if(every){await fs.rm(dir,{recursive:true,force:true});await fs.mkdir(dir,{recursive:true});}
  const chunk=every||120;for(let f=0;f<total;f+=chunk){rows.push(...await run(page,f,Math.min(chunk,total-f),events));if(every)await page.screenshot({type:'jpeg',quality:88,path:dir+'/'+String(f/chunk).padStart(4,'0')+'.jpg'});}
  const events_=await page.evaluate(()=>window.__events);assert.equal(events_.filter(e=>e.type==='error').length,0);
  await fs.writeFile(out+'/trace-'+who+'-'+name+'.json',JSON.stringify(rows));summary[who][name]={...measure(rows),...(name==='conversation'?{posture:posture(rows)}:{})};
  if(every){const size=['-vf',video?'scale=390:-2':'scale=195:-1,tile=10x10'];if(video)execFileSync('ffmpeg',['-y','-loglevel','error','-framerate','30','-i',dir+'/%04d.jpg','-c:v','libx264','-pix_fmt','yuv420p','-crf','20',...size,out+'/'+who+'-'+name+'.mp4']);else execFileSync('ffmpeg',['-y','-loglevel','error','-i',dir+'/%04d.jpg',...size,'-frames:v','1',out+'/'+who+'-'+name+'.jpg']);}
  await page.close();}
}
assert.deepEqual(errors,[]);await fs.writeFile(out+'/summary'+(only?'-'+only:'')+(just?'-'+just:'')+'.json',JSON.stringify(summary,null,1));
for(const [who,s] of Object.entries(summary))for(const [n,m] of Object.entries(s))console.log(who,n,Object.entries(m).map(([k,v])=>k+' '+JSON.stringify(v)).join('\n   '));
}finally{await Promise.race([browser.close(),new Promise(r=>setTimeout(r,5000))]);}
// Headless Chrome sometimes never confirms the close; everything is on disk by now.
process.exit(process.exitCode??0);
