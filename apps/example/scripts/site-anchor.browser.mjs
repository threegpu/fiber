// Real mark/chart displacement relative to HTML, all read from ONE compositor image.
// Only poseMark's time argument is held constant. This proves captured scrolling
// stability relative to the first rest frame, not absolute placement correctness.
// Run from the repo root: node apps/example/scripts/site-anchor.browser.mjs <export> <artifacts>
import assert from "node:assert/strict";
import { setSiteViewport } from "./site-browser.mjs";
import { paintedMarker } from "./site-proof.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import { serve } from "./web-smoke.mjs";
import { rewriteSceneModule, instrumentScene } from "./site-scene-test.mjs";

const artifacts = resolve(process.argv[3]);
mkdirSync(artifacts, { recursive: true });
const server = await serve(resolve(process.argv[2]));
const browser = await puppeteer.connect({ browserURL: process.env.SITE_CHROME_URL ?? "http://localhost:9222", defaultViewport: null });
const page = await browser.newPage();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const result = { schema: "real-content-v1", claim: "Captured visible frames retain initial HTML-relative placement; mark time held constant", rows: [], raw: [], setup: [], errors: [] };
const height = Number(process.env.SITE_VIEWPORT_HEIGHT ?? 1050);
assert(height >= 850 && height <= 1050, "Supported desktop viewport height:850..1050 CSS px");
result.viewportHeight = height;
const negative = process.argv.includes("--shift-mark") ? "mark" : process.argv.includes("--shift-chart") ? "chart" : null;
const overlay = process.argv.includes("--overlay-control");
await page.emulateFocusedPage(true);
try {
  let width = 1440;
  const cdp = await page.createCDPSession();
  await setSiteViewport(page, { width, height, deviceScaleFactor: 1 });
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
  if (!process.argv.includes("--pixels-only")) {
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
  }
  result.devices = await page.evaluate(() => window.__devices);
  assert.equal(result.devices, 1, "Landing must request exactly one device");
  result.performanceMeasured = !process.argv.includes("--pixels-only");
  if (result.performanceMeasured) assert(result.cost.gpuSamples >= 20 && result.cost.frames >= 60, "Cost sample must observe real rendering");

  // Optional performance sampling above uses the unmodified scene. Reload with test observation
  // and the mark's fixed time input; keep the browser clock and render loop live.
  const instrumentation = await rewriteSceneModule(page, source => instrumentScene(source, { holdMarkTime: true }));
  await page.setCacheEnabled(false);
  await page.reload({ waitUntil: "load" });
  await page.waitForSelector('.tg-stage[data-status="live"]', { timeout: 40000 });
  await page.waitForFunction(() => window.__chartRoot && window.__scenes.some(s => s.getObjectByName("ImpossibleMark")));
  assert.equal(Boolean(await page.$(".tg-stage-canvas canvas")), !overlay, "Explicitly select the old overlay control; never silently fall back");
  await page.addStyleTag({ content: "*{visibility:hidden!important} #threegpu-site-scroll,.tg-canvas,.tg-canvas *,.tg-stage-canvas,.tg-stage-canvas *,.anchor-reference{visibility:visible!important}" });
  await page.evaluate(() => {
    const stage = document.querySelector(".tg-stage");
    const ref = document.createElement("div");
    ref.className = "anchor-reference";
    ref.style.cssText = "position:absolute;left:-34px;bottom:0;height:2px;width:24px;z-index:5;pointer-events:none";
    stage.append(ref);
    const scene = window.__scenes.find(s => s.getObjectByName("ImpossibleMark"));
    const before = scene.onBeforeRender;
    scene.onBeforeRender = function (renderer, scene, camera, ...args) {
      window.__anchorZoom = camera.zoom;
      before.call(this, renderer, scene, camera, ...args);
    };
  });
  let caseIndex = 0;
  for (width of (negative ? [1440] : [1440, 1000])) {
    await setSiteViewport(page, { width, height, deviceScaleFactor: 1 });
    for (const mode of (negative ? [negative] : ["mark", "chart"])) {
      // Mode controls remain real; temporarily reveal them for Puppeteer's click.
      await page.addStyleTag({ content: '[data-testid="show-mark"],[data-testid="show-chart"]{visibility:visible!important}' });
      await page.click(`[data-testid="show-${mode}"]`);
      if (mode === "chart") await page.waitForSelector('.tg-stage[data-scene-state="chart"]');
      else await page.waitForSelector('.tg-stage[data-scene-state="mark"]');
      await page.addStyleTag({ content: '[data-testid="show-mark"],[data-testid="show-chart"]{visibility:hidden!important}' });
      await page.mouse.move(width - 20, 50);
      await pause(1500);
      for (const speed of (negative ? [1200] : [300, 1200, 3000])) {
        const color = Array(3).fill(120 + 10 * caseIndex++);
        const box = await page.evaluate((color) => {
          window.__anchorOffset = 0;
          window.__chartRoot.querySelector(".chart-content").setAttribute("transform", "translate(0,0)");
          const scroll = document.getElementById("threegpu-site-scroll");
          const stage = document.querySelector(".tg-stage");
          scroll.scrollTop += stage.getBoundingClientRect().top - 160;
          document.querySelector(".anchor-reference").style.background = `rgb(${color.join(",")})`;
          return stage.getBoundingClientRect().toJSON();
        }, color);
        await pause(400);
        const paintColor = color; // Neutral grey is invariant under display gamut conversion.
        async function pixels(buf) {
          const { data, info } = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
          assert.equal(info.width, width, "Screencast must preserve CSS pixels");
          assert.equal(info.height, height);
          const at = (x, y) => (y * width + x) * info.channels;
          let referenceWeight = 0, referenceMoment = 0, fullColor = 0;
          for (let y = 0; y < height; y++) for (let x = Math.ceil(box.left - 30); x < box.left - 14; x++) {
            const k = at(x,y);
            if (paintColor.every((v,i)=>Math.abs(data[k+i]-v)<3)) fullColor++;
            if (data[k+2]>60 && paintColor.every((v,i)=>Math.abs(data[k+i]/data[k+2]-v/paintColor[2])<0.16)) {
              referenceWeight+=data[k+2]; referenceMoment+=(y+0.5)*data[k+2];
            }
          }
          if (!paintedMarker(fullColor, referenceWeight, paintColor[2])) return null; // Initial image may predate the painted handshake.
          const html = referenceMoment / referenceWeight;
          const features = {}, rowSets = {};
          const ranges = mode === "mark" ? [["mark-tip", 0.25, 0.75]] : [["chart-left-labels", 0.14, 0.47], ["chart-right-labels", 0.5, 0.79]];
          for (const [name, x0, x1] of ranges) {
            const rows = [];
            for (let y = 0; y < height; y++) {
              let ink = 0;
              for (let x = Math.ceil(box.left + x0 * box.width); x < box.left + x1 * box.width; x++) {
                const k = at(x,y), hi = Math.max(data[k],data[k+1],data[k+2]), lo = Math.min(data[k],data[k+1],data[k+2]);
                if (mode === "mark" ? hi > 180 && hi-lo > 70 : hi > 55 && hi-lo < hi * 0.28) ink += mode === "mark" ? 1 : hi/128;
              }
              if (ink >= (mode === "mark" ? 4 : 0.4)) rows.push({ y: y+0.5, ink });
            }
            assert(rows.length >= 3, `${mode}/${name}: actual rendered feature must be present`);
            rowSets[name] = rows;
          }
          let labelBottom;
          if (mode === "chart") {
            const [left, right] = Object.values(rowSets);
            const rightInk = new Map(right.map(row => [row.y, row.ink]));
            const common = left.filter(row => row.ink >= 2.5 && (rightInk.get(row.y) ?? 0) >= 2.5);
            assert(common.length >= 2, "Both real x-axis label regions must share rendered rows");
            labelBottom = common.at(-1).y;
          }
          for (const [name, rows] of Object.entries(rowSets)) {
            // Locate visible content across the whole frame, so a badly lagging
            // overlay cannot escape a search band derived from the HTML reference.
            // Solid mark ink excludes translucent rings; the lowest shared text
            // rows identify the two x-axis regions without including EXPRESSION.
            const selected = mode === "mark" ? rows.filter(row => row.y > rows.at(-1).y - 10) :
              rows.filter(row => row.y >= labelBottom - 16 * box.width / 928 && row.y <= labelBottom + 2);
            const weight = selected.reduce((sum, row) => sum + row.ink, 0);
            assert(weight >= (mode === "mark" ? 15 : 8), `${name}: enough real content pixels required`);
            features[name] = selected.reduce((sum, row) => sum + row.y * row.ink, 0) / weight - html;
          }
          return { html, features };
        }
        const frames = [];
        let phase = "rest";
        const capture = frame => {
          frames.push({ phase, time: frame.metadata.timestamp, buf: Buffer.from(frame.data,"base64") });
          void cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {});
        };
        cdp.on("Page.screencastFrame", capture);
        await cdp.send("Page.startScreencast", { format:"png", everyNthFrame:1, maxWidth:width, maxHeight:height });
        let first = 0, reference;
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          if (!frames[first]) { await pause(10); continue; }
          reference = await pixels(frames[first].buf);
          if (reference) break;
          first++;
        }
        if (!reference) {
          result.failedSetup = { box, color, frames: frames.length, first };
          if (frames[0]) writeFileSync(join(artifacts,"setup-failed.png"),frames[0].buf);
          await page.screenshot({path:join(artifacts,"setup-page.png")});
        }
        assert(reference, "Painted HTML reference and real content required before gestures");
        writeFileSync(join(artifacts,`rest-${width}-${mode}-${speed}.png`), frames[first].buf);
        result.setup.push({ width, mode, speed, discardedBeforeGesture:first, reference });
        if (negative) {
          await page.evaluate((mode) => {
            if (mode === "mark") window.__anchorOffset = 3;
            else {
              const root = window.__chartRoot;
              const viewBox = root.getAttribute("viewBox").split(/\s+/).map(Number);
              const canvas = document.querySelector(".tg-stage-canvas canvas");
              root.querySelector(".chart-content").setAttribute("transform", `translate(0,${3*viewBox[3]/canvas.clientHeight})`);
            }
          }, negative);
          phase = "shift";
          await pause(250);
        }
        for (const [direction, yDistance] of [["down",-320],["up",320]]) {
          phase = direction;
          await cdp.send("Input.synthesizeScrollGesture", { x:box.right-50, y:800, yDistance, speed, gestureSourceType:"mouse" });
        }
        phase = "stop";
        await pause(250);
        await cdp.send("Page.stopScreencast");
        cdp.off("Page.screencastFrame",capture);
        const samples = [];
        for (let index = first; index < frames.length; index++) {
          const frame = frames[index];
          let measured;
          try { measured = await pixels(frame.buf); } catch (error) { writeFileSync(join(artifacts,"missing-content.png"),frame.buf); throw error; }
          if (!measured) writeFileSync(join(artifacts,"missing-content.png"),frame.buf);
          assert(measured, `Never discard missing content after the reference (${mode}/${speed}/${index})`);
          samples.push({ phase:frame.phase, time:frame.time, html:measured.html,
            errors:Object.fromEntries(Object.entries(measured.features).map(([name,value]) => [name,value-reference.features[name]])) });
        }
        result.raw.push({ width,mode,speed,samples });
        for (const direction of ["down","up"]) {
          const positions = samples.filter(s=>s.phase===direction).map(s=>s.html);
          assert(positions.length >= 3 && Math.max(...positions)-Math.min(...positions)>150, `${direction}: real captured scrolling required`);
        }
        assert(samples.some(s=>s.phase==="stop"), "Stopped frames required");
        for (const feature of Object.keys(reference.features)) {
          const maxOffset = Math.max(...samples.map(s=>Math.abs(s.errors[feature])));
          result.rows.push({ width,mode,speed,feature,maxOffset,frames:samples.length });
        }
        await page.screenshot({ path:join(artifacts,`stop-${width}-${mode}-${speed}.png`) });
      }
    }
  }
  result.instrumentation = instrumentation;
  assert.deepEqual(instrumentation.errors,[]);
  assert.equal(instrumentation.applied,1);
  result.gpuErrors = await page.evaluate(()=>window.__gpuErrors);
  console.table(result.rows);
  console.log(JSON.stringify({ devices:result.devices,cost:result.cost }));
  assert.deepEqual(result.errors,[]);
  assert.deepEqual(result.gpuErrors,[]);
  if (negative) for (const row of result.rows) assert(row.maxOffset > 2 && row.maxOffset < 4, "Fault must move the observed real content approximately3 CSS px");
  for (const row of result.rows) assert(row.maxOffset <= 1, `${row.width}/${row.mode}/${row.speed}/${row.feature}: ${row.maxOffset.toFixed(3)}px exceeds1px`);
  console.log("PASS: captured real content retains initial HTML-relative placement within1 CSS px");
} finally {
  writeFileSync(join(artifacts,"result.json"),JSON.stringify(result,null,2));
  await page.close();
  browser.disconnect();
  await new Promise(done=>server.close(done));
}
