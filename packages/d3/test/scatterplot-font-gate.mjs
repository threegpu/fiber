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
const artifacts = process.argv.find((arg) => arg.startsWith("--artifacts="))?.slice(12) ?? "/private/tmp/d13-b-explicit-gate";
await mkdir(artifacts, { recursive: true });
const original = await readFile(join(repo, "apps/example/src/lib/d3-examples-original/scatterplot.ts"), "utf8");
const ported = await readFile(join(repo, "apps/example/src/lib/d3-examples/scatterplot.ts"), "utf8");
const body = (source) => source.slice(source.indexOf("export function drawScatterplot"), source.lastIndexOf("}") + 1).split("\n");
const before = body(original), after = body(ported);
assert.equal(before.length, after.length);
const changed = before.flatMap((line, i) => line === after[i] ? [] : [{ before: line, after: after[i] }]);
assert.deepEqual(changed, [{ before: '  const svg = d3.create("svg")', after: '  const svg = d3.select(svgRoot)' }]);
const font = JSON.parse(await readFile(join(repo, "apps/example/src/lib/fonts/Scatterplot.json"), "utf8"));
const defaultFont = JSON.parse(await readFile(join(repo, "packages/d3/src/fonts/Roboto-Regular.json"), "utf8"));
assert.equal(defaultFont.chars.length, 203);
assert.equal(defaultFont.chars.some((glyph) => glyph.id === 0x2192), false);
assert.deepEqual(font.chars.filter((glyph) => glyph.id !== 0x2192), defaultFont.chars);
assert.ok(font.chars.some((glyph) => glyph.id === 0x2192 && glyph.index > 0));
const originalAtlas = await sharp(join(repo, "packages/d3/src/fonts/Roboto-msdf.png")).removeAlpha().raw().toBuffer();
const explicitBase = await sharp(join(repo, "apps/example/src/lib/fonts/Scatterplot-msdf.png"))
  .extract({ left: 0, top: 0, width: defaultFont.common.scaleW, height: defaultFont.common.scaleH }).removeAlpha().raw().toBuffer();
assert.deepEqual(explicitBase, originalAtlas, "Existing Roboto glyph pixels must remain unchanged");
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
      // Mutation of the explicit font's unique Noto entry in the real Metro bundle.
      const modified = source.replace(/id:8594,index:917,char:/g, "id:8595,index:917,char:");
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
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
  const options = { fixture: "scatterplot", url: `http://127.0.0.1:${server.address().port}`, width: 400, height: 300 };
  const svg = await captureTwin(page, { ...options, target: "svg" });
  const gpu = await captureTwin(page, { ...options, target: "gpu" });
  await writeFile(join(artifacts, "scatterplot-svg.png"), svg.png);
  await writeFile(join(artifacts, "scatterplot-gpu.png"), gpu.png);
  const expected = await sharp(svg.png).removeAlpha().raw().toBuffer();
  const actual = await sharp(gpu.png).removeAlpha().raw().toBuffer();
  const masks = textMasks(svg.textBounds, gpu.textBounds);
  let differingPixels = 0, outsideTextPixels = 0, maxChannelDifference = 0;
  for (let i = 0; i < expected.length; i += 3) {
    const max = Math.max(...[0, 1, 2].map((c) => Math.abs(expected[i + c] - actual[i + c])));
    maxChannelDifference = Math.max(maxChannelDifference, max);
    if (max > 128) { differingPixels++; if (!masked(i / 3 % 400, Math.floor(i / 3 / 400), masks)) outsideTextPixels++; }
  }
  const baselineErrors = [...errors];
  mutation = true; errors.length = 0;
  // With the arrow removed the overlay fails loudly. Canvas surfaces the error through
  // React, so the page never reports ready: wait for the page error, not a capture.
  await page.goto(`${options.url}/d3-twin?fixture=scatterplot&target=gpu&layer=all`, { waitUntil: "domcontentloaded", timeout: 120_000 });
  for (let waited = 0; waited < 30_000 && !errors.some((error) => error.includes("D3 font lacks glyph")); waited += 250) await new Promise((done) => setTimeout(done, 250));
  await writeFile(join(artifacts, "missing-right-arrow-gpu.png"), await page.screenshot());
  const glyphGatePassed = baselineErrors.length === 0 && mutationApplied && errors.some((error) => error.includes('D3 font lacks glyph "→" (U+2192)'));
  const report = { changedChartLines: changed, defaultGlyphs: 203, explicitGlyphs: font.chars.length, existingGlyphPixelsUnchanged: true, glyphGatePassed, pixelGatePassed: outsideTextPixels === 0, differingPixels, outsideTextPixels, maxChannelDifference, baselineErrors, viewports: { svg: svg.viewport, gpu: gpu.viewport }, mutationApplied, mutationErrors: errors };
  await writeFile(join(artifacts, "result.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  assert.deepEqual(baselineErrors, []);
  assert.equal(mutationApplied, true);
  assert.ok(errors.some((error) => error.includes('D3 font lacks glyph "→" (U+2192)')), "Actual scatter chart must fail when the explicit right arrow is removed");
  // Residual glyph pixels are governed by the ratified 12px text-bbox tolerance (twin-text-gate); ratification of this swap pending.
  assert.equal(outsideTextPixels, 0, "Scatter differs outside text label boxes");
} finally {
  clearTimeout(timer); await browser?.close(); await new Promise((done) => server.close(done));
}
