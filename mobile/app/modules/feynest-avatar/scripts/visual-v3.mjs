import {chromium} from '/Users/openclaw/tacit/node_modules/playwright/index.mjs';
import fs from 'node:fs/promises';import path from 'node:path';import assert from 'node:assert/strict';
const root=process.cwd(),scratch='/Users/openclaw/.gemini/antigravity-cli/brain/e718889f-2597-4995-ac4f-eae374ece25c/scratch',out=scratch+'/vrm-v3-mocap-evidence';await fs.mkdir(out,{recursive:true});
const speakingOnly=process.argv.includes('--speaking-only'),thinkOnly=process.argv.includes('--think-only');
const manifest=JSON.parse(await fs.readFile(root+'/motion-sources/manifest.json'));
const browser=await chromium.launch({headless:true,channel:'chrome'}),page=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:1}),errors=[],events=[],results=[];
page.on('pageerror',e=>errors.push(e.message));
await page.addInitScript(()=>{window.__events=[];window.webkit={messageHandlers:{feynestAvatar:{postMessage:e=>window.__events.push(e)}}};});
// Test-only transport adapter. Production continues to require native-verified
// custom scheme URLs. Fixtures never enter the app resources or model cache.
function fixture(data,scale,pbr){const jsonLength=data.readUInt32LE(12),j=JSON.parse(data.subarray(20,20+jsonLength)),bin=data.subarray(28+jsonLength);const scene=j.scenes[j.scene??0],node=j.nodes.length;j.nodes.push({name:'HeightTestRoot',scale:[scale,scale,scale],children:scene.nodes});scene.nodes=[node];if(pbr){for(const m of j.extensions?.VRM?.materialProperties??[])m.shader='VRM_USE_GLTFSHADER';for(const m of j.materials??[]){delete m.extensions?.VRMC_materials_mtoon;delete m.extensions?.KHR_materials_unlit;m.pbrMetallicRoughness??={};m.pbrMetallicRoughness.metallicFactor=0;m.pbrMetallicRoughness.roughnessFactor=.65;}j.extensionsUsed=(j.extensionsUsed??[]).filter(n=>!['VRMC_materials_mtoon','KHR_materials_unlit'].includes(n));}
 let json=Buffer.from(JSON.stringify(j));json=Buffer.concat([json,Buffer.alloc((4-json.length%4)%4,32)]);const h=Buffer.alloc(12),jh=Buffer.alloc(8),bh=Buffer.alloc(8);h.writeUInt32LE(0x46546c67);h.writeUInt32LE(2,4);h.writeUInt32LE(28+json.length+bin.length,8);jh.writeUInt32LE(json.length);jh.writeUInt32LE(0x4e4f534a,4);bh.writeUInt32LE(bin.length);bh.writeUInt32LE(0x004e4942,4);return Buffer.concat([h,jh,json,bh,bin]);}
