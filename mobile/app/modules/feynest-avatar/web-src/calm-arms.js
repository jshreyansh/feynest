import * as T from 'three';
const v=()=>new T.Vector3(),q=()=>new T.Quaternion();
/** Analytic two-bone IK that keeps limb lengths and the limb's own bend plane, so a
 * target equal to the current end changes nothing and a small move stays small.
 * `bias` (world space, metres) only decides the plane of a limb that is dead straight. */
export function solveLimb(upper,lower,end,goal,bias,reach=.985){
 const s=upper.getWorldPosition(v()),e=lower.getWorldPosition(v()),w=end.getWorldPosition(v()),a=s.distanceTo(e),b=e.distanceTo(w);
 const dir=goal.clone().sub(s),d=T.MathUtils.clamp(dir.length(),Math.abs(a-b)+.001,(a+b)*reach);dir.normalize();
 const target=s.clone().addScaledVector(dir,d),along=(a*a-b*b+d*d)/(2*d),away=Math.sqrt(Math.max(0,a*a-along*along));
 const was=w.clone().sub(s).normalize(),pole=e.clone().sub(s);pole.addScaledVector(was,-pole.dot(was)).add(bias);pole.addScaledVector(dir,-pole.dot(dir)).normalize();
 const elbow=s.clone().addScaledVector(dir,along).addScaledVector(pole,away);
 const turn=(bone,from,to)=>{const world=bone.getWorldQuaternion(q());bone.quaternion.copy(bone.parent.getWorldQuaternion(q()).invert().multiply(q().setFromUnitVectors(from.normalize(),to.normalize()).multiply(world)));bone.updateWorldMatrix(false,true);};
 turn(upper,e.clone().sub(s),elbow.sub(s));
 const knee=lower.getWorldPosition(v());turn(lower,end.getWorldPosition(v()).sub(knee),target.sub(knee));
}
function arms(humanoid,each){
 const hips=humanoid.getNormalizedBoneNode('hips');if(!hips)return;hips.updateWorldMatrix(true,true);const hip=hips.getWorldPosition(v());
 for(const side of ['left','right']){
  const [upper,lower,hand]=['UpperArm','LowerArm','Hand'].map(n=>humanoid.getNormalizedBoneNode(side+n));if(!upper||!lower||!hand)continue;
  const s=upper.getWorldPosition(v());each({side,upper,lower,hand,hip,s,w:hand.getWorldPosition(v()),sign:Math.sign(s.x-hip.x)||(side==='left'?1:-1)});
 }
}
/** Clip production only. Retain captured phrasing while projecting hand travel into a
 * low, conversational envelope in front of the waist. `lift` is each hand's resting
 * height over the hips as a share of body height: people rarely raise both alike.
 * This is an explicit capture edit, not a claim of raw optical hand tracking. */
export function calmSpeakingArms(humanoid,height,lift={left:.07,right:.07}){
 arms(humanoid,({side,upper,lower,hand,hip,s,w,sign})=>{
  const up=lift[side],target=v().set(hip.x+sign*height*.135+Math.tanh((w.x-s.x)/height)*height*.09,hip.y+height*up+Math.tanh((w.y-hip.y)/height)*height*.10,hip.z+height*.14+Math.tanh((w.z-hip.z)/height)*height*.06);
  solveLimb(upper,lower,hand,target,v().set(sign*.4,-.65,-.25));hand.quaternion.slerp(q(),.7);hand.updateWorldMatrix(false,true);
 });
}
/** Bends smoothly towards `limit`: the identity below it, never beyond it, and no corner. */
export function softLimit(x,limit,soft){const start=limit-soft;return x<=start?x:limit-soft*Math.exp(-(x-start)/soft);}
/** Runtime guard for differing proportions: eases hands that stray out of the
 * conversational space back to its edge. There is no switch-on point, and `weight`
 * (0…1) follows the speaking blend, so it can't move a hand in a single frame. */
export function guardSpeakingArms(humanoid,height,weight=1){
 if(!(weight>0))return;
 arms(humanoid,({upper,lower,hand,hip,w,sign})=>{
  const x=(w.x-hip.x)*sign,target=v().set(hip.x+sign*softLimit(x,height*.27,height*.05),hip.y+softLimit(w.y-hip.y,height*.22,height*.05),hip.z+softLimit(w.z-hip.z,height*.27,height*.05));
  target.lerpVectors(w,target,Math.min(1,weight));if(target.distanceToSquared(w)<1e-10)return;
  solveLimb(upper,lower,hand,target,v().set(sign*.004,-.0065,-.0025),.999);
 });
}
