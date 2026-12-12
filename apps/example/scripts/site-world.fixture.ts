import assert from "node:assert/strict";
import { HOUR, DAY, RADIUS, createWorldClock, evaluateWorld, terrainHeight, flockPose, poolPoint, projectFlockShadow, updateWorldProjection, worldLight } from "../src/site/world-state";
import * as THREE from "three/webgpu";
import { lights } from "three/tsl";
import { worldGeometry, animalGeometry, sandGeometry } from "../src/site/world-geometry";
import { worldMaterials } from "../src/site/world-materials";

const seed = 0x53ab192;
// The real browser found a small resume/reopen image difference. A fresh
// camera at day 30 must have exactly the same projection as a resumed one.
const fresh = new THREE.PerspectiveCamera(48, 1.6, 0.1, 2400);
const resumedCamera = new THREE.PerspectiveCamera(48, 1.6, 0.000005, 800);
const orbit = evaluateWorld(seed, 30 * DAY);
updateWorldProjection(fresh, orbit.distance); updateWorldProjection(resumedCamera, orbit.distance);
assert.deepEqual(fresh.projectionMatrix.elements, resumedCamera.projectionMatrix.elements, "fresh and resumed projection must match");
const at = (age: number) => evaluateWorld(seed, age);
assert.equal(at(0).ignition, 0);
assert.equal(at(HOUR - 1).ignition, 0);
assert(at(HOUR + 60).ignition > 0);
assert.equal(at(3 * HOUR).planets, 1);
assert(at(48 * HOUR).growth > at(10 * HOUR).growth);
assert(at(14 * DAY).micro > 0.99);
assert.equal(at(30 * DAY).micro, 0);
assert.equal(at(0).atmosphere, 0);
assert(at(10 * HOUR).atmosphere > 0.9, "dawn must have a surface atmosphere");
assert(Math.hypot(...poolPoint(seed)) < RADIUS - 0.035, "the micro bed must lie below the spherical water at low tide");
for (let visitSeed = 0; visitSeed < 256; visitSeed++) assert(Math.hypot(...poolPoint(visitSeed)) < RADIUS - 0.045, "the pool stays wet across seeds, low tide and wave troughs");
for (const age of [0, 2, 6, 10, HOUR, 3 * HOUR, 10 * HOUR, 48 * HOUR, 72 * HOUR, 7 * DAY, 14 * DAY, 30 * DAY, 180 * DAY, 730 * DAY]) {
  const state = at(age);
  assert.deepEqual(state, at(age), `direct jump must be deterministic at ${age}`);
  assert.notDeepEqual(state, evaluateWorld(seed + 1, age));
  assert(Object.values(state).flat().every(v => typeof v !== "number" || Number.isFinite(v)));
  for (const delta of [-0.001, 0.001]) {
    const near = at(age + delta);
    assert(Math.hypot(...state.camera.map((v, i) => v - near.camera[i])) < 0.01, `continuous camera at ${age}`);
    assert(Math.hypot(...worldLight(state).map((v, i) => v - worldLight(near)[i])) < 0.01, `continuous light at ${age}`);
  }
}
assert.deepEqual(at(NaN), at(0));
assert.deepEqual(at(Infinity), at(0));
assert.deepEqual(at(-100), at(0));
assert.deepEqual(at(30 * DAY).camera, at(3 * HOUR).camera);
const data = new Map<string, string>();
const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
let now = 1000000;
const clock = createWorldClock({ now: () => now, storage: () => storage, entropy: () => seed });
assert.equal(clock.age(), 0);
now += 3 * HOUR * 1000;
assert.equal(clock.age(), 3 * HOUR);
const reopened = createWorldClock({ now: () => now, storage: () => storage, entropy: () => seed + 1 });
assert.equal(reopened.seed, seed);
assert.deepEqual(at(clock.age()), evaluateWorld(reopened.seed, reopened.age()));
now -= 1e12;
assert.equal(clock.age(), 0, "wall-clock rollback is bounded");
now = 1000000;
const unavailable = createWorldClock({ now: () => now, storage: () => { throw Error("denied"); }, entropy: () => seed });
now += 2000;
assert.equal(unavailable.age(), 2);
for (const corrupt of ["null", "{}", '{"seed":-1,"firstVisit":0}', '{"seed":1,"firstVisit":null}', "no json"]) {
  data.set("threegpu.world.v1", corrupt);
  assert.equal(createWorldClock({ now: () => now, storage: () => storage, entropy: () => seed }).seed, seed);
}
for (const age of [14 * DAY - 1, 14 * DAY, 14 * DAY + 1]) {
  assert(Number.isFinite(terrainHeight(seed, 0.7, -3)));
  assert.deepEqual(flockPose(seed, age, 2), flockPose(seed, age, 2));
}
const bird = flockPose(seed, 72 * HOUR, 0);
const light: [number, number, number] = [-0.6, 0.65, 0.45];
const shadow = projectFlockShadow(bird, light, 0);
assert(shadow, "flock must project onto the bay");
assert(Math.abs(Math.hypot(...shadow.center) - RADIUS) < 1e-9);
const ray = [shadow.center[0] - bird.x, shadow.center[1] - bird.y, shadow.center[2] - bird.z];
assert(Math.hypot(ray[1] * light[2] - ray[2] * light[1], ray[2] * light[0] - ray[0] * light[2], ray[0] * light[1] - ray[1] * light[0]) < 1e-9, "shadow follows the same light ray");
const revealAge = 72 * HOUR - 10, reveal = at(revealAge);
for (const hours of [3, 5, 8, 10]) {
  const approach = at(hours * HOUR);
  const camera = new THREE.PerspectiveCamera(48, 1440 / 900, 0.1, 2400);
  camera.position.fromArray(approach.camera); camera.lookAt(new THREE.Vector3(...approach.target)); camera.updateMatrixWorld();
  const star = camera.position.clone().addScaledVector(new THREE.Vector3(...worldLight(approach)).normalize(), 1000).project(camera);
  assert(Math.abs(star.x) < 1 && Math.abs(star.y) < 1, `the light source stays in the approach frame at ${hours}h`);
}
const revealCamera = new THREE.PerspectiveCamera(48, 1440 / 900, 0.1, 800);
revealCamera.position.fromArray(reveal.camera);
revealCamera.lookAt(new THREE.Vector3(...reveal.target)); revealCamera.updateMatrixWorld();
let seenBirds = 0, seenShadows = 0;
for (let i = 0; i < 9; i++) {
  const pose = flockPose(seed, revealAge, i);
  const projected = projectFlockShadow(pose, worldLight(reveal), reveal.tide);
  const visible = (p: number[]) => { const v = new THREE.Vector3(...p).project(revealCamera); return Math.abs(v.x) < 1 && Math.abs(v.y) < 1 && v.z < 1; };
  if (visible([pose.x, pose.y, pose.z])) seenBirds++;
  if (projected && visible(projected.center)) seenShadows++;
}
assert.equal(seenBirds, 0, "flock must still be outside the camera");
assert(seenShadows > 0, "its projected shadows must arrive first");
console.log("PASS: thresholds, finite ages, direct jumps, cycle seam, reload, rollback, storage denial and corrupt records");

