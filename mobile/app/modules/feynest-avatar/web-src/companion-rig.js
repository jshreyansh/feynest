import * as THREE from 'three';
import {guardSpeakingArms} from './calm-arms.js';
import {IdleLife} from './idle-life.js';
import {softMin,spring,still} from './motion.js';
import {createVRMAnimationClip} from '@pixiv/three-vrm-animation';
export const STATES=Object.freeze(['idle','listening','working','speaking','confirming']);
export const GESTURES=Object.freeze(['wave','spin','dance','nod','bow','celebrate','shrug','think']);
export const DANCES=Object.freeze(['dance','dance_2','dance_3']);
export const CLIPS=Object.freeze([...STATES,...GESTURES,'idle_b','speaking_b',...DANCES.slice(1)]);
export const VOWELS=Object.freeze(['aa','ih','ou','ee','oh']);
/** Blend speeds (critically damped, rad/s): 90% of the way takes 3.9/omega seconds. */
export const OMEGA=Object.freeze({state:5,variant:3,gestureIn:8.5,gestureOut:6.5});
/** Speech has gaps. The body waits this long after the last word before it settles. */
export const SPEECH_HOLD=.5;
const GESTURE_TAIL=.6,LOOPS=[...STATES,'idle_b','speaking_b'];
export function clampLevel(value){if(typeof value!=='number'||!Number.isFinite(value))throw new TypeError('Audio level must be a finite number');return THREE.MathUtils.clamp(value,0,1);}
export function damp(current,target,dt,tau){return current+(target-current)*(1-Math.exp(-dt/tau));}
export class CompanionRig{
 constructor(vrm,animations){
  this.vrm=vrm;this.mixer=new THREE.AnimationMixer(vrm.scene);this.actions=new Map();this.reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
  this.state='idle';this.bodyState='idle';this.spokeAt=-Infinity;this.variant=false;this.gesture=null;this.voice=null;this.danceIndex=0;this.nextVariant=9;
  this.time=0;this.stateTime=0;this.started=false;this.level=0;this.audioTarget=0;this.audioAt=-Infinity;this.energy=0;
  this.nextBlink=2.3+Math.random()*2;this.blinkAt=-100;this.nextGaze=0;this.gaze=new THREE.Vector3();this.gazeGoal=new THREE.Vector3();this.target=new THREE.Object3D();
  this.vowels=Object.fromEntries(VOWELS.map(v=>[v,0]));this.explicitVisemes=null;this.captured=new Map();this.euler=new THREE.Euler();this.q=new THREE.Quaternion();
  this.life=new IdleLife();this.ease={work:still(),think:still(),relaxed:still(.06),happy:still(.035)};this.omega=OMEGA.state;
  // A body authored facing -z (VRM 0) needs pitch and roll mirrored; yaw is the same.
  this.flip=vrm.meta?.metaVersion==='0'?-1:1;
  for(const [name,animation] of animations){const clip=createVRMAnimationClip(animation,vrm);clip.name=name;this.addAction(name,clip);
   // One action can't fade into itself, so a repeated gesture has a second one to fade to.
   if(!LOOPS.includes(name)){const again=clip.clone();again.name=name+'#2';this.addAction(again.name,again);}}
  this.mix=new Map([...this.actions.keys()].map(n=>[n,still()]));
  // Standing clips run all the time and are only turned up and down. Nothing restarts
  // them, so no state change can jump to a clip's first frame.
  for(const n of LOOPS)this.actions.get(n)?.setEffectiveWeight(0).play();
  if(vrm.lookAt)vrm.lookAt.target=this.target;
 }
 addAction(name,clip){const action=this.mixer.clipAction(clip);if(!LOOPS.includes(name)){action.setLoop(THREE.LoopOnce,1);action.clampWhenFinished=true;}this.actions.set(name,action);}
 get baseClip(){return this.variant&&(this.bodyState==='idle'||this.bodyState==='speaking')?this.bodyState+'_b':this.bodyState;}
 triggerGesture(name){
  if(!GESTURES.includes(name))throw new RangeError('Invalid gesture');if(name==='dance')name=DANCES[this.danceIndex++%DANCES.length];
  const free=[name,name+'#2'].sort((a,b)=>this.mix.get(a).x-this.mix.get(b).x)[0];
  // Both still showing: let the newer one play on rather than cut it off.
  if(this.mix.get(free).x>.02&&!this.reduced)return;
  this.actions.get(free).reset().setEffectiveWeight(Math.max(0,this.mix.get(free).x)).play();
  this.gesture=name;this.voice=free;this.gestureLeft=this.actions.get(free).getClip().duration;this.omega=OMEGA.gestureIn;
 }
 setState(state){
  if(!STATES.includes(state))throw new RangeError(`Unknown companion state: ${state}`);if(state===this.state)return;
  if(this.state==='speaking')this.spokeAt=this.time;
  this.state=state;this.stateTime=0;if(state!=='speaking'){this.audioTarget=0;this.explicitVisemes=null;}
 }
 setAudioLevel(value){this.audioTarget=clampLevel(value);this.audioAt=this.time;}
 setVisemes(weights){if(!weights||typeof weights!=='object')throw new TypeError('Expected vowel weights');this.explicitVisemes=Object.fromEntries(VOWELS.map(v=>[v,clampLevel(weights[v]??0)]));this.audioAt=this.time;}
 /** What every clip should weigh now. Always sums to 1. */
 targets(){
  if(this.gesture)return {[this.voice]:1};
  // Talking is a standing person who talks: part of the quiet stance stays in, more of it when the voice is soft.
  if(this.bodyState==='speaking'){const talk=.66+.20*this.energy;return {[this.baseClip]:talk,listening:1-talk};}
  return {[this.baseClip]:1};
 }
 blend(dt){
  const goal=this.targets(),snap=!this.started||this.reduced;let sum=0;this.started=true;
  for(const [n,s] of this.mix){if(snap){s.x=goal[n]??0;s.v=0;}else spring(s,goal[n]??0,this.omega,dt);
   // A gesture that has faded out leaves before the total is taken, so the rest still add up to 1.
   if(!LOOPS.includes(n)&&!goal[n]&&s.x<.0005){s.x=0;s.v=0;}sum+=Math.max(0,s.x);}
  let gesture=0,speech=0;
  for(const [n,s] of this.mix){const action=this.actions.get(n),loop=LOOPS.includes(n);
   if(!loop&&!goal[n]&&s.x===0){if(action.isScheduled())action.stop();continue;}
   const w=Math.max(0,s.x)/sum;action.setEffectiveWeight(w);if(!loop)gesture+=w;else if(n.startsWith('speaking'))speech+=w;}
  this.gestureMix=Math.min(1,gesture);this.speechMix=Math.min(1,speech);
 }
 /** Remembers a bone as the mixer left it, once a frame, before anything edits it. The
  * mixer skips writing values that haven't changed, so an edit left in place would build up. */
 keep(bone){if(!this.captured.has(bone))this.captured.set(bone,{q:bone.quaternion.clone(),p:bone.position.clone()});}
 layer(name,x=0,y=0,z=0,parentSpace=false){const bone=this.vrm.humanoid.getNormalizedBoneNode(name);if(!bone)return;this.keep(bone);this.q.setFromEuler(this.euler.set(x*this.flip,y,z*this.flip));if(parentSpace)bone.quaternion.premultiply(this.q);else bone.quaternion.multiply(this.q);}
 update(dt,camera){
  for(const [bone,was] of this.captured){bone.quaternion.copy(was.q);bone.position.copy(was.p);}this.captured.clear();
  this.time+=dt;this.stateTime+=dt;const t=this.time,working=this.state==='working',talk=this.state==='speaking';
  if(this.gesture){this.gestureLeft-=dt;if(this.gestureLeft<=GESTURE_TAIL){this.gesture=null;this.voice=null;this.omega=OMEGA.gestureOut;this.bodyState=this.state;}}
  if(this.bodyState!==this.state&&(!this.started||this.bodyState!=='speaking'||t-this.spokeAt>=SPEECH_HOLD)){this.bodyState=this.state;this.variant=false;this.nextVariant=t+8+Math.random()*5;if(!this.gesture)this.omega=OMEGA.state;}
  if(!this.gesture&&!this.reduced&&t>this.nextVariant&&['idle','speaking'].includes(this.bodyState)){this.variant=!this.variant;this.nextVariant=t+8+Math.random()*5;this.omega=OMEGA.variant;}
  const fresh=t-this.audioAt<.25,target=talk&&fresh?this.audioTarget:0;this.level=damp(this.level,target,dt,target>this.level?.035:.09);
  // Syllables move the mouth; the body only follows how lively the last second was.
  const lively=Math.min(1,this.level*1.4);this.energy=damp(this.energy,lively,dt,lively>this.energy?.7:1.3);
  this.blend(dt);for(const n of ['speaking','speaking_b'])this.actions.get(n)?.setEffectiveTimeScale(.82+.18*this.energy);
  this.mixer.update(this.reduced?0:dt);
  const amount=(this.reduced?0:1)*(1-this.gestureMix),mood={amount,talk:this.speechMix,attend:Math.max(0,this.mix.get('listening').x)*(1-this.speechMix),energy:this.energy};
  const humanoid=this.vrm.humanoid,hips=humanoid.getNormalizedBoneNode('hips'),metrics=this.vrm.scene.userData.studioMetrics;
  this.life.step(this.reduced?0:dt,t,mood);
  if(hips&&metrics){
   for(const n of ['hips','leftUpperLeg','leftLowerLeg','leftFoot','rightUpperLeg','rightLowerLeg','rightFoot','leftUpperArm','leftLowerArm','rightUpperArm','rightLowerArm']){const b=humanoid.getNormalizedBoneNode(n);if(b)this.keep(b);}
   const scale=humanoid.normalizedRestPose.hips.position[1];hips.position.x=THREE.MathUtils.clamp(hips.position.x,-.025*scale,.025*scale);hips.position.z=THREE.MathUtils.clamp(hips.position.z,-.025*scale,.025*scale);hips.updateWorldMatrix(true,true);
   // Ground the lowest support ankle; retain the captured relative foot lift.
   const [left,right]=['leftFoot','rightFoot'].map(n=>humanoid.getNormalizedBoneNode(n).getWorldPosition(new THREE.Vector3()).y);
   const ankleClearance=metrics.ankleClearance??0.06*metrics.height,lowest=softMin(left,right,.012*metrics.height)-ankleClearance;
   hips.position.y+=(metrics.feet-lowest)/hips.parent.getWorldScale(new THREE.Vector3()).y;hips.updateWorldMatrix(true,true);
   this.life.lower(humanoid,metrics.height,t,mood,this.flip);
  }
  this.life.upper(this.layer.bind(this),t,mood);
  const face=(n,x,omega=6)=>this.reduced?x:spring(this.ease[n],x,omega,dt);
  // Small authored attention layer over standing capture; never reseat the body.
  const work=face('work',working&&!this.gesture?1:0,5);this.layer('head',(this.reduced?0:.055)*work,-(this.reduced?0:.04)*work,0);
  if(hips&&metrics)guardSpeakingArms(humanoid,metrics.height,this.speechMix);
  if(!this.reduced&&t>=this.nextBlink){this.blinkAt=t;this.nextBlink=t+2.7+Math.random()*3.8;if(Math.random()<.14)this.nextBlink=t+.32;}
  const bt=t-this.blinkAt,blink=bt<.085?bt/.085:bt<.21?1-(bt-.085)/.125:0;
  const em=this.vrm.expressionManager;em?.setValue('blink',Math.max(0,blink));
  em?.setValue('relaxed',face('relaxed',talk?.12:this.state==='listening'?.15:.06));em?.setValue('happy',face('happy',this.gesture?.3:talk?.12:.035));
  if(!this.reduced&&t>this.nextGaze){this.nextGaze=t+1.3+Math.random()*2.8;this.gazeGoal.set((Math.random()-.5)*.07,(Math.random()-.5)*.03,0);}
  this.gaze.lerp(this.gazeGoal,1-Math.exp(-dt*9));this.target.position.copy(camera.position).add(this.gaze);
  this.target.position.x-=.20*work;this.target.position.y+=.18*face('think',this.gesture==='think'?1:0)-.12*work;
  // RMS alone has no phoneme identity. Smooth vowel cycling is a heuristic demo;
  // setVisemes accepts actual external phoneme weights without changing the API.
  const phase=t*5.2,index=Math.floor(phase)%5,mix=phase%1,weights={};let sum=0;
  for(let i=0;i<5;i++){const v=VOWELS[i];weights[v]=talk&&fresh&&this.explicitVisemes?this.explicitVisemes[v]:Math.min(1,this.level*1.5)*(.75+.25*Math.sin(t*17))*(i===index?1-mix:i===(index+1)%5?mix:0);sum+=weights[v];}
  for(const v of VOWELS){this.vowels[v]=damp(this.vowels[v],weights[v]/Math.max(1,sum),dt,.045);em?.setValue(v,this.vowels[v]);}
  // VRM.update includes humanoid, expressions, lookAt, constraints AND SpringBone.
  // Do not update springBoneManager again: that would double-step physics.
  if(dt===0){this.vrm.humanoid.update();this.vrm.expressionManager?.update();this.vrm.lookAt?.update(0);this.vrm.nodeConstraintManager?.update();}else this.vrm.update(dt);
 }
 snapshot(){return{state:this.state,bodyState:this.bodyState,baseClip:this.baseClip,gesture:this.gesture,gestureLeft:this.gestureLeft,level:this.level,energy:this.energy,speechMix:this.speechMix,gestureMix:this.gestureMix,vowels:{...this.vowels},springJoints:this.vrm.springBoneManager?.joints?.size??0,blink:this.vrm.expressionManager?.getValue('blink'),headRotation:this.vrm.humanoid.getNormalizedBoneNode('head')?.rotation.toArray(),hipsPosition:this.vrm.humanoid.getNormalizedBoneNode('hips')?.position.toArray(),landmarks:['hips','chest','head','leftUpperArm','rightUpperArm','leftLowerArm','rightLowerArm'].map(n=>({bone:n,position:this.vrm.humanoid.getRawBoneNode(n)?.getWorldPosition(new THREE.Vector3()).toArray()})),hands:['leftHand','rightHand','leftFoot','rightFoot'].map(n=>({bone:n,position:this.vrm.humanoid.getRawBoneNode(n)?.getWorldPosition(new THREE.Vector3()).toArray()})),spineRotation:this.vrm.humanoid.getNormalizedBoneNode('spine')?.rotation.toArray(),actions:[...this.actions].map(([name,a])=>({name,weight:a.isScheduled()?a.getEffectiveWeight():0}))};}
 dispose(){this.mixer.stopAllAction();this.mixer.uncacheRoot(this.vrm.scene);}
}
