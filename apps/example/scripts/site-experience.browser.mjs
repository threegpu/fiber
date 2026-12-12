// Targeted production proof for the landing experience. Uses the real, visible Chrome GPU.
// Run: node scripts/site-experience.browser.mjs <static-export> [artifact-dir]
import assert from "node:assert/strict";
import { completedSiteFrame, setSiteViewport } from "./site-browser.mjs";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import { assertMovingBackground, decodedDifference } from "./site-proof.mjs";
import { tsImport } from "tsx/esm/api";
import { serve, hydrationProblem } from "./web-smoke.mjs";
const { DATA, CHART_WIDTH, CHART_HEIGHT, xScale, yScale } = await tsImport(
  "../src/site/chart.ts",
  import.meta.url,
);

const dist = resolve(process.argv[2]);
const artifacts = process.argv[3]
  ? resolve(process.argv[3])
  : mkdtempSync(join(tmpdir(), "threegpu-site-proof-"));
mkdirSync(artifacts, { recursive: true });
const html = readFileSync(join(dist, "index.html"), "utf8").replace(
  /<script[\s\S]*?<\/script>/g,
  "",
);
for (const text of [
  "<h1",
  "Impossible.",
  "Examples",
  "Thanks &amp; Credits",
  "threegpu-mark.svg",
])
  assert.ok(html.includes(text), `static HTML is missing ${text}`);
const server = await serve(dist);
const url = `http://127.0.0.1:${server.address().port}`;
const browser = await puppeteer.connect({
  browserURL: process.env.SITE_CHROME_URL ?? "http://localhost:9222",
  defaultViewport: null,
});
const pages = [];
const problems = [];
async function pageAt(width, height) {
  const page = await browser.newPage();
  pages.push(page);
  await page.emulateFocusedPage(true);
  await setSiteViewport(page, {
    width,
    height,
    deviceScaleFactor: 1,
    isMobile: width < 600,
    hasTouch: width < 600,
  });
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  return page;
}
async function ready(page, state = "live") {
  await page.waitForSelector(`.tg-stage[data-status="${state}"]`, {
    timeout: 40_000,
  });
  if (state === "live")
    await page.waitForFunction(
      () =>
        Number(
          getComputedStyle(document.querySelector(".tg-poster")).opacity,
        ) === 0,
    );
}
async function settle(page, state) {
  await page.waitForSelector(`.tg-stage[data-scene-state="${state}"]`, {
    timeout: 15_000,
  });
}
async function coloredFrame(page, file) {
  const stage = await page.$(".tg-stage");
  const bytes = await stage.screenshot({ path: join(artifacts, file) });
  const { data, info } = await sharp(bytes)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let colorful = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    const hi = Math.max(data[i], data[i + 1], data[i + 2]);
    const lo = Math.min(data[i], data[i + 1], data[i + 2]);
    if (hi > 80 && hi - lo > 35) colorful++;
  }
  assert.ok(
    colorful > 700,
    `${file}: expected a rendered colorful object, got ${colorful} colored pixels`,
  );
  return { colorful, bytes };
}

