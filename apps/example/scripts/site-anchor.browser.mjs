// Production landing gate. Test-only fiducials share the mark's actual scene parent.
// Both rows come from ONE compositor frame, never a concurrent DOM rect read.
// Run from the repo root: node apps/example/scripts/site-anchor.browser.mjs <export> <artifacts>
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import { serve } from "./web-smoke.mjs";

const artifacts = resolve(process.argv[3]);
mkdirSync(artifacts, { recursive: true });
const server = await serve(resolve(process.argv[2]));
const browser = await puppeteer.connect({ browserURL: "http://localhost:9222", defaultViewport: null });
const page = await browser.newPage();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const result = { rows: [], raw: [], setup: [], errors: [] };
const width = 1440, height = 1050;
try {
  const cdp = await page.createCDPSession();
  const { windowId } = await cdp.send("Browser.getWindowForTarget");
  const chrome = await page.evaluate(() => ({ width: outerWidth - innerWidth, height: outerHeight - innerHeight }));
  await cdp.send("Browser.setWindowBounds", { windowId, bounds: { width: width + chrome.width, height: height + chrome.height } });
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  page.on("pageerror", (e) => result.errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") result.errors.push(m.text()); });
  await page.evaluateOnNewDocument(() => {
    window.__scenes = [];
    window.__THREE_DEVTOOLS__ = new EventTarget();
    window.__THREE_DEVTOOLS__.addEventListener("observe", (e) => {
      if (e.detail?.isScene) window.__scenes.push(e.detail);
    });
    window.__devices = 0;
    window.__gpuErrors = [];
    const request = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = async function (...args) {
      window.__devices++;
      const device = await request.apply(this, args);
      device.addEventListener("uncapturederror", (e) => window.__gpuErrors.push(e.error.message));
      return device;
    };
    window.__work = [];
    window.__intervals = [];
    window.__done = [];
    window.__measure = false;
    let last = 0, submits = 0;
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) => raf((t) => {
      const start = performance.now();
      callback(t);
      if (window.__measure) {
        window.__work.push(performance.now() - start);
        if (last && t !== last) window.__intervals.push(t - last);
        last = t;
      } else last = 0;
    });
    const submit = GPUQueue.prototype.submit;
    GPUQueue.prototype.submit = function (...args) {
      const value = submit.apply(this, args);
      if (window.__measure && ++submits % 6 === 0) {
        const start = performance.now();
        this.onSubmittedWorkDone().then(() => window.__done.push(performance.now() - start));
      }
      return value;
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`, { waitUntil: "load" });
  await page.bringToFront();
  await page.waitForSelector('.tg-stage[data-status="live"]', { timeout: 40000 });
  await page.waitForFunction(() => Number(getComputedStyle(document.querySelector(".tg-poster")).opacity) === 0);
  // Browser scroll restoration must not change the idle comparison's viewport.
  await page.evaluate(() => { document.getElementById("threegpu-site-scroll").scrollTop = 0; });
  await pause(1500);
  await page.evaluate(() => { window.__measure = true; });
  await pause(3000);
  result.cost = await page.evaluate(() => {
    window.__measure = false;
    const percentile = (a, p) => [...a].sort((x, y) => x - y)[Math.floor(a.length * p)];
    return {
      busyMsPerSec: window.__work.reduce((a, b) => a + b, 0) / 3,
      gpuDoneMedianMs: percentile(window.__done, 0.5), gpuSamples: window.__done.length,
      medianFrameMs: percentile(window.__intervals, 0.5), p95FrameMs: percentile(window.__intervals, 0.95),
      frames: window.__intervals.length,
    };
  });
  result.devices = await page.evaluate(() => window.__devices);
  assert.equal(result.devices, 1, "Landing must request exactly one device");
  assert(result.cost.gpuSamples >= 20 && result.cost.frames >= 60, "Cost sample must observe real rendering");
  // Use constructors from the real scene, without importing a second copy of three.
  // The line is a sibling of the animated mark, so idle sway cannot masquerade as lag.
  const columns = await page.evaluate(() => {
    const stage = document.querySelector(".tg-stage");
    const box = stage.getBoundingClientRect();
    const anchor = window.__scenes.map((s) => s.getObjectByName("StageAnchor")).find(Boolean);
    if (!anchor?.getObjectByName("ImpossibleMark")) throw new Error("Real mark anchor missing");
    let source;
    anchor.traverse((o) => { if (o.isMesh && o.material.type === "MeshBasicMaterial") source = o; });
    if (!source) throw new Error("Real floor mesh missing");
    const line = source.clone();
    line.geometry = source.geometry.clone();
    line.geometry.setIndex(null);
    for (const key of Object.keys(line.geometry.attributes)) line.geometry.deleteAttribute(key);
    const unit = 8 / box.width;
    const x0 = -4 + 100 * unit, x1 = -4 + 160 * unit;
    const y0 = -box.height * unit / 2 + unit, y1 = y0 + unit;
    line.geometry.setAttribute("position", new source.geometry.attributes.position.constructor(
      new Float32Array([x0,y0,0, x1,y0,0, x0,y1,0, x0,y1,0, x1,y0,0, x1,y1,0]), 3));
    line.geometry.computeBoundingSphere();
    line.material = source.material.clone();
    line.material.color.set("#ff00ff");
    line.material.opacity = 1;
    line.material.transparent = false;
    line.material.depthTest = false;
    line.material.toneMapped = false;
    line.position.set(0, 0, 1);
    line.rotation.set(0, 0, 0);
    line.scale.setScalar(1);
    line.name = "AnchorFiducial";
    anchor.add(line);
    const html = document.createElement("div");
    html.style.cssText = "position:absolute;left:20px;width:60px;bottom:0;height:1px;background:#00ffff;z-index:5;pointer-events:none";
    stage.append(html);
    return { html: [box.left + 25, box.left + 75], gpu: [box.left + 105, box.left + 155] };
  });
  async function lines(buf) {
    const { data, info } = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.equal(info.width, width, "Screencast must preserve CSS pixels");
    assert.equal(info.height, height);
    const row = (range, magenta) => {
      let weight = 0, moment = 0;
      for (let y = 0; y < height; y++) {
        let count = 0, intensity = 0;
        for (let x = Math.ceil(range[0]); x < range[1]; x++) {
          const at = (y * width + x) * info.channels;
          const r = data[at], g = data[at + 1], b = data[at + 2];
          if (b > 60 && (magenta ? r > g + 60 && b > g + 60 : g > r + 60 && b > r + 60)) { count++; intensity += b; }
        }
        if (count > 40) { weight += intensity; moment += y * intensity; }
      }
      return weight > 40 * 100 ? moment / weight : null;
    };
    const htmlRow = row(columns.html, false), canvasRow = row(columns.gpu, true);
    return { htmlRow, canvasRow, offset: htmlRow === null || canvasRow === null ? null : canvasRow - htmlRow };
  }
  function requireLines(measured, buf, context) {
    if (measured.htmlRow === null || measured.canvasRow === null) {
      writeFileSync(join(artifacts, "missing-line.png"), buf);
      result.missingFrame = { ...context, ...measured };
    }
    assert(measured.htmlRow !== null && measured.canvasRow !== null,
      `Both fiducials must be drawn; blank canvas cannot pass (${JSON.stringify(context)})`);
    return measured;
  }
  for (const speed of [300, 1200, 3000]) {
    await page.evaluate(() => { document.getElementById("threegpu-site-scroll").scrollTop = 0; });
    await pause(400);
    const frames = [];
    let phase = "rest";
    const capture = (f) => {
      frames.push({ phase, time: f.metadata.timestamp, buf: Buffer.from(f.data, "base64") });
      cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
    };
    cdp.on("Page.screencastFrame", capture);
    await cdp.send("Page.startScreencast", { format: "png", everyNthFrame: 1, maxWidth: width, maxHeight: height });
    // The initial compositor image can predate the fiducials. Do not start a
    // gesture until BOTH are visible in one captured frame, then retain every frame.
    const setup = { speed, unpainted: [], firstValidFrame: null };
    result.setup.push(setup);
    const deadline = Date.now() + 5000;
    let firstValid = 0;
    while (Date.now() < deadline) {
      const f = frames[firstValid];
      if (!f) { await pause(10); continue; }
      const measured = await lines(f.buf);
      if (measured.htmlRow !== null && measured.canvasRow !== null) {
        setup.firstValidFrame = { index: firstValid, phase: f.phase, time: f.time, ...measured };
        writeFileSync(join(artifacts, `rest-${speed}.png`), f.buf);
        break;
      }
      setup.unpainted.push({ index: firstValid, phase: f.phase, time: f.time, ...measured });
      writeFileSync(join(artifacts, `setup-${speed}-${firstValid}.png`), f.buf);
      firstValid++;
    }
    assert(setup.firstValidFrame, `${speed}: both fiducials must be captured before gestures (5 s timeout)`);
    for (const [direction, yDistance] of [["down", -320], ["up", 320]]) {
      phase = direction;
      await cdp.send("Input.synthesizeScrollGesture", { x: 1100, y: 600, yDistance, speed, gestureSourceType: "mouse" });
    }
    phase = "stop";
    await pause(250);
    await cdp.send("Page.stopScreencast");
    cdp.off("Page.screencastFrame", capture);
    const samples = [];
    for (let index = firstValid; index < frames.length; index++) {
      const f = frames[index];
      samples.push({ phase: f.phase, time: f.time,
        ...requireLines(await lines(f.buf), f.buf, { speed, index, phase: f.phase, time: f.time }) });
    }
    result.raw.push({ speed, samples });
    await page.screenshot({ path: join(artifacts, `speed-${speed}.png`) });
    for (const direction of ["down", "up"]) {
      const positions = samples.filter((s) => s.phase === direction).map((s) => s.htmlRow);
      assert(positions.length >= 3 && Math.max(...positions) - Math.min(...positions) > 150, `${speed}/${direction}: actual scroll required`);
    }
    assert(samples.some((s) => s.phase === "stop"), "Stopped frame required");
    result.rows.push({ speed, maxOffset: Math.max(...samples.map((s) => Math.abs(s.offset))), frames: samples.length });
  }
  result.gpuErrors = await page.evaluate(() => window.__gpuErrors);
  console.table(result.rows);
  console.log(JSON.stringify({ devices: result.devices, cost: result.cost }));
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.gpuErrors, []);
  for (const row of result.rows) assert(row.maxOffset <= 1, `${row.speed}: ${row.maxOffset.toFixed(3)} px exceeds 1 px`);
  console.log("PASS: real landing stage stays within 1 px at every speed");
} finally {
  writeFileSync(join(artifacts, "result.json"), JSON.stringify(result, null, 2));
  await page.close();
  browser.disconnect();
  await new Promise((done) => server.close(done));
}
