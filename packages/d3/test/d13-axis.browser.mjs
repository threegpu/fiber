import assert from "node:assert/strict";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import puppeteer from "puppeteer-core";
import sharp from "sharp";

const root = fileURLToPath(new URL(".", import.meta.url)), repo = resolve(root, "../../..");
const artifacts = process.argv.find((arg) => arg.startsWith("--artifacts="))?.slice(12) ?? "/private/tmp/d13-axis";
const sampleArgument = process.argv.find((arg) => arg.startsWith("--samples="));
const samples = sampleArgument ? Number(sampleArgument.slice(10)) : undefined;
const requirePass = process.argv.includes("--require-pass");
await mkdir(artifacts, { recursive: true });
let sampleProbeApplied = false;
const server = await createServer({ configFile: false, root, optimizeDeps: { exclude: ["expo-asset"] }, plugins: [{
  name: "diagnostic-path-sample-probe", enforce: "pre", transform(code, id) {
    if (samples === undefined || !id.endsWith("/packages/d3/src/shape-renderer.ts")) return;
    const changed = code.replace("nextTarget(4), nextTarget(4)", `nextTarget(${samples}), nextTarget(${samples})`);
    sampleProbeApplied = changed !== code;
    assert.ok(sampleProbeApplied, "Diagnostic sample probe must change target creation");
    return changed;
  },
}], server: { host: "127.0.0.1", port: 0 }, resolve: { alias: [
  { find: "three/webgpu", replacement: resolve(repo, "node_modules/three/build/three.webgpu.js") },
  { find: "three/tsl", replacement: resolve(repo, "node_modules/three/build/three.tsl.js") },
  { find: /^react-native$/, replacement: resolve(repo, "node_modules/react-native-web/dist/index.js") },
  { find: /^@react-native-three\/fiber$/, replacement: resolve(root, "text-fiber.ts") },
] } });
await server.listen();
let browser;
const errors = [], results = [];
try {
  browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true, args: ["--enable-unsafe-webgpu"] });
  const page = await browser.newPage(); await page.setViewport({ width: 400, height: 300, deviceScaleFactor: 1 });
  page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
  for (const name of ["domain", "vertical", "ticks", "aligned-control"]) {
    const captures = {}, dimensions = {};
    for (const target of ["svg", "gpu"]) {
      await page.goto(`${server.resolvedUrls.local[0]}d13-axis.html?case=${name}&target=${target}`);
      await page.waitForFunction(() => window.d13AxisReady, { timeout: 30000 });
      dimensions[target] = await page.evaluate(() => window.d13AxisDimensions);
      assert.deepEqual(dimensions[target], { width: 400, height: 300, logicalWidth: name === "aligned-control" ? 400 : 928, logicalHeight: name === "aligned-control" ? 300 : 696 });
      captures[target] = await (await page.$("#capture")).screenshot({ type: "png" });
      await writeFile(resolve(artifacts, `${name}-${target}.png`), captures[target]);
    }
    // Viewports are asserted above BEFORE reading or comparing image pixels.
    const expected = await sharp(captures.svg).ensureAlpha().raw().toBuffer(), actual = await sharp(captures.gpu).ensureAlpha().raw().toBuffer();
    const coordinates = [], coverage = { svg: {}, gpu: {} };
    let maximumChannelDifference = 0, differingPixels = 0, maximumSample;
    for (let y = 0; y < 300; y++) for (let x = 0; x < 400; x++) {
      const offset = (y * 400 + x) * 4;
      const svg = [...expected.subarray(offset, offset + 4)], gpu = [...actual.subarray(offset, offset + 4)];
      const difference = Math.max(...svg.map((value, channel) => Math.abs(value - gpu[channel])));
      if (difference > maximumChannelDifference) { maximumChannelDifference = difference; maximumSample = { x, y, svg, gpu, difference }; }
      if (difference > 128) differingPixels++;
      if (difference || svg[0] !== 255 || gpu[0] !== 255) coordinates.push({ x, y, svg, gpu, difference });
      for (const [target, rgba] of [["svg", svg], ["gpu", gpu]]) if (rgba[0] !== 255) coverage[target][rgba[0]] = (coverage[target][rgba[0]] ?? 0) + 1;
    }
    await writeFile(resolve(artifacts, `${name}-coordinates.json`), JSON.stringify(coordinates, null, 2));
    const row = { name, dimensions, maximumChannelDifference, differingPixels, maximumSample, coverage, frozenThresholdPass: differingPixels <= 32 };
    results.push(row); console.log(JSON.stringify(row));
  }
  const result = { samples, sampleProbeApplied, results, errors };
  await writeFile(resolve(artifacts, "result.json"), JSON.stringify(result, null, 2));
  assert.deepEqual(errors, []);
  if (samples !== undefined) assert.ok(sampleProbeApplied);
  if (requirePass) for (const row of results) assert.ok(row.frozenThresholdPass, `${row.name}: ${row.differingPixels} exceeds frozen 32-pixel threshold`);
} finally { await browser?.close(); await server.close(); }
