import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, preview } from "vite";
import puppeteer from "puppeteer-core";
import sharp from "sharp";

const root = fileURLToPath(new URL(".", import.meta.url)), repo = resolve(root, "../../..");
const artifacts = mkdtempSync(resolve(tmpdir(), "threegpu-force-lifecycle-")); mkdirSync(artifacts, { recursive: true });
const chrome = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome"].find((p) => p && existsSync(p));
assert.ok(chrome, "Set CHROME_PATH to WebGPU Chrome");
const errors = []; let server, browser, watchdog;
try {
  await build({ configFile: false, root, logLevel: "warn", resolve: { alias: [
    { find: "three/webgpu", replacement: resolve(repo, "node_modules/three/build/three.webgpu.js") },
    { find: "three/tsl", replacement: resolve(repo, "node_modules/three/build/three.tsl.js") },
  ] }, build: { target: "esnext", outDir: resolve(artifacts, "bundle"), emptyOutDir: true,
    rollupOptions: { input: resolve(root, "force-lifecycle.html") } } });
  server = await preview({ configFile: false, root, build: { outDir: resolve(artifacts, "bundle") }, preview: { host: "127.0.0.1", port: 8096, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: false, args: ["--enable-unsafe-webgpu"] });
  const page = await browser.newPage();
  page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(`${server.resolvedUrls.local[0]}force-lifecycle.html`);
  await page.waitForFunction(() => window.forceLifecycleProof, { timeout: 30000 });
  const result = await Promise.race([page.evaluate(() => window.forceLifecycleProof()),
    new Promise((_, reject) => { watchdog = setTimeout(() => reject(new Error("lifecycle exceeded 90 seconds")), 90000); })]);
  assert.deepEqual(errors, []); assert.deepEqual(result.errors, []);
  assert.equal(result.cycles.length, 30); assert.equal(result.adapter.isFallbackAdapter, false);
  const a = Buffer.from(result.before.split(",")[1], "base64"), b = Buffer.from(result.after.split(",")[1], "base64");
  writeFileSync(resolve(artifacts, "before.png"), a); writeFileSync(resolve(artifacts, "after.png"), b);
  const first = await sharp(a).removeAlpha().raw().toBuffer(), last = await sharp(b).removeAlpha().raw().toBuffer();
  let ink = 0, changed = 0;
  for (let i = 0; i < first.length; i += 3) {
    if (first[i] + first[i + 1] + first[i + 2] > 100) ink++;
    if (Math.abs(first[i] - last[i]) + Math.abs(first[i + 1] - last[i + 1]) + Math.abs(first[i + 2] - last[i + 2]) > 40) changed++;
  }
  assert.ok(ink > 100 && changed > 100, "complete graph did not visibly render and move");
  const { before, after, ...metadata } = result;
  writeFileSync(resolve(artifacts, "result.json"), JSON.stringify({ ...metadata, ink, changed, browser: await browser.version() }, null, 2));
  console.log(JSON.stringify({ artifacts, cycles: result.cycles.length, ink, changed, final: result.final, lossNotifications: result.lossNotifications }));
} catch (error) { writeFileSync(resolve(artifacts, "failure.json"), JSON.stringify({ errors, error: String(error) }, null, 2)); throw error; }
finally { clearTimeout(watchdog); await browser?.close(); server?.httpServer.close(); }
