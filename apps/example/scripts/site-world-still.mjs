// Generate the no-JavaScript opening from the same equations as world-materials.ts.
// This is a coded still, not evidence of a WebGPU render.
import sharp from "sharp";
import { fileURLToPath } from "node:url";
import { tsImport } from "tsx/esm/api";
const { evaluateWorld, poolPoint } = await tsImport("../src/site/world-state.ts", import.meta.url);
const width = 1440, height = 900, seed = 0x53ab192;
const pixels = Buffer.alloc(width * height * 3);
const fract = x => x - Math.floor(x);
const srgb = x => Math.round(255 * Math.min(1, x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055));
const initial = evaluateWorld(seed, 0), pool = poolPoint(seed);
const normalize = a => { const length = Math.hypot(...a); return a.map(v => v / length); };
const forward = normalize(initial.target.map((v, i) => v - initial.camera[i]));
const right = normalize([-forward[2], 0, forward[0]]);
const up = [-right[2] * forward[1], right[2] * forward[0] - right[0] * forward[2], right[0] * forward[1]];
const tangent = Math.tan(48 * Math.PI / 360);
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
  const px = (x + 0.5) / width - 0.5, py = 0.5 - (y + 0.5) / height;
  const curl = Math.sin(py * 8 + Math.sin(px * 5) * 1.2) * 0.065;
  const edge = px + curl + py * 0.4 + 0.48;
  const ray = normalize(forward.map((v, i) => v + right[i] * px * 2 * tangent * width / height + up[i] * py * 2 * tangent));
  const q = ray.map((v, i) => v * 31 + (initial.camera[i] - pool[i]) * 0.008);
  const detail = Math.sin(q[0] * 2.7 + Math.sin(q[2] * 3.1)) * Math.sin(q[1] * 3.3 + q[2] * 1.7) * 0.3 + 0.65;
  const threads = Math.sin(q[1] * 11 + Math.sin(q[0] * 7) + q[2] * 5) * 0.12 + 0.88;
  const veil = Math.exp(-Math.abs(edge + Math.sin(q[2] * 2 + q[1]) * 0.012) * 34) * detail * threads;
  const distant = Math.exp(-Math.abs(px + curl * 0.65 + py * 0.4 + 0.54 + Math.sin(ray[1] * 70 + ray[2] * 23) * 0.012) * 65);
  const filament = Math.exp(-Math.abs(edge + 0.065 + Math.sin(py * 13) * 0.015) * 160);
  const cx = px * 700, cy = py * 420;
  const hash = fract(Math.sin(Math.floor(cx) * 12.9898 + Math.floor(cy) * 78.233 + seed % 10000) * 43758.5453);
  const star = Math.max(0, 1 - Math.hypot(fract(cx) - 0.5, fract(cy) - 0.5) * 4) ** 4 * (hash >= 0.997 ? 1 : 0);
  const color = [0.0018 + 0.15 * veil + 0.045 * distant + 0.11 * filament + 0.36 * star, 0.0024 + 0.043 * veil + 0.018 * distant + 0.0415 * filament + 0.43 * star, 0.0045 + 0.27 * veil + 0.095 * distant + 0.0175 * filament + 0.55 * star];
  for (let c = 0; c < 3; c++) pixels[(y * width + x) * 3 + c] = srgb(color[c]);
}
const path = fileURLToPath(new URL("../public/world-opening.png", import.meta.url));
await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toFile(path);
console.log(`Coded opening: ${path}`);
