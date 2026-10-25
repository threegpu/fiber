// Focused production proof for the two learning paths and their new live examples.
import assert from "node:assert/strict";
import { setSiteViewport } from "./site-browser.mjs";
import { readFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import { serve } from "./web-smoke.mjs";
import { DOCS, SOURCES } from "./site-content.config.mjs";
const dist = resolve(process.argv[2]);
const artifacts = resolve(
  process.argv[3] ?? "/private/tmp/threegpu-learning-proof",
);
mkdirSync(artifacts, { recursive: true });
for (const route of [
  "examples/first-scene",
  "examples/bar-chart",
  "examples/line-chart",
  ...DOCS.map((doc) => `docs/${doc.slug}`),
]) {
  const html = readFileSync(join(dist, `${route}.html`), "utf8").replace(
    /<script[\s\S]*?<\/script>/g,
    "",
  );
  assert.ok(html.includes("<h1"), `${route} lacks static readable content`);
  assert.ok(
    !html.includes("<canvas"),
    `${route} starts GPU during static rendering`,
  );
}
const server = await serve(dist);
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await puppeteer.connect({
  browserURL: process.env.SITE_CHROME_URL ?? "http://localhost:9222",
  defaultViewport: null,
  protocolTimeout: 30000,
});
const pages = [],
  problems = [];
async function page(width = 1440, unsupported = false, reduced = false) {
  const p = await browser.newPage();
  pages.push(p);
  p.setDefaultTimeout(15000);
  await setSiteViewport(p, {
    width,
    height: width < 600 ? 844 : 1050,
    deviceScaleFactor: 1,
  });
  if (reduced)
    await p.emulateMediaFeatures([
      { name: "prefers-reduced-motion", value: "reduce" },
    ]);
  p.on("pageerror", (e) => problems.push(e.message));
  p.on("console", (m) => {
    if (m.type() === "error") problems.push(m.text());
  });
  await p.evaluateOnNewDocument((unsupported) => {
    window.__devices = 0;
    if (unsupported)
      Object.defineProperty(navigator, "gpu", { get: () => undefined });
    if (globalThis.GPUAdapter) {
      const request = GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice = function (...args) {
        window.__devices++;
        return request.apply(this, args);
      };
    }
  }, unsupported);
  return p;
}
async function goto(p, path) {
  await p.bringToFront();
  await p.goto(origin + path, { waitUntil: "load" });
}
async function live(p, count) {
  await p.bringToFront();
  await p.waitForFunction(
    (count) =>
      [...document.querySelectorAll('.sg-demo[data-demo-status="live"]')].some(
        (node) =>
          node.getBoundingClientRect().width > 0 &&
          (count === undefined ||
            Number(node.dataset.renderedPoints) === count),
      ),
    { timeout: 40000 },
    count,
  );
  await p.waitForFunction(() =>
    [...document.querySelectorAll(".sg-demo-canvas")].some(
      (node) =>
        node.getBoundingClientRect().width > 0 &&
        Number(getComputedStyle(node).opacity) === 1,
    ),
  );
  await p.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
}
async function visible(p, selector) {
  await p.waitForFunction(
    (selector) =>
      [...document.querySelectorAll(selector)].some((node) => {
        const r = node.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }),
    { polling: 100 },
    selector,
  );
  for (const node of await p.$$(selector)) {
    const box = await node.boundingBox();
    if (box?.width && box.height) return node;
  }
  throw new Error(`no visible ${selector}`);
}
async function shot(p, name) {
  await p.bringToFront();
  const stage = await visible(p, ".sg-demo-stage");
  const bytes = await stage.screenshot({
    path: join(artifacts, name + ".png"),
  });
  const { data, info } = await sharp(bytes)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let lit = 0;
  for (let i = 0; i < data.length; i += info.channels)
    if (
      Math.max(data[i], data[i + 1], data[i + 2]) > 100 &&
      Math.max(data[i], data[i + 1], data[i + 2]) -
        Math.min(data[i], data[i + 1], data[i + 2]) >
        30
    )
      lit++;
  assert.ok(lit > 100, `${name}: no visible colored GPU geometry`);
  return { bytes, lit };
}
async function overflow(p) {
  assert.ok(
    await p.evaluate(
      () =>
        document.documentElement.scrollWidth <= innerWidth &&
        [...document.querySelectorAll(".sg-header nav a")].every(
          (node) => node.getBoundingClientRect().right <= innerWidth,
        ),
    ),
    "viewport overflow",
  );
}
async function sources(p, group) {
  await p.bringToFront();
  for (const [index, source] of SOURCES.filter(
    (source) => source.group === group,
  ).entries()) {
    const toolbar = await visible(p, '[aria-label="Source files"]');
    await toolbar.$eval(`button:nth-child(${index + 1})`, (node) =>
      node.click(),
    );
    const code = await visible(p, ".sg-source pre code");
    assert.equal(
      await code.evaluate((node) => node.textContent),
      readFileSync(source.file, "utf8"),
      `source mismatch: ${source.file}`,
    );
  }
}
const measurements = {};
try {
  const p = await page();
  await goto(p, "/examples");
  assert.equal(await p.$$eval(".sg-gallery-card", (n) => n.length), 9);
  await p.click(".sg-paths button:nth-child(1)");
  assert.equal(await p.$$eval(".sg-gallery-card", (n) => n.length), 6);
  assert.ok(await p.$('a[href="/examples/first-scene"]'));
  await p.click(".sg-paths button:nth-child(2)");
  assert.equal(await p.$$eval(".sg-gallery-card", (n) => n.length), 3);
  assert.equal(await p.$('a.sg-gallery-card[href="/ocean"]'), null);
  await p.screenshot({
    path: join(artifacts, "charts-path-desktop.png"),
    fullPage: true,
  });
  await goto(p, "/examples?path=3d");
  await p.waitForFunction(() =>
    document
      .querySelector('.sg-paths button[aria-pressed="true"]')
      ?.textContent.includes("3D & Games"),
  );
  assert.equal(await p.$$eval(".sg-gallery-card", (n) => n.length), 6);
  await p.click('a.sg-gallery-card[href="/examples/first-scene"]');
  await live(p);
  const checkbox = await visible(p, ".sg-checkbox input");
  if (await checkbox.evaluate((node) => node.checked)) await checkbox.click();
  const firstCanvas = await visible(p, ".sg-demo canvas");
  const devices = await p.evaluate(() => window.__devices);
  const cube = await shot(p, "first-scene-cyan");
  await p.select('[aria-label="Material color"]', "#ff8a70");
  await p.waitForFunction(
    () =>
      document.querySelector('[aria-label="Material color"]').value ===
      "#ff8a70",
  );
  const coral = await shot(p, "first-scene-coral");
  assert.ok(
    !cube.bytes.equals(coral.bytes),
    "material control did not change GPU output",
  );
  await p.$eval('[aria-label="Scene angle"]', (node) => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    ).set;
    setter.call(node, "140");
    node.dispatchEvent(new Event("input", { bubbles: true }));
    node.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const turned = await shot(p, "first-scene-turned");
  assert.ok(
    !coral.bytes.equals(turned.bytes),
    "angle control did not change GPU output",
  );
  assert.ok(
    await firstCanvas.evaluate(
      (node) =>
        node ===
        [...document.querySelectorAll(".sg-demo canvas")].find(
          (n) => n.getBoundingClientRect().width > 0,
        ),
    ),
  );
  assert.equal(
    await p.evaluate(() => window.__devices),
    devices,
    "3D controls created a GPU device",
  );
  await sources(p, "first-scene");
  await p.bringToFront();
  await p.$eval('a.sg-next[href="/docs/first-scene"]', (n) => n.click());
  await p.waitForFunction(() => location.pathname === "/docs/first-scene");
  assert.equal(
    await p.$$eval(
      "canvas",
      (nodes) =>
        nodes.filter((n) => n.getBoundingClientRect().width > 0).length,
    ),
    0,
  );
  await (await visible(p, ".sg-demo .sg-button")).click();
  await live(p);
  await shot(p, "first-scene-guide-live");
  await (await visible(p, '.sg-doc-sidebar a[href="/docs/fiber-api"]')).click();
  await p.waitForFunction(() => location.pathname === "/docs/fiber-api");
  assert.ok(await p.$("#canvas"));
  for (const kind of ["bar-chart", "line-chart"]) {
    await goto(p, `/examples/${kind}`);
    const initial = kind === "bar-chart" ? 4 : 7;
    const count = kind === "bar-chart" ? 8 : 30;
    await live(p, initial);
    const canvas = await visible(p, ".sg-demo canvas");
    const devices = await p.evaluate(() => window.__devices);
    const before = await shot(p, `${kind}-initial`);
    await p.select('[aria-label="Chart size"]', String(count));
    await live(p, count);
    const resized = await shot(p, `${kind}-${count}`);
    assert.ok(
      !before.bytes.equals(resized.bytes),
      "size changed text but not chart output",
    );
    await p.select('[aria-label="Chart dataset"]', "alternate");
    await live(p, count);
    const alternate = await shot(p, `${kind}-alternate`);
    assert.ok(
      !resized.bytes.equals(alternate.bytes),
      "alternate dataset did not change chart output",
    );
    await p.$eval(".sg-data summary", (n) => n.focus());
    await p.keyboard.press("Enter");
    assert.equal(await p.$$eval(".sg-data tbody tr", (n) => n.length), count);
    await sources(p, kind);
    await p.click(".sg-reset");
    await live(p, initial);
    assert.equal(
      await p.$eval('[aria-label="Chart dataset"]', (n) => n.value),
      "baseline",
    );
    assert.ok(
      await canvas.evaluate(
        (node) => node === document.querySelector(".sg-demo canvas"),
      ),
    );
    assert.equal(
      await p.evaluate(() => window.__devices),
      devices,
      "chart controls created a GPU device",
    );
    measurements[kind] = {
      initialPixels: before.lit,
      updatedPixels: resized.lit,
    };
  }
  for (const doc of DOCS) {
    await goto(p, `/docs/${doc.slug}`);
    await p.waitForSelector(".sg-prose");
    assert.equal(
      await p.$("canvas"),
      null,
      `${doc.slug}: text load created a Canvas`,
    );
    assert.equal(
      await p.evaluate(
        async (url) => (await fetch(url)).text(),
        `/docs-source/${doc.slug}.${doc.file.endsWith("mdx") ? "mdx" : "md"}`,
      ),
      readFileSync(doc.file, "utf8"),
    );
    assert.ok(await p.$('.sg-doc-sidebar a[href="/docs/first-scene"]'));
    assert.ok(await p.$('.sg-doc-sidebar a[href="/docs/d3-guide"]'));
  }
  await goto(p, "/docs/d3-charts");
  await p.click('.sg-demo[aria-label="Interactive bar chart"] .sg-button');
  await live(p, 4);
  await shot(p, "bar-chart-guide-live");
  assert.equal(
    await p.$$eval("canvas", (n) => n.length),
    1,
    "launching one chart launched its neighbor",
  );
  await goto(p, "/docs");
  await p.screenshot({
    path: join(artifacts, "documentation-desktop.png"),
    fullPage: true,
  });
  const phone = await page(390, false, true);
  for (const path of [
    "/examples",
    "/docs",
    "/docs/first-scene",
    "/docs/fiber-api",
    "/docs/d3-charts",
  ]) {
    await goto(phone, path);
    await overflow(phone);
    await phone.screenshot({
      path: join(artifacts, path.replaceAll("/", "-") + "-phone.png"),
      fullPage: true,
    });
  }
  for (const kind of ["first-scene", "bar-chart", "line-chart"]) {
    await goto(phone, `/examples/${kind}`);
    await live(phone);
    await overflow(phone);
    if (kind === "first-scene")
      assert.equal(
        await phone.$eval(".sg-checkbox input", (n) => n.checked),
        false,
        "reduced motion starts rotating",
      );
    if (kind !== "first-scene") {
      const count = kind === "bar-chart" ? 8 : 30;
      await phone.select('[aria-label="Chart size"]', String(count));
      await live(phone, count);
    }
    await shot(phone, `${kind}-phone`);
    await phone.screenshot({
      path: join(artifacts, `${kind}-phone-page.png`),
      fullPage: true,
    });
  }
  const unsupported = await page(390, true);
  for (const kind of ["first-scene", "bar-chart", "line-chart"]) {
    await goto(unsupported, `/examples/${kind}`);
    await unsupported.waitForSelector(
      '.sg-demo[data-demo-status="unsupported"]',
    );
    assert.equal(await unsupported.$("canvas"), null);
    assert.ok(await unsupported.$(".sg-source pre code"));
    if (kind !== "first-scene") {
      await unsupported.click(".sg-data summary");
      assert.ok((await unsupported.$$("tbody tr")).length > 0);
    }
  }
  assert.deepEqual(problems, [], "browser errors");
  console.log(
    JSON.stringify({
      result: "PASS",
      documentationPages: DOCS.length,
      sources: SOURCES.length,
      measurements,
      artifacts,
    }),
  );
} catch (error) {
  console.error(JSON.stringify({ problems, artifacts }));
  for (const [i, p] of pages.entries()) {
    console.error(
      await p
        .evaluate(() => ({
          url: location.href,
          status: document.querySelector(".sg-demo")?.dataset.demoStatus,
        }))
        .catch(() => null),
    );
    await p
      .screenshot({ path: join(artifacts, `failure-${i}.png`), fullPage: true })
      .catch(() => {});
  }
  throw error;
} finally {
  await Promise.all(pages.map((p) => p.close().catch(() => {})));
  browser.disconnect();
  await new Promise((done) => server.close(done));
}
