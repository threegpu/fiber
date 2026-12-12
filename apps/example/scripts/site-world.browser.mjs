// Real WebGPU proof. Clock injection is confined to this local harness.
// Usage: node apps/example/scripts/site-world.browser.mjs <static-export> <captures>
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import { serve } from "./web-smoke.mjs";
import { completedSiteFrame, setSiteViewport } from "./site-browser.mjs";
import { decodedDifference, heldPixelMatch } from "./site-proof.mjs";

const HOUR = 3600, DAY = 86400, seed = 0x53ab192, epoch = 1700000000000;
const captures = resolve(process.argv[3]);
mkdirSync(captures, { recursive: true });
const report = { coverage: "Desktop Chrome and emulated mobile width; no physical mobile coverage", samples: [], errors: [] };
const server = await serve(resolve(process.argv[2]));
const browser = await puppeteer.connect({ browserURL: process.env.SITE_CHROME_URL ?? "http://localhost:9222", defaultViewport: null });
const pages = [];
const pause = ms => new Promise(r => setTimeout(r, ms));
async function open(width, height, age = 0, mode = "live") {
  const page = await browser.newPage(); pages.push(page);
  await setSiteViewport(page, { width, height, deviceScaleFactor: 1 });
  await page.emulateFocusedPage(true);
  page.on("pageerror", e => report.errors.push({ mode, error: e.message }));
  if (mode === "reduced") await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  await page.evaluateOnNewDocument(({ epoch, seed, age, mode }) => {
    window.__worldAge = Number(sessionStorage.getItem("world.harness.age") ?? age);
    window.__THREEGPU_WORLD_CLOCK__ = () => epoch + window.__worldAge * 1000;
    document.addEventListener("pointermove", e => { window.__worldPointer = { x: e.clientX / innerWidth * 2 - 1, y: 1 - e.clientY / innerHeight * 2 }; });
    if (!localStorage.getItem("threegpu.world.v1")) localStorage.setItem("threegpu.world.v1", JSON.stringify({ seed, firstVisit: epoch }));
    window.__worldScenes = [];
    window.__THREE_DEVTOOLS__ = new EventTarget();
    window.__THREE_DEVTOOLS__.addEventListener("observe", e => { if (e.detail?.isScene) window.__worldScenes.push(e.detail); });
    window.__actualDraws = 0; window.__heartbeats = 0; window.__devices = 0; window.__buffers = 0;
    const heartbeat = () => { window.__heartbeats++; requestAnimationFrame(heartbeat); }; requestAnimationFrame(heartbeat);
    if (globalThis.GPURenderPassEncoder) for (const method of ["draw", "drawIndexed", "drawIndirect", "drawIndexedIndirect"]) {
      const original = GPURenderPassEncoder.prototype[method];
      GPURenderPassEncoder.prototype[method] = function (...args) { window.__actualDraws++; return original.apply(this, args); };
    }
    if (globalThis.GPUAdapter) {
      const request = GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice = async function (...args) {
        window.__devices++;
        const device = await request.apply(this, args);
        window.__worldDevice = device;
        window.__adapter = { ...this.info, vendor: this.info.vendor, architecture: this.info.architecture, device: this.info.device, description: this.info.description, isFallbackAdapter: this.info.isFallbackAdapter };
        device.addEventListener("uncapturederror", e => { window.__gpuErrors ??= []; window.__gpuErrors.push(e.error.message); });
        return device;
      };
      const create = GPUDevice.prototype.createBuffer;
      GPUDevice.prototype.createBuffer = function (...args) { window.__buffers++; return create.apply(this, args); };
    }
    if (mode === "unsupported") Object.defineProperty(navigator, "gpu", { value: undefined });
    if (mode === "failed") navigator.gpu.requestAdapter = async () => null;
    if (mode === "storage-denied") Object.defineProperty(window, "localStorage", { get() { throw new DOMException("denied", "SecurityError"); } });
  }, { epoch, seed, age, mode });
  await page.goto(`http://127.0.0.1:${server.address().port}`, { waitUntil: "load" });
  await page.bringToFront();
  const status = mode === "reduced" ? "paused" : ["unsupported", "failed"].includes(mode) ? mode : "live";
  await page.waitForSelector(`.tg-stage[data-status="${status}"]`, { timeout: 40000 });
  if (status === "live") await page.waitForFunction(() => window.__worldScenes.some(s => s.userData.world));
  await pause(800);
  await page.mouse.move(width / 2, height / 2);
  await pause(50);
  return page;
}
const state = page => page.evaluate(() => window.__worldScenes.findLast(s => s.userData.world)?.userData.world);
async function seek(page, seconds) {
  const age = Math.round(seconds * 1000) / 1000;
  await page.evaluate(age => { window.__worldAge = age; sessionStorage.setItem("world.harness.age", age); }, age);
  await page.waitForFunction(age => window.__worldScenes.some(s => s.userData.world?.age === age), {}, age);
}
async function art(page, file) {
  const css = await page.addStyleTag({ content: "*{visibility:hidden!important}.tg-canvas,.tg-canvas *{visibility:visible!important}" });
  const { width, height } = page.viewport();
  await page.evaluate(() => { document.getElementById("threegpu-site-scroll").scrollTop = 0; });
  await page.mouse.move(0, 0);
  await page.mouse.move(width / 2, height / 2);
  await completedSiteFrame(page, "__worldDevice");
  const bytes = await page.screenshot({ path: join(captures, file) });
  await css.evaluate(node => node.remove());
  await css.dispose();
  return bytes;
}
async function view(page) {
  await page.evaluate(() => {
    const scene = window.__worldScenes.findLast(s => s.userData.world);
    if (scene.__proofObserved) return;
    scene.__proofObserved = true;
    const after = scene.onAfterRender;
    scene.onAfterRender = function (renderer, scene, camera, ...args) {
      window.__worldView = { position: camera.position.toArray(), quaternion: camera.quaternion.toArray(), projection: camera.projectionMatrix.toArray(), near: camera.near, far: camera.far, aspect: camera.aspect,
        width: renderer.domElement.width, height: renderer.domElement.height, cssWidth: innerWidth, cssHeight: innerHeight, pixelRatio: renderer.getPixelRatio(),
        pointer: window.__worldPointer, scroll: document.getElementById("threegpu-site-scroll").scrollTop };
      after.call(this, renderer, scene, camera, ...args);
    };
  });
  await completedSiteFrame(page, "__worldDevice");
  const observed = await page.evaluate(() => window.__worldView);
  assert(observed?.width > 0 && observed?.projection.length === 16, "a real completed scene draw must supply the capture pose");
  assert.deepEqual(observed.pointer, { x: 0, y: 0 }, "capture pointer must be centered");
  assert.equal(observed.scroll, 0);
  return observed;
}
try {
  const desktop = await open(1440, 900);
  report.environment = await desktop.evaluate(() => ({ browser: navigator.userAgent, adapter: window.__adapter, devices: window.__devices, sceneReadyMs: performance.getEntriesByName("threegpu:scene-ready").at(-1)?.startTime, firstPaintMs: performance.getEntriesByName("first-contentful-paint")[0]?.startTime }));
  assert.equal(report.environment.devices, 1);
  assert.equal(report.environment.adapter.isFallbackAdapter, false, "A software adapter is not real GPU proof");
  const ages = [["0s", 0], ["2s", 2], ["6s", 6], ["10s", 10], ["ignition-before", HOUR - 1], ["ignition-after", HOUR + 120], ["planets-before", 2 * HOUR], ["planets-after", 3 * HOUR], ["dawn-10h", 10 * HOUR], ["dawn-10h-plus20m", 10 * HOUR + 1200], ["green-48h", 48 * HOUR], ["flock-gate-60h", 60 * HOUR + 20], ["flock-before", 72 * HOUR - 1], ["shadows", 72 * HOUR], ["flock", 72 * HOUR + 20], ["7d-descent", 7 * DAY], ["14d-micro", 14 * DAY], ["22d-tide", 22 * DAY], ["26d-ascent", 26 * DAY], ["30d-orbit", 30 * DAY], ["180d", 180 * DAY], ["2years", 730 * DAY]];
  const sheets = [];
  for (const [label, age] of ages) {
    await seek(desktop, age);
    if (["dawn-10h", "14d-micro", "2years"].includes(label)) await desktop.screenshot({ path: join(captures, `desktop-${label}-with-page.png`) });
    const bytes = await art(desktop, `desktop-${label}.png`);
    const thumb = await sharp(bytes).resize(360, 225).png().toBuffer();
    const title = Buffer.from(`<svg width="360" height="28"><rect width="360" height="28" fill="#0d1020"/><text x="12" y="19" fill="#ccd6ec" font-size="13">Desktop Chrome · ${label}</text></svg>`);
    sheets.push({ input: await sharp({ create: { width: 360, height: 253, channels: 3, background: "#06080e" } }).composite([{ input: thumb }, { input: title, top: 225, left: 0 }]).png().toBuffer(), left: ((sheets.length % 4) * 360), top: Math.floor(sheets.length / 4) * 253 });
    report.samples.push({ label, age, state: await state(desktop) });
  }
  await sharp({ create: { width: 1440, height: Math.ceil(sheets.length / 4) * 253, channels: 3, background: "#06080e" } }).composite(sheets).png().toFile(join(captures, "contact-sheet.png"));
  await seek(desktop, 14 * DAY);
  const held = await art(desktop, "held-a.png");
  await pause(250);
  report.heldRepeat = await decodedDifference(held, await art(desktop, "held-b.png"));
  assert.equal(report.heldRepeat.changedPixels, 0, "held clock must hold decoded pixels after completed draws");
  const before = await state(desktop);
  await desktop.reload({ waitUntil: "load" });
  await desktop.waitForFunction(() => window.__worldScenes.some(s => s.userData.world));
  assert.deepEqual(await state(desktop), before, "reload at same seed and age");
  await desktop.waitForFunction(() => getComputedStyle(document.querySelector(".tg-canvas")).opacity === "1");
  const warm = [0, 3 * HOUR, 72 * HOUR, 14 * DAY, 30 * DAY, 180 * DAY, 730 * DAY];
  for (const age of warm) await seek(desktop, age);
  const buffers = await desktop.evaluate(() => window.__buffers);
  for (const age of warm) await seek(desktop, age);
  assert.equal(await desktop.evaluate(() => window.__buffers), buffers, "jumps must not allocate new GPU buffers");
  await desktop.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); });
  await pause(300);
  const hiddenBefore = await desktop.evaluate(() => ({ draws: window.__actualDraws, heartbeat: window.__heartbeats }));
  await seekHidden();
  async function seekHidden() { await desktop.evaluate(age => { window.__worldAge = age; sessionStorage.setItem("world.harness.age", age); }, 30 * DAY); }
  await pause(1000);
  report.hidden = await desktop.evaluate(before => ({ draws: window.__actualDraws - before.draws, heartbeat: window.__heartbeats - before.heartbeat }), hiddenBefore);
  assert.equal(report.hidden.draws, 0, "hidden must issue zero actual draw commands");
  assert(report.hidden.heartbeat > 5, "browser must remain active during policy check");
  await desktop.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event("visibilitychange")); });
  await desktop.waitForFunction(age => window.__worldScenes.some(s => s.userData.world?.age === age), {}, 30 * DAY);
  const resumed = await state(desktop), resumedPixels = await art(desktop, "resumed.png");
  const resumedView = await view(desktop);
  const resumedRepeat = await decodedDifference(resumedPixels, await art(desktop, "resumed-repeat.png"));
  report.desktopGpuErrors = await desktop.evaluate(() => window.__gpuErrors ?? []);
  assert.deepEqual(report.desktopGpuErrors, []);
  await desktop.close(); pages.splice(pages.indexOf(desktop), 1);
  const reopened = await open(1440, 900, 30 * DAY);
  assert.deepEqual(await state(reopened), resumed);
  const reopenedPixels = await art(reopened, "reopened.png");
  const reopenedView = await view(reopened);
  assert.deepEqual(reopenedView, resumedView, "resolution and actual camera pose/projection must match with centered input");
  const reopenedRepeat = await decodedDifference(reopenedPixels, await art(reopened, "reopened-repeat.png"));
  report.resumption = heldPixelMatch(await decodedDifference(resumedPixels, reopenedPixels), [resumedRepeat, reopenedRepeat]);
  report.resumption.view = reopenedView;
  report.resumption.world = resumed;
  assert(report.resumption.pass, `resume/reopen differs beyond measured held repeats: ${JSON.stringify(report.resumption)}`);
  report.cadence = await reopened.evaluate(() => new Promise(resolve => {
    const values = []; let last;
    function frame(t) { if (last !== undefined) values.push(t - last); last = t; if (values.length < 120) requestAnimationFrame(frame); else { values.sort((a,b)=>a-b); resolve({ samples: values.length, medianMs: values[60], p95Ms: values[114] }); } }
    requestAnimationFrame(frame);
  }));
  // Advance the held clock over short transitions; each numbered frame carries an exact age.
  for (const [label, start, span] of [["opening", 0, 10], ["dawn", 10 * HOUR, 20], ["flock", 72 * HOUR - 1, 25], ["micro", 14 * DAY, 25]]) {
    const folder = join(captures, `motion-${label}`); mkdirSync(folder, { recursive: true });
    for (let frame = 0; frame < 40; frame++) { await seek(reopened, start + frame / 39 * span); await art(reopened, `motion-${label}/${String(frame).padStart(3, "0")}.png`); }
    execFileSync("ffmpeg", ["-y", "-framerate", "10", "-i", join(folder, "%03d.png"), "-c:v", "libx264", "-pix_fmt", "yuv420p", join(captures, `motion-${label}.mp4`)], { stdio: "ignore" });
  }
  const mobile = await open(390, 844);
  for (const [label, age] of ages) { await seek(mobile, age); await art(mobile, `emulated-mobile-width-${label}.png`); }
  report.mobileGpuErrors = await mobile.evaluate(() => window.__gpuErrors ?? []);
  assert.deepEqual(report.mobileGpuErrors, []);
  await mobile.close(); pages.splice(pages.indexOf(mobile), 1);
  for (const mode of ["reduced", "unsupported", "failed", "storage-denied"]) {
    const page = await open(390, 844, 0, mode);
    if (mode !== "storage-denied") assert.equal(await page.$("canvas"), null);
    else { await seek(page, 6); assert.equal((await state(page)).age, 6); }
    assert.equal(await page.$eval(".tg-world-still", n => getComputedStyle(n).pointerEvents), "none");
    await page.screenshot({ path: join(captures, `${mode}.png`) });
    if (mode === "storage-denied") {
      await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
      await page.waitForSelector('.tg-stage[data-status="paused"]');
      await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
      await page.waitForSelector('.tg-stage[data-status="live"]');
      assert.equal((await state(page)).age, 6, "in-memory visit survives a motion-preference remount");
    }
  }
  assert.deepEqual(report.errors.filter(e => !(e.mode === "failed" && /adapter unavailable/.test(e.error))), []);
  for (const page of pages) assert.deepEqual(await page.evaluate(() => window.__gpuErrors ?? []), []);
  report.result = "PASS";
  console.log(JSON.stringify(report));
} finally {
  writeFileSync(join(captures, "world-result.json"), JSON.stringify(report, null, 2));
  await Promise.all(pages.map(p => p.close())); browser.disconnect();
  await new Promise(resolve => server.close(resolve));
}
