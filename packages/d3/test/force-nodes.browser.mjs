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
  ?? mkdtempSync(resolve(tmpdir(), "threegpu-force-nodes-"));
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
    rollupOptions: { input: resolve(root, "force-nodes.html") } } });
  server = await preview({ configFile: false, root, build: { outDir: resolve(artifacts, "bundle") },
    preview: { host: "127.0.0.1", port: 8096, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: false, args: ["--enable-unsafe-webgpu"] });
  const page = await browser.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(`${server.resolvedUrls.local[0]}force-nodes.html`);
  await page.waitForFunction(() => window.forceNodesProof, { timeout: 30000 });
  const result = await Promise.race([page.evaluate(() => window.forceNodesProof()),
    new Promise((_, reject) => { watchdog = setTimeout(() => reject(new Error("direct draw proof exceeded 60 seconds")), 60000); })]);
  const probes = [];
  for (const [name, marker, old] of [["before", [40, 50], [64, 58]], ["after", [64, 58], [40, 50]], ["resized", [70, 60], [40, 50]]]) {
    const png = Buffer.from(result[name].split(",")[1], "base64");
    writeFileSync(resolve(artifacts, `${name}.png`), png);
    const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const pixel = ([x, y]) => [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
    const measured = { name, moving: pixel(marker), empty: pixel(old), pinned: pixel([120, 100]) };
    assert.deepEqual(measured.moving, [0, 255, 0], `${name}: GPU marker missing`);
    assert.deepEqual(measured.empty, [0, 0, 0], `${name}: stale marker`);
    assert.deepEqual(measured.pinned, [0, 255, 0], `${name}: pinned marker missing`);
    probes.push(measured);
  }
  assert.deepEqual(errors, []); assert.deepEqual(result.errors, []);
  assert.equal(result.adapter.isFallbackAdapter, false); assert.equal(result.deviceRequests, 1);
  assert.equal(result.guarded, true); assert.equal(result.speedClaim, false);
  assert.ok(Object.values(result.hits).every((n) => n === 0));
  const { before, after, resized, ...metadata } = result;
  writeFileSync(resolve(artifacts, "result.json"), JSON.stringify({ ...metadata, probes,
    browser: await browser.version(), capturedAt: new Date().toISOString() }, null, 2));
  console.log(JSON.stringify({ artifacts, probes, hits: result.hits, presents: result.presents, deviceRequests: result.deviceRequests }));
} catch (error) {
  writeFileSync(resolve(artifacts, "failure.json"), JSON.stringify({ errors, error: String(error) }, null, 2)); throw error;
} finally { clearTimeout(watchdog); await browser?.close(); server?.httpServer.close(); }
