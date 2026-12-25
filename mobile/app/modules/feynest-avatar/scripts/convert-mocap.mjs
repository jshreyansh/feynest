/** Offline, deterministic CMU optical BVH -> VRMA 1.0 retargeter.
 * Captured body motion; authored relaxed fingers + seam/in-place correction.
 * See motion-sources/README.md for original terms, cuts and editing disclosure.
 */
import {calmSpeakingArms} from '../web-src/calm-arms.js';
import fs from 'node:fs';import zlib from 'node:zlib';import crypto from 'node:crypto';
import * as T from 'three';import {BVHLoader} from 'three/addons/loaders/BVHLoader.js';
const sources=JSON.parse(fs.readFileSync('motion-sources/cmu/sources.json'));
const rest={hips:.3,neck:.65,head:.65},talk={hips:.55,spine:.4,chest:.3,neck:.45,head:.45};
const cuts={
 idle:{source:'18_08',start:4.2,end:8.6,loop:true,lead:.8,steady:rest,edit:'Quiet standing; loop closed over its own lead-in'},
 idle_b:{source:'111_28',start:1,end:2.9,loop:true,lead:.6,steady:rest},
 listening:{source:'18_08',start:3,end:8.8,loop:true,lead:.7,steady:rest},
 working:{source:'18_08',start:3.2,end:7.7,loop:true,lead:.8,steady:rest},
 speaking:{source:'19_08',start:10,end:14.5,loop:true,lead:.8,steady:talk,calm:{left:.035,right:.085},edit:'Captured conversational phrasing projected into waist/lower-chest IK envelope'},
 speaking_b:{source:'19_08',start:3.3,end:7.8,loop:true,lead:.8,steady:talk,calm:{left:.085,right:.035},edit:'Alternate captured conversation with authored calm-arm amplitude/IK correction'},
 confirming:{source:'111_28',start:.6,end:2.9,loop:true,lead:.3,edit:'Authored double-nod over captured standing'},
 wave:{source:'141_16',start:.22,end:2.47,fps:60},
 spin:{source:'69_16',start:.25,end:7.2,speed:1.6,edit:'Captured stepped turn, 1.6x playback; horizontal travel removed; terminal yaw corrected to one full turn'},
 dance:{source:'60_01',start:.8,end:5.8,fps:60,edit:'Salsa stepping phrase; stage-anchored root'},
 dance_2:{source:'93_03',start:.2,end:3.6,fps:60,speed:.68,legAmplitude:.65,edit:'Charleston phrase with reduced kick amplitude for skirt clearance; stage-anchored root'},
 dance_3:{source:'55_02',start:.5,end:5.5,fps:60,edit:'Lambada sway/step phrase; stage-anchored root'},
 nod:{source:'111_28',start:.6,end:2.9,edit:'Authored double-nod over captured standing'},
 bow:{source:'111_02',start:.22,end:3.5},
 celebrate:{source:'13_10',start:.45,end:2.4,edit:'Captured double-arm upward reach, repurposed as a celebratory reach (not a recorded cheer)'},
 shrug:{source:'111_25',start:.22,end:2.4},
 think:{source:'19_08',start:.6,end:2.2,speed:.7,edit:'Standing conversational hands-near-face emphasis at 0.7x playback, repurposed as thinking'},
};
const map={hips:'Hips',spine:'LowerBack',chest:'Spine',upperChest:'Spine1',neck:'Neck1',head:'Head',leftShoulder:'LeftShoulder',rightShoulder:'RightShoulder',leftUpperArm:'LeftArm',rightUpperArm:'RightArm',leftLowerArm:'LeftForeArm',rightLowerArm:'RightForeArm',leftHand:'LeftHand',rightHand:'RightHand',leftUpperLeg:'LeftUpLeg',rightUpperLeg:'RightUpLeg',leftLowerLeg:'LeftLeg',rightLowerLeg:'RightLeg',leftFoot:'LeftFoot',rightFoot:'RightFoot',leftToes:'LeftToeBase',rightToes:'RightToeBase'};
const parent={hips:null,spine:'hips',chest:'spine',upperChest:'chest',neck:'upperChest',head:'neck'};
const pos={hips:[0,1,0],spine:[0,.12,0],chest:[0,.12,0],upperChest:[0,.12,0],neck:[0,.13,0],head:[0,.10,0]};
for(const side of ['left','right']){const s=side==='left'?1:-1;for(const [name,p,v] of [['Shoulder','upperChest',[s*.08,.08,0]],['UpperArm',side+'Shoulder',[s*.08,0,0]],['LowerArm',side+'UpperArm',[s*.26,0,0]],['Hand',side+'LowerArm',[s*.24,0,0]],['UpperLeg','hips',[s*.08,-.05,0]],['LowerLeg',side+'UpperLeg',[0,-.44,0]],['Foot',side+'LowerLeg',[0,-.44,0]],['Toes',side+'Foot',[0,0,.1]]]){parent[side+name]=p;pos[side+name]=v;}
 for(const finger of ['Thumb','Index','Middle','Ring','Little'])for(const [i,joint] of (finger==='Thumb'?['Metacarpal','Proximal','Distal']:['Proximal','Intermediate','Distal']).entries()){const name=side+finger+joint;parent[name]=i?side+finger+(finger==='Thumb'?['Metacarpal','Proximal','Distal']:['Proximal','Intermediate','Distal'])[i-1]:side+'Hand';pos[name]=[s*(i?.025:.045),0,finger==='Thumb'?.025:0];}}
