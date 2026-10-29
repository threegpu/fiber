import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { build, preview } from "vite";
import puppeteer from "puppeteer-core";
import sharp from "sharp";

const root = fileURLToPath(new URL(".", import.meta.url)), repo = resolve(root, "../../..");
const artifacts = process.argv.find((a) => a.startsWith("--artifacts="))?.slice(12) ?? mkdtempSync(resolve(tmpdir(), "threegpu-force-touch-"));
mkdirSync(artifacts, { recursive: true });
const chrome = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome"].find((p) => p && existsSync(p));
assert.ok(chrome, "Set CHROME_PATH to WebGPU Chrome");
let browser, server, watchdog;
const errors = [], source = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
const trackedChanges = execFileSync("git", ["diff", "--name-only", "HEAD"], { cwd: repo, encoding: "utf8" }).trim().split("\n").filter(Boolean);
try {
  await build({ configFile: false, root, logLevel: "warn", resolve: { alias: [
    { find: "three/webgpu", replacement: resolve(repo, "node_modules/three/build/three.webgpu.js") },
    { find: "three/tsl", replacement: resolve(repo, "node_modules/three/build/three.tsl.js") },
  ] }, build: { target: "esnext", outDir: resolve(artifacts, "bundle"), emptyOutDir: true,
    rollupOptions: { input: resolve(root, "force-interaction.html") } } });
  server = await preview({ configFile: false, root, build: { outDir: resolve(artifacts, "bundle") }, preview: { host: "127.0.0.1", port: 8096, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: false, args: ["--enable-unsafe-webgpu"] });
  const page = await browser.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(`${server.resolvedUrls.local[0]}force-interaction.html`);
  await page.waitForFunction(() => window.forceInteractionProof, { timeout: 30000 });
  const result = await Promise.race([page.evaluate(() => window.forceInteractionProof()), new Promise((_, reject) => {
    watchdog = setTimeout(() => reject(new Error("GPU interaction proof exceeded60seconds")), 60000);
  })]);
  const pixels = [];
  for (const { name, image, point, dpr, rgb: expected = [255, 191, 0], radius = 0, empty, tolerance = 0 } of result.images) {
    const png = Buffer.from(image.split(",")[1], "base64"); writeFileSync(resolve(artifacts, `${name}.png`), png);
    const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const pixel = (x, y) => { const i = (Math.round(y) * info.width + Math.round(x)) * info.channels; return [...data.subarray(i, i + 3)]; };
    let rgb = pixel(point[0] * dpr, point[1] * dpr), found = false;
    for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
      const sample = pixel(point[0] * dpr + dx, point[1] * dpr + dy);
      if (sample.length === 3 && sample.every((c, i) => Math.abs(c - expected[i]) <= tolerance)) { rgb = sample; found = true; }
    }
    assert.ok(found, `${name}: expected graphic missing: ${rgb}`);
    if (empty) assert.deepEqual(pixel(empty[0] * dpr, empty[1] * dpr), [0, 0, 0], `${name}: stale graphic`);
    pixels.push({ name, point, dpr, rgb });
  }
  assert.equal(result.kind, "force-interaction-correctness"); assert.deepEqual(result.rows.map((r) => r.count), [1, 64, 65, 1024]);
  assert.equal(pixels.length, 19); assert.equal(result.dragChecks.length, 2); assert.equal(result.panChecks.length, 1);
  assert.equal(result.deviceRequests, 1); assert.equal(result.adapter.isFallbackAdapter, false);
  assert.deepEqual(result.released, result.baseline); assert.deepEqual(result.errors, []); assert.deepEqual(errors, []);
  assert.ok(Object.values(result.hits).every((n) => n === 0)); assert.equal(result.speedClaim, false);
  const { images, ...metadata } = result;
  writeFileSync(resolve(artifacts, "result.json"), JSON.stringify({ ...metadata, pixels, source, trackedChanges,
    browser: await browser.version(), capturedAt: new Date().toISOString() }, null, 2));
  console.log(JSON.stringify({ artifacts, rows: result.rows, pixels, hits: result.hits, deviceRequests: result.deviceRequests }));
} catch (error) { writeFileSync(resolve(artifacts, "failure.json"), JSON.stringify({ source, trackedChanges, errors, error: String(error) }, null, 2)); throw error; }
finally { clearTimeout(watchdog); await browser?.close(); await server?.httpServer.close(); }
