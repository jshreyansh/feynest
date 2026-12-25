import * as T from 'three';
import {solveLimb} from './calm-arms.js';
import {drift,spring,still} from './motion.js';
const POSE=['side','twist','lean','yaw','tilt','nod','left','right'];
/** What standing capture leaves out: breath, weight passing from foot to foot, and a new
 * stance every so often. All of it is layered over the clips, small, and never periodic. */
export class IdleLife{
 constructor(){this.pose=Object.fromEntries(POSE.map(n=>[n,still()]));this.goal=Object.fromEntries(POSE.map(n=>[n,0]));this.nextPose=1.2;this.breath=0;this.nextNod=3;this.nodAt=-100;}
 /** Advances the slow state. `talk` and `attend` are 0…1. */
 step(dt,t,{talk,attend}){
  this.breath+=dt*(1.6+.35*talk);
  if(t>=this.nextPose){this.nextPose=t+4.5+Math.random()*5;const r=n=>(Math.random()*2-1)*n;
   // Weight goes to the other foot, not to a random spot: that is what reads as standing.
   this.goal.side=(this.goal.side>0?-1:1)*(.45+Math.random()*.55);this.goal.twist=r(1);this.goal.lean=r(1);this.goal.yaw=r(1);this.goal.tilt=r(1);this.goal.nod=r(1);this.goal.left=Math.random();this.goal.right=Math.random();}
  for(const n of POSE)spring(this.pose[n],this.goal[n],1.9,dt);
  if(t>=this.nextNod){this.nextNod=t+3.2+Math.random()*4;if(attend>.5)this.nodAt=t;}
 }
 /** `add(bone,x,y,z,parentSpace)` layers a rotation, in the axes of a body facing +z. */
 upper(add,t,{amount,talk,attend,energy}){
  const p=n=>this.pose[n].x,b=Math.sin(this.breath)*.5+.5*Math.sin(this.breath-.35),a=amount,rest=a*(1-talk),quiet=a*(1-.35*talk);
  const since=t-this.nodAt,nod=since>0&&since<1.1?Math.sin(since/1.1*Math.PI)**2*attend*a:0;
  add('spine',a*(.010*p('lean')+.022*attend+.006*drift(t,1)),quiet*(.030*p('twist')+.008*drift(t,2)),quiet*(-.018*p('side')+.005*drift(t,3)));
  add('chest',-a*.013*b,quiet*.018*p('twist'),-quiet*.012*p('side'));
  add('upperChest',-a*.009*b,0,0);
  // The neck gives back what breathing takes, so the eyes stay level.
  add('neck',a*(.014*b+.012*p('nod')+.05*nod),a*(.030*p('yaw')+.014*drift(t*1.2,4)),a*(.020*p('tilt')+.012*attend));
  add('head',a*(.016*p('nod')+.012*drift(t*1.3,5)+.055*nod+.022*talk*energy*drift(t*2.6,6)),a*(.045*p('yaw')+.018*drift(t,7)-.03*p('twist')),a*(.030*p('tilt')+.010*drift(t,8)+.018*attend));
  for(const [side,s,seed] of [['left',1,11],['right',-1,17]]){
   const own=p(side);
   add(side+'Shoulder',0,0,s*a*.014*b);
   add(side+'UpperArm',-rest*(.05+.05*own+.030*drift(t,seed)),0,s*rest*(.02*own+.012*drift(t,seed+1)-.008*b),true);
   // Elbows are never locked at rest: this is where the hands wait for the next sentence.
   add(side+'LowerArm',0,-s*(rest*(.20+.16*own)+a*.030*drift(t*1.1,seed+2)),0);
   // Capture leaves the palms turned back; a relaxed arm hangs with the thumb forward.
   add(side+'LowerArm',-a*(.34-.14*talk),0,0);
   add(side+'Hand',a*(.05*drift(t,seed+3)-.26+.12*talk),0,s*a*(.05*drift(t*.9,seed+4)-.04*rest));
   for(const [i,finger] of ['Index','Middle','Ring','Little'].entries()){const curl=a*(.07*own+.05*drift(t*.8,seed+5+i*.35));add(side+finger+'Proximal',0,0,-s*curl);add(side+finger+'Intermediate',0,0,-s*curl);}
  }
 }
 /** Moves the pelvis over one foot while both feet stay exactly where the capture put them. */
 lower(humanoid,height,t,{amount,talk},flip){
  if(!(amount>.001))return;const hips=humanoid.getNormalizedBoneNode('hips');if(!hips)return;
  const legs=['left','right'].map(side=>['UpperLeg','LowerLeg','Foot'].map(n=>humanoid.getNormalizedBoneNode(side+n))).filter(l=>l.every(Boolean)),feet=legs.map(l=>({at:l[2].getWorldPosition(new T.Vector3()),turn:l[2].getWorldQuaternion(new T.Quaternion())}));
  const a=amount*(1-.4*talk),side=this.pose.side.x+.22*drift(t*.8,21),unit=height/hips.parent.getWorldScale(new T.Vector3()).y;
  hips.position.x+=flip*a*.0125*unit*side;hips.position.z+=flip*a*.003*unit*drift(t*.9,22);hips.position.y-=a*.0035*unit*(.35+.65*Math.min(1,side*side));
  hips.quaternion.multiply(new T.Quaternion().setFromEuler(new T.Euler(0,a*.018*this.pose.twist.x,flip*a*.020*side)));hips.updateWorldMatrix(false,true);
  // World +z is towards the camera for every VRM version once it has been turned to face it.
  legs.forEach((l,i)=>{solveLimb(...l,feet[i].at,new T.Vector3(0,0,.004),.9998);l[2].quaternion.copy(l[2].parent.getWorldQuaternion(new T.Quaternion()).invert().multiply(feet[i].turn));l[2].updateWorldMatrix(false,true);});
 }
}
