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
assert.ok(!mutation || mutation === "missing-clone", "Unknown clone mutation");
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
  return `import robotoMetrics from "./fonts/Roboto-Regular.json";\nimport robotoAtlas from "./fonts/Roboto-msdf.png?url";\n${code.replace('require("./fonts/Roboto-Regular.json")', 'robotoMetrics').replace('require("./fonts/Roboto-msdf.png")', 'robotoAtlas')}`;
} }, ...(mutation ? [{ name: "clone-source-mutation", enforce: "pre", transform(code, id) {
  if (!id.endsWith("/packages/d3/src/gpu-document.ts")) return;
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
    const probes = [65, 110, 155, 200, 245, 290, 335, 380, 425].map((y) => {
      const x = 800, index = (y * dpr * row.width + x * dpr) * 4;
      const gpu = [...actual.subarray(index, index + 4)], svg = [...expected.subarray(index, index + 4)];
      return { x, y, actual: gpu, expected: svg, max: Math.max(...gpu.map((value, channel) => Math.abs(value - svg[channel]))) };
    });
    results.push({ dpr, probes });
    for (const key of ["actual", "expected"]) writeFileSync(resolve(artifacts, `${dpr}-${key}.png`), Buffer.from(row[key].split(",")[1], "base64"));
  }
  await page.evaluate(() => window.d3CloneProof.dispose());
  writeFileSync(resolve(artifacts, "result.json"), JSON.stringify({ document, results, errors }, null, 2));
  assert.deepEqual(errors, [], "Published chart rendering failed");
  for (const row of results) for (const point of row.probes) {
    assert.ok(point.expected[0] < 255, "Reference must contain the cloned grid line");
    assert.ok(point.max <= 1, `Grid line mismatch: ${JSON.stringify({ dpr: row.dpr, ...point })}`);
  }
  console.log(JSON.stringify({ ticks: document.ticks, clonedGridLines: document.ticks, cases: results.length, strictProbes: results.reduce((n, row) => n + row.probes.length, 0), maxDifference: Math.max(...results.flatMap((row) => row.probes.map((point) => point.max))), artifacts }));
} finally { await browser?.close(); await server.close(); }
