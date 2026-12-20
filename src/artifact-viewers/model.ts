import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { el, entryBase, fileUrl, root, run } from "./common";

/** `.glb` / `.gltf`: turns slowly until touched; drag to orbit, scroll to zoom. */
run(async (cfg) => {
  const dark = cfg.theme === "dark";
  const host = el("main", "fv-model");
  const hint = el("div", "fv-hint", "Drag to turn · scroll to zoom");
  host.append(hint);
  root().replaceChildren(host);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  host.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 1000);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 1.2;
  controls.addEventListener("start", () => {
    controls.autoRotate = false;
    hint.remove();
  });

  const loader = new GLTFLoader();
  loader.setPath(fileUrl(cfg, entryBase(cfg)).replace(/\/?$/, "/"));
  const file = cfg.entry.slice(entryBase(cfg).length);
  const gltf = await loader.loadAsync(file);
  const model = gltf.scene;
  scene.add(model);
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3()).length() || 1;
  const center = box.getCenter(new THREE.Vector3());
  model.position.sub(center);
  camera.near = size / 100;
  camera.far = size * 100;
  camera.position.set(size * 0.55, size * 0.35, size * 0.75);
  camera.updateProjectionMatrix();
  controls.target.set(0, 0, 0);
  // A soft floor shadow so it doesn't float.
  const floor = new THREE.Mesh(
    new THREE.CircleGeometry(size * 0.6, 48),
    new THREE.MeshBasicMaterial({ color: dark ? 0x000000 : 0x8a8478, transparent: true, opacity: dark ? 0.35 : 0.12 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -box.getSize(new THREE.Vector3()).y / 2 - 0.001;
  scene.add(floor);
  const mixer = gltf.animations.length ? new THREE.AnimationMixer(model) : null;
  gltf.animations.forEach((clip) => mixer!.clipAction(clip).play());

  const resize = () => {
    const w = host.clientWidth;
    const h = host.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(h, 1);
    camera.updateProjectionMatrix();
  };
  new ResizeObserver(resize).observe(host);
  resize();
  const clock = new THREE.Clock();
  renderer.setAnimationLoop(() => {
    const dt = clock.getDelta();
    mixer?.update(dt);
    controls.update();
    renderer.render(scene, camera);
  });
});
