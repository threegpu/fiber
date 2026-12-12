// Real WebGPU proof. Clock injection is confined to this local harness.
// Usage: node apps/example/scripts/site-world.browser.mjs <static-export> <captures>
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import pngjs from "pngjs";
import { tsImport } from "tsx/esm/api";
import { serve } from "./web-smoke.mjs";
import { completedSiteFrame, setSiteViewport } from "./site-browser.mjs";
import { assertMeanColourStep, meanFrameColour, assertFlockPixels, decodedDifference, heldPixelMatch, textContrastStats, DECORATIVE_TEXT, transitionOffsets } from "./site-proof.mjs";

const HOUR = 3600, DAY = 86400, seed = 0x53ab192, epoch = 1700000000000;
const { evaluateWorld } = await tsImport("../src/site/world-state.ts", import.meta.url);
const { renderedWaterDepth } = await tsImport("./site-water-surface.ts", import.meta.url);
const { sceneShade } = await tsImport("../src/site/page-readability.ts", import.meta.url);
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
const textCoverage = new Set();
async function wholePageTextContrast(page, age) {
  const { width, height } = page.viewport();
  const maximum = await page.evaluate(() => {
    const host = document.getElementById("threegpu-site-scroll");
    return Math.max(0, host.scrollHeight - host.clientHeight);
  });
  const seen = new Set(), failures = [];
  // Hiding and restoring text starts the page's own colour fades. Reading a
  // colour during one would measure the fade, not the text.
  const still = await page.addStyleTag({ content: ".tg-page *, .tg-reading-veil::before{transition:none!important}" });
  // The page updates its hero shade once a second. Wait for this age's value.
  // The still opening shows through until the live scene has faded in.
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".tg-canvas")).opacity === "1");
  assert.deepEqual(await page.evaluate(() => [".tg-hero-heading", ".tg-page > .sg-header"].map(q => Number(getComputedStyle(document.querySelector(q)).zIndex) > Number(getComputedStyle(document.querySelector(".tg-stage-canvas")).zIndex))), [true, true], "the heading and the header must paint above the stage canvas");
  const shade = sceneShade(evaluateWorld(seed, age)).toFixed(3);
  await page.waitForFunction(shade => document.querySelector(".tg-page").style.getPropertyValue("--tg-scene-shade") === shade, { timeout: 5000 }, shade);
  report.textContrast ??= { coverage: [], lines: [], failures: [] };
  const stops = Array.from({ length: Math.ceil(maximum / (height * 0.75)) + 1 }, (_, i) => Math.min(maximum, i * height * 0.75));
  for (const top of stops) {
    await page.evaluate(top => { document.getElementById("threegpu-site-scroll").scrollTop = top; }, top);
    await completedSiteFrame(page, "__worldDevice");
    const items = await page.evaluate(() => {
      const root = document.querySelector(".tg-page"), walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), result = [];
      let id = 0;
      while (walker.nextNode()) {
        const node = walker.currentNode, parent = node.parentElement, text = node.textContent.trim();
        if (!text) continue;
        const itemId = id++, style = getComputedStyle(parent);
        if (style.visibility !== "visible" || parent.closest('[data-visible="false"]')) continue;
        let opacity = 1;
        for (let element = parent; element && element !== root.parentElement; element = element.parentElement) opacity *= Number(getComputedStyle(element).opacity);
        if (opacity === 0) continue;
        const parse = colour => colour.match(/[\d.]+/g).map(Number);
        let colours = [parse(style.color)];
        const gradient = style.backgroundClip === "text" || style.webkitBackgroundClip === "text";
        if (gradient) {
          colours = [...style.backgroundImage.matchAll(/rgba?\([^)]+\)/g)].map(match => parse(match[0]));
          if (!colours.length) throw new Error("visible gradient text needs sampled colour stops");
          parent.classList.add("tg-contrast-gradient");
        }
        colours = colours.map(colour => [colour[0], colour[1], colour[2], (colour[3] ?? 1) * opacity]);
        if (colours.every(colour => colour[3] === 0)) continue;
        const range = document.createRange(); range.selectNodeContents(node);
        [...range.getClientRects()].forEach((rect, line) => {
          if (rect.width <= 0 || rect.height <= 0 || rect.top < 0 || rect.bottom > innerHeight || rect.left < 0 || rect.right > innerWidth) return;
          result.push({ id: `${itemId}:${line}`, text, selector: parent.tagName.toLowerCase() + (parent.className ? "." + String(parent.className).trim().split(/\s+/).join(".") : ""), colours,
            rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } });
        });
      }
      return result;
    });
    const css = await page.addStyleTag({ content: ".tg-page *{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important}.tg-page .tg-contrast-gradient{background-image:none!important}" });
    let pixels;
    try {
      await completedSiteFrame(page, "__worldDevice");
      pixels = pngjs.PNG.sync.read(await page.screenshot({ path: join(captures, `text-${width}x${height}-${age}-${Math.round(top)}-background.png`) }));
    } finally {
      await css.evaluate(node => node.remove()); await css.dispose();
      await page.$$eval(".tg-contrast-gradient", nodes => nodes.forEach(node => node.classList.remove("tg-contrast-gradient")));
    }
    for (const item of items) {
      if (DECORATIVE_TEXT.has(item.text)) continue;
      seen.add(item.id); textCoverage.add(`${width}x${height}:${item.id}`);
      const colours = item.colours.map(colour => textContrastStats(colour, pixels, [item.rect]));
      const entry = { age, width, height, top, id: item.id, text: item.text, selector: item.selector,
        mean: Math.min(...colours.map(value => value.mean)), minimum: Math.min(...colours.map(value => value.minimum)) };
      report.textContrast.lines.push(entry);
      if (entry.mean < 4.5 || entry.minimum < 3) failures.push(entry);
    }
  }
  report.textContrast.coverage.push({ age, width, height, items: seen.size, scrollStops: stops.length });
  report.textContrast.failures.push(...failures);
  await still.evaluate(node => node.remove()); await still.dispose();
}
async function flockPixels(page, label, bytes) {
  const visible = await page.evaluate(() => {
    const scene = window.__worldScenes.findLast(item => item.userData.world);
    return ["HeadlandFlock", "FlockShadows"].map(name => scene.getObjectByName(name).visible);
  });
  const removeOne = async name => {
    await page.evaluate(name => {
      const scene = window.__worldScenes.findLast(item => item.userData.world), group = scene.getObjectByName(name);
      window.__flockProbe = { group, parent: group.parent }; group.parent.remove(group);
    }, name);
    try {
      return await decodedDifference(bytes, await art(page, `desktop-${label}-without-${name}.png`));
    } finally {
      await page.evaluate(() => { const { group, parent } = window.__flockProbe; parent.add(group); delete window.__flockProbe; });
    }
  };
  const closed = ["flock-gate-60h", "flock-before"].includes(label);
  const birds = closed ? null : await removeOne("HeadlandFlock"), shadows = closed ? null : await removeOne("FlockShadows");
  report.flockPixelProof ??= {};
  report.flockPixelProof[label] = { visible, birds, shadows };
  assertFlockPixels(label, visible, birds, shadows);
}
async function smoothWindow(page, label, center, radius = 2, step = 0.1) {
  const samples = [], maximumChange = [0, 0, 0];
  let previous;
  const offsets = transitionOffsets(radius, step);
  for (const [frame, offset] of offsets.entries()) {
    const age = Math.round((center + offset) * 1000) / 1000;
    await seek(page, age);
    const colour = meanFrameColour(await art(page, `transition-${label}-${String(frame).padStart(2, "0")}.png`));
    const sample = { age, colour };
    samples.push(sample);
    // Record every sample before asserting, including the first failing pair.
    report.transitions ??= {};
    report.transitions[label] = { center, maximumChange, samples };
    if (previous) {
      colour.forEach((value, channel) => { maximumChange[channel] = Math.max(maximumChange[channel], Math.abs(value - previous[channel])); });
      assertMeanColourStep(previous, colour, `${label} at ${age}s`);
    }
    previous = colour;
  }
  assert.equal(samples.length, offsets.length, "every frame in the full transition window must be sampled");
}
function sedimentSwitches() {
  return [[9.5 * DAY - 30, 9.5 * DAY + 30], [20.5 * DAY - 30, 20.5 * DAY + 30]].map(([low, high]) => {
    const side = evaluateWorld(seed, low).distance > 0.04;
    assert.notEqual(evaluateWorld(seed, high).distance > 0.04, side);
    for (let i = 0; i < 32; i++) {
      const middle = (low + high) / 2;
      if ((evaluateWorld(seed, middle).distance > 0.04) === side) low = middle; else high = middle;
    }
    return (low + high) / 2;
  });
}
function waterCrossings() {
  const result = [];
  let before = evaluateWorld(seed, 3 * HOUR);
  for (let age = 3 * HOUR + 600; age <= 30 * DAY; age += 600) {
    const after = evaluateWorld(seed, age);
    if ((before.waterDepth > 0) !== (after.waterDepth > 0)) {
      let low = age - 600, high = age;
      for (let i = 0; i < 30; i++) {
        const middle = (low + high) / 2;
        if ((evaluateWorld(seed, middle).waterDepth > 0) === (before.waterDepth > 0)) low = middle; else high = middle;
      }
      // Refine against the actual displaced triangle mesh, whose surface
      // differs from the ideal sphere by more than a wave at some vertices.
      const ideal = (low + high) / 2;
      low = ideal - 60; high = ideal + 60;
      const side = renderedWaterDepth(evaluateWorld(seed, low)) > 0;
      assert.notEqual(renderedWaterDepth(evaluateWorld(seed, high)) > 0, side);
      for (let i = 0; i < 30; i++) {
        const middle = (low + high) / 2;
        if ((renderedWaterDepth(evaluateWorld(seed, middle)) > 0) === side) low = middle; else high = middle;
      }
      result.push((low + high) / 2);
    }
    before = after;
  }
  assert.equal(result.length, 2, "capture both actual water crossings");
  report.waterCrossings = result;
  return result;
}
try {
  const desktop = await open(1440, 900);
  report.environment = await desktop.evaluate(() => ({ browser: navigator.userAgent, adapter: window.__adapter, devices: window.__devices, sceneReadyMs: performance.getEntriesByName("threegpu:scene-ready").at(-1)?.startTime, firstPaintMs: performance.getEntriesByName("first-contentful-paint")[0]?.startTime }));
  assert.equal(report.environment.devices, 1);
  assert.equal(report.environment.adapter.isFallbackAdapter, false, "A software adapter is not real GPU proof");
  const ages = [["0s", 0], ["2s", 2], ["6s", 6], ["10s", 10], ["ignition-before", HOUR - 1], ["ignition-after", HOUR + 120], ["planets-before", 2 * HOUR], ["planets-after", 3 * HOUR], ["dawn-10h", 10 * HOUR], ["dawn-10h-plus20m", 10 * HOUR + 1200], ["green-48h", 48 * HOUR], ["flock-gate-60h", 60 * HOUR + 20], ["flock-before", 72 * HOUR - 1], ["shadows", 72 * HOUR], ["flock", 72 * HOUR + 20], ["later-low-sun", 78 * HOUR + 60], ["return-flight", 30 * DAY + 69 * HOUR + 20], ["7d-descent", 7 * DAY], ["14d-micro", 14 * DAY], ["22d-tide", 22 * DAY], ["26d-ascent", 26 * DAY], ["30d-orbit", 30 * DAY], ["180d", 180 * DAY], ["2years", 730 * DAY]];
  for (const day of [7.5, 8, 8.5, 9.5, 11, 13, 16, 20, 21.4]) ages.push([`${day}d`, day * DAY]);
  const crossings = waterCrossings();
  for (const [i, crossing] of crossings.entries()) for (const seconds of [-60, -1, 1, 60]) ages.push([`water-${i}-${seconds < 0 ? "before" : "after"}-${Math.abs(seconds)}s`, crossing + seconds]);
  ages.push(["sand-disc-descent", 9.5 * DAY + 60], ["sand-disc-ascent", 20.5 * DAY - 60]);
  for (const [i, crossing] of crossings.entries()) await smoothWindow(desktop, `desktop-water-${i}`, crossing);
  for (const [i, crossing] of crossings.entries()) await smoothWindow(desktop, `desktop-water-wide-${i}`, crossing, 15, 0.5);
  const switches = sedimentSwitches();
  report.sedimentSwitches = switches;
  for (const [i, crossing] of switches.entries()) await smoothWindow(desktop, `desktop-sediment-${i}`, crossing);
  ages.sort((a, b) => a[1] - b[1]);
  const sheets = [];
  for (const [label, age] of ages) {
    await seek(desktop, age);
    if (["dawn-10h", "14d-micro", "2years"].includes(label)) await desktop.screenshot({ path: join(captures, `desktop-${label}-with-page.png`) });
    const bytes = await art(desktop, `desktop-${label}.png`);
    if (["flock-gate-60h", "flock-before", "shadows", "flock", "return-flight"].includes(label)) await flockPixels(desktop, label, bytes);
    const thumb = await sharp(bytes).resize(360, 225).png().toBuffer();
    const title = Buffer.from(`<svg width="360" height="28"><rect width="360" height="28" fill="#0d1020"/><text x="12" y="19" fill="#ccd6ec" font-size="13">Desktop Chrome · ${label}</text></svg>`);
    sheets.push({ input: await sharp({ create: { width: 360, height: 253, channels: 3, background: "#06080e" } }).composite([{ input: thumb }, { input: title, top: 225, left: 0 }]).png().toBuffer(), left: ((sheets.length % 4) * 360), top: Math.floor(sheets.length / 4) * 253 });
    const sampled = await state(desktop);
    report.samples.push({ label, age, state: sampled, renderedWaterDepth: label.startsWith("water-") ? renderedWaterDepth(sampled) : undefined });
  }
  await sharp({ create: { width: 1440, height: Math.ceil(sheets.length / 4) * 253, channels: 3, background: "#06080e" } }).composite(sheets).png().toFile(join(captures, "contact-sheet.png"));
  const textAges = [0, HOUR + 120, 2.5 * HOUR, 3 * HOUR, 6 * HOUR, 10 * HOUR, 2 * DAY, 3 * DAY, 8 * DAY, 11 * DAY, 14 * DAY, 16 * DAY, 20 * DAY, 26 * DAY, 28 * DAY, 730 * DAY];
  for (const age of textAges) { await seek(desktop, age); await wholePageTextContrast(desktop, age); }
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
  for (const [i, crossing] of crossings.entries()) await smoothWindow(mobile, `mobile-water-${i}`, crossing);
  for (const [i, crossing] of switches.entries()) await smoothWindow(mobile, `mobile-sediment-${i}`, crossing);
  for (const [label, age] of ages) { await seek(mobile, age); await art(mobile, `emulated-mobile-width-${label}.png`); }
  for (const age of textAges) { await seek(mobile, age); await wholePageTextContrast(mobile, age); }
  // The shade is fixed to the window, so a tall or a tablet window puts the
  // same text over a different part of it.
  for (const [width, height] of [[2560, 1440], [1920, 1080], [1440, 1200], [768, 1024]]) {
    const page = await open(width, height);
    for (const age of textAges) { await seek(page, age); await wholePageTextContrast(page, age); }
    await page.close(); pages.splice(pages.indexOf(page), 1);
  }
  report.textContrast.uniqueItems = textCoverage.size;
  assert(textCoverage.size >= 100, "measure at least 100 distinct text items across the six windows");
  assert.equal(report.textContrast.coverage.length, textAges.length * 6, "every age and window must be measured");
  for (const age of textAges) assert(report.textContrast.coverage.filter(item => item.age === age).reduce((sum, item) => sum + item.items, 0) >= 100, "every age must have at least 100 measured items");
  assert.equal(report.textContrast.failures.length, 0, `page text must reach 4.5:1 mean and 3:1 worst-pixel contrast; first failures: ${JSON.stringify(report.textContrast.failures.slice(0, 8))}`);
  report.mobileGpuErrors = await mobile.evaluate(() => window.__gpuErrors ?? []);
  assert.deepEqual(report.mobileGpuErrors, []);
  await mobile.close(); pages.splice(pages.indexOf(mobile), 1);
  for (const mode of ["reduced", "unsupported", "failed", "storage-denied"]) {
    const page = await open(390, 844, 0, mode);
    if (mode !== "storage-denied") assert.equal(await page.$("canvas"), null);
    else { await seek(page, 6); assert.equal((await state(page)).age, 6); }
    assert.equal(await page.$eval(".tg-world-still", n => getComputedStyle(n).pointerEvents), "none");
    if (["reduced", "unsupported", "failed"].includes(mode)) {
      await page.evaluate(() => { document.getElementById("threegpu-site-scroll").scrollTop = 500; });
      await page.waitForFunction(() => Number(document.querySelector(".tg-page").style.getPropertyValue("--tg-reading-veil")) >= 0.89);
      assert.equal(await page.$eval(".tg-reading-veil", node => getComputedStyle(node).pointerEvents), "none");
      await page.screenshot({ path: join(captures, `${mode}-reading-veil.png`) });
      await page.evaluate(() => { document.getElementById("threegpu-site-scroll").scrollTop = 0; });
      await page.waitForFunction(() => Number(document.querySelector(".tg-page").style.getPropertyValue("--tg-reading-veil")) === 0);
    }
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
  console.log(JSON.stringify({ ...report, textContrast: { coverage: report.textContrast.coverage, uniqueItems: report.textContrast.uniqueItems, failingLines: report.textContrast.failures.length, fullMeasurements: join(captures, "world-result.json") } }));
} finally {
  writeFileSync(join(captures, "world-result.json"), JSON.stringify(report, null, 2));
  await Promise.all(pages.map(p => p.close())); browser.disconnect();
  await new Promise(resolve => server.close(resolve));
}
