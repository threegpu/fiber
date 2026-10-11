// Square rect stroke proof against browser SVG, including the review's (32,32)
// probe. Only a one-CSS-pixel boundary band is excluded from full-image checks.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { createServer } from "vite";
import puppeteer from "puppeteer-core";
import sharp from "sharp";

const root = fileURLToPath(new URL(".", import.meta.url));
const repo = resolve(root, "../../..");
const artifacts = process.argv.find((arg) => arg.startsWith("--artifacts="))?.slice(12) ?? "/private/tmp/d3-square-rect-stroke-proof";
const mutation = process.argv.includes("--mutation");
const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((path) => path && existsSync(path));
assert.ok(executablePath, "Set CHROME_PATH to WebGPU Chrome");
mkdirSync(artifacts, { recursive: true });
let mutationApplied = false;
const server = await createServer({ configFile: false, root, server: { host: "127.0.0.1", port: 0 }, plugins: mutation ? [{
  name: "square-stroke-regression", enforce: "pre",
  transform(code, id) {
    if (!id.endsWith("/packages/d3/src/shape-batch.ts")) return;
    const before = "const square = rx === 0 || ry === 0;";
    assert.ok(code.includes(before), "Square stroke source pattern changed");
    mutationApplied = true;
    return code.replace(before, "const square = false;");
  },
}] : [], resolve: { alias: [
  { find: "three/webgpu", replacement: resolve(repo, "node_modules/three/build/three.webgpu.js") },
  { find: "three/tsl", replacement: resolve(repo, "node_modules/three/build/three.tsl.js") },
  { find: /^@react-native-three\/fiber$/, replacement: resolve(repo, "packages/fiber/src/canvas-overlay.ts") },
] } });
await server.listen();
let browser;
const errors = [], results = [];
const squareProbes = [
  [32, 32], [107, 32], [32, 87], [107, 87], // Four outer corners.
  [47, 47], [92, 47], [47, 72], [92, 72], // Four inner stroke corners.
  [52, 52], [87, 52], [52, 67], [87, 67], // Four points in the hole.
  [32, 60], [107, 60], [70, 32], [70, 87], // Outer edges.
  [47, 60], [92, 60], [70, 47], [70, 72], // Inner edges.
];
const roundedProbes = [[39, 39], [100, 39], [39, 80], [100, 80], [70, 39], [39, 60], [70, 80], [100, 60], [46, 42], [46, 46], [70, 60]];
const distance = (x, y, halfX, halfY) => Math.max(Math.abs(x - 70) - halfX, Math.abs(y - 60) - halfY);
const pixels = async (image) => sharp(Buffer.from(image.split(",")[1], "base64")).ensureAlpha().raw().toBuffer();
try {
  browser = await puppeteer.launch({ executablePath, headless: true, args: ["--enable-unsafe-webgpu"] });
  const page = await browser.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto(`${server.resolvedUrls.local[0]}overlay.html`);
  await page.waitForFunction(() => window.d3OverlayReady, { timeout: 30_000 });
  for (const dpr of [1, 2]) for (const radii of ["absent", "zero", "zero-rx", "zero-ry", "rounded"]) {
    const row = await page.evaluate(({ radii, dpr }) => window.d3OverlayProof.rectStroke(radii, dpr), { radii, dpr });
    const actual = await pixels(row.actual), expected = await pixels(row.expected);
    const probes = (radii === "rounded" ? roundedProbes : squareProbes).map(([x, y]) => {
      const offset = ((y * dpr) * row.width + x * dpr) * 4;
      return { x, y, actual: [...actual.subarray(offset, offset + 4)], expected: [...expected.subarray(offset, offset + 4)] };
    });
    let interiorPixels = 0, interiorChanged = 0, interiorMax = 0, edgePixels = 0, edgeChanged = 0;
    if (radii !== "rounded") for (let index = 0; index < actual.length; index += 4) {
      const x = ((index / 4) % row.width + 0.5) / dpr, y = (Math.floor(index / 4 / row.width) + 0.5) / dpr;
      const edge = Math.abs(distance(x, y, 40, 30)) <= 1 || Math.abs(distance(x, y, 20, 10)) <= 1;
      const delta = Math.max(...actual.subarray(index, index + 4).map((value, channel) => Math.abs(value - expected[index + channel])));
      if (edge) { edgePixels++; edgeChanged += delta > 0; }
      else { interiorPixels++; interiorChanged += delta > 0; interiorMax = Math.max(interiorMax, delta); }
    }
    results.push({ radii, dpr, probes, interiorPixels, interiorChanged, interiorMax, edgePixels, edgeChanged });
    for (const name of ["actual", "expected"]) writeFileSync(resolve(artifacts, `${radii}-${dpr}-${name}.png`), Buffer.from(row[name].split(",")[1], "base64"));
  }
  writeFileSync(resolve(artifacts, "result.json"), JSON.stringify({ mutation, mutationApplied, results, errors }, null, 2));
  assert.deepEqual(errors, [], "Browser errors cannot count as regression evidence");
  if (mutation) assert.equal(mutationApplied, true);
  for (const row of results) {
    assert.equal(row.interiorMax, 0, `${row.radii}/${row.dpr}: square interior pixels differ from SVG`);
    for (const probe of row.probes) assert.deepEqual(probe.actual, probe.expected, `${row.radii}/${row.dpr} at (${probe.x},${probe.y})`);
  }
  console.log(JSON.stringify({ cases: results.length, interiorPixels: results.reduce((sum, row) => sum + row.interiorPixels, 0), exactProbes: results.reduce((sum, row) => sum + row.probes.length, 0), artifacts }));
} finally {
  await browser?.close();
  await server.close();
}
