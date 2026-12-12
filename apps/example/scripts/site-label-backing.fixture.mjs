import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { minimumTextContrast } from "./site-proof.mjs";
const css = readFileSync(new URL("../src/site/landing.css", import.meta.url), "utf8");
const backing = css.match(/--tg-label-backing:\s*(#[\da-f]{8})/i)?.[1] ?? css.match(/\.tg-stage-coordinate\s*\{[^}]*background:\s*(#[\da-f]{8})/i)?.[1];
assert(backing, "label backing must expose its estimated colour");
const rgba = [1, 3, 5, 7].map(i => parseInt(backing.slice(i, i + 2), 16));
const rect = [{ x: 0, y: 0, width: 1, height: 1 }];
for (const selector of [".tg-stage-coordinate", ".tg-foundation > span", ".tg-foundation > div", ".tg-foundation i"]) {
  const block = css.split(selector + " {")[1]?.split("}")[0];
  const colour = block?.match(/color:\s*(#[\da-f]{6})/i)?.[1];
  assert(colour, `text colour must exist: ${selector}`);
  const foreground = [1, 3, 5].map(i => parseInt(colour.slice(i, i + 2), 16));
  const contrast = background => minimumTextContrast(foreground, { width: 1, height: 1, data: Buffer.from([...background.map((v, i) => Math.round(v * (1 - rgba[3] / 255) + rgba[i] * rgba[3] / 255)), 255]) }, rect);
  const brown = contrast([180, 160, 140]);
  assert(brown < 8.5, `${selector}: brown-scene backing remains too heavy, estimated contrast=${brown}`);
  assert(contrast([200, 200, 200]) >= 5, `${selector}: estimated bright-scene contrast must stay at least 5`);
  console.log(selector, { brownEstimate: brown, brightEstimate: contrast([200, 200, 200]) });
}
console.log("PASS: lighter label backings estimate at least 5:1 through scene levels up to 200; actual blurred pixels require Chrome");
