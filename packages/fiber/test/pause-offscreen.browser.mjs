// pauseOffscreen: GPU submits per second in and out of view, per frameloop,
// one observer under StrictMode, and correct pixels on the first frame back in view.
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
const artifacts = process.env.PAUSE_OFFSCREEN_ARTIFACTS ?? "/private/tmp/pause-offscreen";
mkdirSync(artifacts, { recursive: true });
const server = await createServer({
  configFile: false, root,
  optimizeDeps: { entries: ["pause-offscreen.html"] },
  server: { host: "127.0.0.1", port: 0 },
  resolve: { alias: [
    { find: "three/webgpu", replacement: resolve(repo, "node_modules/three/build/three.webgpu.js") },
    { find: "three/tsl", replacement: resolve(repo, "node_modules/three/build/three.tsl.js") },
  ] },
});
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
let browser;
const result = {};
try {
  await server.listen();
  browser = await puppeteer.launch({ executablePath, headless: false, args: ["--enable-unsafe-webgpu"] });
  const open = async (frameloop, query = "") => {
    const page = await browser.newPage();
    await page.setViewport({ width: 640, height: 400, deviceScaleFactor: 1 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    await page.evaluateOnNewDocument(() => {
      window.textures = 0;
      // Every rendered frame submits GPU work; an idle or paused loop submits none.
      const submit = GPUQueue.prototype.submit;
      GPUQueue.prototype.submit = function (...args) { window.textures++; return submit.apply(this, args); };
      window.liveObservers = 0;
      const Native = window.IntersectionObserver;
      window.IntersectionObserver = class extends Native {
        #live = false;
        observe(target) { if (!this.#live) { this.#live = true; window.liveObservers++; } super.observe(target); }
        disconnect() { if (this.#live) { this.#live = false; window.liveObservers--; } super.disconnect(); }
      };
    });
    await page.goto(`${server.resolvedUrls.local[0]}pause-offscreen.html?frameloop=${frameloop}${query}`);
    await page.bringToFront();
    await page.waitForFunction((never) => window.pauseProbe?.ready() && (never || window.textures >= 1), {}, frameloop === "never");
    await pause(500);
    return { page, errors };
  };
  const rate = async (page, ms = 1000) => {
    const before = await page.evaluate(() => window.textures);
    await pause(ms);
    return (await page.evaluate(() => window.textures)) - before;
  };
  const scroll = (page, y) => page.evaluate((y) => window.scrollTo(0, y), y);
  const pixels = async (page, name, rgb) => {
    const png = await page.screenshot();
    writeFileSync(resolve(artifacts, `${name}.png`), png);
    const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    let mismatches = 0;
    for (let y = 70; y < 170; y++) for (let x = 70; x < 170; x++) {
      const at = (y * info.width + x) * info.channels;
      if (rgb.some((v, c) => Math.abs(data[at + c] - v) > 2)) mismatches++;
    }
    return mismatches;
  };

  // always: about 60 in view, about 0 offscreen, drawing again on return.
  {
    const { page, errors } = await open("always");
    const observers = await page.evaluate(() => window.liveObservers);
    const inView = await rate(page);
    const leaving = await page.evaluate(() => window.pauseProbe.elapsed());
    await scroll(page, 2000); await pause(300);
    const offscreen = await rate(page, 2000);
    await scroll(page, 0); await pause(300);
    // The clock pauses offscreen; R3F's setFrameloop alone would restart it from 0.
    const returned = await page.evaluate(() => window.pauseProbe.elapsed());
    const back = await rate(page);
    const red = await pixels(page, "always-back", [255, 0, 0]);
    await page.evaluate(() => window.pauseProbe.unmount()); await pause(100);
    const after = await page.evaluate(() => window.liveObservers);
    result.always = { observers, inView, offscreen, back, red, after, leaving, returned, errors };
    await page.close();
  }
  // late: pauseOffscreen turned on after the root exists still pauses.
  {
    const { page, errors } = await open("always", "&late=1");
    const before = await page.evaluate(() => window.liveObservers);
    await page.evaluate(() => window.pauseProbe.enablePause()); await pause(300);
    const observers = await page.evaluate(() => window.liveObservers);
    await scroll(page, 2000); await pause(300);
    const offscreen = await rate(page, 2000);
    result.late = { before, observers, offscreen, errors };
    await page.close();
  }
  // demand: a change made offscreen draws nothing until back, then exactly the new frame.
  {
    const { page, errors } = await open("demand");
    const idle = await rate(page);
    await scroll(page, 2000); await pause(300);
    const before = await page.evaluate(() => window.textures);
    await page.evaluate(() => window.pauseProbe.recolor("#0000ff"));
    await pause(1000);
    const offscreen = (await page.evaluate(() => window.textures)) - before;
    await scroll(page, 0);
    const back = await rate(page, 600);
    const blue = await pixels(page, "demand-back", [0, 0, 255]);
    const settled = await rate(page);
    result.demand = { idle, offscreen, back, blue, settled, errors };
    await page.close();
  }
  // never: no frames anywhere, and coming back into view does not start the loop.
  {
    const { page, errors } = await open("never");
    const inView = await rate(page);
    await scroll(page, 2000); await pause(300);
    await scroll(page, 0); await pause(300);
    const back = await rate(page);
    result.never = { inView, back, errors };
    await page.close();
  }
  console.log(JSON.stringify(result));
  const { always, late, demand, never } = result;
  for (const [mode, r] of Object.entries(result)) assert.deepEqual(r.errors, [], `${mode}: console errors`);
  assert.equal(always.observers, 1, "StrictMode must leave exactly one live observer");
  assert.equal(always.after, 0, "Unmount must disconnect the observer");
  assert(always.inView >= 30, `always: ${always.inView} submits/s in view`);
  assert(always.offscreen <= 2, `always: ${always.offscreen} submits in 2 s offscreen`);
  assert(always.back >= 30, `always: ${always.back} submits/s after return`);
  assert.equal(always.red, 0, "always: wrong pixels after return");
  assert(always.leaving > 0.5 && always.returned >= always.leaving,
    `always: clock went from ${always.leaving} to ${always.returned} s across the offscreen pause`);
  assert.equal(late.before, 0, "late: observer before the prop was on");
  assert.equal(late.observers, 1, "late: turning pauseOffscreen on after mount started no observer");
  assert(late.offscreen <= 2, `late: ${late.offscreen} submits in 2 s offscreen`);
  assert(demand.idle <= 1, `demand became continuous in view: ${demand.idle}/s`);
  assert.equal(demand.offscreen, 0, `demand: drew ${demand.offscreen} frames for an offscreen change`);
  // Each frame submits twice; the pending frame is 2, allow up to three frames.
  assert(demand.back >= 1 && demand.back <= 6, `demand: ${demand.back} submits on return, expected the pending frame`);
  assert.equal(demand.blue, 0, "demand: first frame back does not show the offscreen change");
  assert(demand.settled <= 1, `demand: ${demand.settled}/s after return`);
  assert.equal(never.inView, 0, "never: drew in view");
  assert.equal(never.back, 0, "never: returning into view started frames");
  console.log("PASS: pauseOffscreen stops frames offscreen and keeps each frameloop's meaning");
} finally {
  writeFileSync(resolve(artifacts, "result.json"), JSON.stringify(result, null, 2));
  await browser?.close();
  await server.close();
}
process.exit(0);
