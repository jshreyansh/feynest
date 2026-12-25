import './style.css';
import {prepareStudioSprings,settleStudioSprings} from './studio-physics.js';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { VRMAnimationLoaderPlugin, VRMLookAtQuaternionProxy } from '@pixiv/three-vrm-animation';
import { CompanionRig, STATES, GESTURES, CLIPS, clampLevel } from './companion-rig.js';

const canvas = document.querySelector('#avatar');
let renderer, rig = null, loading = 0, last = 0, raf = 0, paused = false, lost = false, desiredState = 'idle';
let modelURL = null, fetchController = null;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(28, 1, .05, 20);
camera.position.set(0, 1.5, 2);
function notify(type, payload = {}) {
  window.webkit?.messageHandlers?.feynestAvatar?.postMessage({version: 1, type, ...payload});
}
function errorMessage(error) { return error instanceof Error ? error.message : String(error); }
function fail(error, url) { notify('error', {message: errorMessage(error), ...(url ? {url} : {})}); }
function resize() {
  if (!renderer) return;
  const width = Math.max(1, innerWidth), height = Math.max(1, innerHeight);
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.setSize(width, height, false); camera.aspect = width / height;
  // Maintain a comfortable bust crop even in wide/short half-screen containers.
  camera.fov = THREE.MathUtils.clamp(28 / Math.min(1, camera.aspect / .7), 28, 36);
  camera.updateProjectionMatrix();
  if (rig) frameModel(rig.vrm);
}
let framing='full';const cameraGoal=new THREE.Vector3(),lookGoal=new THREE.Vector3(),lookCurrent=new THREE.Vector3();
const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
function measureModel(vrm){
 vrm.scene.updateMatrixWorld(true);
 const at=name=>vrm.humanoid.getRawBoneNode(name)?.getWorldPosition(new THREE.Vector3());
 const head=at('head'),hips=at('hips'),left=at('leftFoot'),right=at('rightFoot');
 if(!head||!hips||!left||!right)throw new Error('Companion requires head, hips and both feet bones');
 const box=new THREE.Box3().setFromObject(vrm.scene),feet=Math.min(left.y,right.y,box.min.y);
 const height=box.max.y-feet;
 if(!Number.isFinite(height)||height<.2||height>4)throw new Error('Companion height is outside supported humanoid bounds');
 const chest=at('upperChest')??at('chest')??hips;
 // Cache in rest pose, before mocap/spring bones move bounds. Resize must never
 // chase the current hand pose or introduce a different crop at every keyframe.
 vrm.scene.userData.studioMetrics={height,head:head.toArray(),hips:hips.toArray(),chest:chest.toArray(),feet,ankleClearance:Math.min(left.y,right.y)-feet,crown:box.max.y};
}
function frameModel(vrm,snap=false){
 const m=vrm.scene.userData.studioMetrics;if(!m)return;
 const half=framing==='half',portrait=framing==='portrait',height=m.height;
 const top=m.crown+height*.035;
 const bottom=portrait?m.chest[1]-.035*height:half?m.chest[1]+.025*height:m.feet+.30*height;
 const viewHeight=(top-bottom)/(half?.40:.76),fov=THREE.MathUtils.degToRad(camera.fov/2);
 const halfWidth=height*(portrait?.17:half?.13:.205);
 const dist=Math.max(viewHeight/(2*Math.tan(fov)),halfWidth/(Math.tan(fov)*camera.aspect));
 const actualHeight=dist*2*Math.tan(fov),center=top-.38*actualHeight;
 cameraGoal.set(m.head[0],center,m.head[2]+dist);lookGoal.set(m.head[0],center,m.head[2]);
 pool.position.set(m.hips[0],m.feet,m.hips[2]);pool.scale.setScalar(height/1.7);
 halo.position.set(m.head[0],m.head[1]-.07*height,-.8);halo.scale.setScalar(height/1.7);
 if(snap){camera.position.copy(cameraGoal);lookCurrent.copy(lookGoal);camera.lookAt(lookCurrent);}
}
const backdrop=new THREE.Mesh(new THREE.SphereGeometry(12,32,16),new THREE.ShaderMaterial({side:THREE.BackSide,depthWrite:false,vertexShader:'varying vec3 p;void main(){p=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',fragmentShader:'varying vec3 p;void main(){float g=exp(-length(p.xy-vec2(0.,2.))* .32);gl_FragColor=vec4(mix(vec3(.012,.013,.018),vec3(.075,.085,.115),g),1.);}'}));scene.add(backdrop);
const pool=new THREE.Mesh(new THREE.PlaneGeometry(5,5),new THREE.ShaderMaterial({transparent:true,depthWrite:false,vertexShader:'varying vec2 v;void main(){v=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',fragmentShader:'varying vec2 v;void main(){float radius=length(v-.5);float a=exp(-radius*radius*32.)+.12*exp(-pow((radius-.19)*65.,2.));gl_FragColor=vec4(.35,.42,.56,a*.23);}'}));pool.rotation.x=-Math.PI/2;pool.position.y=.005;scene.add(pool);
const beam=new THREE.Mesh(new THREE.ConeGeometry(1.1,3.5,32,1,true),new THREE.ShaderMaterial({transparent:true,depthWrite:false,side:THREE.DoubleSide,blending:THREE.AdditiveBlending,vertexShader:'varying vec2 v;varying vec3 n;varying vec3 eye;void main(){v=uv;vec4 mv=modelViewMatrix*vec4(position,1.);n=normalMatrix*normal;eye=-mv.xyz;gl_Position=projectionMatrix*mv;}',fragmentShader:'varying vec2 v;varying vec3 n;varying vec3 eye;void main(){float facing=pow(abs(dot(normalize(n),normalize(eye))),2.8);float vertical=sin(v.y*3.14159);gl_FragColor=vec4(.3,.38,.5,.022*vertical*facing);}'}));beam.position.set(0,1.75,-.65);scene.add(beam);
const halo=new THREE.Mesh(new THREE.PlaneGeometry(3.4,3.0),new THREE.ShaderMaterial({transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,vertexShader:'varying vec2 v;void main(){v=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',fragmentShader:'varying vec2 v;void main(){vec2 p=(v-.5)*2.;float a=exp(-dot(p,p)*5.)*pow(1.-smoothstep(.55,1.,length(p)),2.);gl_FragColor=vec4(.22,.28,.37,.12*a);}'}));halo.position.set(0,1.3,-.8);scene.add(halo);

