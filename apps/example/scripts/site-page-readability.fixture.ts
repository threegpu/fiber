import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { minimumTextContrast } from "./site-proof.mjs";
const css = readFileSync(new URL("../src/site/landing.css", import.meta.url), "utf8");
const rects = [{ x: 0, y: 0, width: 1, height: 1 }];
for (const selector of [".tg-footer p", ".tg-footer .tg-asset-credits", ".tg-closing > span", ".tg-card-top"]) {
  const block = css.split(selector + " {")[1]?.split("}")[0];
  const hex = block?.match(/color:\s*(#[\da-f]{6})/i)?.[1];
  assert(hex, `text must have a colour: ${selector}`);
  const foreground = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const ratio = minimumTextContrast(foreground, { width: 1, height: 1, data: Buffer.from([6, 8, 14, 255]) }, rects);
  assert(ratio >= 4.5, `${selector} must read on the opening: contrast=${ratio}`);
}
const { readingVeilOpacity, sceneShade } = require("../src/site/page-readability");
const { evaluateWorld, HOUR, DAY } = require("../src/site/world-state");
const shadeAt = (age: number) => sceneShade(evaluateWorld(0x53ab192, age));
assert.equal(shadeAt(0), 0, "the opening nebula keeps its brightness");
assert.equal(shadeAt(HOUR), 0, "the ignition keeps its brightness");
for (const age of [3 * HOUR, 10 * HOUR, 3 * DAY, 14 * DAY, 30 * DAY]) assert(shadeAt(age) >= 0.9, `a bright scene needs the shade at ${age}`);
for (let age = 0; age < 60 * DAY; age += 600) assert(Math.abs(shadeAt(age + 60) - shadeAt(age)) < 0.05, `the shade must move slowly at ${age}`);
assert.equal(readingVeilOpacity(0, 900), 0, "hero starts without the scroll veil");
assert.equal(readingVeilOpacity(500, 900), 0.9);
assert.equal(readingVeilOpacity(500, 844), 0.9);
let previous = 0;
for (let scroll = 0; scroll <= 1000; scroll++) {
  const next = readingVeilOpacity(scroll, 900);
  assert(next >= previous && next - previous < 0.006, "veil must rise smoothly"); previous = next;
}
console.log("PASS: opening text colours and one continuous, scroll-driven reading veil");