const names=Object.keys(parent);
function qYaw(q){return new T.Euler().setFromQuaternion(q,'YXZ').y;}
const manifest={version:1,fps:30,license:'CMU Graphics Lab free-use terms (not CC0)',clips:{}};
for(const [name,cut] of Object.entries(cuts)){
 const bytes=zlib.gunzipSync(fs.readFileSync(`motion-sources/cmu/${cut.source}.bvh.gz`));if(crypto.createHash('sha256').update(bytes).digest('hex')!==sources[cut.source].sha256)throw Error('Source checksum mismatch: '+cut.source);
 const {skeleton,clip}=new BVHLoader().parse(bytes.toString()),root=skeleton.bones[0],byName=new Map(skeleton.bones.map(b=>[b.name,b]));
 const mixer=new T.AnimationMixer(root);mixer.clipAction(clip).play();
 const sample=t=>{mixer.setTime(t);root.updateMatrixWorld(true);};sample(0);
 // Hahne's frame-zero calibration includes empirically corrected leg, arm,
 // neck and head rotations (READMEFIRST). Remove those WORLD rest rotations,
 // then collapse helper joints through world-space deltas into normalized VRM.
 const align={};for(const [n,src] of Object.entries(map)){const bone=byName.get(src);if(!bone)throw Error('Missing source bone '+src);align[n]=bone.getWorldQuaternion(new T.Quaternion()).invert();}
 sample(cut.start);
 const origin=root.position.clone(),yaw=qYaw(root.quaternion),heading=new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),-yaw);
 const feet=['LeftFoot','RightFoot'].map(n=>byName.get(n).getWorldPosition(new T.Vector3()).y),scale=1/(origin.y-Math.min(...feet));
 const count=Math.ceil((cut.end-cut.start)/(cut.speed??1)*(cut.fps??30))+1,duration=(cut.end-cut.start)/(cut.speed??1),times=Array.from({length:count},(_,i)=>i*duration/(count-1)),frames=[];
 let unwrapped=0,lastYaw=0;
 const raw=t=>{
  sample(cut.start+t*(cut.speed??1));const worlds={},quats={};for(const [n,src]of Object.entries(map))worlds[n]=heading.clone().multiply(byName.get(src).getWorldQuaternion(new T.Quaternion())).multiply(align[n]);
  for(const n of Object.keys(map))quats[n]=(parent[n]?worlds[parent[n]].clone().invert().multiply(worlds[n]):worlds[n]).normalize();
  const p=root.position.clone().sub(origin).applyQuaternion(heading).multiplyScalar(scale);p.y+=1;return {quats,p};
 };
 // Marker noise reads as a tremor at 60 Hz. A five-frame Gaussian takes it out and leaves the phrasing.
 const sigma=cut.loop?1.6:1.1,last=clip.duration-.02;
 const capture=t=>{
  const at=cut.start+t*(cut.speed??1),mean={quats:{},p:new T.Vector3()};let sum=0;
  for(let k=-3;k<=3;k++){const src=at+k/30;if(src<.2||src>last)continue;const f=raw((src-cut.start)/(cut.speed??1)),w=Math.exp(-k*k/(2*sigma*sigma));sum+=w;mean.p.addScaledVector(f.p,w);
   for(const [n,q]of Object.entries(f.quats)){const m=mean.quats[n]??=new T.Quaternion(0,0,0,0),d=m.lengthSq()&&m.dot(q)<0?-w:w;m.set(m.x+q.x*d,m.y+q.y*d,m.z+q.z*d,m.w+q.w*d);}}
  for(const q of Object.values(mean.quats))q.normalize();mean.p.multiplyScalar(1/sum);mean.yaw=qYaw(mean.quats.hips);return mean;
 };
 for(const [i,t] of times.entries()){const frame=capture(t);if(i)unwrapped+=Math.atan2(Math.sin(frame.yaw-lastYaw),Math.cos(frame.yaw-lastYaw));lastYaw=frame.yaw;frame.turn=unwrapped;frames.push(frame);}
 const travel=frames.at(-1).p.clone().sub(frames[0].p),spinCorrection=name==='spin'?Math.sign(frames.at(-1).turn||1)*Math.PI*2-frames.at(-1).turn:0;
 // `steady` holds a joint nearer its own average over the cut: 0 as captured, 1 still.
 // Face to face on a phone, a full-size glance or turn reads as looking away.
 // The performers faced each other, not a camera, so the cut's average heading and
 // most of its average head turn come out too. Both are constant, so timing is untouched.
 const chain=['hips','spine','chest','upperChest','neck','head'];
 const average={};for(const n of cut.steady?chain:[]){const m=new T.Quaternion(0,0,0,0);for(const f of frames){const q=f.quats[n],d=m.dot(q)<0?-1:1;m.set(m.x+q.x*d,m.y+q.y*d,m.z+q.z*d,m.w+q.w*d);}average[n]=m.normalize();}
 const turnBack=new T.Quaternion(),faceUs=new T.Quaternion();
 if(cut.steady){turnBack.setFromAxisAngle(new T.Vector3(0,1,0),-qYaw(average.hips));average.hips.premultiply(turnBack);for(const f of frames)f.quats.hips.premultiply(turnBack);
  const face=new T.Quaternion();for(const n of chain)face.multiply(average[n]);faceUs.slerp(face.invert(),.8);console.log('  '+name+' head turned to camera by',(2*Math.acos(Math.min(1,Math.abs(faceUs.w)))*180/Math.PI).toFixed(1)+' deg');}
 const edit=(frame,u)=>{
  for(const [n,k]of Object.entries(cut.steady??{}))frame.quats[n].slerp(average[n],k);
  if(cut.steady)frame.quats.head.multiply(faceUs);
  const smooth=u*u*(3-2*u);
  // In-place root keeps recorded lateral settling and leg counterbalance, removing
  // only the linear travel across the capture volume (explicit stage adaptation).
  frame.p.x=.025*Math.tanh((frame.p.x-travel.x*u)/.025);frame.p.z=.025*Math.tanh((frame.p.z-travel.z*u)/.025);
  if(cut.legAmplitude)for(const n of ['leftUpperLeg','rightUpperLeg','leftLowerLeg','rightLowerLeg'])frame.quats[n].slerp(new T.Quaternion(),1-cut.legAmplitude);
  if(name==='spin')frame.quats.hips.premultiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),spinCorrection*smooth));
  if(name==='nod'||name==='confirming'){const a=.16*Math.sin(u*Math.PI*4)*Math.sin(u*Math.PI)**2;frame.quats.head.multiply(new T.Quaternion().setFromEuler(new T.Euler(a,0,0)));}
  // CMU thumb/finger channels are placeholders, not captured data. Author a soft
  // asymmetric relaxed curl on all 30 normalized finger joints, including wave.
  for(const side of ['left','right'])for(const [fi,finger]of ['Thumb','Index','Middle','Ring','Little'].entries())for(const [ji,joint]of (finger==='Thumb'?['Metacarpal','Proximal','Distal']:['Proximal','Intermediate','Distal']).entries()){
    const s=side==='left'?1:-1,curl=(finger==='Thumb'?.17:.24+fi*.045)*(ji===0?1:ji===1?1.2:.8)*(name==='wave'&&side==='right'?.58:1);frame.quats[side+finger+joint]=new T.Quaternion().setFromEuler(new T.Euler(finger==='Thumb'?.12:0,finger==='Thumb'?s*.12:0,-s*curl));
  }
   return frame;
 };
 for(const [i,frame]of frames.entries())edit(frame,i/(count-1));
 const pose=t=>{const f=capture(t);f.quats.hips.premultiply(turnBack);return edit(f,t/duration);};
 // Loop closure over the last `lead` seconds: fade into the capture that leads UP TO the
 // first frame, so pose and speed both match at the seam. Easing to a held first frame
 // instead stops the body dead once a loop, which shows as a hitch.
 if(cut.loop)for(const [i,f]of frames.entries()){const a=T.MathUtils.smoothstep(times[i],duration-cut.lead,duration);if(!a)continue;const before=pose(times[i]-duration);for(const n of names)f.quats[n].slerp(before.quats[n],a);f.p.lerp(before.p,a);}
 if(cut.calm){
  const bones=new Map(names.map(n=>{const b=new T.Bone();b.name=n;b.position.fromArray(pos[n]);return[n,b];}));for(const n of names)if(parent[n])bones.get(parent[n]).add(bones.get(n));
  for(const frame of frames){for(const n of names)bones.get(n).quaternion.copy(frame.quats[n]);bones.get('hips').position.copy(frame.p);bones.get('hips').updateMatrixWorld(true);calmSpeakingArms({getNormalizedBoneNode:n=>bones.get(n)},1.7,cut.calm);for(const n of names)frame.quats[n].copy(bones.get(n).quaternion);}
 }
 const chunks=[],views=[],accessors=[];let size=0;
 function accessor(vals,type){const bytes=Buffer.from(new Float32Array(vals).buffer),bufferView=views.push({buffer:0,byteOffset:size,byteLength:bytes.length})-1;chunks.push(bytes);size+=bytes.length;const a={bufferView,componentType:5126,count:vals.length/({SCALAR:1,VEC3:3,VEC4:4}[type]),type};if(type==='SCALAR'){a.min=[vals[0]];a.max=[vals.at(-1)];}return accessors.push(a)-1;}
 const input=accessor(times,'SCALAR'),samplers=[],channels=[];
 function channel(n,path,vals,type){samplers.push({input,output:accessor(vals,type),interpolation:'LINEAR'});channels.push({sampler:samplers.length-1,target:{node:names.indexOf(n),path}});}
 for(const n of names){const vals=[];let previous=null;for(const f of frames){const q=f.quats[n];if(previous&&q.dot(previous)<0)q.set(-q.x,-q.y,-q.z,-q.w);vals.push(...q.toArray());previous=q.clone();}channel(n,'rotation',vals,'VEC4');}
 channel('hips','translation',frames.flatMap(f=>f.p.toArray()),'VEC3');
 const bin=Buffer.concat(chunks),gltf={asset:{version:'2.0',generator:'Feynest CMU optical mocap retargeter; authored finger curl and stage corrections'},extensionsUsed:['VRMC_vrm_animation'],extensions:{VRMC_vrm_animation:{specVersion:'1.0',humanoid:{humanBones:Object.fromEntries(names.map((n,node)=>[n,{node}]))}}},scene:0,scenes:[{nodes:[0]}],nodes:names.map(n=>({name:n,translation:pos[n],children:names.map((x,i)=>parent[x]===n?i:-1).filter(i=>i>=0)})),buffers:[{byteLength:bin.length}],bufferViews:views,accessors,animations:[{name,samplers,channels}],extras:{source:cut.source,sourceURL:sources[cut.source].url,capturedBody:true,authoredFingers:true,cut:[cut.start,cut.end],loop:!!cut.loop,edit:cut.edit??'Retargeted and recentered capture'}};
 let json=Buffer.from(JSON.stringify(gltf));json=Buffer.concat([json,Buffer.alloc((4-json.length%4)%4,32)]);const header=Buffer.alloc(12),jh=Buffer.alloc(8),bh=Buffer.alloc(8);header.writeUInt32LE(0x46546c67);header.writeUInt32LE(2,4);header.writeUInt32LE(28+json.length+bin.length,8);jh.writeUInt32LE(json.length);jh.writeUInt32LE(0x4e4f534a,4);bh.writeUInt32LE(bin.length);bh.writeUInt32LE(0x004e4942,4);const file=Buffer.concat([header,jh,json,bh,bin]);fs.writeFileSync(`web-src/animations/${name}.vrma`,file);
 manifest.clips[name]={...cut,duration,bytes:file.length,sha256:crypto.createHash('sha256').update(file).digest('hex'),sourceURL:sources[cut.source].url,authoredFingers:true,rootTravelRemoved:[travel.x,0,travel.z],spinCorrectionRadians:spinCorrection};
 console.log(name,cut.source,duration.toFixed(2)+'s',file.length+'B');
}
fs.writeFileSync('motion-sources/manifest.json',JSON.stringify(manifest,null,2)+'\n');
