import * as T from 'three';
import {VRMSpringBoneCollider,VRMSpringBoneColliderShapeCapsule,VRMSpringBoneColliderShapeSphere} from '@pixiv/three-vrm';
/** Protect hair only; garment/bust/limb springs retain their authored settings. */
export function prepareStudioSprings(vrm){
 const manager=vrm.springBoneManager;if(!manager)return;
 const unique=new Map();let duplicates=0;
 for(const joint of [...manager.joints]){const key=joint.bone.uuid+':'+(joint.child?.uuid??'tail');if(unique.has(key)){const kept=unique.get(key);for(const group of joint.colliderGroups)if(!kept.colliderGroups.includes(group))kept.colliderGroups.push(group);manager.deleteJoint(joint);duplicates++;}else unique.set(key,joint);}
 const h=vrm.scene.userData.studioMetrics.height,raw=n=>vrm.humanoid.getRawBoneNode(n),neck=raw('neck'),chest=raw('upperChest')??raw('chest');
 if(!neck||!chest)return;
 const group={name:'Feynest hair / neck / clavicle protection',colliders:[]};
 function sphere(bone,r){const c=new VRMSpringBoneCollider(new VRMSpringBoneColliderShapeSphere({radius:r}));bone.add(c);group.colliders.push(c);}
 function capsule(bone,a,b,r){const c=new VRMSpringBoneCollider(new VRMSpringBoneColliderShapeCapsule({offset:bone.worldToLocal(a.clone()),tail:bone.worldToLocal(b.clone()),radius:r}));bone.add(c);group.colliders.push(c);}
 vrm.scene.updateMatrixWorld(true);const np=neck.getWorldPosition(new T.Vector3()),cp=chest.getWorldPosition(new T.Vector3());
 sphere(neck,h*.047);capsule(chest,cp,np,h*.054);
 const l=raw('leftShoulder')?.getWorldPosition(new T.Vector3()),r=raw('rightShoulder')?.getWorldPosition(new T.Vector3());if(l&&r)capsule(chest,l.lerp(cp,.25),r.lerp(cp,.25),h*.043);
 let hairs=0,stabilized=0;
 for(const joint of manager.joints){let b=joint.bone,hair=false;while(b&&b!==vrm.scene){if(/hair|kami|bang|ponytail/i.test(b.name)){hair=true;break;}b=b.parent;}if(!hair)continue;hairs++;joint.colliderGroups=[...joint.colliderGroups,group];if(joint.settings.stiffness<=.15){joint.settings.stiffness=.65;joint.settings.dragForce=Math.max(.6,joint.settings.dragForce);stabilized++;}}
 // Re-register after dependency changes so public manager ordering sees colliders.
 for(const joint of [...manager.joints]){manager.deleteJoint(joint);manager.addJoint(joint);}
 vrm.scene.userData.studioSprings={duplicatesRemoved:duplicates,hairJoints:hairs,stabilized,protectiveColliders:group.colliders.length};
}
export function settleStudioSprings(vrm){vrm.scene.updateMatrixWorld(true);const manager=vrm.springBoneManager;if(!manager)return;manager.reset();for(let i=0;i<60;i++)manager.update(1/120);vrm.scene.updateMatrixWorld(true);}
