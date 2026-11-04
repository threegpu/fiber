import { createServer } from "vite";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import puppeteer from "puppeteer-core";

const root = fileURLToPath(new URL(".", import.meta.url)), repo = resolve(root, "../../..");
const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((path) => path && existsSync(path));
if (!executablePath) throw new Error("Set CHROME_PATH to WebGPU Chrome");
const server = await createServer({ configFile: false, root, server: { host: "127.0.0.1", port: 0 }, resolve: { alias: [
  { find: "three/webgpu", replacement: resolve(repo, "node_modules/three/build/three.webgpu.js") },
  { find: "three/tsl", replacement: resolve(repo, "node_modules/three/build/three.tsl.js") },
  { find: /^@threegpu\/fiber$/, replacement: resolve(repo, "packages/fiber/src/canvas-overlay.ts") },
] } });
await server.listen();
let browser;
try {
  browser = await puppeteer.launch({ executablePath, headless: true, args: ["--enable-unsafe-webgpu"] });
  const page = await browser.newPage(), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(`${server.resolvedUrls.local[0]}orbit.html`);
  await page.waitForFunction(() => window.orbitProof?.bound, { timeout: 30_000 });
  const cdp = await page.createCDPSession();
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
  const touch = (type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], i) => ({ x, y, id: i + 1 })) });
  const initial = [[100, 150], [300, 150]];
  const reset = (snap = false) => page.evaluate((snap) => window.orbitProof.reset(snap), snap);
  const pose = () => page.evaluate(() => window.orbitProof.camera);
  async function drag(dx, dy) {
    await touch("touchStart", initial);
    for (const t of [.25, .5, .75, 1]) await touch("touchMove", initial.map(([x, y]) => [x + dx * t, y + dy * t]));
    const beforeRelease = await page.evaluate(() => window.orbitProof.events.length);
    await touch("touchEnd", []);
    return beforeRelease;
  }
  for (const [dx, dy, axis] of [[0, -20, "rx"], [20, 0, "ry"]]) {
    await reset(); await drag(dx, dy); const camera = await pose();
    assert.ok(Math.abs(camera[axis] - 5) < .05, `${axis}: ${JSON.stringify(camera)}`);
    for (const other of ["rx", "ry", "rz"].filter((a) => a !== axis)) assert.equal(camera[other], 0);
  }
  await reset(); await touch("touchStart", initial);
  for (const degrees of [3, 6, 10]) {
    const a = degrees * Math.PI / 180;
    await touch("touchMove", [[200 - 100 * Math.cos(a), 150 - 100 * Math.sin(a)], [200 + 100 * Math.cos(a), 150 + 100 * Math.sin(a)]]);
  }
  await touch("touchEnd", []); const twist = await pose();
  assert.ok(Math.abs(twist.rz - 10) < .05); assert.equal(twist.rx, 0); assert.equal(twist.ry, 0);
  await reset(); await touch("touchStart", initial);
  for (const spread of [5, 10, 20]) await touch("touchMove", [[100 - spread, 150], [300 + spread, 150]]);
  await touch("touchEnd", []); assert.deepEqual(await pose(), { rx: 0, ry: 0, rz: 0, fov: 50, pivot: null });
  await reset(true); const afterGesture = await drag(0, -20);
  await page.waitForFunction(() => window.orbitProof.camera.rx === 0, { timeout: 3000 });
  const events = await page.evaluate(() => window.orbitProof.events);
  assert.ok(events.slice(afterGesture).some((e) => e.type === "orbit" && e.camera.rx > 0 && e.camera.rx < 5), "snap skipped interpolation");
  assert.equal(events[0].type, "start"); assert.equal(events.at(-1).type, "end");
  assert.deepEqual(await pose(), { rx: 0, ry: 0, rz: 0, fov: 50, pivot: null });
  await page.mouse.click(200, 150, { button: "right" });
  assert.equal(await page.evaluate(() => window.orbitProof.contextPrevented), true);
  assert.equal(await page.$eval("canvas", (canvas) => canvas.style.touchAction), "none");
  assert.deepEqual(errors, []);
  await page.evaluate(() => window.orbitProof.demand());
  await new Promise((done) => setTimeout(done, 200));
  const framesBefore = await page.evaluate(() => window.orbitProof.frames);
  await reset(); await drag(0, -20);
  await new Promise((done) => setTimeout(done, 100));
  const demand = { framesBefore, framesAfter: await page.evaluate(() => window.orbitProof.frames), camera: await pose() };
  console.log(JSON.stringify({ demand, gestures: ["tilt", "turn", "twist", "pinch"], snap: "interpolated", contextmenu: "prevented", touchAction: "none", errors }));
} finally { await browser?.close(); await server.close(); }
