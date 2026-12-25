import {chromium} from '/Users/openclaw/tacit/node_modules/playwright/index.mjs';
import fs from 'node:fs/promises';import path from 'node:path';import assert from 'node:assert/strict';
const root=process.cwd(),scratch='/Users/openclaw/.gemini/antigravity-cli/brain/e718889f-2597-4995-ac4f-eae374ece25c/scratch',out=scratch+'/vrm-v4-evidence';await fs.mkdir(out,{recursive:true});
const portraitsOnly=process.argv.includes('--portraits'),groundingOnly=process.argv.includes('--grounding');
const models={her:'her-minimal.vrm',her2:'her-editorial.vrm',him:'him-streetwear.vrm'},manifest=JSON.parse(await fs.readFile(root+'/motion-sources/manifest.json'));
const browser=await chromium.launch({headless:true,channel:'chrome'}),page=await browser.newPage({viewport:{width:390,height:groundingOnly?1300:844},deviceScaleFactor:1}),errors=[],results=[];
page.on('pageerror',e=>errors.push(e.message));await page.addInitScript(()=>{window.__events=[];window.webkit={messageHandlers:{feynestAvatar:{postMessage:e=>window.__events.push(e)}}};});
await page.route('https://**/*',async route=>{const u=new URL(route.request().url());try{let data,mime;if(u.host==='models'){const who=u.pathname.slice(1).split('-')[0];data=await fs.readFile(scratch+'/build23-models/'+models[who]);mime='model/gltf-binary';}else{const file=path.join(root,'ios/Resources',u.pathname);data=await fs.readFile(file);mime=file.endsWith('.html')?'text/html':file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'application/octet-stream';if(mime==='text/html'||mime==='application/javascript')data=Buffer.from(data.toString().replaceAll('feynest-asset:','https:'));}await route.fulfill({body:data,contentType:mime,headers:{'access-control-allow-origin':'*'}});}catch(e){errors.push(String(e));await route.abort();}});
const api=async(method,arg)=>page.evaluate(({method,arg})=>window.FeynestAvatar[method](arg),{method,arg});
async function shot(name){await page.screenshot({path:out+'/'+name+'.png'});const d=await api('getDiagnostics');assert.ok(d.rig.hands.every(b=>b.position.every(Number.isFinite)));results.push({name,...d});return d;}
try{
 await page.goto('https://app/index.html');await page.waitForFunction(()=>window.FeynestAvatar);
 for(const who of Object.keys(models)){
  await api('setState','idle');await api('setFraming','full');await page.setViewportSize({width:390,height:groundingOnly?1300:844});await api('loadModel','https://models/'+who+'-000000000000.vrm');await page.waitForTimeout(800);
  const start=await shot(who+'-idle');console.log(who,JSON.stringify(start.springs));
  if(portraitsOnly){await page.setViewportSize({width:512,height:512});await api('setFraming','portrait');await page.waitForTimeout(1100);await shot(who+'-portrait');continue;}
  if(groundingOnly){await page.setViewportSize({width:390,height:1300});await page.waitForTimeout(1000);const fixed=(await api('getDiagnostics')).camera;for(const state of ['idle','speaking']){await api('setState',state);await page.waitForTimeout(900);const d=await shot(who+'-grounding-'+state);assert.deepEqual(d.camera,fixed);const gap=Math.min(...d.rig.hands.filter(b=>b.bone.includes('Foot')).map(b=>b.position[1]))-d.metrics.ankleClearance-d.metrics.feet;assert.ok(Math.abs(gap)<.025,'Support ankle gap '+gap);}await api('setState','idle');await api('triggerGesture','dance');await page.waitForTimeout(1800);await shot(who+'-grounding-dance');continue;}
  // No state or gesture may change the full camera transform or studio pool.
  for(const state of ['listening','working','speaking','confirming','idle']){await api('setState',state);await page.waitForTimeout(650);const d=await shot(who+'-stable-'+state);assert.deepEqual(d.camera,start.camera);assert.deepEqual(d.pool,start.pool);}
  await api('setState','speaking');
  for(const clip of ['speaking','speaking_b']){
   await page.waitForFunction(c=>window.FeynestAvatar.getDiagnostics().rig.baseClip===c,clip,{timeout:16000});await page.waitForTimeout(700);
   for(let i=1;i<=6;i++){await page.evaluate(()=>{window.FeynestAvatar.setAudioLevel(.5);window.FeynestAvatar.setVisemes({aa:.4,ih:.1,ou:.05,ee:.2,oh:.05});});await page.waitForTimeout(430);const d=await shot(who+'-'+clip+'-'+i);assert.deepEqual(d.camera,start.camera);const head=d.rig.landmarks.find(b=>b.bone==='head').position;for(const hand of d.rig.hands.filter(b=>b.bone.includes('Hand')))assert.ok(hand.position[1]<head[1]-.10,'Calm hand above shoulder/face');}
  }
  await api('setState','idle');await page.waitForTimeout(700);
  for(const gesture of ['wave','spin','dance','dance','dance']){
   await api('triggerGesture',gesture);const g=(await api('getDiagnostics')).rig.gesture;const duration=manifest.clips[g].duration;
   for(let i=1;i<=3;i++){await page.waitForTimeout(duration*240);const d=await shot(who+'-'+g+'-'+i);assert.deepEqual(d.camera,start.camera);assert.deepEqual(d.pool,start.pool);assert.ok(Math.abs(d.rig.hipsPosition[0])<.03&&Math.abs(d.rig.hipsPosition[2])<.03);}
   await page.waitForTimeout(duration*280+500);
  }
  // Portraits and moving closeups rendered directly, without touching app assets.
  await api('setState','idle');await page.setViewportSize({width:512,height:512});await api('setFraming','portrait');await page.waitForTimeout(1100);await shot(who+'-portrait');
  if(who==='her'){
   for(const state of ['idle','speaking']){await api('setState',state);for(let i=1;i<=3;i++){await page.waitForTimeout(500);await shot('her-hair-'+state+'-'+i);}}
   await api('setState','idle');
   for(const gesture of ['wave','spin','dance','dance','dance']){await api('triggerGesture',gesture);const g=(await api('getDiagnostics')).rig.gesture,duration=manifest.clips[g].duration;for(let i=1;i<=3;i++){await page.waitForTimeout(duration*240);await shot('her-hair-'+g+'-'+i);}await page.waitForTimeout(duration*280+500);}
  }
 }
 assert.deepEqual(errors,[]);const events=await page.evaluate(()=>window.__events);assert.equal(events.filter(e=>e.type==='error').length,0);await fs.writeFile(out+(portraitsOnly?'/portraits-results.json':groundingOnly?'/grounding-results.json':'/browser-results.json'),JSON.stringify({errors,events,models,results},null,2));console.log('PASS '+results.length+' real-model captures '+out);
}finally{await browser.close();}
