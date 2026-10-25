// Targeted proof of the public example → source → guide → API journey in visible Chrome.
import assert from "node:assert/strict";
import { setSiteViewport } from "./site-browser.mjs";
import { readFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import { serve, hydrationProblem } from "./web-smoke.mjs";
import { initialScripts } from "./bundle-budget.mjs";
import { DOCS, SOURCES } from "./site-content.config.mjs";

const dist = resolve(process.argv[2]);
const artifacts = resolve(
  process.argv[3] ?? "/private/tmp/threegpu-docs-proof",
);
mkdirSync(artifacts, { recursive: true });
for (const [file, heading] of [
  ["examples/index.html", "possible."],
  ["examples/scatterplot.html", "A new canvas."],
  ...DOCS.map((doc) => [`docs/${doc.slug}.html`, doc.title]),
]) {
  const html = readFileSync(join(dist, file), "utf8").replace(
    /<script[\s\S]*?<\/script>/g,
    "",
  );
  assert.ok(html.includes(heading), `${file} lacks its static heading`);
  assert.ok(
    !html.includes("<canvas"),
    "static rendering must leave Canvas to the client",
  );
}
const server = await serve(dist);
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await puppeteer.connect({
  browserURL: process.env.SITE_CHROME_URL ?? "http://localhost:9222",
  defaultViewport: null,
});
const pages = [],
  problems = [];
async function newPage(width = 1440) {
  const page = await browser.newPage();
  pages.push(page);
  await setSiteViewport(page, {
    width,
    height: width < 600 ? 844 : 1050,
    deviceScaleFactor: 1,
    isMobile: width < 600,
    hasTouch: width < 600,
  });
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  await page.evaluateOnNewDocument(() => {
    window.__siteDevices = 0;
    if (globalThis.GPUAdapter) {
      const request = GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice = function (...args) {
        window.__siteDevices++;
        return request.apply(this, args);
      };
    }
  });
  await page.bringToFront();
  return page;
}
async function live(page, count = 96) {
  await page.bringToFront();
  await page.waitForFunction(
    (count) =>
      [...document.querySelectorAll(".sg-demo")].some(
        (node) =>
          node.getBoundingClientRect().width > 0 &&
          node.dataset.demoStatus === "live" &&
          Number(node.dataset.renderedPoints) === count,
      ),
    { timeout: 40000 },
    count,
  );
  await page.waitForFunction(() =>
    [...document.querySelectorAll(".sg-demo-canvas")].some(
      (node) =>
        node.getBoundingClientRect().width > 0 &&
        Number(getComputedStyle(node).opacity) === 1,
    ),
  );
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
}
async function pixelProof(page, file) {
  let stage;
  for (const candidate of await page.$$(".sg-demo-stage")) {
    const box = await candidate.boundingBox();
    if (box?.width > 0 && box.height > 0) {
      stage = candidate;
      break;
    }
  }
  assert.ok(stage, "no visible example stage");
  const bytes = await stage.screenshot({ path: join(artifacts, file) });
  const { data, info } = await sharp(bytes)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let cyan = 0;
  for (let i = 0; i < data.length; i += info.channels)
    if (
      data[i + 1] > 110 &&
      data[i + 1] - data[i] > 45 &&
      data[i + 2] - data[i] > 55
    )
      cyan++;
  assert.ok(cyan > 100, `${file}: no real cyan chart points rendered`);
  return { cyan, bytes };
}
async function noOverflow(page) {
  assert.ok(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <= innerWidth &&
        [...document.querySelectorAll(".sg-header nav a")].every(
          (node) => node.getBoundingClientRect().right <= innerWidth,
        ),
    ),
    "page or navigation overflows the viewport",
  );
}
try {
  const desktop = await newPage();
  await desktop.goto(`${origin}/examples`, { waitUntil: "load" });
  await desktop.waitForSelector(".sg-gallery-card");
  assert.equal(
    await desktop.$$eval(".sg-gallery-card", (nodes) => nodes.length),
    9,
  );
  assert.equal(await desktop.$("canvas"), null, "gallery created a GPU canvas");
  await desktop.screenshot({
    path: join(artifacts, "examples-desktop.png"),
    fullPage: true,
  });
  await desktop.click('.sg-paths button:nth-child(2)');
  assert.equal(
    await desktop.$$eval(".sg-gallery-card", (nodes) => nodes.length),
    3,
  );
  await desktop.click('.sg-gallery-card[href="/examples/scatterplot"]');
  await live(desktop);
  const canvas = await desktop.$(".sg-demo canvas");
  const initial = await pixelProof(desktop, "scatterplot-96.png");
  await desktop.screenshot({
    path: join(artifacts, "scatterplot-desktop.png"),
    fullPage: true,
  });
  await desktop.select('[aria-label="Point count"]', "24");
  await live(desktop, 24);
  const fewer = await pixelProof(desktop, "scatterplot-24.png");
  assert.ok(
    fewer.cyan < initial.cyan * 0.7,
    "the point count changed text but did not reduce rendered points",
  );
  await desktop.select('[aria-label="Relationship"]', "direct");
  await live(desktop, 24);
  await desktop.waitForFunction(
    () =>
      document.querySelector('[aria-label="Relationship"]').value === "direct",
  );
  const changed = await pixelProof(desktop, "scatterplot-direct.png");
  assert.ok(
    !changed.bytes.equals(fewer.bytes),
    "relationship control did not change the rendered chart",
  );
  await desktop.select('[aria-label="Point count"]', "768");
  await live(desktop, 768);
  const many = await pixelProof(desktop, "scatterplot-768.png");
  assert.ok(
    many.cyan > initial.cyan * 2,
    "larger data did not reach the GPU chart",
  );
  await desktop.click(".sg-demo .sg-reset");
  await live(desktop, 96);
  assert.equal(
    await desktop.$eval('[aria-label="Relationship"]', (node) => node.value),
    "inverse",
  );
  await desktop.click(".sg-checkbox input");
  await live(desktop, 96);
  const labeled = await pixelProof(desktop, "scatterplot-labels.png");
  assert.ok(!labeled.bytes.equals(initial.bytes));
  assert.ok(
    await desktop.evaluate(
      (previous) => previous === document.querySelector(".sg-demo canvas"),
      canvas,
    ),
    "controls remounted Canvas",
  );
  assert.equal(
    await desktop.evaluate(() => window.__siteDevices),
    1,
    "controls created another GPU device",
  );
  await desktop.$eval(".sg-data summary", (node) => node.focus());
  await desktop.keyboard.press("Enter");
  assert.equal(await desktop.$eval(".sg-data", (node) => node.open), true);
  assert.equal(
    await desktop.$$eval(".sg-data tbody tr", (rows) => rows.length),
    12,
  );
  for (const [index, source] of SOURCES.filter(source => source.group === "scatterplot").entries()) {
    await desktop.click(`[aria-label="Source files"] button:nth-child(${index + 1})`);
    assert.equal(await desktop.$eval('.sg-source pre code', node => node.textContent), readFileSync(source.file, 'utf8'), `stale source snapshot: ${source.file}`);
  }
  await desktop.click(".sg-source-toolbar button:nth-child(2)");
  const actualSource = readFileSync(
    resolve("apps/example/src/site/scatter-scene.tsx"),
    "utf8",
  );
  assert.equal(
    await desktop.$eval(".sg-source pre code", (node) => node.textContent),
    actualSource,
  );
  await desktop.evaluate(() => {
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      value: async (text) => {
        window.__copiedSource = text;
      },
    });
  });
  await desktop.click(".sg-copy");
  await desktop.waitForFunction(() =>
    document.querySelector(".sg-copy").textContent.includes("Copied"),
  );
  assert.equal(
    await desktop.evaluate(() => window.__copiedSource),
    actualSource,
    "copy did not use the running file",
  );
  await desktop.click('a.sg-next[href="/docs/d3-guide"]');
  await desktop.waitForSelector(".sg-doc-heading h1");
  assert.equal(
    await desktop.$eval(".sg-doc-heading h1", (node) => node.textContent),
    "D3 on the GPU",
  );
  assert.ok(await desktop.$(".sg-callout"), "MDX callout did not render");
  assert.equal(
    await desktop.$$eval(
      "canvas",
      (nodes) =>
        nodes.filter((node) => node.getBoundingClientRect().width > 0).length,
    ),
    0,
    "guide started a visible canvas before launch",
  );
  await desktop.screenshot({
    path: join(artifacts, "guide-desktop.png"),
    fullPage: true,
  });
  await desktop.click(".sg-demo .sg-button");
  await live(desktop);
  await pixelProof(desktop, "guide-live.png");
  await desktop.click('.sg-doc-sidebar a[href="/docs/d3-api"]');
  await desktop.waitForFunction(() =>
    [...document.querySelectorAll(".sg-doc-heading h1")].some(
      (node) =>
        node.getBoundingClientRect().width > 0 &&
        node.textContent === "D3 API reference",
    ),
  );
  assert.ok(await desktop.$("#unsupported-inputs"));
  assert.ok(await desktop.$("#text"));
  await desktop.screenshot({ path: join(artifacts, "api-desktop.png") });
  const source = "/docs-source/d3-api.md";
  assert.equal(
    await desktop.evaluate(
      async (url) => await (await fetch(url)).text(),
      source,
    ),
    readFileSync("packages/d3/README.md", "utf8"),
  );

  await desktop.goBack();
  await desktop.waitForFunction(() => location.pathname === "/docs/d3-guide");
  await live(desktop);
  await pixelProof(desktop, "guide-back.png");
  await desktop.goBack();
  await desktop.waitForFunction(
    () => location.pathname === "/examples/scatterplot",
  );
  await live(desktop);
  await pixelProof(desktop, "example-back.png");

  for (const slug of ["getting-started", "d3-guide", "d3-api"]) {
    await desktop.goto(`${origin}/docs/${slug}`, { waitUntil: "load" });
    await desktop.waitForSelector(".sg-doc-heading h1");
    assert.equal(
      await desktop.$("canvas"),
      null,
      `${slug}: text-only load started a Canvas`,
    );
  }
  await desktop.goto(`${origin}/d3-scatterplot`, { waitUntil: "load" });
  await desktop.waitForSelector("canvas");
  await desktop.waitForFunction(
    () => document.querySelector("canvas")?.getBoundingClientRect().width > 0,
  );
  await desktop.screenshot({ path: join(artifacts, "canonical-lab.png") });
  await desktop.goto(origin, { waitUntil: "load" });
  await desktop.waitForSelector('.tg-stage[data-status="live"]', {
    timeout: 40000,
  });
  assert.ok(await desktop.$('.sg-header a[href="/examples"]'));
  assert.ok(await desktop.$('.sg-header a[href="/docs"]'));
  const phone = await newPage(390);
  await phone.goto(`${origin}/examples`, { waitUntil: "load" });
  await noOverflow(phone);
  await phone.screenshot({
    path: join(artifacts, "examples-phone.png"),
    fullPage: true,
  });
  await phone.click('a.sg-gallery-card[href="/examples/scatterplot"]');
  await live(phone);
  await noOverflow(phone);
  await pixelProof(phone, "scatterplot-phone.png");
  await phone.select('[aria-label="Point count"]', "256");
  await live(phone, 256);
  await phone.screenshot({
    path: join(artifacts, "example-phone-page.png"),
    fullPage: true,
  });
  await phone.goto(`${origin}/docs/d3-guide`, { waitUntil: "load" });
  await noOverflow(phone);
  await phone.screenshot({
    path: join(artifacts, "guide-phone.png"),
    fullPage: true,
  });

  const unsupported = await newPage(390);
  await unsupported.evaluateOnNewDocument(() =>
    Object.defineProperty(navigator, "gpu", { get: () => undefined }),
  );
  await unsupported.goto(`${origin}/examples/scatterplot`, {
    waitUntil: "load",
  });
  await unsupported.waitForSelector('.sg-demo[data-demo-status="unsupported"]');
  assert.equal(await unsupported.$("canvas"), null);
  await unsupported.click(".sg-data summary");
  assert.equal(
    await unsupported.$$eval(".sg-data tbody tr", (nodes) => nodes.length),
    12,
  );
  await unsupported.screenshot({
    path: join(artifacts, "no-webgpu.png"),
    fullPage: true,
  });
  const reduced = await newPage(390);
  await reduced.emulateMediaFeatures([
    { name: "prefers-reduced-motion", value: "reduce" },
  ]);
  await reduced.goto(`${origin}/examples`, { waitUntil: "load" });
  assert.equal(
    await reduced.$eval(
      ".sg-gallery-card",
      (node) => getComputedStyle(node).transitionDuration,
    ),
    "0s",
  );
  await reduced.goto(`${origin}/docs/getting-started`, { waitUntil: "load" });
  assert.equal(await reduced.$("canvas"), null);
  assert.ok(!hydrationProblem(problems));
  assert.deepEqual(problems, []);
  console.log(
    JSON.stringify({
      result: "PASS",
      initialCyanPixels: initial.cyan,
      fewerCyanPixels: fewer.cyan,
      manyCyanPixels: many.cyan,
      devicesDuringControls: 1,
      budget: [
        "examples/index.html",
        "docs/getting-started.html",
        "docs/d3-guide.html",
      ].map((route) => {
        const { raw, gzip, corpusScripts } = initialScripts(dist, route);
        assert.equal(corpusScripts.length, 0);
        return { route, raw, gzip };
      }),
      artifacts,
    }),
  );
} catch (error) {
  console.error(JSON.stringify({ problems, artifacts }));
  for (const [index, page] of pages.entries()) {
    console.error(
      await page
        .evaluate(() => ({
          url: location.href,
          status: document.querySelector(".sg-demo")?.dataset.demoStatus,
          body: document.body.innerText.slice(0, 100),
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
