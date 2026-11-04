import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import puppeteer from "puppeteer-core";
import { serve } from "./web-smoke.mjs";

const artifacts = mkdtempSync(join(tmpdir(), "threegpu-bar-grid-"));
const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome"]
  .find((path) => path && existsSync(path));
assert.ok(executablePath, "WebGPU Chrome is required");
const server = await serve(process.argv[2] ?? "dist");
let browser;
try {
  browser = await puppeteer.launch({ executablePath, headless: true, args: ["--enable-unsafe-webgpu"] });
  const page = await browser.newPage(), errors = [];
  await page.setViewport({ width: 1000, height: 800, deviceScaleFactor: 1 });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const cdp = await page.createCDPSession();
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
  await page.goto(`http://127.0.0.1:${server.address().port}/d3-bar-grid`);
  await page.waitForFunction(() => window.__d3BarGrid?.rectCount === 48, { timeout: 30_000 });
  await page.waitForNetworkIdle();
  const read = () => page.evaluate(() => window.__d3BarGrid);
  const frames = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const atRest = await read();
  assert.equal(atRest.lastOpen, 0);
  // January's second region is 30 above the first region's 20; y spans 420px over [0,120].
  assert.ok(Math.abs(atRest.y - 245) < 1e-8, "January/East must start stacked");
  await frames();
  const restPath = join(artifacts, "rest.png"), tiltPath = join(artifacts, "tilt.png");
  await page.screenshot({ path: restPath }); console.log(`rest: ${restPath}`);
  const box = await (await page.$("canvas")).boundingBox();
  assert.ok(box && box.width > 900 && box.height === 500, "Real canvas must have a visible viewport");
  const touch = (type, dy = 0) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] :
    [0.4, 0.6].map((x, i) => ({ id: i + 1, x: box.x + box.width * x, y: box.y + 450 + dy })) });
  await touch("touchStart");
  // Small steps avoid classifying the first finger's large jump as a twist before the second moves.
  for (let dy = -4; dy >= -160; dy -= 4) await touch("touchMove", dy);
  await frames();
  const tilted = await read();
  assert.ok(tilted.camera.rx > 0 && tilted.lastOpen > 0.5, `Two-finger drag must tilt open: ${JSON.stringify({ box, tilted })}`);
  assert.equal(tilted.lastOpen, 1, "Full tilt must completely unstack");
  assert.equal(tilted.y, 315, "January/East must move to its unstacked position");
  // Each region sits in its own depth row: z rises by region, and a row's depth fits its step.
  const zs = tilted.rows.map((row) => row.z), depth = tilted.rows[0].depth;
  assert.ok(depth > 0 && tilted.rows.every((row) => row.depth === depth), `Rects must carry one nonzero depth: ${JSON.stringify(tilted.rows)}`);
  assert.ok(zs.every((z, i) => i === 0 || z - zs[i - 1] >= depth), `Region rows must not overlap in z: ${JSON.stringify(tilted.rows)}`);
  await page.screenshot({ path: tiltPath }); console.log(`tilt: ${tiltPath}`);
  // Every region's fill must be visible at full tilt, not hidden behind another row.
  const tilt = PNG.sync.read(readFileSync(tiltPath));
  const fills = ["#4269d0", "#efb118", "#ff725c", "#6cc5b0"].map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));
  const visible = fills.map((rgb) => {
    let count = 0;
    for (let o = 0; o < tilt.data.length; o += 4) if (rgb.every((c, k) => Math.abs(tilt.data[o + k] - c) <= 8)) count++;
    return count;
  });
  assert.ok(visible.every((count) => count > 500), `Every region must be visible at full tilt: ${visible}`);
  await page.evaluate(() => {
    window.barGridSamples = [];
    const sample = () => { window.barGridSamples.push(window.__d3BarGrid); window.barGridFrame = requestAnimationFrame(sample); };
    sample();
  });
  await touch("touchEnd");
  await page.waitForFunction(() => window.__d3BarGrid.lastOpen === 0 && window.__d3BarGrid.camera.rx === 0, { timeout: 3000 });
  const samples = await page.evaluate(() => { cancelAnimationFrame(window.barGridFrame); return window.barGridSamples; });
  assert.ok(samples.some((p) => p.lastOpen > 0 && p.lastOpen < 1 && p.orbitEvents > tilted.orbitEvents), "Release must emit intermediate orbit events");
  for (const p of samples) assert.ok(Math.abs(p.y - (245 + 70 * p.lastOpen)) < 1e-8, "Layout must follow every sampled orbit event");
  const returned = await read();
  assert.equal(returned.lastOpen, 0); assert.equal(returned.y, atRest.y); assert.equal(returned.camera.rx, 0);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: 3, checks: ["stacked", "two-finger unstack", "interpolated snap"], atRest, tilted, returned, errors }));
} finally { await browser?.close(); await new Promise((done) => server.close(done)); }
