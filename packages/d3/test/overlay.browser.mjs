import { checkPlacement } from "./placement-proof.mjs";
// Bounded C3 proof. Uses primary opaque colors to isolate ordering, transforms,
// nested alpha, and orientation. The strict composition gate checks interiors
// against SVG and independent math, and reports edge coverage separately.
// Run: node packages/d3/test/overlay.browser.mjs
import { createServer } from "vite";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import puppeteer from "puppeteer-core";
import sharp from "sharp";

const root = fileURLToPath(new URL(".", import.meta.url));
const repo = resolve(root, "../../..");
const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((path) => path && existsSync(path));
if (!executablePath) throw new Error("Set CHROME_PATH to WebGPU Chrome");
const artifacts = process.argv.find((arg) => arg.startsWith("--artifacts="))?.slice(12) ?? "/private/tmp/d3-c3-overlay-proof";
mkdirSync(artifacts, { recursive: true });
const server = await createServer({
  configFile: false,
  root,
  server: { host: "127.0.0.1", port: 0 },
  resolve: { alias: [
    { find: "three/webgpu", replacement: resolve(repo, "node_modules/three/build/three.webgpu.js") },
    { find: "three/tsl", replacement: resolve(repo, "node_modules/three/build/three.tsl.js") },
    // Exercise the real public hook without loading native Canvas dependencies.
    { find: /^@threegpu\/fiber$/, replacement: resolve(repo, "packages/fiber/src/canvas-overlay.ts") },
  ] },
});
await server.listen();
let browser;
const errors = [];
const results = [];
async function pixels(image) {
  return sharp(Buffer.from(image.split(",")[1], "base64")).removeAlpha().raw().toBuffer();
}
function probe(data, width, x, y) {
  return [...data.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)];
}
function checkProbe(actual, expected, label) {
  assert.ok(actual.every((value, channel) => Math.abs(value - expected[channel]) <= 2), `${label}: ${actual} != ${expected}`);
}
try {
  browser = await puppeteer.launch({ executablePath, headless: true, args: ["--enable-unsafe-webgpu"] });
  const page = await browser.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto(`${server.resolvedUrls.local[0]}overlay.html`);
  await page.waitForFunction(() => window.d3OverlayReady, { timeout: 30_000 });
  const probes = [
    ["circle", 30, 32, [1, 1, 1]],
    ["ellipse-over-circle", 51, 36, [1, 0, 0]],
    ["rect-over-ellipse", 87, 43, [0, 0, 1]],
    ["stroke-over-fill", 78, 44, [1, 0, 0]],
    ["rounded-corner", 75, 59, [0, 0, 0]],
    ["vertical-mirror", 30, 88, [0, 0, 0]],
    ["untransformed-origin", 16, 20, [0, 0, 0]],
  ];
  for (const dpr of [1, 2]) for (let depth = 0; depth <= 3; depth++) {
    const row = await page.evaluate((options) => window.d3OverlayProof.render(options.depth, "", options.dpr), { depth, dpr });
    assert.equal(row.presents, 1);
    assert.equal(row.svgReady, true);
    assert.equal(row.cameraPreserved, true);
    assert.deepEqual([row.width, row.height], [160 * dpr, 120 * dpr]);
    const data = await pixels(row.image);
    const measured = [];
    for (const [name, x, y, color] of probes) {
      const actual = probe(data, row.width, x * dpr, y * dpr);
      const expected = color.map((channel) => Math.round(channel * 255 * 0.5 ** depth));
      checkProbe(actual, expected, `${depth}/${dpr}/${name}`);
      measured.push({ name, actual, expected });
    }
    writeFileSync(resolve(artifacts, `depth-${depth}-dpr-${dpr}.png`), Buffer.from(row.image.split(",")[1], "base64"));
    results.push({ depth, dpr, measured });
  }
  // Each mutation must trip the same probes. The gate cannot silently accept
  // lost group alpha, wrong painter order, root transforms, corners, or paint.
  for (const mutation of ["opacity", "order", "root", "corner", "paint"]) {
    const row = await page.evaluate((mutation) => window.d3OverlayProof.render(3, mutation), mutation);
    const data = await pixels(row.image);
    const mismatches = probes.filter(([, x, y, color]) => {
      const actual = probe(data, row.width, x, y);
      return actual.some((value, channel) => Math.abs(value - Math.round(color[channel] * 255 / 8)) > 2);
    }).length;
    assert.ok(mismatches > 0, `${mutation} did not fail a probe`);
    results.push({ mutation, mismatches });
  }
  const update = await page.evaluate(() => window.d3OverlayProof.update());
  checkProbe(probe(await pixels(update.first), 160, 30, 32), [32, 32, 32], "retained before");
  const after = await pixels(update.second);
  checkProbe(probe(after, 160, 30, 32), [0, 0, 0], "retained old position");
  checkProbe(probe(after, 160, 30, 76), [32, 32, 32], "retained new position");
  const cleanup = await page.evaluate(() => window.d3OverlayProof.dispose(false));
  assert.equal(cleanup.textures, cleanup.baselineTextures, "overlay textures leaked after unmount");
  assert.ok(cleanup.releasedTextures >= 5, "root, group, and composition targets were not released");
  await checkPlacement(page, "run", artifacts);
  await page.evaluate(() => window.d3OverlayProof.dispose());
  assert.deepEqual(errors, []);
  writeFileSync(resolve(artifacts, "result.json"), JSON.stringify({ results, cleanup, errors }, null, 2));
  console.log(JSON.stringify({ cases: 8, mutations: 5, retained: true, cleanup, errors, artifacts }));
} finally {
  await browser?.close();
  await server.close();
}
