// Two real Canvas roots: device count, presented pixels, disposal and idle pacing.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { createServer } from "vite";
import puppeteer from "puppeteer-core";
import sharp from "sharp";

const root = fileURLToPath(new URL(".", import.meta.url));
const repo = resolve(root, "../../..");
const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p && existsSync(p));
assert(executablePath, "Set CHROME_PATH to Chrome with WebGPU");
const artifacts = process.env.SHARED_DEVICE_ARTIFACTS ?? "/private/tmp/shared-device";
mkdirSync(artifacts, { recursive: true });
const server = await createServer({
  configFile: false, root,
  optimizeDeps: { entries: ["shared-device.html"] },
  server: { host: "127.0.0.1", port: 0 },
  resolve: { alias: [
    { find: "three/webgpu", replacement: resolve(repo, "node_modules/three/build/three.webgpu.js") },
    { find: "three/tsl", replacement: resolve(repo, "node_modules/three/build/three.tsl.js") },
  ] },
});
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const summarize = (intervals) => {
  const sorted = [...intervals].sort((a, b) => a - b);
  assert(sorted.length >= 60, "Frame-time sample must contain real rendered frames over 3 s");
  return { median: sorted[Math.floor(sorted.length / 2)], p95: sorted[Math.floor(sorted.length * 0.95)], frames: sorted.length };
};
let browser;
const errors = [], result = { pixels: [] };
try {
  await server.listen();
  browser = await puppeteer.launch({ executablePath, headless: false, args: ["--enable-unsafe-webgpu"] });
  const page = await browser.newPage();
  await page.setViewport({ width: 640, height: 400, deviceScaleFactor: 1 });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.evaluateOnNewDocument(() => {
    window.deviceRequests = 0;
    window.gpuErrors = [];
    window.deviceLosses = [];
    const request = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = async function (...args) {
      window.deviceRequests++;
      const device = await request.apply(this, args);
      device.addEventListener("uncapturederror", (event) => window.gpuErrors.push(event.error.message));
      device.lost.then((info) => window.deviceLosses.push({ reason: info.reason, message: info.message }));
      return device;
    };
  });
  await page.goto(`${server.resolvedUrls.local[0]}shared-device.html`);
  await page.bringToFront();
  await page.waitForFunction(() => window.sharedProbe?.state.frames[0] >= 30);
  const pixels = async (name, colors) => {
    const png = await page.screenshot();
    writeFileSync(resolve(artifacts, `${name}.png`), png);
    const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.equal(info.width, 640);
    assert.equal(info.height, 400);
    let mismatches = 0;
    for (const [index, rgb] of colors) {
      // An interior patch proves each canvas really drew its own colour.
      for (let y = 70; y < 170; y++) for (let x = 70 + index * 220; x < 170 + index * 220; x++) {
        const at = (y * info.width + x) * info.channels;
        if (rgb.some((v, c) => Math.abs(data[at + c] - v) > 2)) mismatches++;
      }
    }
    result.pixels.push({ name, mismatches });
    assert.equal(mismatches, 0, `${name}: wrong or empty pixels (T3 if second canvas flickers)`);
  };
  await pixels("one", [[0, [255, 0, 0]]]);
  result.one = summarize(await page.evaluate(() => window.sharedProbe.sample()));
  await page.evaluate(() => window.sharedProbe.mountSecond());
  await page.waitForFunction(() => window.sharedProbe.state.frames[1] >= 30);
  result.devices = await page.evaluate(() => window.deviceRequests);
  result.two = summarize(await page.evaluate(() => window.sharedProbe.sample()));
  // Sample actual presented pixels repeatedly; frame counters alone can pass on a blank canvas.
  for (let i = 0; i < 10; i++) {
    await pixels(`two-${i}`, [[0, [255, 0, 0]], [1, [0, 255, 0]]]);
    await pause(100);
  }
  await page.evaluate(() => window.sharedProbe.disposeFirst());
  await page.waitForFunction(() => window.sharedProbe.state.disposed[0] === 1);
  const before = await page.evaluate(() => window.sharedProbe.state.frames[1]);
  await page.evaluate(() => window.sharedProbe.changeSecond());
  await page.waitForFunction((before) => window.sharedProbe.state.frames[1] >= before + 30, {}, before);
  await pixels("after-dispose", [[1, [0, 0, 255]]]);
  result.state = await page.evaluate(() => ({
    frames: window.sharedProbe.state.frames,
    disposed: window.sharedProbe.state.disposed,
    webgpu: window.sharedProbe.state.webgpu,
    gpuErrors: window.gpuErrors,
    deviceLosses: window.deviceLosses,
  }));
  console.table([{ canvases: 1, ...result.one }, { canvases: 2, ...result.two }]);
  console.log(JSON.stringify({ devices: result.devices, ...result.state, errors }));
  assert.deepEqual(result.state.webgpu, [true, true], "Both canvases must use WebGPU");
  assert.deepEqual(errors, [], "No console errors");
  assert.deepEqual(result.state.gpuErrors, [], "No uncaptured GPU errors");
  assert.equal(result.devices, 1, "Both canvases must share exactly one requestDevice call");
  assert.deepEqual(result.state.deviceLosses, [], "Disposing one renderer must not lose the shared device");
  assert(result.two.median - result.one.median <= 2 && result.two.p95 - result.one.p95 <= 2, "T3: second canvas raises idle median or p95 by more than 2 ms; STOP");
  console.log("PASS: two Canvas roots, one device, correct pixels, survivor renders after disposal");
} finally {
  writeFileSync(resolve(artifacts, "result.json"), JSON.stringify({ ...result, errors }, null, 2));
  await browser?.close();
  await server.close();
}
process.exit(0);
