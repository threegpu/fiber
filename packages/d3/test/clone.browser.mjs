import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { createServer } from "vite";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import { _chart } from "./clone-line-chart.js";
import { adaptedSource } from "./clone-line-adapted.js";

const root = fileURLToPath(new URL(".", import.meta.url)), repo = resolve(root, "../../..");
const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const mutation = option("mutation") || "", artifacts = option("artifacts") || `/private/tmp/d3-clone-proof${mutation ? `-${mutation}` : ""}`;
assert.ok(!mutation || ["missing-clone", "missing-up-arrow"].includes(mutation), "Unknown clone mutation");
mkdirSync(artifacts, { recursive: true });
const before = _chart.toString().split("\n"), after = adaptedSource.split("\n");
assert.equal(before.length, after.length);
const changed = before.flatMap((line, index) => line === after[index] ? [] : [{ before: line, after: after[index] }]);
assert.deepEqual(changed, [{ before: '  const svg = d3.create("svg")', after: '  const svg = d3.select(svgRoot)' }]);
console.log(`Published source diff (one changed line):\n-${changed[0].before}\n+${changed[0].after}`);
const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((path) => path && existsSync(path));
assert.ok(executablePath, "Set CHROME_PATH to WebGPU Chrome");
let mutationApplied = false;
const server = await createServer({ configFile: false, root, optimizeDeps: { exclude: ["expo-asset"] }, server: { host: "127.0.0.1", port: 0 }, plugins: [{ name: "metro-font-require-for-vite", enforce: "pre", transform(code, id) {
  if (!id.endsWith("/packages/d3/src/default-font.ts")) return;
  const removeArrow = mutation === "missing-up-arrow" ? "robotoMetrics.chars = robotoMetrics.chars.filter(glyph => glyph.id !== 0x2191);\n" : "";
  if (removeArrow) mutationApplied = true;
  return `import robotoMetrics from "./fonts/Roboto-Regular.json";\nimport robotoAtlas from "./fonts/Roboto-msdf.png?url";\n${removeArrow}${code.replace('require("./fonts/Roboto-Regular.json")', 'robotoMetrics').replace('require("./fonts/Roboto-msdf.png")', 'robotoAtlas')}`;
} }, ...(mutation ? [{ name: "clone-source-mutation", enforce: "pre", transform(code, id) {
  if (mutation !== "missing-clone" || !id.endsWith("/packages/d3/src/gpu-document.ts")) return;
  const before = "cloneNode(deep = false): GpuElement {";
  assert.ok(code.includes(before)); mutationApplied = true;
  return code.replace(before, "missingCloneNode(deep = false): GpuElement {");
} }] : [])], resolve: { extensions: [".web.ts", ".web.tsx", ".web.js", ".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json"], alias: [
  { find: "three/webgpu", replacement: resolve(repo, "node_modules/three/build/three.webgpu.js") },
  { find: "three/tsl", replacement: resolve(repo, "node_modules/three/build/three.tsl.js") },
  { find: /^react-native$/, replacement: resolve(repo, "node_modules/react-native-web/dist/index.js") },
  { find: /^@react-native-three\/fiber$/, replacement: resolve(root, "text-fiber.ts") },
] } });
let browser;
const errors = [], results = [];
try {
  await server.listen();
  browser = await puppeteer.launch({ executablePath, headless: true, args: ["--enable-unsafe-webgpu"] });
  const page = await browser.newPage();
  page.on("pageerror", (error) => errors.push(error.stack || error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto(`${server.resolvedUrls.local[0]}clone.html`);
  await page.waitForFunction(() => window.d3CloneReady, { timeout: 30_000 });
  const document = await page.evaluate(() => window.d3CloneProof.drawDocument());
  writeFileSync(resolve(artifacts, "document.json"), JSON.stringify({ mutation, mutationApplied, document, errors }, null, 2));
  assert.deepEqual(errors, [], "Browser setup failed");
  if (mutation) assert.equal(mutationApplied, true);
  assert.equal(document.error, undefined, "Published line chart must run unmodified through stock selection.clone");
  assert.equal(document.ticks, 11);
  for (const lines of document.lines) assert.deepEqual(lines, [{ x2: "-6", opacity: null }, { x2: "858", opacity: "0.1" }]);
  for (const dpr of [1, 2]) {
    const row = await page.evaluate((dpr) => window.d3CloneProof.render(dpr), dpr);
    const decode = async (value) => sharp(Buffer.from(value.split(",")[1], "base64")).ensureAlpha().raw().toBuffer();
    const actual = await decode(row.actual), expected = await decode(row.expected);
    // The published label starts with ↑ at x=0, y=10. This region excludes
    // the next word and the axis; prove that the default arrow has ink.
    let arrowInk = 0;
    for (let y = 0; y < 12 * dpr; y++) for (let x = 0; x < 4 * dpr; x++) {
      const index = (y * row.width + x) * 4;
      if (actual[index] <= 127 && actual[index + 1] <= 127 && actual[index + 2] <= 127) arrowInk++;
    }
    const probes = [65, 110, 155, 200, 245, 290, 335, 380, 425].map((y) => {
      const x = 800, index = (y * dpr * row.width + x * dpr) * 4;
      const gpu = [...actual.subarray(index, index + 4)], svg = [...expected.subarray(index, index + 4)];
      return { x, y, actual: gpu, expected: svg, max: Math.max(...gpu.map((value, channel) => Math.abs(value - svg[channel]))) };
    });
    results.push({ dpr, probes, arrowInk });
    for (const key of ["actual", "expected"]) writeFileSync(resolve(artifacts, `${dpr}-${key}.png`), Buffer.from(row[key].split(",")[1], "base64"));
  }
  await page.evaluate(() => window.d3CloneProof.dispose());
  writeFileSync(resolve(artifacts, "result.json"), JSON.stringify({ document, results, errors }, null, 2));
  assert.deepEqual(errors, [], "Published chart rendering failed");
  for (const row of results) assert.ok(row.arrowInk > 0, `Default up-arrow label has no ink at DPR ${row.dpr}`);
  for (const row of results) for (const point of row.probes) {
    assert.ok(point.expected[0] < 255, "Reference must contain the cloned grid line");
    assert.ok(point.max <= 1, `Grid line mismatch: ${JSON.stringify({ dpr: row.dpr, ...point })}`);
  }
  console.log(JSON.stringify({ ticks: document.ticks, clonedGridLines: document.ticks, cases: results.length, arrowInk: results.map((row) => ({ dpr: row.dpr, pixels: row.arrowInk })), strictProbes: results.reduce((n, row) => n + row.probes.length, 0), maxDifference: Math.max(...results.flatMap((row) => row.probes.map((point) => point.max))), artifacts }));
} catch (error) {
  writeFileSync(resolve(artifacts, "failure.json"), JSON.stringify({ mutation, mutationApplied, errors, error: String(error) }, null, 2));
  throw error;
} finally { await browser?.close(); await server.close(); }
