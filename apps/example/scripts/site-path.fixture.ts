import assert from "node:assert/strict";
import { DAY, HOUR, RADIUS, evaluateWorld, noise, poolPoint, surfacePoint } from "../src/site/world-state";
import { updateWorldWater, worldMaterials } from "../src/site/world-materials";
import { sandGeometry } from "../src/site/world-geometry";
import * as THREE from "three/webgpu";

// Independent copy of the rendered radial wave equation, sampled at the camera ray.
function depth(state: ReturnType<typeof evaluateWorld>, camera = state.camera) {
  const length = Math.hypot(...camera), x = camera[0] / length * RADIUS, z = camera[2] / length * RADIUS;
  const wave = Math.sin(x * 13 + state.motion * 0.06) * Math.sin(z * 19 - state.motion * 0.08) * 0.006;
  return RADIUS + state.tide + wave - length;
}
const waterProbe = worldMaterials(0x53ab192);
const seeds = [0x53ab192, ...Array.from({ length: 299 }, (_, i) => Math.floor(noise(i, 191) * 0x100000000))];
const crossings: { seed: number; age: number; depth: number }[] = [];
if (!process.argv.includes("--water")) {
  let minimumRatio = Infinity;
  const ages: number[] = [];
  for (let age = 3 * HOUR; age <= 30 * DAY; age += 600) ages.push(age);
  for (const crossing of [9.5 * DAY, 20.5 * DAY]) for (let second = -60; second <= 60; second++) ages.push(crossing + second);
  for (const seed of seeds) {
    const origin = poolPoint(seed), geometry = sandGeometry(seed), positions = geometry.getAttribute("position");
    const half = geometry.parameters.width / 2, segments = geometry.parameters.widthSegments, stride = segments + 1;
    const sandHeight = (x: number, z: number) => {
      const u = (x + half) / (2 * half) * segments, v = (z + half) / (2 * half) * segments;
      const column = Math.min(segments - 1, Math.max(0, Math.floor(u))), row = Math.min(segments - 1, Math.max(0, Math.floor(v)));
      const fx = u - column, fz = v - row, a = row * stride + column;
      // The actual PlaneGeometry triangles are (a,b,d) and (b,c,d).
      return origin[1] + (fx + fz <= 1
        ? positions.getY(a) * (1 - fx - fz) + positions.getY(a + 1) * fx + positions.getY(a + stride) * fz
        : positions.getY(a + 1) * (1 - fz) + positions.getY(a + stride) * (1 - fx) + positions.getY(a + stride + 1) * (fx + fz - 1));
    };
    assert(sandHeight(0, 0) > surfacePoint(seed, origin[0], origin[2])[1] + 0.000049, "clearance must include the real raised sand, not the bare field");
    for (const age of ages) {
      const state = evaluateWorld(seed, age), offset = Math.min(0.12, state.distance * 0.006);
      if (Math.abs(state.camera[0]) > 10 || state.camera[2] < -12 || state.camera[2] > 12) continue;
      // Bare terrain's slope is under 5 in this bay. For the real sand
      // triangles, test every endpoint and triangle boundary along the full
      // parallax interval; a linear triangle cannot peak between them.
      let highest = surfacePoint(seed, state.camera[0], state.camera[2])[1] + offset * 5;
      const x = state.camera[0] - origin[0], z = state.camera[2] - origin[2];
      if (Math.abs(z) <= half && Math.abs(x) <= half + offset) {
        const left = Math.max(-half, x - offset), right = Math.min(half, x + offset), cell = 2 * half / segments;
        highest = Math.max(highest, sandHeight(left, z), sandHeight(right, z));
        const rowFraction = (z + half) / cell - Math.floor((z + half) / cell);
        for (let column = Math.max(0, Math.floor((left + half) / cell)); column <= Math.min(segments, Math.ceil((right + half) / cell)); column++) {
          for (const sample of [-half + column * cell, -half + (column + 1 - rowFraction) * cell]) {
            if (sample >= left && sample <= right) highest = Math.max(highest, sandHeight(sample, z));
          }
        }
      }
      const clearance = state.camera[1] - offset - highest;
      minimumRatio = Math.min(minimumRatio, clearance / state.distance);
      assert(clearance >= state.distance * 0.05, `raised-sand clearance seed=${seed} day=${age / DAY} ratio=${clearance / state.distance}`);
    }
    geometry.dispose();
  }
  console.log(`PASS: camera clearance above terrain and raised sand for all parallax offsets, 300 seeds, 600s cycle steps and 1s crossing steps; minimum ratio=${minimumRatio}`);
}
if (!process.argv.includes("--terrain")) {
  for (const seed of seeds) {
    let previous = evaluateWorld(seed, 3 * HOUR), count = 0;
    const tintSamples: ReturnType<typeof evaluateWorld>[][] = [];
    for (let age = 3 * HOUR + 600; age <= 30 * DAY; age += 600) {
      const state = evaluateWorld(seed, age);
      if ((depth(state) > 0) !== (depth(previous) > 0)) {
        count++;
        let low = age - 600, high = age;
        for (let i = 0; i < 30; i++) {
          const middle = (low + high) / 2;
          if ((depth(evaluateWorld(seed, middle)) > 0) === (depth(previous) > 0)) low = middle; else high = middle;
        }
        const crossing = (low + high) / 2;
        crossings.push({ seed, age: crossing, depth: depth(evaluateWorld(seed, crossing)) });
        tintSamples.push([evaluateWorld(seed, crossing - 0.001), evaluateWorld(seed, crossing + 0.001), state]);
      }
      previous = state;
    }
    assert.equal(count, 2, `exactly one descent and ascent, tide and waves included, seed=${seed}`);
    for (const [before, after, state] of tintSamples) {
      const tint = (s: typeof state) => { updateWorldWater(waterProbe, s); return waterProbe.underwaterMix.value; };
      assert.equal(typeof tint(before), "number", "underwater tint must follow camera depth");
      const fine = Math.abs(tint(before) - tint(after));
      const coarse = Math.abs(tint(evaluateWorld(seed, before.age - 0.009)) - tint(evaluateWorld(seed, after.age + 0.009)));
      assert(fine < 0.001 && fine <= coarse * 0.2 + 1e-9, `tint differences converge continuously at crossing seed=${seed} age=${before.age} fine=${fine} coarse=${coarse}`);
      assert(Math.abs(tint(state) - Math.max(0, Math.min(1, (depth(state) + 0.025) / 0.05))) < 0.2, "tint tracks actual local depth, not magnification");
    }
  }
  assert.equal(worldMaterials(seeds[0]).water.side, THREE.DoubleSide, "water must render from both sides");
  console.log(`PASS: ${crossings.length} water crossings, 300 seeds, continuous depth-driven tint and double-sided water`);
}
