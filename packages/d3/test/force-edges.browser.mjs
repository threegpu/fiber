import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, preview } from "vite";
import puppeteer from "puppeteer-core";
import sharp from "sharp";

const root = fileURLToPath(new URL(".", import.meta.url)), repo = resolve(root, "../../..");
const artifacts = process.argv.find((a) => a.startsWith("--artifacts="))?.slice(12)
  ?? mkdtempSync(resolve(tmpdir(), "threegpu-force-edges-"));
mkdirSync(artifacts, { recursive: true });
const chrome = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome"].find((p) => p && existsSync(p));
assert.ok(chrome, "Set CHROME_PATH to WebGPU Chrome");
let browser, server, watchdog;
const errors = [];
try {
  await build({ configFile: false, root, logLevel: "warn", resolve: { alias: [
    { find: "three/webgpu", replacement: resolve(repo, "node_modules/three/build/three.webgpu.js") },
    { find: "three/tsl", replacement: resolve(repo, "node_modules/three/build/three.tsl.js") },
  ] }, build: { target: "esnext", outDir: resolve(artifacts, "bundle"), emptyOutDir: true,
    rollupOptions: { input: resolve(root, "force-edges.html") } } });
  server = await preview({ configFile: false, root, build: { outDir: resolve(artifacts, "bundle") },
    preview: { host: "127.0.0.1", port: 8096, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: false, args: ["--enable-unsafe-webgpu"] });
  const page = await browser.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(`${server.resolvedUrls.local[0]}force-edges.html`);
  await page.waitForFunction(() => window.forceEdgesProof, { timeout: 30000 });
  const result = await Promise.race([page.evaluate(() => window.forceEdgesProof()),
    new Promise((_, reject) => { watchdog = setTimeout(() => reject(new Error("direct draw proof exceeded 60 seconds")), 60000); })]);
  const probes = [];
  const cases = [
    { name: "before", dpr: 1, node: [40, 50], links: [[80, 75], [120, 40], [200, 80], [127, 94]], empty: [64, 58] },
    { name: "after", dpr: 1, node: [64, 58], links: [[92, 79], [132, 44], [200, 80], [129, 92]], empty: [40, 50] },
    { name: "pinned", dpr: 1, node: [20, 20], links: [[70, 60], [110, 25], [200, 80], [133, 89]], empty: [40, 50] },
    { name: "resized", dpr: 2, node: [20, 20], links: [[70, 60], [110, 25], [200, 80], [133, 89]], empty: [40, 50] },
  ];
  for (const row of cases) {
    const png = Buffer.from(result[row.name].split(",")[1], "base64");
    writeFileSync(resolve(artifacts, `${row.name}.png`), png);
    const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const pixel = (x, y) => [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
    const isGreen = (p) => p[1] === 255 && p[0] === 0 && p[2] === 0;
    const greenNear = ([x, y]) => {
      let count = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (isGreen(pixel(Math.round(x * row.dpr) + dx, Math.round(y * row.dpr) + dy))) count++;
      return count;
    };
    const links = row.links.map(greenNear);
    assert.ok(links.every((n) => n > 0), `${row.name}: missing incident, unrelated or crossing edge: ${links}`);
    assert.deepEqual(pixel(row.node[0] * row.dpr, row.node[1] * row.dpr), [255, 0, 0], `${row.name}: nodes must cover links`);
    assert.deepEqual(pixel(row.empty[0] * row.dpr, row.empty[1] * row.dpr), [0, 0, 0], `${row.name}: stale node position`);
    let physicalWidth = 0;
    for (let dx = -4; dx <= 4; dx++) if (isGreen(pixel(200 * row.dpr + dx, 80 * row.dpr))) physicalWidth++;
    assert.equal(physicalWidth, 1, `${row.name}: expected one physical pixel line width`);
    probes.push({ name: row.name, dpr: row.dpr, links, physicalWidth, width: info.width, height: info.height });
  }
  assert.deepEqual(errors, []); assert.deepEqual(result.errors, []);
  assert.equal(result.adapter.isFallbackAdapter, false); assert.equal(result.deviceRequests, 1);
  assert.equal(result.guarded, true); assert.equal(result.speedClaim, false);
  assert.ok(Object.values(result.hits).every((n) => n === 0));
  const { before, after, pinned, resized, ...metadata } = result;
  writeFileSync(resolve(artifacts, "result.json"), JSON.stringify({ ...metadata, probes,
    browser: await browser.version(), capturedAt: new Date().toISOString() }, null, 2));
  console.log(JSON.stringify({ artifacts, probes, hits: result.hits, presents: result.presents, deviceRequests: result.deviceRequests }));
} catch (error) {
  writeFileSync(resolve(artifacts, "failure.json"), JSON.stringify({ errors, error: String(error) }, null, 2)); throw error;
} finally { clearTimeout(watchdog); await browser?.close(); server?.httpServer.close(); }
