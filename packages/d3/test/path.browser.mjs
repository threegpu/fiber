import { checkPlacement } from "./placement-proof.mjs";
// Browser SVG versus actual WebGPU. Keeps the frozen 128/32 twin constants;
// exact covered probes additionally protect low-contrast compositing defects.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { createServer } from "vite";
import puppeteer from "puppeteer-core";
import sharp from "sharp";

const root = fileURLToPath(new URL(".", import.meta.url)), repo = resolve(root, "../../..");
const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const mutation = option("mutation") || "";
const artifacts = option("artifacts") || `/private/tmp/d3-path-proof${mutation ? `-${mutation}` : ""}`;
mkdirSync(artifacts, { recursive: true });
const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((path) => path && existsSync(path));
assert.ok(executablePath, "Set CHROME_PATH to WebGPU Chrome");
const mutations = {
  hole: ["path-geometry.ts", "const shapes = flat.toShapes();", "const shapes = flat.toShapes(); for (const shape of shapes) shape.holes = [];"],
  cap: ["path-geometry.ts", "function tessellateStroke(input: Vector2[], closed: boolean, mark: PathMark): BufferGeometry | null {", 'function tessellateStroke(input: Vector2[], closed: boolean, mark: PathMark): BufferGeometry | null { mark = { ...mark, cap: "butt" };'],
  join: ["path-geometry.ts", "function tessellateStroke(input: Vector2[], closed: boolean, mark: PathMark): BufferGeometry | null {", 'function tessellateStroke(input: Vector2[], closed: boolean, mark: PathMark): BufferGeometry | null { mark = { ...mark, join: "bevel" };'],
  order: ["shape-renderer.ts", "for (const operation of operations) {", "for (const operation of [...operations].reverse()) {"],
  opacity: ["shape-renderer.ts", "material.fragmentNode = vec4(rgb, alpha).mul(mark.opacity);", "material.fragmentNode = vec4(rgb, alpha);"],
};
if (mutation) assert.ok(mutations[mutation], "Unknown source mutation");
let mutationApplied = false;
const server = await createServer({ configFile: false, root, server: { host: "127.0.0.1", port: 0 }, plugins: mutation ? [{
  name: "path-source-mutation", enforce: "pre", transform(code, id) {
    const [file, before, after] = mutations[mutation];
    if (!id.endsWith(`/packages/d3/src/${file}`)) return;
    assert.ok(code.includes(before), `Source pattern missing for ${mutation}`);
    mutationApplied = true; return code.replace(before, after);
  },
}] : [], resolve: { alias: [
  { find: "three/webgpu", replacement: resolve(repo, "node_modules/three/build/three.webgpu.js") },
  { find: "three/tsl", replacement: resolve(repo, "node_modules/three/build/three.tsl.js") },
  { find: /^@threegpu\/fiber$/, replacement: resolve(repo, "packages/fiber/src/canvas-overlay.ts") },
] } });
await server.listen();
const probes = {
  paths: [[285, 90], [285, 40], [80, 230], [230, 200]],
  "path-caps": [[44, 60], [44, 150], [40, 240], [40, 140], [40, 230], [280, 60], [280, 150], [280, 240]],
  "path-joins": [[70, 38], [190, 40], [310, 50], [70, 170], [190, 170], [310, 170]],
  "path-fill-rules": [[70, 100], [195, 100], [320, 100], [30, 60]],
  "path-opacity": [[100, 100], [60, 100], [40, 100], [170, 170], [155, 170], [210, 170], [300, 120], [270, 90], [300, 170]],
  "path-transforms": [[152, 123], [102, 123], [202, 123], [20, 20]],
};
let browser;
const errors = [], results = [];
const pixels = async (image) => sharp(Buffer.from(image.split(",")[1], "base64")).ensureAlpha().raw().toBuffer();
const probe = (data, width, x, y) => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];
try {
  browser = await puppeteer.launch({ executablePath, headless: true, args: ["--enable-unsafe-webgpu"] });
  const page = await browser.newPage();
  page.on("pageerror", (error) => errors.push(error.stack || error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto(`${server.resolvedUrls.local[0]}path.html`);
  await page.waitForFunction(() => window.d3PathReady, { timeout: 30_000 });
  for (const dpr of [1, 2]) for (const fixture of Object.keys(probes)) {
    const row = await page.evaluate(({ fixture, dpr }) => window.d3PathProof.render(fixture, dpr), { fixture, dpr });
    const actual = await pixels(row.actual), expected = await pixels(row.expected);
    let differingPixels = 0;
    for (let index = 0; index < actual.length; index += 4) if (actual.subarray(index, index + 4).some((value, channel) => Math.abs(value - expected[index + channel]) > 128)) differingPixels++;
    const measured = probes[fixture].map(([x, y]) => {
      const gpu = probe(actual, row.width, x * dpr, y * dpr), svg = probe(expected, row.width, x * dpr, y * dpr);
      return { x, y, actual: gpu, expected: svg, max: Math.max(...gpu.map((value, channel) => Math.abs(value - svg[channel]))) };
    });
    results.push({ fixture, dpr, differingPixels, sampledPixels: row.width * row.height, probes: measured });
    for (const key of ["actual", "expected"]) writeFileSync(resolve(artifacts, `${fixture}-${dpr}-${key}.png`), Buffer.from(row[key].split(",")[1], "base64"));
  }
  const update = await page.evaluate(() => window.d3PathProof.update());
  const initial = await pixels(update.initial), moved = await pixels(update.moved), empty = await pixels(update.empty);
  const retained = { initial: probe(initial, 400, 40, 40), old: probe(moved, 400, 40, 40), moved: probe(moved, 400, 240, 240), empty: probe(empty, 400, 240, 240), textures: update.textures, afterTextures: update.afterTextures };
  await checkPlacement(page, "path", artifacts);
  const cleanup = await page.evaluate(() => window.d3PathProof.dispose());
  writeFileSync(resolve(artifacts, "result.json"), JSON.stringify({ mutation, mutationApplied, results, retained, cleanup, errors }, null, 2));
  assert.deepEqual(errors, [], "Browser/setup failure cannot count as mutation evidence");
  if (mutation) assert.equal(mutationApplied, true, "Source mutation was not applied");
  assert.deepEqual(retained.initial, [0, 0, 0, 255]);
  assert.deepEqual(retained.old, [255, 255, 255, 255]);
  assert.deepEqual(retained.moved, [0, 0, 0, 255]);
  assert.deepEqual(retained.empty, [255, 255, 255, 255]);
  assert.equal(retained.textures, retained.afterTextures, "Path edits leaked target resources");
  assert.equal(cleanup.textures, cleanup.baselineTextures, "Path targets leaked after unmount");
  for (const row of results) {
    assert.ok(row.differingPixels <= 32, `${row.fixture}/${row.dpr} exceeds frozen 32-pixel twin threshold: ${row.differingPixels}`);
    for (const point of row.probes) assert.ok(point.max <= 1, `${row.fixture}/${row.dpr} strict interior (${point.x},${point.y}): ${point.actual} != ${point.expected}`);
  }
  console.log(JSON.stringify({ cases: results.length, strictProbes: results.reduce((count, row) => count + row.probes.length, 0), results: results.map(({ fixture, dpr, differingPixels }) => ({ fixture, dpr, differingPixels })), retained, cleanup, artifacts }));
} finally { await browser?.close(); await server.close(); }
