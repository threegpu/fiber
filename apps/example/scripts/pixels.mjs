// Non-vanish pixel gate for WebGPU routes: count the pixels of a screenshot
// that a colour predicate accepts. A shader that silently fails to compile on
// the WebGPU backend drops its draws without an exception — the console stays
// clean and the mesh is simply gone — so the only honest check is pixels.
//
//   node scripts/pixels.mjs <png> [preset]
//
// Presets are predicates on (r, g, b, h, s, v) — rgb 0..255, hue degrees,
// s/v 0..1. Prints the hit count, the total, and the fraction; a caller
// compares against a threshold it logs as evidence.
//
// `bark` is deliberately NOT a brown hue band: under the example routes' sky
// environment a #5d4037 trunk renders as a desaturated warm mauve (measured
// ~rgb 149,142,146 on /plant), so it is picked out as "warm and mid-value" —
// red above green, not bluish, neither the white chrome nor the dark panel.
// Ground (green-grey), leaves (green) and sky (blue) all fail `r > g`.

import { readFileSync } from "node:fs";
import { PNG } from "pngjs";

const PRESETS = {
  bark: (r, g, b, _h, _s, v) => r > g + 2 && r >= b - 4 && v > 0.15 && v < 0.85,
  leaf: (_r, _g, _b, h, s, v) => h >= 70 && h <= 160 && s >= 0.15 && v >= 0.08 && v <= 0.95,
};

function hsv(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, max === 0 ? 0 : d / max, max];
}

const [file, preset = "bark"] = process.argv.slice(2);
const accept = PRESETS[preset];
if (!file || !accept) {
  console.error(`usage: node scripts/pixels.mjs <png> [${Object.keys(PRESETS).join("|")}]`);
  process.exit(2);
}
const png = PNG.sync.read(readFileSync(file));
let hits = 0;
const total = png.width * png.height;
for (let i = 0; i < png.data.length; i += 4) {
  const r = png.data[i];
  const g = png.data[i + 1];
  const b = png.data[i + 2];
  const [h, s, v] = hsv(r / 255, g / 255, b / 255);
  if (accept(r, g, b, h, s, v)) hits++;
}
console.log(JSON.stringify({ file, preset, hits, total, fraction: +(hits / total).toFixed(4) }));
