import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

const TURN_STEP = Math.PI / 12;

/** Shows a GLB in `holder`: drag to turn, scroll or pinch to zoom, arrow keys and +/- do the same. */
export async function showModel(holder, glb, label) {
  const { scene: model } = await new GLTFLoader().parseAsync(glb, "");
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.NeutralToneMapping;
  const scene = new THREE.Scene();
  const light = new THREE.PMREMGenerator(renderer);
  scene.environment = light.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 1.6;
  light.dispose();

  const box = new THREE.Box3().setFromObject(model);
  const radius = box.getBoundingSphere(new THREE.Sphere()).radius;
  model.position.sub(box.getCenter(new THREE.Vector3()));
  scene.add(model);

  const camera = new THREE.PerspectiveCamera(35, 1, radius / 50, radius * 50);
  const canvas = renderer.domElement;
  Object.assign(canvas, { tabIndex: 0 });
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", `${label}. Arrow keys turn it, plus and minus zoom.`);
  const controls = new OrbitControls(camera, canvas);
  controls.minDistance = radius * 1.1;
  controls.maxDistance = radius * 12;

  controls.autoRotateSpeed = 6;
  const clock = new THREE.Timer();
  let spinning = () => {};
  const spin = (on = !controls.autoRotate) => {
    if (on === controls.autoRotate) return;
    controls.autoRotate = on;
    clock.update();
    spinning(on);
    draw();
  };
  controls.addEventListener("start", () => spin(false));

  let drawn = 0;
  const draw = () => { drawn ||= requestAnimationFrame(() => { drawn = 0; clock.update(); if (controls.update(clock.getDelta()) || controls.autoRotate) draw(); renderer.render(scene, camera); }); };
  controls.addEventListener("change", draw);
  const place = (around, up, distance) => {
    camera.position.setFromSphericalCoords(distance, THREE.MathUtils.clamp(up, 0.05, Math.PI - 0.05), around);
    controls.target.set(0, 0, 0);
    draw();
  };
  const reset = () => place(0.45, 1.3, radius / Math.sin(THREE.MathUtils.degToRad(17.5)) * 1.05);
  canvas.addEventListener("keydown", (e) => {
    const s = new THREE.Spherical().setFromVector3(camera.position);
    const [around, up, zoom] = { ArrowLeft: [-TURN_STEP, 0, 1], ArrowRight: [TURN_STEP, 0, 1], ArrowUp: [0, -TURN_STEP, 1], ArrowDown: [0, TURN_STEP, 1],
      "+": [0, 0, 0.85], "=": [0, 0, 0.85], "-": [0, 0, 1.18] }[e.key] ?? [];
    if (around === undefined) return;
    spin(false);
    e.preventDefault();
    place(s.theta + around, s.phi + up, THREE.MathUtils.clamp(s.radius * zoom, controls.minDistance, controls.maxDistance));
  });

  const resize = new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: hgt } = holder;
    if (!w || !hgt) return;
    renderer.setSize(w, hgt);
    camera.aspect = w / hgt;
    camera.updateProjectionMatrix();
    draw();
  });
  holder.replaceChildren(canvas);
  resize.observe(holder);
  reset();

  const meshes = [];
  model.traverse((o) => { if (o.isMesh) meshes.push([o, o.material]); });
  const looks = {
    colour: null,
    shape: new THREE.MeshStandardMaterial({ color: 0xb8b8b2, roughness: 0.8 }),
    triangles: new THREE.MeshStandardMaterial({ color: 0xb8b8b2, roughness: 0.8, wireframe: true }),
  };
  return {
    reset,
    /** Starts or stops a slow spin; without an argument it switches. Dragging or an arrow key stops it. */
    spin,
    onSpin(tell) { spinning = tell; },
    /** colour: as it looks in a game. shape: plain grey. triangles: the wire frame. */
    look(name) { for (const [mesh, own] of meshes) mesh.material = looks[name] ?? own; draw(); },
    dispose() {
      cancelAnimationFrame(drawn); resize.disconnect(); controls.dispose();
      for (const [mesh, own] of meshes) { mesh.geometry.dispose(); for (const v of Object.values(own)) if (v?.isTexture) v.dispose(); own.dispose(); }
      looks.shape.dispose(); looks.triangles.dispose(); scene.environment.dispose();
      renderer.dispose(); renderer.forceContextLoss(); canvas.remove();
    },
  };
}