try {
  const desktop = await pageAt(1440, 1050);
  await desktop.evaluateOnNewDocument(() => {
    window.__THREEGPU_WORLD_CLOCK__ = () => window.__siteHeldNow ?? Date.now() + (window.__siteLiveEpoch ?? 0);
    window.__siteGpuDevices = 0;
    window.__siteBuffers = { created: 0, destroyed: 0, liveBytes: 0 };
    const ownedBuffers = new WeakMap();
    const device = globalThis.GPUDevice?.prototype;
    if (device) {
      const createBuffer = device.createBuffer;
      device.createBuffer = function (descriptor) {
        const buffer = createBuffer.call(this, descriptor);
        ownedBuffers.set(buffer, descriptor.size);
        window.__siteBuffers.created++;
        window.__siteBuffers.liveBytes += descriptor.size;
        return buffer;
      };
      const destroy = GPUBuffer.prototype.destroy;
      GPUBuffer.prototype.destroy = function () {
        const size = ownedBuffers.get(this);
        if (size !== undefined) {
          window.__siteBuffers.destroyed++;
          window.__siteBuffers.liveBytes -= size;
          ownedBuffers.delete(this);
        }
        return destroy.call(this);
      };
    }
    window.__siteScenes = [];
    window.__THREE_DEVTOOLS__ = new EventTarget();
    window.__THREE_DEVTOOLS__.addEventListener("observe", (event) => {
      if (event.detail?.isScene) window.__siteScenes.push(event.detail);
    });
    const adapter = globalThis.GPUAdapter?.prototype;
    if (adapter) {
      const request = adapter.requestDevice;
      adapter.requestDevice = async function (...args) {
        window.__siteGpuDevices++;
        const device = await request.apply(this, args);
        window.__siteGpuDevice = device;
        return device;
      };
    }
  });
  await desktop.goto(url, { waitUntil: "load" });
  await desktop.bringToFront();
  await ready(desktop);
  const timings = await desktop.evaluate(() => ({
    sceneReadyMs: Math.round(
      performance.getEntriesByName("threegpu:scene-ready").at(-1).startTime,
    ),
    firstContentfulPaintMs:
      performance.getEntriesByName("first-contentful-paint")[0]?.startTime ??
      null,
  }));
  const canvas = await desktop.$("canvas");
  assert.ok(canvas, "live state must have a real Canvas");
  const box = await canvas.boundingBox();
  assert.equal(
    box.x,
    0,
    "the background canvas must start at the viewport edge",
  );
  assert.equal(box.y, 0);
  assert.equal(box.width, 1440);
  assert.equal(box.height, 1050);
  assert.equal(
    await desktop.$$eval(
      ".tg-foundation img",
      (nodes) =>
        nodes.filter((node) => node.complete && node.naturalWidth > 0).length,
    ),
    4,
    "all four technology logos must load",
  );
  const backgroundPose = () =>
    desktop.evaluate(() => {
      const object = window.__siteScenes
        .map((scene) => scene.getObjectByName("WorldSky"))
        .find(Boolean);
      if (!object) return null;
      return {
        x: object.position.x,
        y: object.position.y,
        z: object.position.z,
        world: window.__siteScenes.find(scene => scene.userData.world)?.userData.world,
      };
    });
  await desktop.mouse.move(40, 60);
  await new Promise((done) => setTimeout(done, 800));
  const pointerBefore = await backgroundPose();
  assert.ok(pointerBefore, "a real 3D background must be in the scene");
  await desktop.mouse.move(1390, 950);
  await new Promise((done) => setTimeout(done, 800));
  const pointerAfter = await backgroundPose();
  assert.ok(
    Math.abs(pointerAfter.x - pointerBefore.x) > 0.01,
    "mouse motion did not produce subtle background parallax",
  );
  // Remove the real foreground mark and DOM ink so only world pixels count.
  await desktop.evaluate(() => {
    const mark = window.__siteScenes.map(scene => scene.getObjectByName("ImpossibleMark")).find(Boolean);
    if (!mark?.parent) throw new Error("at-rest probe requires the rendered foreground mark");
    window.__idleMark = { mark, parent: mark.parent }; mark.parent.remove(mark);
    const visit = JSON.parse(localStorage.getItem("threegpu.world.v1"));
    window.__siteHeldNow = visit.firstVisit + 2000;
    window.__siteLiveEpoch = window.__siteHeldNow - Date.now();
  });
  const idleCss = await desktop.addStyleTag({ content: "*{visibility:hidden!important}.tg-canvas,.tg-canvas *{visibility:visible!important}" });
  let idleDifference;
  try {
    await completedSiteFrame(desktop, "__siteGpuDevice");
    const idleBefore = await backgroundPose();
    const held = await desktop.screenshot({ path: join(artifacts, "idle-background-before.png") });
    await completedSiteFrame(desktop, "__siteGpuDevice");
    assert.equal((await decodedDifference(held, await desktop.screenshot())).changedPixels, 0, "held background must be stable before the at-rest motion check");
    await desktop.evaluate(() => { delete window.__siteHeldNow; });
    await new Promise((done) => setTimeout(done, 1100));
    await completedSiteFrame(desktop, "__siteGpuDevice");
    const idleAfter = await backgroundPose();
    assert(idleAfter.world.age - idleBefore.world.age > 0.8, "the world clock stopped advancing at rest");
    idleDifference = await decodedDifference(held, await desktop.screenshot({ path: join(artifacts, "idle-background-after.png") }));
    assertMovingBackground(idleDifference);
  } finally {
    await idleCss.evaluate(node => node.remove()); await idleCss.dispose();
    await desktop.evaluate(() => { const { mark, parent } = window.__idleMark; parent.add(mark); delete window.__idleMark; });
  }
  const first = await coloredFrame(desktop, "desktop-mark.png");
  await desktop.screenshot({
    path: join(artifacts, "desktop-page.png"),
    fullPage: true,
  });
  const markBox = await (await desktop.$(".tg-stage")).boundingBox();
  await desktop.mouse.move(
    markBox.x + markBox.width * 0.4,
    markBox.y + markBox.height * 0.5,
  );
  await desktop.mouse.down();
  await desktop.mouse.move(
    markBox.x + markBox.width * 0.4 + 75,
    markBox.y + markBox.height * 0.5 - 20,
    { steps: 12 },
  );
  await desktop.waitForFunction(() =>
    window.__siteScenes.some(
      (scene) =>
        Math.abs(scene.getObjectByName("ImpossibleMark")?.rotation.y ?? 0) >
        0.1,
    ),
  );
  await coloredFrame(desktop, "desktop-pried.png");
  await desktop.mouse.up();
  await desktop.waitForFunction(() =>
    window.__siteScenes.some((scene) => {
      const mark = scene.getObjectByName("ImpossibleMark");
      return mark && mark.rotation.x === 0 && mark.rotation.y === 0;
    }),
  );
  await desktop.click('[data-testid="show-chart"]');
  await new Promise((done) => setTimeout(done, 900));
  const cloud = await coloredFrame(desktop, "desktop-morph.png");
  assert.ok(
    cloud.colorful < first.colorful * 0.7,
    "midpoint still shows the solid mark, rather than a particle cloud",
  );
  await settle(desktop, "chart");
  const chart = await coloredFrame(desktop, "desktop-chart.png");
  assert.ok(
    !first.bytes.equals(chart.bytes),
    "the chart must visibly differ from the mark",
  );
  assert.ok(
    await desktop.evaluate(
      (element) => element === document.querySelector("canvas"),
      canvas,
    ),
    "the transition remounted Canvas",
  );
  // Hover a real known point, then verify the data readout appears.
  const stage = await desktop.$(".tg-stage");
  const stageBox = await stage.boundingBox();
  await desktop.mouse.move(
    stageBox.x + (stageBox.width * xScale(DATA[0].x)) / CHART_WIDTH,
    stageBox.y + (stageBox.height * yScale(DATA[0].y)) / CHART_HEIGHT,
  );
  await desktop.waitForFunction(() =>
    document.querySelector(".tg-tooltip")?.textContent.startsWith("Point 1 "),
  );
  await stage.focus();
  await desktop.keyboard.press("ArrowRight");
  await desktop.waitForFunction(() =>
    document.querySelector(".tg-tooltip")?.textContent.startsWith("Point 2 "),
  );
  await desktop.click('[data-testid="show-globe"]');
  await settle(desktop, "globe");
  await coloredFrame(desktop, "desktop-globe.png");
  const globeBefore = await desktop.evaluate(
    () =>
      window.__siteScenes
        .map((scene) => scene.getObjectByName("GeographicGlobe"))
        .find(Boolean)?.rotation.y,
  );
  assert.equal(typeof globeBefore, "number");
  await desktop.waitForFunction(
    (before) =>
      window.__siteScenes.some(
        (scene) =>
          (scene.getObjectByName("GeographicGlobe")?.rotation.y ?? 0) >
          before + 0.05,
      ),
    {},
    globeBefore,
  );
  await desktop.click('[data-testid="show-chart"]');
  await settle(desktop, "chart");
  // Compare the same warmed mode. Chart and mark retain different pipelines.
  await desktop.click('[data-testid="show-mark"]');
  await settle(desktop, "mark");
  await completedSiteFrame(desktop, "__siteGpuDevice");
  const buffersBefore = await desktop.evaluate(() => ({
    ...window.__siteBuffers,
    mode: document.querySelector(".tg-stage").dataset.sceneState,
  }));
  for (let i = 0; i < 3; i++) {
    await desktop.click('[data-testid="show-mark"]');
    await settle(desktop, "mark");
    await desktop.click('[data-testid="show-chart"]');
    await settle(desktop, "chart");
  }
  await desktop.click('[data-testid="show-mark"]');
  await settle(desktop, "mark");
  await coloredFrame(desktop, "desktop-return.png");
  assert.ok(
    await desktop.evaluate(
      (element) => element === document.querySelector("canvas"),
      canvas,
    ),
    "repeated transitions replaced Canvas",
  );
  const devices = await desktop.evaluate(() => window.__siteGpuDevices);
  assert.equal(devices, 1, "the whole sequence must keep one GPU device");
  await completedSiteFrame(desktop, "__siteGpuDevice");
  const buffersAfter = await desktop.evaluate(() => ({
    ...window.__siteBuffers,
    mode: document.querySelector(".tg-stage").dataset.sceneState,
  }));
  assert.equal(buffersBefore.mode, "mark");
  assert.equal(buffersAfter.mode, buffersBefore.mode, "retention must compare the same warmed scene mode");
  assert.ok(
    buffersBefore.created > 0,
    "GPU buffer instrumentation did not observe allocations",
  );
  assert.ok(
    buffersAfter.liveBytes <= buffersBefore.liveBytes + 131072,
    "repeated transitions retained more than 128 KiB of extra GPU buffers",
  );
  const cadence = await desktop.evaluate(
    () =>
      new Promise((done) => {
        const times = [];
        let previous = performance.now();
        const start = previous;
        const tick = (now) => {
          times.push(now - previous);
          previous = now;
          if (now - start < 3000) requestAnimationFrame(tick);
          else {
            times.sort((a, b) => a - b);
            done({
              sampleMs: Math.round(now - start),
              frames: times.length,
              medianFrameMs: times[Math.floor(times.length * 0.5)],
              p95FrameMs: times[Math.floor(times.length * 0.95)],
            });
          }
        };
        requestAnimationFrame(tick);
      }),
  );
  await (
    await desktop.$(".tg-capabilities")
  ).screenshot({ path: join(artifacts, "desktop-capabilities.png") });
  // Scroll the actual React Native scroll host; the fixed canvas must remain in place.
  await desktop.evaluate(() => {
    window.__siteHeldNow = Date.now();
    document.getElementById("threegpu-site-scroll").scrollTop = 0;
  });
  await new Promise(done => setTimeout(done, 100));
  const scrollPose = await backgroundPose();
  await desktop.evaluate(() => {
    document.getElementById("threegpu-site-scroll").scrollTop = 620;
  });
  await new Promise(done => setTimeout(done, 100));
  const afterScroll = await backgroundPose();
  assert.deepEqual(afterScroll.world, scrollPose.world, "scroll must not change the held age-driven route");
  const scrolledCanvas = await canvas.boundingBox();
  assert.equal(scrolledCanvas.y, 0, "the full-page background scrolled away");
  assert.equal(scrolledCanvas.height, 1050);
  await desktop.screenshot({ path: join(artifacts, "desktop-scroll.png") });
  await desktop.emulateMediaFeatures([
    { name: "prefers-reduced-motion", value: "reduce" },
  ]);
  await ready(desktop, "paused");
  assert.equal(
    await desktop.$("canvas"),
    null,
    "changing the motion preference did not stop the live renderer",
  );

  const phone = await pageAt(390, 844);
  await phone.goto(url, { waitUntil: "load" });
  await phone.bringToFront();
  await ready(phone);
  assert.ok(
    await phone.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    "phone page overflows sideways",
  );
  await phone.screenshot({
    path: join(artifacts, "emulated-mobile-width-page.png"),
    fullPage: true,
  });
  assert.equal(
    await phone.$eval("canvas", (node) => getComputedStyle(node).touchAction),
    "pan-y",
    "canvas blocks vertical scrolling",
  );
  const scrollBefore = await phone.evaluate(() => {
    let node = document.querySelector(".tg-page");
    while (
      node &&
      !(
        node.scrollHeight > node.clientHeight + 1 &&
        /auto|scroll/.test(getComputedStyle(node).overflowY)
      )
    )
      node = node.parentElement;
    window.__siteScroll = node ?? document.scrollingElement;
    return window.__siteScroll.scrollTop;
  });
  const phoneBox = await (await phone.$(".tg-stage")).boundingBox();
  const touch = await phone.createCDPSession();
  const startY = phoneBox.y + phoneBox.height * 0.6;
  const x = phoneBox.x + phoneBox.width * 0.5;
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y: startY }],
  });
  for (let i = 1; i <= 5; i++)
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x, y: startY - 22 * i }],
    });
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await phone.waitForFunction(
    (before) => window.__siteScroll.scrollTop > before + 20,
    {},
    scrollBefore,
  );
  await touch.detach();
  await phone.click('[data-testid="show-chart"]');
  await settle(phone, "chart");
  await coloredFrame(phone, "emulated-mobile-width-chart.png");
  await phone.click('[data-testid="show-globe"]');
  await settle(phone, "globe");
  await coloredFrame(phone, "emulated-mobile-width-globe.png");
  assert.ok(
    await phone.$$eval(".tg-modes button", (buttons) =>
      buttons.every((button) => {
        const box = button.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth;
      }),
    ),
    "a scene tab is clipped on the phone layout",
  );

  const still = await pageAt(390, 844);
  await still.emulateMediaFeatures([
    { name: "prefers-reduced-motion", value: "reduce" },
  ]);
  await still.goto(url, { waitUntil: "networkidle0" });
  await ready(still, "paused");
  assert.equal(
    await still.$("canvas"),
    null,
    "reduced motion mounted an animated Canvas",
  );
  assert.equal(
    await still.$eval(
      '[data-testid="hero-poster"] img',
      (img) => img.complete && img.naturalWidth > 0,
    ),
    true,
  );
  await still.screenshot({
    path: join(artifacts, "reduced-motion.png"),
    fullPage: true,
  });

  const unsupported = await pageAt(1280, 900);
  await unsupported.evaluateOnNewDocument(() =>
    Object.defineProperty(navigator, "gpu", {
      value: undefined,
      configurable: true,
    }),
  );
  await unsupported.goto(url, { waitUntil: "networkidle0" });
  await ready(unsupported, "unsupported");
  assert.equal(
    await unsupported.$("canvas"),
    null,
    "no-WebGPU mode mounted Canvas",
  );
  assert.equal(
    await unsupported.$eval(
      '[data-testid="hero-poster"] img',
      (img) => img.complete && img.naturalWidth > 0,
    ),
    true,
  );
  assert.equal(hydrationProblem(problems), undefined);
  assert.deepEqual(problems, [], "browser reported errors");
  console.log(
    JSON.stringify({
      result: "PASS",
      devices,
      idleDifference,
      timings,
      cadence,
      buffersBefore,
      buffersAfter,
      markPixels: first.colorful,
      chartPixels: chart.colorful,
      artifacts,
    }),
  );
} catch (error) {
  console.error(JSON.stringify({ problems, artifacts }));
  for (const [index, page] of pages.entries()) {
    console.error(
      await page
        .evaluate(() => ({
          status: { ...document.querySelector(".tg-stage")?.dataset },
          hidden: document.hidden,
          scenes: window.__siteScenes?.map(scene => ({ children: scene.children.length, objects: ["ImpossibleMark", "GeographicGlobe", "ProceduralWorld"].map(name => { const object = scene.getObjectByName(name); return object && {name, visible: object.visible, position: object.position.toArray(), rotation: object.rotation.toArray(), scale: object.scale.toArray()}; }) })),
          text: document.body.innerText.slice(0, 200),
        }))
        .catch(() => null),
    );
    await page
      .screenshot({
        path: join(artifacts, `failure-${index}.png`),
        fullPage: true,
      })
      .catch(() => {});
  }
  throw error;
} finally {
  await Promise.all(pages.map((page) => page.close()));
  browser.disconnect();
  await new Promise((done) => server.close(done));
}
