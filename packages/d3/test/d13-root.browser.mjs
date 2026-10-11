// Diagnostic: preserves canonical examples and frozen D4 comparison constants.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import { captureTwin } from "./twin-viewport.mjs";
import { masked, textMasks } from "./twin-text-masks.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const artifacts = process.argv.find((arg) => arg.startsWith("--artifacts="))?.slice(12) ?? "/private/tmp/d13-d-root";
await mkdir(artifacts, { recursive: true });
let mutation = false, mutationApplied = false;
const dist = join(repo, "apps/example/dist");
const types = { ".js": "application/javascript", ".png": "image/png", ".json": "application/json", ".html": "text/html" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  try {
    let data;
    try { data = await readFile(join(dist, path)); } catch { data = await readFile(join(dist, "index.html")); }
    if (mutation && path.endsWith(".js")) {
      const source = data.toString();
      // Remove uniform meet/slice scale, retaining viewport and viewBox origin.
      // Restrict the mutation to the compiled rootViewBoxTransform function.
      const modified = source.replace(/(rootViewBoxTransform=function[\s\S]*?)("none"!==\w+&&\(\w+=\w+="slice"===\w+\?Math.max\([^)]*\):Math.min\([^)]*\)\));/, "$1void 0;");
      if (modified !== source) mutationApplied = true;
      data = modified;
    }
    response.setHeader("Content-Type", types[extname(path)] ?? "text/html"); response.end(data);
  } catch (error) { response.statusCode = 500; response.end(String(error)); }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let browser;
const timer = setTimeout(() => { browser?.close(); server.close(); }, 120_000);
try {
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true, args: ["--enable-unsafe-webgpu"] });
  const page = await browser.newPage();
  await page.setViewport({ width: 400, height: 300, deviceScaleFactor: 1 });
  const errors = []; page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
  const results = [];
  for (const fixture of ["bar-chart", "line-chart", "scatterplot"]) {
    const options = { fixture, url: `http://127.0.0.1:${server.address().port}`, width: 400, height: 300 };
    mutation = false;
    const svg = await captureTwin(page, { ...options, target: "svg" });
    const root = await page.evaluate(() => {
      const svg = document.querySelector("#d3-twin-capture svg"), host = document.querySelector("#d3-twin-capture").getBoundingClientRect(), matrix = svg.getScreenCTM();
      return { viewBox: svg.getAttribute("viewBox"), preserveAspectRatio: svg.getAttribute("preserveAspectRatio"), matrix: { a: matrix.a, b: matrix.b, c: matrix.c, d: matrix.d, e: matrix.e - host.x, f: matrix.f - host.y } };
    });
    const [x, y, width, height] = root.viewBox.split(/[\s,]+/).map(Number), scale = Math.min(400 / width, 300 / height);
    const expectedMatrix = { a: scale, b: 0, c: 0, d: scale, e: (400 - width * scale) / 2 - x * scale, f: (300 - height * scale) / 2 - y * scale };
    assert.equal(root.preserveAspectRatio, null);
    for (const key of Object.keys(expectedMatrix)) assert.ok(Math.abs(root.matrix[key] - expectedMatrix[key]) < 1e-5, `${fixture} root matrix ${key}`);
    const gpu = await captureTwin(page, { ...options, target: "gpu" });
    mutation = true;
    const mutant = await captureTwin(page, { ...options, target: "gpu" });
    for (const [name, image] of [["svg", svg], ["gpu", gpu], ["no-meet-gpu", mutant]]) await writeFile(join(artifacts, `${fixture}-${name}.png`), image.png);
    const reference = await sharp(svg.png).removeAlpha().raw().toBuffer();
    const masks = textMasks(svg.textBounds, gpu.textBounds);
    const compare = async (png) => {
      const actual = await sharp(png).removeAlpha().raw().toBuffer();
      let differingPixels = 0, maxChannelDifference = 0, outsideTextPixels = 0; const coordinates = [];
      for (let i = 0; i < reference.length; i += 3) {
        const difference = Math.max(...[0, 1, 2].map((c) => Math.abs(reference[i + c] - actual[i + c])));
        maxChannelDifference = Math.max(maxChannelDifference, difference);
        if (difference > 128) { differingPixels++; if (!masked(i / 3 % 400, Math.floor(i / 3 / 400), masks)) outsideTextPixels++; coordinates.push({ x: i / 3 % 400, y: Math.floor(i / 3 / 400), svg: [...reference.subarray(i, i + 3)], gpu: [...actual.subarray(i, i + 3)], difference }); }
      }
      return { differingPixels, outsideTextPixels, maxChannelDifference, coordinates };
    };
    const baseline = await compare(gpu.png), missingMeet = await compare(mutant.png);
    await writeFile(join(artifacts, `${fixture}-coordinates.json`), JSON.stringify(baseline.coordinates, null, 2));
    delete baseline.coordinates; delete missingMeet.coordinates;
    assert.equal(mutationApplied, true); assert.ok(missingMeet.outsideTextPixels > 32);
    results.push({ fixture, root, expectedMatrix, baseline, missingMeet, zeroThresholdPixels: baseline.differingPixels === 0, frozenGatePassed: baseline.differingPixels <= 32, geometryOnlyPassed: baseline.outsideTextPixels === 0, viewports: { svg: svg.viewport, gpu: gpu.viewport } });
  }
  const report = { channelTolerance: 128, maxDifferingPixels: 32, mutationApplied, errors, results };
  await writeFile(join(artifacts, "result.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  assert.deepEqual(errors, []);
  // Raw counts include glyph rasterization, which the ratified 12px text-bbox tolerance governs (twin-text-gate).
  // The unmasked <=32 limit is recorded, not asserted; ratification pending. Geometry outside text must be exactly 0.
  assert.ok(results.every((result) => result.geometryOnlyPassed), "Differing pixels outside text label boxes");
} finally { clearTimeout(timer); await browser?.close(); await new Promise((done) => server.close(done)); }
