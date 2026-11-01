// Count actual swapchain textures. Focus emulation keeps the browser RAF running.
// The policy check overrides document.hidden and sends visibilitychange; a separate
// RAF heartbeat proves that browser throttling cannot supply its zero-frame result.
import assert from "node:assert/strict";
import { setSiteViewport } from "./site-browser.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import { serve } from "./web-smoke.mjs";
import ts from "typescript";
import { rewriteSceneModule } from "./site-scene-test.mjs";

const height = Number(process.env.SITE_VIEWPORT_HEIGHT ?? 1050);
assert(height >= 850 && height <= 1050, "Supported desktop viewport height:850..1050 CSS px");
const artifacts = resolve(process.argv[3]);
mkdirSync(artifacts, { recursive: true });
const server = await serve(resolve(process.argv[2]));
const browser = await puppeteer.connect({ browserURL: process.env.SITE_CHROME_URL ?? "http://localhost:9222", defaultViewport: null });
const page = await browser.newPage();
await page.emulateFocusedPage(true);
const mutation = process.argv.includes("--ignore-document-visibility") ? await rewriteSceneModule(page, (source) => {
  const tree = ts.createSourceFile("scene.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const loops = [];
  const visit = (node) => {
    if (ts.isPropertyAssignment(node) && node.name.getText(tree) === "frameloop") loops.push(node.initializer);
    ts.forEachChild(node, visit);
  };
  visit(tree);
  assert.equal(loops.length, 2, "Negative control must find both real Canvas loops");
  assert(loops.every(ts.isConditionalExpression));
  const background = loops.find((node) => ts.isIdentifier(node.condition));
  const stage = loops.find((node) => ts.isBinaryExpression(node.condition) && node.condition.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken);
  assert(background && stage && stage.condition.left.getText(tree) === background.condition.getText(tree), "Both loops must share the real active input");
  const edits = [[background.condition, "true"], [stage.condition, stage.condition.right.getText(tree)]];
  for (const [node, text] of edits.sort((a, b) => b[0].getStart(tree) - a[0].getStart(tree))) source = source.slice(0, node.getStart(tree)) + text + source.slice(node.end);
  return source;
}) : null;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const correctnessOnly = process.argv.includes("--correctness-only");
const result = { errors: [], correctnessOnly };
page.on("pageerror", (e) => result.errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error") result.errors.push(m.text()); });
try {
  const cdp = await page.createCDPSession();
  await setSiteViewport(page, { width: 1440, height, deviceScaleFactor: 1 });
  await page.evaluateOnNewDocument(() => {
    window.__visibilityHeartbeats = 0;
    const heartbeat = () => { window.__visibilityHeartbeats++; requestAnimationFrame(heartbeat); };
    requestAnimationFrame(heartbeat);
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
    heartbeat: window.__visibilityHeartbeats,
  }));
  const sample = async () => {
    const before = await counts();
    await pause(1000);
    const after = await counts();
    return { stage: after.stage - before.stage, background: after.background - before.background, heartbeat: after.heartbeat - before.heartbeat };
  };
  result.visible = await sample();
  const box = await page.$eval(".tg-stage", (node) => {
    const marker = document.createElement("div");
    marker.style.cssText = "position:absolute;left:0;top:0;width:12px;height:12px;background:#ffffff;z-index:5";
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
  await cdp.send("Page.startScreencast", { format: "png", maxWidth: 1440, maxHeight: height, everyNthFrame: 1 });
  await pause(100);
  await page.evaluate(() => { document.getElementById("threegpu-site-scroll").scrollTop = 0; });
  await pause(500);
  await cdp.send("Page.stopScreencast");
  for (const frame of frames) {
    const { data, info } = await sharp(frame).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.equal(info.width, 1440);
    assert.equal(info.height, height);
    // Neutral white survives display gamut conversion in untagged screencast PNGs.
    let marker = 0;
    for (let y = Math.round(box.y + 3); y <= Math.round(box.y + 7); y++) {
      for (let x = Math.round(box.x + 3); x <= Math.round(box.x + 7); x++) {
        const k = (y * info.width + x) * info.channels;
        if (Math.min(data[k], data[k + 1], data[k + 2]) > 220) marker++;
      }
    }
    if (marker !== 25) continue;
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

  if (mutation) {
    assert.deepEqual(mutation.errors, []);
    assert.equal(mutation.applied, 1, "Negative control must change the loaded scene module");
    result.mutation = mutation;
  }
  assert(await page.evaluate(() => document.visibilityState === "visible"), "Policy check requires a focused browser page");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await pause(200);
  result.policyHidden = await sample();
  assert(result.policyHidden.heartbeat >= (correctnessOnly ? 5 : 40), "Browser RAF must remain live while the application pauses");
  console.log(JSON.stringify({ policyHidden: result.policyHidden, mutation }));
  assert(result.policyHidden.stage <= 1 && result.policyHidden.background <= 1,
    "Application visibility policy must pause both canvases while browser RAF remains live");
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await pause(200);
  result.policyVisible = await sample();
  console.log(JSON.stringify(result));
  const drawing = (sample, name, canvases) => {
    if (correctnessOnly) {
      assert(sample.heartbeat >= 5, `${name}: enough live browser frames are required`);
      for (const canvas of canvases) assert(Math.abs(sample[canvas] - sample.heartbeat) <= 2,
        `${name}: ${canvas} must draw with the live browser clock`);
    } else {
      for (const canvas of canvases) assert(sample[canvas] >= 40 && sample[canvas] <= 150,
        `${name}: ${canvas} must render at display cadence`);
    }
  };
  for (const name of ["visible", "resumed", "policyVisible"]) drawing(result[name], name, ["stage", "background"]);
  drawing(result.overhang, "overhang", ["stage", "background"]);
  drawing(result.offscreen, "offscreen", ["background"]);
  assert(result.offscreen.stage <= 1, `Offscreen stage rendered ${result.offscreen.stage} frames in 1 s`);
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
  drawing(result.initialOffscreen, "initialOffscreen", ["background"]);
  assert(result.initialOffscreen.stage <= 1, "Initial offscreen load must become ready, then pause only the stage");
  assert.deepEqual(result.errors, []);
  console.log(JSON.stringify({ initialOffscreen: result.initialOffscreen }));
  console.log("PASS: offscreen stage pauses, first resumed frame draws, application visibility policy and initial offscreen readiness work");
} finally {
  writeFileSync(join(artifacts, "result.json"), JSON.stringify(result, null, 2));
  await page.close();
  browser.disconnect();
  await new Promise((done) => server.close(done));
}
