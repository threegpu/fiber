import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { transitionOffsets } from "./site-proof.mjs";
const source = readFileSync(new URL("./site-world.browser.mjs", import.meta.url), "utf8");
const start = source.indexOf("async function smoothWindow("), end = source.indexOf("function sedimentSwitches()", start);
assert(start >= 0 && end > start, "test the browser harness's actual transition sampler");
const ages = [], report = {};
const sample = vm.runInNewContext("(" + source.slice(start, end).trim() + ")", {
  assert, report, transitionOffsets,
  seek: async (_page, age) => { ages.push(age); },
  art: async () => null, meanFrameColour: () => [20, 78, 86], assertMeanColourStep: () => {},
});
await sample({}, "wide", 100, 15, 0.5);
assert.equal(ages.length, 61, "wide proof must seek 61 frames, not the old 41-frame narrow window");
assert.deepEqual(ages, Array.from({ length: 61 }, (_, i) => 85 + i * 0.5));
ages.length = 0;
await sample({}, "narrow", 100);
assert.deepEqual(ages, Array.from({ length: 41 }, (_, i) => 98 + i * 0.1));
console.log("PASS: actual browser sampler seeks all 61 wide and 41 narrow ages (mock frames; no Chrome claim)");
