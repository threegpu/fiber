import assert from "node:assert/strict";
import * as world from "../src/site/world-state";
const sunColor = world.worldSunColor;
assert.equal(typeof sunColor, "function", "sun color must have a shared continuous sampler");
const below = sunColor(0.4 - 1e-7), above = sunColor(0.4 + 1e-7);
assert(Math.hypot(...below.map((v, i) => v - above[i])) < 0.00001, "sun color stays continuous across lightY=0.4");
assert.notDeepEqual(sunColor(0.3), sunColor(0.5), "warm and cool endpoints must differ");
for (let y = 0.3; y < 0.5; y += 0.001) {
  const a = sunColor(y), b = sunColor(y + 0.001);
  assert(Math.hypot(...a.map((v, i) => v - b[i])) < 0.01, "no color step within the blend");
}
console.log("PASS: sun color is continuous through the former hard-switch threshold");
