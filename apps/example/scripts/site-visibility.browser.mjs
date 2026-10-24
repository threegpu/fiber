// Count actual swapchain textures, not RAF callbacks that can run without drawing.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import { serve } from "./web-smoke.mjs";

const artifacts = resolve(process.argv[3]);
mkdirSync(artifacts, { recursive: true });
const server = await serve(resolve(process.argv[2]));
const browser = await puppeteer.connect({ browserURL: "http://localhost:9222", defaultViewport: null });
const page = await browser.newPage();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const result = { errors: [] };
page.on("pageerror", (e) => result.errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error") result.errors.push(m.text()); });
let other;
try {
  const cdp = await page.createCDPSession();
  const { windowId } = await cdp.send("Browser.getWindowForTarget");
  const chrome = await page.evaluate(() => ({ width: outerWidth - innerWidth, height: outerHeight - innerHeight }));
  await cdp.send("Browser.setWindowBounds", { windowId, bounds: { width: 1440 + chrome.width, height: 1050 + chrome.height } });
  await page.setViewport({ width: 1440, height: 1050, deviceScaleFactor: 1 });
  await page.evaluateOnNewDocument(() => {
    window.__draws = new Map();
    const seen = new WeakSet();
    const current = GPUCanvasContext.prototype.getCurrentTexture;
    GPUCanvasContext.prototype.getCurrentTexture = function (...args) {
      const texture = current.apply(this, args);
      if (!seen.has(texture)) {
        seen.add(texture);
        window.__draws.set(this.canvas, (window.__draws.get(this.canvas) ?? 0) + 1);
      }
      return texture;
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`, { waitUntil: "load" });
  await page.bringToFront();
  await page.waitForSelector('.tg-stage[data-status="live"]', { timeout: 40000 });
  await page.waitForFunction(() => Number(getComputedStyle(document.querySelector(".tg-poster")).opacity) === 0);
  await page.evaluate(() => { document.getElementById("threegpu-site-scroll").scrollTop = 0; });
  await pause(200);
  const canvas = await page.$(".tg-stage-canvas canvas");
  assert(canvas, "The stage must own a real canvas");
  const counts = () => page.evaluate(() => ({
    stage: window.__draws.get(document.querySelector(".tg-stage-canvas canvas")) ?? 0,
    background: window.__draws.get(document.querySelector(".tg-canvas canvas")) ?? 0,
  }));
  const sample = async () => {
    const before = await counts();
    await pause(1000);
    const after = await counts();
    return { stage: after.stage - before.stage, background: after.background - before.background };
  };
  result.visible = await sample();
  const box = await page.$eval(".tg-stage", (node) => {
    const marker = document.createElement("div");
    marker.style.cssText = "position:absolute;left:0;top:0;width:12px;height:12px;background:#00ffff;z-index:5";
    node.append(marker);
    return node.getBoundingClientRect().toJSON();
  });
  await page.evaluate((bottom) => { document.getElementById("threegpu-site-scroll").scrollTop = bottom + 32; }, box.bottom);
  await pause(300);
  result.overhang = await sample();
  await page.evaluate(() => {
    const scroll = document.getElementById("threegpu-site-scroll");
    scroll.scrollTop = scroll.scrollHeight;
  });
  await pause(500);
  assert(await page.$eval(".tg-stage", (node) => node.getBoundingClientRect().bottom < -144), "Stage and its overhang must be fully offscreen");
  result.offscreen = await sample();

  const frames = [];
  cdp.on("Page.screencastFrame", (f) => {
    frames.push(Buffer.from(f.data, "base64"));
    cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "png", maxWidth: 1440, maxHeight: 1050, everyNthFrame: 1 });
  await pause(100);
  await page.evaluate(() => { document.getElementById("threegpu-site-scroll").scrollTop = 0; });
  await pause(500);
  await cdp.send("Page.stopScreencast");
  for (const frame of frames) {
    const { data, info } = await sharp(frame).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.equal(info.width, 1440);
    assert.equal(info.height, 1050);
    let cyan = 0;
    for (let y = Math.round(box.y + 3); y <= Math.round(box.y + 7); y++) {
      for (let x = Math.round(box.x + 3); x <= Math.round(box.x + 7); x++) {
        const k = (y * info.width + x) * info.channels;
        if (data[k] < 100 && data[k + 1] > 180 && data[k + 2] > 180) cyan++;
      }
    }
    if (cyan !== 25) continue;
    let colorful = 0;
    for (let y = Math.ceil(box.y + box.height * 0.15); y < box.y + box.height * 0.8; y++) {
      for (let x = Math.ceil(box.x + box.width * 0.25); x < box.x + box.width * 0.7; x++) {
        const k = (y * info.width + x) * info.channels;
        const hi = Math.max(data[k], data[k + 1], data[k + 2]);
        const lo = Math.min(data[k], data[k + 1], data[k + 2]);
        if (hi > 80 && hi - lo > 35) colorful++;
      }
    }
    result.firstResumePixels = colorful;
    writeFileSync(join(artifacts, "first-resume.png"), frame);
    break;
  }
  result.resumeBox = await page.$eval(".tg-stage", node => node.getBoundingClientRect().toJSON());
  result.initialBox = box;
  result.capturedFrames = frames.length;
  assert(result.firstResumePixels > 700, "First compositor frame showing the returned stage must contain the mark");
  result.resumed = await sample();
  assert(await page.evaluate((original) => original === document.querySelector(".tg-stage-canvas canvas"), canvas), "Resume must retain the canvas");

  other = await browser.newPage();
  await other.bringToFront();
  await page.waitForFunction(() => document.hidden);
  await pause(200);
  result.hidden = await sample();
  await page.bringToFront();
  await page.waitForFunction(() => !document.hidden);
  await pause(200);
  result.foreground = await sample();
  console.log(JSON.stringify(result));
  for (const name of ["visible", "resumed", "foreground"]) {
    assert(result[name].stage >= 40 && result[name].stage <= 150, `${name}: stage must really render at display cadence`);
    assert(result[name].background >= 40, `${name}: atmosphere must render`);
  }
  assert(result.overhang.stage >= 40, "The stage must keep rendering while its padded overhang is in view");
  assert(result.offscreen.background >= 40, "Offscreen stage must not stop the atmosphere");
  assert(result.offscreen.stage <= 1, `Offscreen stage rendered ${result.offscreen.stage} frames in 1 s`);
  assert(result.hidden.stage <= 1 && result.hidden.background <= 1, "Document visibility must pause both canvases");
  // Hold the model download so the stage is already offscreen when it first
  // becomes renderable. Readiness must still reveal the atmosphere and poster state.
  await page.setCacheEnabled(false);
  let modelReady;
  const model = new Promise((resolve) => { modelReady = resolve; });
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    if (request.url().includes("ThreeGPU_Mark") && request.url().includes(".glb")) modelReady(request);
    else void request.continue();
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  const request = await model;
  await page.evaluate(() => {
    const scroll = document.getElementById("threegpu-site-scroll");
    scroll.scrollTop = scroll.scrollHeight;
  });
  assert(await page.$eval(".tg-stage", (node) => node.getBoundingClientRect().bottom < -144));
  await request.continue();
  await page.waitForSelector('.tg-stage[data-status="live"]', { timeout: 40000 });
  await pause(500);
  result.initialOffscreen = await sample();
  assert(result.initialOffscreen.stage <= 1 && result.initialOffscreen.background >= 40, "Initial offscreen load must become ready, then pause only the stage");
  assert.deepEqual(result.errors, []);
  console.log(JSON.stringify({ initialOffscreen: result.initialOffscreen }));
  console.log("PASS: offscreen stage pauses, first resumed frame draws, document visibility and initial offscreen readiness work");
} finally {
  writeFileSync(join(artifacts, "result.json"), JSON.stringify(result, null, 2));
  await other?.close();
  await page.close();
  browser.disconnect();
  await new Promise((done) => server.close(done));
}