let testScale=1,testPBR=false;
await page.route('https://**/*',async route=>{const u=new URL(route.request().url());try{let data,mime;if(u.host==='models'){data=await fs.readFile(scratch+'/vrm-companion-stage/models/'+(u.pathname.startsWith('/him-')?'him':'her')+'.vrm');if(testScale!==1||testPBR)data=fixture(data,testScale,testPBR);mime='model/gltf-binary';}else{const file=path.join(root,'ios/Resources',u.pathname);data=await fs.readFile(file);mime=file.endsWith('.html')?'text/html':file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'application/octet-stream';if(mime==='text/html'||mime==='application/javascript')data=Buffer.from(data.toString().replaceAll('feynest-asset:','https:'));}await route.fulfill({body:data,contentType:mime,headers:{'access-control-allow-origin':'*'}});}catch(e){errors.push(String(e));await route.abort();}});
try{
await page.goto('https://app/index.html');await page.waitForFunction(()=>window.FeynestAvatar);
const api=async(method,arg)=>page.evaluate(({method,arg})=>window.FeynestAvatar[method](arg),{method,arg});
const capture=async(name)=>{await page.screenshot({path:out+'/'+name+'.png'});const d=await api('getDiagnostics');assert.ok(d.rig.hands.every(b=>b.position.every(Number.isFinite)));results.push({name,...d});};
for(const who of ['her','him']){
 await api('loadModel','https://models/'+who+'-000000000000.vrm');await page.waitForTimeout(600);
 for(const frame of ['full','half','portrait']){await page.setViewportSize(frame==='half'?{width:390,height:490}:frame==='portrait'?{width:512,height:512}:{width:390,height:844});await api('setFraming',frame);await page.waitForTimeout(900);await capture(who+'-'+frame);}
 await page.setViewportSize({width:390,height:844});await api('setFraming','full');
 if(thinkOnly){await api('setState','idle');await api('triggerGesture','think');for(let i=1;i<=3;i++){await page.waitForTimeout(manifest.clips.think.duration*250);await capture(who+'-think-'+i);}await page.waitForTimeout(manifest.clips.think.duration*250+500);assert.equal((await api('getDiagnostics')).rig.gesture,null);continue;}
 if(speakingOnly){await api('setState','speaking');for(let i=1;i<=6;i++){await page.waitForTimeout(500);await page.evaluate(()=>window.FeynestAvatar.setAudioLevel(.7));await capture(who+'-speaking-final-'+i);const d=await api('getDiagnostics');for(const hand of d.rig.hands.filter(b=>b.bone.includes('Hand'))){const x=(hand.position[0]-d.camera[0])/((d.camera[2]-hand.position[2])*Math.tan(d.cameraFov*Math.PI/360)*(390/844));assert.ok(Math.abs(x)<.96,who+' speaking wrist clipped '+x);}}continue;}
 // Every gesture gets three poses, plus an assertion that it returns to idle.
 for(const gesture of ['wave','spin','dance','nod','bow','celebrate','shrug','think']){
  await api('setState','idle');await api('triggerGesture',gesture);let elapsed=0;for(const [i,fraction]of [.25,.5,.75].entries()){const at=manifest.clips[gesture].duration*fraction;await page.waitForTimeout(Math.max(0,(at-elapsed)*1000));elapsed=at;await capture(who+'-'+gesture+'-'+(i+1));if(i===1)await page.screenshot({path:out+'/'+(who==='her'?'':who+'-')+gesture+'.png'});}
  await page.waitForTimeout((manifest.clips[gesture].duration-elapsed+.55)*1000);const d=await api('getDiagnostics');assert.equal(d.rig.gesture,null);assert.equal(d.rig.state,'idle');
 }
 for(const state of ['idle','listening','working','speaking','confirming']){await api('setState',state);await page.waitForTimeout(700);for(let i=1;i<=3;i++){if(state==='speaking')await page.evaluate(()=>{window.FeynestAvatar.setAudioLevel(.75);window.FeynestAvatar.setVisemes({aa:.65,ih:.05,ou:0,ee:.15,oh:.15});});await page.waitForTimeout(120);await capture(who+'-'+state+'-'+i);if(i===2)await page.screenshot({path:out+'/'+(who==='her'?'':who+'-')+state+'.png'});await page.waitForTimeout(650);}}
 // Allow the automatic alternates to run and capture their actual selected action.
 for(const state of ['idle','speaking']){await api('setState',state);await page.waitForFunction(s=>window.FeynestAvatar.getDiagnostics().rig.baseClip===s+'_b',state,{timeout:16000});await page.waitForTimeout(900);await capture(who+'-'+state+'_b');}
}
// Test two real height bounds and the MeshStandardMaterial lighting path, without
// claiming these synthetic fixtures are the still-pending Avaturn/VRoid assets.
if(!speakingOnly&&!thinkOnly)for(const [slug,height,pbr]of [['her2',1.55,false],['pbr-test',1.9,true]]){
 testScale=1;testPBR=pbr;await api('loadModel','https://models/'+slug+'-000000000000.vrm');const base=await api('getDiagnostics');testScale=height/base.metrics.height;await api('loadModel','https://models/'+slug+'-000000000000.vrm');
 for(const frame of ['full','half','portrait']){await page.setViewportSize(frame==='half'?{width:390,height:490}:frame==='portrait'?{width:512,height:512}:{width:390,height:844});await api('setFraming',frame);await page.waitForTimeout(1000);await capture(slug+'-'+frame);const d=await api('getDiagnostics');assert.ok(Math.abs(d.metrics.height-height)<.002);if(pbr)assert.ok(d.materials.pbr>0);}
}
// Mid-gesture state change, gesture interruption, minimization and recovery.
if(!speakingOnly&&!thinkOnly){await api('setState','speaking');await api('triggerGesture','dance');await page.waitForTimeout(400);await api('setState','listening');await api('triggerGesture','wave');await page.waitForTimeout(3000);assert.equal((await api('getDiagnostics')).rig.state,'listening');await api('setPaused',true);assert.equal((await api('getDiagnostics')).scheduled,false);await api('setPaused',false);await page.waitForTimeout(200);assert.equal((await api('getDiagnostics')).scheduled,true);
}
events.push(...await page.evaluate(()=>window.__events));assert.equal(events.filter(e=>e.type==='error').length,0);assert.equal(errors.length,0);
await fs.writeFile(out+(speakingOnly?'/browser-speaking-results.json':thinkOnly?'/browser-think-results.json':'/browser-results.json'),JSON.stringify({errors,events,results,limitations:['Chrome software rendering is not an iPhone 60fps measurement.','Her2 and Avaturn final files not present: height/PBR fixtures are explicitly synthetic.']},null,2));console.log('PASS '+results.length+' pose/framing captures; no runtime errors; '+out);
}finally{await browser.close();}
