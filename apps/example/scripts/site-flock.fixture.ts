import assert from "node:assert/strict";
import * as THREE from "three/webgpu";
import { evaluateWorld, flockVisible, HOUR, surfacePoint, RADIUS, DAY } from "../src/site/world-state";
import { flockBodyGeometry, flockTransforms, wingGeometry } from "../src/site/world-geometry";

const seeds = [0x53ab192, 1, 237, 0x12345678];
const shapes = [wingGeometry(), wingGeometry(), flockBodyGeometry()];
export function flockSamples(seed: number, age: number) {
  const state = evaluateWorld(seed, age), camera = new THREE.PerspectiveCamera(48, 1.6, 0.00001, 800);
  camera.position.fromArray(state.camera); camera.lookAt(new THREE.Vector3(...state.target)); camera.updateMatrixWorld();
  const visible = (v: THREE.Vector3) => { const p = v.clone().project(camera); return Math.abs(p.x) < 1 && Math.abs(p.y) < 1 && p.z > -1 && p.z < 1; };
  let birds = 0, waterSamples = 0, highest = -Infinity, minimumClearance = Infinity, minimumBirdScreenY = Infinity;
  let minimumBirdClearance = Infinity;
  for (let i = 0; i < 9; i++) {
    const transforms = flockTransforms(seed, state, i);
    for (let part = 0; part < shapes.length; part++) {
      const vertices = shapes[part].getAttribute("position");
      const birdMatrix = transforms.bird.clone().multiply(transforms.parts[part]);
      const shadowMatrix = transforms.shadow?.clone().multiply(transforms.parts[part]);
      for (let k = 0; k < vertices.count; k++) {
        const vertex = new THREE.Vector3().fromBufferAttribute(vertices, k);
        const bird = vertex.clone().applyMatrix4(birdMatrix);
        minimumBirdScreenY = Math.min(minimumBirdScreenY, bird.clone().project(camera).y);
        const ground = surfacePoint(seed, bird.x, bird.z)[1];
        const waterBelowBird = Math.sqrt((RADIUS + state.tide) ** 2 - bird.x ** 2 - bird.z ** 2);
        const clearance = bird.y - Math.max(ground, waterBelowBird);
        minimumBirdClearance = Math.min(minimumBirdClearance, clearance);
        if (visible(bird) && clearance > 0) birds++;
        if (!shadowMatrix) continue;
        const shadow = vertex.applyMatrix4(shadowMatrix);
        const land = surfacePoint(seed, shadow.x, shadow.z)[1];
        highest = Math.max(highest, shadow.y - land);
        const water = Math.sqrt((RADIUS + state.tide) ** 2 - shadow.x ** 2 - shadow.z ** 2);
        const clearRay = () => {
          for (let step = 1; step < 16; step++) {
            const p = camera.position.clone().lerp(shadow, step / 16);
            if (p.y <= surfacePoint(seed, p.x, p.z)[1]) return false;
          }
          return true;
        };
        if (visible(shadow) && water - land > 0.04 && shadow.y > land && Math.abs(shadow.y - water) < 0.04 && clearRay()) {
          waterSamples++;
          minimumClearance = Math.min(minimumClearance, shadow.y - land);
        }
      }
    }
  }
  return { seed, age, gate: flockVisible(state), birds, waterSamples, highest, minimumClearance, minimumBirdScreenY, minimumBirdClearance };
}
if (!process.argv.includes("--shadow")) {
  for (const age of [60 * HOUR + 20, 71 * HOUR, 72 * HOUR - 0.001]) {
    assert.equal(flockVisible(evaluateWorld(seeds[0], age)), false, `no bird or shadow draws before 72h: ${age}`);
  }
  console.log("PASS: production reveal gate stays closed before 72h");
}
if (!process.argv.includes("--gate")) {
  for (const seed of seeds) {
    const lead = flockSamples(seed, 72 * HOUR);
    console.log(lead);
    assert(lead.gate, "lead-in must use an open production gate");
    assert(lead.waterSamples >= 300, "actual articulated shadow vertices must be visible above land on open water");
    assert.equal(lead.birds, 0, "all actual bird vertices must remain outside frame during the lead-in");
    assert(lead.minimumBirdScreenY > 1, "the whole articulated flock must be above the top clipping plane");
    const after = flockSamples(seed, 72 * HOUR + 20);
    console.log({ subsequent: after });
    assert(after.gate && after.birds > 20, "a subsequent age must expose actual bird geometry");
    const laterThatWeek = flockSamples(seed, 78 * HOUR + 60);
    assert(laterThatWeek.minimumBirdClearance > 0, "the flock must clear the terrain and water during the later low-sun flight");
    const returnFlight = flockSamples(seed, 30 * DAY + 69 * HOUR + 20);
    assert(returnFlight.minimumBirdClearance > 0, "the return flight must clear the terrain and water");
    assert(returnFlight.gate && returnFlight.birds > 20, "later bay returns must expose actual birds, not only an open gate");
  }
  assert(flockVisible(evaluateWorld(seeds[0], 30 * DAY + 69 * HOUR)), "later bay returns retain the flock");
  for (const age of [72 * HOUR, 72 * HOUR + 240, 30 * DAY + 69 * HOUR]) {
    const before = flockTransforms(seeds[0], evaluateWorld(seeds[0], age - 0.001), 0).bird.elements;
    const after = flockTransforms(seeds[0], evaluateWorld(seeds[0], age + 0.001), 0).bird.elements;
    assert(Math.max(...before.map((value, i) => Math.abs(value - after[i]))) < 0.01, "flight transforms remain continuous at repeat and later-visit seams");
  }
  console.log("PASS: actual shared bird/shadow geometry, open water and subsequent reveal for four seeds");
}
