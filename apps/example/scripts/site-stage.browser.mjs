// Stage composition and extreme drag bounds on the real production landing page.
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
const result = { bounds: [], clipping: [], errors: [] };
page.on("pageerror", (e) => result.errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error") result.errors.push(m.text()); });
await page.evaluateOnNewDocument(() => {
  window.__scenes = [];
  window.__THREE_DEVTOOLS__ = new EventTarget();
  window.__THREE_DEVTOOLS__.addEventListener("observe", (e) => {
    if (!e.detail?.isScene) return;
    const scene = e.detail;
    window.__scenes.push(scene);
    scene.onBeforeRender = (renderer, _, camera) => { scene.userData.camera = camera; };
  });
});
try {
  for (const [width, height] of [[1440, 1050], [390, 844]]) {
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    await page.goto(`http://127.0.0.1:${server.address().port}`, { waitUntil: "load" });
    await page.bringToFront();
    await page.waitForSelector('.tg-stage[data-status="live"]', { timeout: 40000 });
    await page.waitForFunction(() => Number(getComputedStyle(document.querySelector(".tg-poster")).opacity) === 0);
    assert.equal(await page.$$eval("canvas", (nodes) => nodes.length), 2);
    const box = await (await page.$(".tg-stage")).boundingBox();
    const stageCanvas = await page.$(".tg-stage-canvas canvas");
    assert(stageCanvas, "Journey must have its own in-flow canvas");
    const canvas = await stageCanvas.boundingBox();
    assert(Math.abs(canvas.x - (box.x - box.width * 0.05)) <= 1);
    assert(Math.abs(canvas.width - box.width * 1.1) <= 1);
    assert(Math.abs(canvas.height - box.height - 208) <= 1);
    // An empty corner must show the same background with or without the stage canvas.
    // This fails if postprocessing silently makes the transparent canvas opaque.
    const clip = { x: Math.ceil(canvas.x + 8), y: Math.ceil(canvas.y + 8), width: 12, height: 12 };
    await page.evaluate(({ x, y }) => {
      const patch = document.createElement("div");
      patch.id = "transparency-probe";
      patch.style.cssText = `position:absolute;left:${x - 4}px;top:${y - 4}px;width:20px;height:20px;background:#fa3c8b;z-index:0`;
      const host = document.querySelector(".tg-stage-canvas");
      host.before(patch);
    }, { x: clip.x - box.x, y: clip.y - box.y });
    const shown = await sharp(await page.screenshot({ clip, captureBeyondViewport: false })).removeAlpha().raw().toBuffer();
    await page.$eval(".tg-stage-canvas", (node) => { node.style.visibility = "hidden"; });
    const hidden = await sharp(await page.screenshot({ clip, captureBeyondViewport: false })).removeAlpha().raw().toBuffer();
    await page.screenshot({path: join(artifacts, "transparency-control.png")});
    await page.$eval(".tg-stage-canvas", (node) => { node.style.visibility = ""; });
    await page.$eval("#transparency-probe", (node) => node.remove());
    assert(hidden[0] > 200 && hidden[1] > 40, "Transparency control patch must actually be visible");
    const difference = shown.reduce((sum, value, i) => sum + Math.abs(value - hidden[i]), 0) / shown.length;
    assert(difference < 3, `Stage corner hides the atmosphere: mean pixel difference ${difference}`);
    for (const mode of ["mark", "chart", "globe"]) {
      await page.click(`[data-testid="show-${mode}"]`);
      await page.waitForSelector(`.tg-stage[data-scene-state="${mode}"]`);
      await page.evaluate(() => { document.getElementById("threegpu-site-scroll").scrollTop = 0; });
      await pause(300);
      const b = await (await page.$(".tg-stage")).boundingBox();
      for (const [direction, dx, dy] of [["left", -1, 0], ["right", 1, 0], ["up", 0, -1], ["down", 0, 1], ["down-right", 1, 1], ["down-left", -1, 1], ["up-right", 1, -1], ["up-left", -1, -1]]) {
        const x = b.x + b.width * 0.4, y = b.y + b.height * 0.7;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + dx * b.height, y + dy * b.height, { steps: 12 });
        await pause(450);
        const bounds = await page.evaluate(() => {
          const scene = window.__scenes.find((s) => s.getObjectByName("StageAnchor"));
          const mark = scene.getObjectByName("ImpossibleMark");
          const camera = scene.userData.camera;
          if (!camera) throw new Error("No real render reached the stage camera");
          const limits = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
          let vertices = 0;
          // Cover the idle sway's complete range while holding this extreme drag.
          // Project the real vertices without mutating the scene or its animation.
          if (mark.visible) for (const y of [-0.06, 0.06]) for (const z of [-0.03, 0.03]) {
            const position = mark.position.clone();
            position.y = y;
            const rotation = mark.rotation.clone();
            rotation.z = z;
            const pose = mark.matrixWorld.clone().compose(position, mark.quaternion.clone().setFromEuler(rotation), mark.scale)
              .premultiply(mark.parent.matrixWorld).multiply(mark.matrixWorld.clone().invert());
            mark.traverse((o) => {
              if (!o.isMesh) return;
              const positions = o.geometry.attributes.position;
              const point = o.position.clone();
              for (let i = 0; i < positions.count; i++) {
                point.fromBufferAttribute(positions, i).applyMatrix4(o.matrixWorld).applyMatrix4(pose).project(camera);
                limits.left = Math.min(limits.left, point.x);
                limits.right = Math.max(limits.right, point.x);
                limits.top = Math.min(limits.top, -point.y);
                limits.bottom = Math.max(limits.bottom, -point.y);
                vertices++;
              }
            });
          }
          return { ...limits, vertices, pitch: mark.rotation.x, yaw: mark.rotation.y, visible: mark.visible };
        });
        result.bounds.push({ width, height, mode, direction, ...bounds });
        if (mode === "mark") {
          assert(bounds.vertices > 100, "Must project the actual mark geometry");
          if (dx) assert(Math.abs(bounds.yaw) > 0.98, "Horizontal drag must reach its clamp");
          if (dy) assert(Math.abs(bounds.pitch) > 0.98, "Vertical drag must reach its clamp");
          if (!(bounds.left > -1 && bounds.right < 1 && bounds.top > -1 && bounds.bottom < 1)) result.clipping.push({ width, direction, ...bounds });
        } else assert.equal(bounds.visible, false, "Hidden mark must stay hidden during other modes' drag");
        await page.screenshot({ path: join(artifacts, `${width}-${mode}-${direction}.png`) });
        await page.mouse.up();
        if (mode === "mark") await page.waitForFunction(() => window.__scenes.some((scene) => {
          const mark = scene.getObjectByName("ImpossibleMark");
          return mark && mark.rotation.x === 0 && mark.rotation.y === 0;
        }));
        await page.evaluate(() => window.getSelection()?.removeAllRanges());
      }
    }
    // The toolbar must still win hit testing over the stage overhang.
    assert(await page.$eval('[data-testid="show-mark"]', (node) => {
      const r = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }), "Stage canvas covers the tabs");
  }
  assert.deepEqual(result.clipping, [], "T4: extreme mark geometry must fit inside the padded canvas");
  assert.deepEqual(result.errors, []);
  const failed = await browser.newPage();
  try {
    let blockedModel = false;
    await failed.setRequestInterception(true);
    failed.on("request", (request) => {
      if (request.url().includes("ThreeGPU_Mark") && request.url().includes(".glb")) {
        blockedModel = true;
        void request.abort();
      } else void request.continue();
    });
    await failed.goto(`http://127.0.0.1:${server.address().port}`, { waitUntil: "load" });
    await failed.bringToFront();
    await failed.waitForSelector('.tg-stage[data-status="failed"]', { timeout: 40000 });
    assert(blockedModel, "Failure must come from the requested model load");
    assert.equal(await failed.$("canvas"), null, "Failure must remove both canvases");
    assert(await failed.$eval(".tg-poster img", (img) => img.complete && img.naturalWidth > 0));
    assert.equal(await failed.$eval(".tg-poster", (node) => getComputedStyle(node).opacity), "1");
    await failed.screenshot({ path: join(artifacts, "failed-poster.png") });
    result.failedPoster = true;
  } finally { await failed.close(); }
  console.log("PASS: transparent stage, two viewports, all modes, extreme drags and sway, toolbar stacking, failed poster");
} finally {
  writeFileSync(join(artifacts, "result.json"), JSON.stringify(result, null, 2));
  await page.close();
  browser.disconnect();
  await new Promise((done) => server.close(done));
}
