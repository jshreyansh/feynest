// The companion must move like one body: no state, gesture or tool flip may move a hand in a single frame.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';import {VRMAnimationLoaderPlugin} from '@pixiv/three-vrm-animation';
import {softLimit,solveLimb} from '../web-src/calm-arms.js';import {softMin,spring,still} from '../web-src/motion.js';
let reduced=false;globalThis.matchMedia=()=>({matches:reduced});globalThis.self??=globalThis;
const {CLIPS,CompanionRig,SPEECH_HOLD}=await import('../web-src/companion-rig.js');
const loader=new GLTFLoader();loader.register(p=>new VRMAnimationLoaderPlugin(p));const clips=new Map();
for(const n of CLIPS){const b=fs.readFileSync(new URL('../ios/Resources/animations/'+n+'.vrma',import.meta.url));clips.set(n,(await loader.parseAsync(b.buffer.slice(b.byteOffset,b.byteOffset+b.length),'')).userData.vrmAnimations[0]);}
const V=()=>new T.Vector3(),FPS=60,camera=new T.PerspectiveCamera();camera.position.set(0,1.4,3);
/** A plain skeleton with the clips' own proportions. */
function person({calm=false}={}){
 reduced=calm;const b=fs.readFileSync(new URL('../ios/Resources/animations/idle.vrma',import.meta.url)),j=JSON.parse(b.subarray(20,20+b.readUInt32LE(12)));
 const bones=new Map(j.nodes.map(n=>{const o=new T.Bone();o.name=n.name;o.position.fromArray(n.translation);return[n.name,o];}));for(const n of j.nodes)for(const c of n.children??[])bones.get(n.name).add(bones.get(j.nodes[c].name));
 const scene=new T.Group();scene.add(bones.get('hips'));scene.updateMatrixWorld(true);const ankle=bones.get('leftFoot').getWorldPosition(V()).y;scene.userData.studioMetrics={height:1.7,feet:0,ankleClearance:.07};bones.get('hips').position.y+=.07-ankle;scene.updateMatrixWorld(true);
 const face={},vrm={scene,meta:{metaVersion:'1'},humanoid:{getNormalizedBoneNode:n=>bones.get(n)??null,getRawBoneNode:n=>bones.get(n)??null,normalizedRestPose:{hips:{position:[0,1,0]}},update(){}},expressionManager:{setValue(n,x){face[n]=x;},getValue:n=>face[n]??0,getExpressionTrackName:()=>null,update(){}},update(){scene.updateMatrixWorld(true);}};
 const rig=new CompanionRig(vrm,clips);rig.update(0,camera);return {rig,bones,face,at:n=>bones.get(n).getWorldPosition(V())};
}
/** Plays `events` ([second, fn]) and returns the worst one-frame change of speed per bone, in cm. */
function play(p,seconds,events,each){
 const track=Object.fromEntries(['leftHand','rightHand','head','hips'].map(n=>[n,[]])),worst={};
 for(let f=0;f<seconds*FPS;f++){for(const [at,go]of events)if(Math.round(at*FPS)===f)go(p.rig);if(p.rig.state==='speaking')p.rig.setAudioLevel(.5+.4*Math.sin(f*.4));p.rig.update(1/FPS,camera);p.bones.get('hips').updateWorldMatrix(true,true);
  const sum=p.rig.snapshot().actions.reduce((a,x)=>a+x.weight,0);assert.ok(Math.abs(sum-1)<1e-6,`clip weights sum to ${sum} at ${f/FPS}s, which lets the T-pose through`);
  for(const n in track){const t=track[n];t.push(p.at(n));if(t.length>2){const [a,b,c]=t.slice(-3);worst[n]=Math.max(worst[n]??0,c.clone().addScaledVector(b,-2).add(a).length()*100);}}each?.(f/FPS,p);}
 return worst;
}
const state=s=>r=>r.setState(s),gesture=g=>r=>r.triggerGesture(g);
test('hands never jump when it starts, stops or is cut off speaking',()=>{const worst=play(person(),16,[[1,state('listening')],[2,state('speaking')],[5,state('listening')],[7,state('speaking')],[7.15,state('working')],[7.3,state('speaking')],[7.4,state('listening')],[7.5,state('working')],[7.6,state('idle')],[7.7,state('speaking')],[11,state('idle')]]);for(const [n,cm]of Object.entries(worst))assert.ok(cm<.3,`${n} kicks ${cm.toFixed(2)}cm in one frame`);});
test('gestures blend in and out, over each other and over themselves',()=>{
 // Blending is ours and must be soft. Once one clip fully owns the body the speed is the performer's, so that only has a sanity limit.
 const p=person(),last={},blend={},captured={};
 play(p,14,[[1,gesture('nod')],[1.6,gesture('nod')],[1.7,gesture('nod')],[2.2,state('speaking')],[5,gesture('shrug')],[5.4,gesture('bow')],[9,gesture('dance')],[9.5,state('idle')]],()=>{
  const owned=p.rig.snapshot().actions.some(a=>a.weight>.99&&!a.name?.startsWith('idle')),into=owned?captured:blend;
  for(const n of ['leftHand','rightHand','head','hips']){const h=last[n]??=[];h.push(p.at(n));if(h.length>3)h.shift();if(h.length===3)into[n]=Math.max(into[n]??0,h[2].clone().addScaledVector(h[1],-2).add(h[0]).length()*100);}});
 assert.ok(Object.keys(captured).length,'the dance never took over');
 for(const [n,cm]of Object.entries(blend))assert.ok(cm<1.2,`${n} kicks ${cm.toFixed(2)}cm while blending`);
 for(const [n,cm]of Object.entries(captured))assert.ok(cm<2,`${n} kicks ${cm.toFixed(2)}cm inside a clip`);
 console.log('blend',JSON.stringify(blend),'captured',JSON.stringify(captured));
});
test('speaking eases in over 0.6 to 1.1s and hands stay low',()=>{const p=person(),y=[];play(p,8,[[2,state('speaking')]],t=>{if(t>=2)y.push(p.rig.speechMix);assert.ok(p.at('rightHand').y<p.at('head').y-.35);});const settled=y.at(-1),ninety=y.findIndex(x=>x>=.9*.66)/FPS;assert.ok(settled>.6&&settled<.9);assert.ok(ninety>.6&&ninety<1.1,`took ${ninety}s`);});
test('a breath between sentences does not drop the hands',()=>{const p=person();play(p,6,[[0,state('speaking')],[4,state('listening')],[4+SPEECH_HOLD-.1,state('speaking')]],t=>{if(t>3)assert.ok(p.rig.speechMix>.6);});});
test('standing is alive, both hands included, and feet stay planted',()=>{for(const s of ['idle','listening']){const p=person(),seen={leftHand:[],rightHand:[],head:[],hips:[]};play(p,14,[[0,state(s)]],t=>{if(t>1)for(const n in seen)seen[n].push(p.at(n));assert.ok(Math.min(p.at('leftFoot').y,p.at('rightFoot').y)>.05);});for(const [n,l]of Object.entries(seen)){const box=new T.Box3().setFromPoints(l).getSize(V()).length()*100;assert.ok(box>1.2,`${s} ${n} only moved ${box.toFixed(1)}cm`);assert.ok(box<25);}}});
test('layers never build up on themselves',()=>{const p=person();play(p,120,[]);for(const [n,b]of p.bones)if(!/hips/.test(n))assert.ok(b.quaternion.toArray().every(Number.isFinite));assert.ok(p.at('head').y>1.2&&Math.abs(p.at('head').x)<.15);assert.ok(Math.abs(p.at('leftHand').y-p.at('rightHand').y)<.25);});
test('Reduce Motion holds a still pose per state',()=>{const p=person({calm:true});p.rig.setState('listening');p.rig.update(1/60,camera);const a=p.at('leftHand');for(let i=0;i<300;i++)p.rig.update(1/60,camera);assert.ok(p.at('leftHand').distanceTo(a)<1e-6);reduced=false;});
test('standing loops keep their speed over the seam',()=>{for(const n of ['idle','idle_b','listening','working','speaking','speaking_b']){const p=person();p.rig.mixer.stopAllAction();const a=p.rig.actions.get(n);a.reset().setEffectiveWeight(1).setEffectiveTimeScale(1).play();const d=a.getClip().duration,h=1/30,at=t=>{p.rig.mixer.setTime(t);p.bones.get('hips').updateWorldMatrix(true,true);return p.at('rightHand');};const before=at(d-1e-4).sub(at(d-h-1e-4)),after=at(d+h).sub(at(d));assert.ok(before.distanceTo(after)*100<.25,`${n} hitches ${(before.distanceTo(after)*100).toFixed(2)}cm`);}});
test('springs keep their sum and speed; soft limits have no corner',()=>{const a=still(1),b=still(0);for(let i=0;i<200;i++){const on=i%23<11;spring(a,on?1:0,5,1/60);spring(b,on?0:1,5,1/60);assert.ok(Math.abs(a.x+b.x-1)<1e-9);}for(let x=0,last=0;x<2;x+=.01){const y=softLimit(x,1,.2);assert.ok(y<=1&&y>=last&&y-last<=.01+1e-9);last=y;}assert.equal(softMin(1,2,.1),1);assert.ok(softMin(1,1,.1)<1);});
test('a limb already on target is left alone',()=>{const p=person(),l=['leftUpperArm','leftLowerArm','leftHand'].map(n=>p.bones.get(n)),was=l.map(b=>b.getWorldPosition(V()));solveLimb(...l,was[2].clone(),V(),.9999);l.forEach((b,i)=>assert.ok(b.getWorldPosition(V()).distanceTo(was[i])<.002));});
