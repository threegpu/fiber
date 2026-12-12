import assert from "node:assert/strict";
import { DAY, evaluateWorld, noise } from "../src/site/world-state";
import { updateWorldWater, worldMaterials } from "../src/site/world-materials";
import { renderedWaterDepth } from "./site-water-surface";

const waterProbe = worldMaterials(0x53ab192);
const materialTint = (age: number, seed: number) => { updateWorldWater(waterProbe, evaluateWorld(seed, age)); return waterProbe.underwaterMix.value; };
for (const seed of [0x53ab192, ...Array.from({ length: 299 }, (_, i) => Math.floor(noise(i, 191) * 0x100000000))]) {
  let countCycle = 0, wasUnder = false;
  for (let age = 8.5 * DAY; age <= 21.5 * DAY; age += 600) {
    const under = renderedWaterDepth(evaluateWorld(seed, age)) > 0;
    if (under !== wasUnder) countCycle++;
    wasUnder = under;
  }
  assert.equal(countCycle, 2, `real water crossings over the whole bay visit seed=${seed}`);
  for (const [start, end] of [[8.5, 12], [18, 21.5]]) {
    let low = start * DAY, high = end * DAY;
    const before = evaluateWorld(seed, low).waterDepth > 0;
    for (let i = 0; i < 32; i++) {
      const middle = (low + high) / 2;
      if ((evaluateWorld(seed, middle).waterDepth > 0) === before) low = middle; else high = middle;
    }
    const root = (low + high) / 2;
    let previous = renderedWaterDepth(evaluateWorld(seed, root - 600)) > 0, count = 0;
    for (let age = root - 599; age <= root + 600; age++) {
      const next = renderedWaterDepth(evaluateWorld(seed, age)) > 0;
      if (next !== previous) {
        count++;
        let a = age - 1, b = age;
        for (let i = 0; i < 24; i++) {
          const middle = (a + b) / 2;
          if ((renderedWaterDepth(evaluateWorld(seed, middle)) > 0) === previous) a = middle; else b = middle;
        }
        const at = (a + b) / 2;
        const tintBefore = materialTint(at - 0.001, seed), tintAfter = materialTint(at + 0.001, seed);
        assert(Math.abs(tintBefore - tintAfter) < 0.001, "tint stays continuous through the actual water triangle");
      }
      previous = next;
    }
    assert.equal(count, 1, `one rendered triangle-mesh water crossing seed=${seed} day=${root / DAY}`);
  }
}
console.log("PASS: rendered water triangles cross once each way, 300 seeds, 1s steps around crossings, continuous tint");