const dustPositions=new Float32Array(120*3);for(let i=0;i<dustPositions.length;i++)dustPositions[i]=(Math.random()-.5)*5;
const dustGeometry=new THREE.BufferGeometry();dustGeometry.setAttribute('position',new THREE.BufferAttribute(dustPositions,3));const dust=new THREE.Points(dustGeometry,new THREE.PointsMaterial({size:.006,color:0xaabbd0,transparent:true,opacity:.12,depthWrite:false}));dust.position.y=1.5;scene.add(dust);
const animationLoader = new GLTFLoader();
animationLoader.register(parser => new VRMAnimationLoaderPlugin(parser));
let animationsPromise = null;
function animations() {
  if (!animationsPromise) animationsPromise = Promise.all(CLIPS.map(async state => {
    const result = await animationLoader.loadAsync(new URL(`animations/${state}.vrma`, document.baseURI).href);
    if (!result.userData.vrmAnimations?.[0]) throw new Error(`Missing ${state} VRMA clip`);
    return [state, result.userData.vrmAnimations[0]];
  })).then(entries => new Map(entries)).catch(error => { animationsPromise = null; throw error; });
  return animationsPromise;
}
async function loadModel(url) {
  const resolved = new URL(url, document.baseURI);
  if (resolved.protocol !== 'feynest-asset:' || resolved.host !== 'models'
      || !/^\/[a-z][a-z0-9_-]{0,31}-[a-f0-9]{12}\.vrm$/.test(resolved.pathname)
      || resolved.search || resolved.hash || resolved.username || resolved.password || resolved.port) {
    const error = new Error('Only native-verified local companion assets can be loaded');
    fail(error, String(url)); throw error;
  }
  const id = ++loading;
  fetchController?.abort(); fetchController = new AbortController();
  let candidate = null, candidateRig = null;
  notify('loading', {url: resolved.href});
  try {
    if (!renderer) throw new Error('WebGL renderer is unavailable');
    const response = await fetch(resolved.href, {signal: fetchController.signal});
    if (!response.ok) throw new Error(`Local model request failed (${response.status})`);
    const resourceFailures = [];
    const manager = new THREE.LoadingManager();
    manager.onError = resource => resourceFailures.push(resource);
    const loader = new GLTFLoader(manager);
    loader.register(parser => new VRMLoaderPlugin(parser));
    const gltf = await loader.parseAsync(await response.arrayBuffer(), resolved.href.substring(0, resolved.href.lastIndexOf('/') + 1));
    candidate = gltf.userData.vrm;
    if (!candidate) throw new Error('Model does not contain a supported VRM');
    if (resourceFailures.length) throw new Error(`Model textures failed to load (${resourceFailures.length})`);
    VRMUtils.rotateVRM0(candidate); VRMUtils.combineSkeletons(candidate.scene);
    VRMUtils.removeUnnecessaryVertices(candidate.scene);
    if (candidate.lookAt) { const proxy = new VRMLookAtQuaternionProxy(candidate.lookAt); proxy.name = 'VRMLookAtQuaternionProxy'; candidate.scene.add(proxy); }
    measureModel(candidate);prepareStudioSprings(candidate);
    // Preserve authored MToon AND PBR albedo/roughness. Studio light supplies
    // the shared art direction; never overwrite an OTA model’s hair or wardrobe.
    const studioMaterials={mtoon:0,pbr:0};
    candidate.scene.traverse(object => {
      if (!object.isMesh) return;
      object.frustumCulled = false;
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        if(material.isMeshStandardMaterial){material.envMapIntensity=.65;studioMaterials.pbr++;}
        if(material.isMToonMaterial)studioMaterials.mtoon++;
      }
    });
    candidate.scene.userData.studioMaterials=studioMaterials;
    candidateRig = new CompanionRig(candidate, await animations());
    if (id !== loading) { candidateRig.dispose(); VRMUtils.deepDispose(candidate.scene); return; }
    candidateRig.setState(desiredState); candidateRig.update(0, camera); candidate.scene.updateMatrixWorld(true);settleStudioSprings(candidate);
    if (rig) { scene.remove(rig.vrm.scene); rig.dispose(); VRMUtils.deepDispose(rig.vrm.scene); }
    rig = candidateRig; modelURL = resolved.href; scene.add(candidate.scene);
    frameModel(candidate,true);
    renderer.render(scene, camera); // A paused/minimized stage still gets its first frame.
    await new Promise(resolve=>{function painted(){if(innerWidth>1&&innerHeight>1){frameModel(candidate,true);renderer.render(scene,camera);requestAnimationFrame(resolve);}else requestAnimationFrame(painted);}requestAnimationFrame(painted);});
    if(id===loading)notify('ready', {url: resolved.href}); resume();
  } catch (error) {
    if (candidate && candidateRig !== rig) { candidateRig?.dispose(); VRMUtils.deepDispose(candidate.scene); }
    if (id === loading && error.name !== 'AbortError') { fail(error, resolved.href); throw error; }
  }
}
function draw(now) {
  raf = 0;
  if (paused || lost || document.hidden || !renderer) return;
  const dt = last ? Math.min(.05, Math.max(0, (now - last) / 1000)) : 0; last = now;
  if(rig){camera.position.lerp(cameraGoal,1-Math.exp(-dt*7));lookCurrent.lerp(lookGoal,1-Math.exp(-dt*7));camera.lookAt(lookCurrent);if(!reduced){dust.rotation.y+=dt*.009;}rig.update(dt,camera);} renderer.render(scene, camera);
  raf = requestAnimationFrame(draw);
}
function resume() { if (!raf && !paused && !lost && !document.hidden && renderer) { last = 0; raf = requestAnimationFrame(draw); } }
function setPaused(value) {
  if (typeof value !== 'boolean') throw new TypeError('paused must be boolean');
  paused = value;
  if (paused) { cancelAnimationFrame(raf); raf = 0; last = 0; rig?.setAudioLevel(0); }
  else resume();
}
window.FeynestAvatar = Object.freeze({
  version: 2, loadModel,
  triggerGesture(name){rig?.triggerGesture(name);},
  setFraming(value){if(!["full","half","portrait"].includes(value))throw new RangeError("Invalid framing");framing=value;const mask=value==='half'?'linear-gradient(to bottom, black 0%, black 48%, transparent 70%)':'none';canvas.style.maskImage=mask;canvas.style.webkitMaskImage=mask;if(rig){if(value==='portrait'){rig.nextBlink=Infinity;rig.blinkAt=-100;}frameModel(rig.vrm);}},
  setState(state) { if (!STATES.includes(state)) throw new RangeError('Invalid avatar state'); desiredState = state; rig?.setState(state); },
  setAudioLevel(level) { const value = clampLevel(level); if (!paused) rig?.setAudioLevel(value); },
  setVisemes(weights) { if (!paused) rig?.setVisemes(weights); },
  setCompanion(companion) { if (typeof companion !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(companion) || companion.length > 32 || /[^a-z0-9_-]/.test(companion)) throw new RangeError('Invalid companion'); /* Model resolution belongs to the native manifest/cache. */ },
  setPaused,
  getDiagnostics() { return {paused, scheduled: !!raf, contextLost: lost, modelURL, pixelRatio: renderer?.getPixelRatio(), rig: rig?.snapshot(), framing, metrics:rig?.vrm.scene.userData.studioMetrics, camera:camera.position.toArray(), cameraFov:camera.fov, materials:rig?.vrm.scene.userData.studioMaterials,springs:rig?.vrm.scene.userData.studioSprings,pool:pool.position.toArray(), drawCalls: renderer?.info.render.calls}; }
});
try {
  renderer = new THREE.WebGLRenderer({canvas, alpha: true, antialias: true, powerPreference: 'high-performance'});
  renderer.setClearColor(new THREE.Color('rgb(9,9,11)'), 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05;
  scene.add(new THREE.HemisphereLight(new THREE.Color('rgb(200,211,233)'), new THREE.Color('rgb(86,68,60)'), 1.1));
  for (const [color, intensity, x, y, z] of [['rgb(255,237,222)', 2.1, -2, 3, 3], ['rgb(196,214,255)', 2.8, 1.8, 2, -1.8], ['rgb(227,196,165)', .35, -1, .2, 2]]) {
    const light = new THREE.DirectionalLight(new THREE.Color(color), intensity); light.position.set(x, y, z); scene.add(light);
  }
  const studio=new RoomEnvironment(),pmrem=new THREE.PMREMGenerator(renderer);
  scene.environment=pmrem.fromScene(studio,.04).texture;studio.dispose();pmrem.dispose();
  resize(); resume(); notify('runtime-ready');
} catch (error) { fail(error); }
addEventListener('resize', resize);
document.addEventListener('visibilitychange', () => { if (document.hidden) { cancelAnimationFrame(raf); raf = 0; last = 0; rig?.setAudioLevel(0); } else resume(); });
canvas.addEventListener('webglcontextlost', event => { event.preventDefault(); lost = true; cancelAnimationFrame(raf); raf = 0; last = 0; notify('context-lost'); });
canvas.addEventListener('webglcontextrestored', () => { lost = false; resume(); notify('context-restored'); });
addEventListener('pagehide', () => { cancelAnimationFrame(raf); raf = 0; fetchController?.abort(); });
