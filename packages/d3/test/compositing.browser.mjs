import { checkPlacement } from "./placement-proof.mjs";
// SVG source-over proof. Controls are exact; other covered interiors allow
// only the one-byte quantization demonstrated by the independent layer test.
// Curved edges are separate because analytic GPU coverage is not browser AA.
import { createServer } from "vite";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import { referencePixel, isEdge, sourceOver } from "./compositing-reference.mjs";

const root = fileURLToPath(new URL(".", import.meta.url));
const repo = resolve(root, "../../..");
const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((path) => path && existsSync(path));
if (!executablePath) throw new Error("Set CHROME_PATH to WebGPU Chrome");
const artifacts = process.argv.find((arg) => arg.startsWith("--artifacts="))?.slice(12) ?? "/private/tmp/d3-c4-compositing-proof";
const mutation = process.argv.find((arg) => arg.startsWith("--mutation="))?.slice(11);
const mutations = {
  encoding: ["shape-batch.ts", "return [rgb.r / 255, rgb.g / 255, rgb.b / 255,", "return [(rgb.r / 255) ** 2.2, (rgb.g / 255) ** 2.2, (rgb.b / 255) ** 2.2,"],
  element: ["shape-renderer.ts", 'vec4(premultiplied, alpha).mul(attribute<"float">("d3_opacity", "float"))', "vec4(premultiplied, alpha)"],
  group: ["shape-renderer.ts", "sampled.mul(opacity)", "sampled"],
  order: ["shape-batch.ts", "for (const child of element.children)", "for (const child of [...element.children].reverse())"],
  orientation: ["shape-renderer.ts", "texture(this.rootTarget.texture, screenUV)", "texture(this.rootTarget.texture, vec2(screenUV.x, screenUV.y.oneMinus()))"],
};
if (mutation && !mutations[mutation]) throw new Error(`Unknown mutation: ${mutation}`);
mkdirSync(artifacts, { recursive: true });
let mutationApplied = false;
const server = await createServer({ configFile: false, root, server: { host: "127.0.0.1", port: 0 }, plugins: mutation ? [{
  name: "bounded-d3-code-mutation",
  enforce: "pre",
  transform(code, id) {
    const [file, before, after] = mutations[mutation];
    if (!id.endsWith(`/packages/d3/src/${file}`)) return;
    assert.ok(code.includes(before), `${mutation}: source pattern changed`);
    mutationApplied = true;
    return code.replace(before, after);
  },
}] : [], resolve: { alias: [
  { find: "three/webgpu", replacement: resolve(repo, "node_modules/three/build/three.webgpu.js") },
  { find: "three/tsl", replacement: resolve(repo, "node_modules/three/build/three.tsl.js") },
  { find: /^@threegpu\/fiber$/, replacement: resolve(repo, "packages/fiber/src/canvas-overlay.ts") },
] } });
await server.listen();
let browser;
const errors = [], results = [];
let quantizationProof, failure;
const probes = [[1, 1], [151, 109], [24, 20], [18, 30], [40, 40], [72, 39], [100, 64], [44, 89], [119, 98], [36, 108]];
// These points stay well inside the reused rectangles or their cleared area.
// They measure initial, moved, and empty frames without counting edge AA.
const reuseProbes = [[24, 24], [24, 76], [100, 24], [100, 76]];
function checkPixels(condition, message) {
  if (!condition) failure = { kind: "pixel", message };
  assert.ok(condition, message);
}
async function pixels(image) { return sharp(Buffer.from(image.split(",")[1], "base64")).ensureAlpha().raw().toBuffer(); }
function compare(actual, expected, width, dpr, selectedProbes = probes) {
  const interiors = selectedProbes.map(([x, y]) => {
    const offset = ((y * dpr) * width + x * dpr) * 4;
    return { x, y, actual: [...actual.subarray(offset, offset + 4)], expected: [...expected.subarray(offset, offset + 4)] };
  });
  let changed = 0, maxDifference = 0;
  for (let index = 0; index < actual.length; index += 4) {
    let different = false;
    for (let channel = 0; channel < 4; channel++) {
      const delta = Math.abs(actual[index + channel] - expected[index + channel]);
      maxDifference = Math.max(maxDifference, delta); different ||= delta !== 0;
    }
    changed += different ? 1 : 0;
  }
  return { interiors, changed, maxDifference };
}
function measureModel(row, mode, dpr, actual, expected) {
  let interiorPixels = 0, interiorChanged = 0, interiorMax = 0, rawMathMax = 0, browserPremultipliedMax = 0;
  let edgePixels = 0, edgeChanged = 0, edgeMax = 0;
  for (let index = 0; index < row.rawActual.length; index += 4) {
    const x = ((index / 4) % row.width + 0.5) / dpr;
    const y = (Math.floor(index / 4 / row.width) + 0.5) / dpr;
    const edge = isEdge(x, y, mode);
    const math = referencePixel(x, y, mode, row.rawBaseline.slice(index, index + 4).map((value) => value / 255)).map((value) => Math.round(value * 255));
    const delta = Math.max(...actual.subarray(index, index + 4).map((value, channel) => Math.abs(value - expected[index + channel])));
    if (edge) { edgePixels++; edgeChanged += delta !== 0; edgeMax = Math.max(edgeMax, delta); }
    else {
      interiorPixels++; interiorChanged += delta !== 0; interiorMax = Math.max(interiorMax, delta);
      // PNG stores straight RGB; compare raw GPU RGBA with browser values
      // after premultiplication. Unpremultiplication can amplify one byte.
      const browser = [...expected.subarray(index, index + 4)];
      for (let channel = 0; channel < 3; channel++) browser[channel] = Math.round(browser[channel] * browser[3] / 255);
      browserPremultipliedMax = Math.max(browserPremultipliedMax, ...row.rawActual.slice(index, index + 4).map((value, channel) => Math.abs(value - browser[channel])));
      rawMathMax = Math.max(rawMathMax, ...row.rawActual.slice(index, index + 4).map((value, channel) => Math.abs(value - math[channel])));
    }
  }
  return { interiorPixels, interiorChanged, interiorMax, rawMathMax, browserPremultipliedMax, edgePixels, edgeChanged, edgeMax };
}
try {
  browser = await puppeteer.launch({ executablePath, headless: true, args: ["--enable-unsafe-webgpu"] });
  const page = await browser.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto(`${server.resolvedUrls.local[0]}overlay.html`);
  await page.waitForFunction(() => window.d3OverlayReady, { timeout: 30_000 });
  if (mutation) assert.equal(mutationApplied, true, "code mutation was not loaded");
  const reused = await page.evaluate(() => window.d3OverlayProof.clearReuse());
  for (const row of reused) {
    const actual = await pixels(row.actual), expected = await pixels(row.expected);
    const measured = compare(actual, expected, 160, 1, reuseProbes);
    const interiorMax = Math.max(...measured.interiors.flatMap((probe) => probe.actual.map((value, channel) => Math.abs(value - probe.expected[channel]))));
    results.push({ reusedOpacityTarget: true, stage: row.stage, ...measured, interiorMax });
    writeFileSync(resolve(artifacts, "result.json"), JSON.stringify({ results, errors }, null, 2));
    assert.deepEqual(row.targets, reused[0].targets, `${row.stage}: opacity targets were replaced`);
    checkPixels(measured.maxDifference <= 1, `reused opacity target ${row.stage}: ${measured.maxDifference}`);
  }
  for (const effects of [false, true]) for (const dpr of [1, 2]) for (const background of ["black", "white", "red", "#37ad82", "mixed"]) for (const mode of ["element", "group", "nested"]) {
    const row = await page.evaluate(({ mode, background, dpr, effects }) => window.d3OverlayProof.strict(mode, background, dpr, "", effects), { mode, background, dpr, effects });
    const actual = await pixels(row.actual), expected = await pixels(row.expected);
    const measured = compare(actual, expected, row.width, dpr);
    const model = measureModel(row, mode, dpr, actual, expected);
    results.push({ mode, background, dpr, effects, ...measured, ...model });
    writeFileSync(resolve(artifacts, "result.json"), JSON.stringify({ results, errors }, null, 2));
    assert.equal(row.presents, 1);
    checkPixels(model.interiorMax <= 1, `browser interior ${mode}/${background}/${dpr}/${effects}: ${model.interiorMax}`);
    checkPixels(model.rawMathMax <= 1, `math RGBA ${mode}/${background}/${dpr}/${effects}: ${model.rawMathMax}`);
    writeFileSync(resolve(artifacts, `${mode}-${background.replace("#", "")}-${dpr}-${effects ? "effects" : "scene"}-actual.png`), Buffer.from(row.actual.split(",")[1], "base64"));
    writeFileSync(resolve(artifacts, `${mode}-${background.replace("#", "")}-${dpr}-${effects ? "effects" : "scene"}-svg.png`), Buffer.from(row.expected.split(",")[1], "base64"));
  }
  const q = await page.evaluate(() => window.d3OverlayProof.quantization());
  const intermediate = sourceOver(q.first.map((value) => value / 255), q.destination.map((value) => value / 255));
  const finalOnly = sourceOver(q.second.map((value) => value / 255), intermediate).map((value) => Math.round(value * 255));
  const perDraw = sourceOver(q.second.map((value) => value / 255), intermediate.map((value) => Math.round(value * 255) / 255)).map((value) => Math.round(value * 255));
  assert.deepEqual(q.gpu, perDraw);
  assert.equal(Math.max(...perDraw.map((value, channel) => Math.abs(value - finalOnly[channel]))), 1);
  quantizationProof = { ...q, intermediateFloat: intermediate.map((value) => value * 255), perDraw, finalOnly };
  // No tolerance in controlled, fully covered primary-color cases. Disable
  // tone mapping only for these controls so white means exactly byte 255.
  for (const background of ["black", "white", "red"]) for (let depth = 0; depth <= 3; depth++) {
    const mode = `controlled:${depth}`;
    const row = await page.evaluate(({ mode, background }) => window.d3OverlayProof.strict(mode, background), { mode, background });
    const actual = await pixels(row.actual), expected = await pixels(row.expected);
    const model = measureModel(row, mode, 1, actual, expected);
    results.push({ controlled: true, mode, background, ...model });
    checkPixels(model.interiorMax === 0, `controlled ${background}/${depth}: ${model.interiorMax}`);
  }
  for (const mode of ["element", "group", "nested"]) {
    const row = await page.evaluate((mode) => window.d3OverlayProof.strict(mode, "transparent"), mode);
    const model = measureModel(row, mode, 1, await pixels(row.actual), await pixels(row.expected));
    results.push({ transparent: true, mode, ...model });
    checkPixels(model.rawMathMax <= 1, `transparent RGBA ${mode}: ${model.rawMathMax}`);
    checkPixels(model.browserPremultipliedMax <= 1, `transparent browser premultiplied ${mode}: ${model.browserPremultipliedMax}`);
  }
  for (const [mode, mutation] of [["element", "element"], ["group", "group"], ["nested", "nested"]]) {
    const row = await page.evaluate(({ mode, mutation }) => window.d3OverlayProof.strict(mode, "mixed", 1, mutation), { mode, mutation });
    const measured = compare(await pixels(row.actual), await pixels(row.expected), row.width, 1);
    const mismatches = measured.interiors.filter((probe) => probe.actual.some((value, channel) => value !== probe.expected[channel])).length;
    assert.ok(mismatches > 0, `${mutation} mutation escaped the strict gate`);
    results.push({ mutation, mismatches });
  }
  assert.deepEqual(errors, []);
  await checkPlacement(page, "opacity", artifacts);
  await page.evaluate(() => window.d3OverlayProof.dispose());
  writeFileSync(resolve(artifacts, "result.json"), JSON.stringify({ results, quantizationProof, errors }, null, 2));
  console.log(JSON.stringify({ cases: 60, exactControls: 12, transparentRGBA: 3, mutations: 3, maxOpaqueInteriorBrowser: Math.max(...results.filter((row) => !row.transparent).map((row) => row.interiorMax ?? 0)), maxMathRGBA: Math.max(...results.map((row) => row.rawMathMax ?? 0)), maxBrowserPremultipliedRGBA: Math.max(...results.map((row) => row.browserPremultipliedMax ?? 0)), quantizationProof, errors, artifacts }));
} catch (error) {
  failure ??= { kind: "execution", message: error.message };
  throw error;
} finally {
  // Preserve the failure's measured evidence and late browser errors even
  // when a comparison stops the proof before its final summary.
  writeFileSync(resolve(artifacts, "result.json"), JSON.stringify({ mutation: mutation ?? null, mutationApplied, results, quantizationProof, errors, failure }, null, 2));
  await browser?.close(); await server.close();
}