const terrain = worldGeometry(seed);
const animal = animalGeometry();
const sand = sandGeometry(seed);
for (const geometry of [terrain.globe, terrain.cap, animal, sand]) {
  const positions = geometry.getAttribute("position"), normals = geometry.getAttribute("normal");
  assert(positions.count > 100, "real procedural vertices must exist");
  assert([...positions.array].every(Number.isFinite));
  for (let i = 0; i < normals.count; i++) assert(Math.hypot(normals.getX(i), normals.getY(i), normals.getZ(i)) > 0.9, `valid normal ${i}`);
}
const cap = terrain.cap.getAttribute("position"), globe = terrain.globe.getAttribute("position");
for (let i = 0; i <= 192; i++) for (let axis = 0; axis < 3; axis++) {
  assert(Math.abs(cap.getComponent(128 * 193 + i, axis) - globe.getComponent(i, axis)) < 0.00001, "cap/globe shore boundary must match");
}
const materials = worldMaterials(seed);
const renderer = new THREE.WebGPURenderer({ canvas: { width: 1, height: 1 } as HTMLCanvasElement });
renderer.backend.capabilities.getUniformBufferLimit = () => 65536;
renderer.hasFeature = () => false;
const shaderResults = [];
for (const [name, geometry, material] of [
  ["sky", new THREE.PlaneGeometry(), materials.sky],
  ["land", terrain.cap, materials.land],
  ["water", new THREE.SphereGeometry(40, 16, 16), materials.water],
  ["cloud", new THREE.SphereGeometry(43, 16, 16), materials.cloud],
  ["animal", animal, materials.glass],
  ["sediment", sand, materials.sand],
] as const) {
  const builder = new THREE.WGSLNodeBuilder(new THREE.Mesh(geometry, material), renderer);
  builder.camera = new THREE.PerspectiveCamera();
  builder.scene = new THREE.Scene();
  builder.lightsNode = lights([new THREE.DirectionalLight(), new THREE.AmbientLight()]);
  builder.build();
  assert(builder.vertexShader.includes("@vertex"));
  assert(builder.fragmentShader.includes("@fragment"));
  assert(!builder.fragmentShader.includes("NaN"));
  shaderResults.push({ name, vertexBytes: builder.vertexShader.length, fragmentBytes: builder.fragmentShader.length });
}
console.log("PASS: real WGSL construction (no device or rendered-pixel claim)", JSON.stringify(shaderResults));
