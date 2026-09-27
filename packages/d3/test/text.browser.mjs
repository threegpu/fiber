import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { createServer } from "vite";
import puppeteer from "puppeteer-core";
import sharp from "sharp";

// Frozen before baseline: ink is ≥50% black; every box edge is within 2 CSS px.
// Text uses a box check because browser hinted glyphs and MSDF edges differ.
const INK_THRESHOLD = 127, EDGE_TOLERANCE = 2;
const root = fileURLToPath(new URL(".", import.meta.url)), repo = resolve(root, "../../..");
const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const mutation = option("mutation") || "", artifacts = option("artifacts") || `/private/tmp/d3-text-proof${mutation ? `-${mutation}` : ""}`;
mkdirSync(artifacts, { recursive: true });
const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((path) => path && existsSync(path));
assert.ok(executablePath, "Set CHROME_PATH to WebGPU Chrome");
const mutations = {
  fallback: ['font ?? defaultFont()', 'font!'],
  anchor: ['const anchor = style("text-anchor") || "start";', 'const anchor = "start";'],
  dx: ['x: attribute("x") + attribute("dx")', 'x: attribute("x")'],
  dy: ['y: attribute("y") + attribute("dy")', 'y: attribute("y")'],
  size: ['const fontSize = textFontSize(element);', 'const fontSize = 16;'],
};
if (mutation) assert.ok(mutations[mutation], "Unknown text source mutation");
let mutationApplied = false;
const server = await createServer({ configFile: false, root, optimizeDeps: { exclude: ["expo-asset"] }, server: { host: "127.0.0.1", port: 0 }, plugins: [{ name: "metro-font-require-for-vite", enforce: "pre", transform(code, id) {
  if (!id.endsWith("/packages/d3/src/default-font.ts")) return;
  assert.ok(code.includes('require("./fonts/Roboto-Regular.json")'));
  assert.ok(code.includes('require("./fonts/Roboto-msdf.png")'));
  return `import robotoMetrics from "./fonts/Roboto-Regular.json";\nimport robotoAtlas from "./fonts/Roboto-msdf.png?url";\n${code.replace('require("./fonts/Roboto-Regular.json")', 'robotoMetrics').replace('require("./fonts/Roboto-msdf.png")', 'robotoAtlas')}`;
} }, ...(mutation ? [{ name: "text-source-mutation", enforce: "pre", transform(code, id) {
  if (!id.endsWith(mutation === "fallback" ? "/packages/d3/src/D3.tsx" : "/packages/d3/src/text-mark.ts")) return;
  const [before, after] = mutations[mutation]; assert.ok(code.includes(before)); mutationApplied = true; return code.replace(before, after);
} }] : [])], resolve: { extensions: [".web.ts", ".web.tsx", ".web.js", ".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json"], alias: [
  { find: "three/webgpu", replacement: resolve(repo, "node_modules/three/build/three.webgpu.js") },
  { find: "three/tsl", replacement: resolve(repo, "node_modules/three/build/three.tsl.js") },
  { find: /^react-native$/, replacement: resolve(repo, "node_modules/react-native-web/dist/index.js") },
  { find: /^@react-native-three\/fiber$/, replacement: resolve(root, "text-fiber.ts") },
] } });
await server.listen();
const fixtures = ["axis-bottom", "axis-top", "axis-left", "axis-right", "axis-bottom-multi", "anchor-start", "anchor-middle", "anchor-end", "dx", "dy", "inherited-size", "relative-size", "transform", "empty"];
const pixels = async (image) => sharp(Buffer.from(image.split(",")[1], "base64")).ensureAlpha().raw().toBuffer();
function inkBox(data, width, dpr, region = [0, 0, width / dpr, data.length / 4 / width / dpr]) {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (let i = 0; i < data.length; i += 4) if (data[i] <= INK_THRESHOLD && data[i + 1] <= INK_THRESHOLD && data[i + 2] <= INK_THRESHOLD) {
    const x = i / 4 % width, y = Math.floor(i / 4 / width);
    if (x < region[0] * dpr || x >= region[2] * dpr || y < region[1] * dpr || y >= region[3] * dpr) continue;
    left = Math.min(left, x); right = Math.max(right, x + 1); top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
  }
  return Number.isFinite(left) ? { left: left / dpr, top: top / dpr, right: right / dpr, bottom: bottom / dpr } : null;
}
let browser; const errors = [], results = [], paintProbes = [];
try {
  browser = await puppeteer.launch({ executablePath, headless: true, args: ["--enable-unsafe-webgpu"] }); const page = await browser.newPage();
  page.on("pageerror", (error) => errors.push(error.stack || error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto(`${server.resolvedUrls.local[0]}text.html`); await page.waitForFunction(() => window.d3TextReady, { timeout: 30_000 });
  for (const dpr of [1, 2]) for (const fixture of fixtures) {
    const row = await page.evaluate(({ fixture, dpr }) => window.d3TextProof.render(fixture, dpr), { fixture, dpr });
    const gpu = await pixels(row.actual), svg = await pixels(row.expected);
    const regions = fixture === "axis-bottom-multi" ? [[95, 132, 145, 158], [155, 132, 205, 158], [215, 132, 265, 158]] : [undefined];
    for (const [label, region] of regions.entries()) {
      const actual = inkBox(gpu, row.width, dpr, region), expected = inkBox(svg, row.width, dpr, region);
      const max = actual && expected ? Math.max(...Object.keys(actual).map((edge) => Math.abs(actual[edge] - expected[edge]))) : actual === expected ? 0 : Infinity;
      results.push({ fixture, label, dpr, actual, expected, max });
    }
    for (const key of ["actual", "expected"]) writeFileSync(resolve(artifacts, `${fixture}-${dpr}-${key}.png`), Buffer.from(row[key].split(",")[1], "base64"));
  }
  for (const dpr of [1, 2]) {
    const row = await page.evaluate((dpr) => window.d3TextProof.paint(dpr), dpr);
    const actual = await pixels(row.actual), expected = await pixels(row.expected);
    for (const [x, y] of [[108, 110], [108, 130], [135, 110], [160, 140]]) {
      const i = (y * dpr * row.width + x * dpr) * 4;
      const gpu = [...actual.subarray(i, i + 4)], svg = [...expected.subarray(i, i + 4)];
      paintProbes.push({ dpr, x, y, actual: gpu, expected: svg, max: Math.max(...gpu.map((value, channel) => Math.abs(value - svg[channel]))) });
    }
  }
  const update = await page.evaluate(() => window.d3TextProof.update());
  const retained = { initial: inkBox(await pixels(update.initial), 400, 1), moved: inkBox(await pixels(update.moved), 400, 1), empty: inkBox(await pixels(update.empty), 400, 1), textures: update.textures, afterTextures: update.afterTextures };
  const cleanup = await page.evaluate(() => window.d3TextProof.dispose());
  writeFileSync(resolve(artifacts, "result.json"), JSON.stringify({ mutation, mutationApplied, threshold: INK_THRESHOLD, tolerance: EDGE_TOLERANCE, results, paintProbes, retained, cleanup, errors }, null, 2));
  assert.deepEqual(errors, [], "Browser failure cannot count as mutation evidence"); if (mutation) assert.equal(mutationApplied, true);
  assert.ok(retained.initial && retained.moved && retained.moved.left > retained.initial.right);
  assert.equal(retained.empty, null); assert.equal(retained.textures, retained.afterTextures); assert.equal(cleanup.textures, cleanup.baselineTextures, "Text resources leaked");
  for (const row of results) { if (row.fixture !== "empty") assert.ok(row.expected, "Expected label missing"); assert.ok(row.max <= EDGE_TOLERANCE, `${row.fixture}/${row.dpr}: box mismatch ${JSON.stringify(row)}`); }
  for (const point of paintProbes) assert.ok(point.max <= 1, `Text paint mismatch ${JSON.stringify(point)}`);
  console.log(JSON.stringify({ cases: results.length, maxEdgeDifference: Math.max(...results.map((row) => row.max)), retained, cleanup, artifacts }));
} finally { await browser?.close(); await server.close(); }
