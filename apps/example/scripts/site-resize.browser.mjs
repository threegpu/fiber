// A page resized in chart mode must look like a page loaded at that size. The D3 chart is drawn once;
// a viewBox that is not re-derived on resize leaves axes, labels and dots off the morph points.
// Run from the repo root: node apps/example/scripts/site-resize.browser.mjs <export> <artifacts>
import assert from "node:assert/strict";
import { setSiteViewport } from "./site-browser.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import { serve } from "./web-smoke.mjs";

const artifacts = resolve(process.argv[3]);
mkdirSync(artifacts, { recursive: true });
const server = await serve(resolve(process.argv[2]));
const url = `http://127.0.0.1:${server.address().port}`;
const browser = await puppeteer.connect({ browserURL: process.env.SITE_CHROME_URL ?? "http://localhost:9222", defaultViewport: null });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];
const FINAL = { width: 1000, height: 900 };
async function open(width, height) {
  const page = await browser.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await setSiteViewport(page, { width, height, deviceScaleFactor: 1 });
  await page.goto(url, { waitUntil: "load" });
  await page.bringToFront();
  await page.waitForSelector('.tg-stage[data-status="live"]', { timeout: 40000 });
  await page.waitForFunction(() => Number(getComputedStyle(document.querySelector(".tg-poster")).opacity) === 0);
  await page.click('[data-testid="show-chart"]');
  await page.waitForSelector('.tg-stage[data-scene-state="chart"]', { timeout: 15000 });
  return page;
}
// Canvas only, stage fully in view, settled: the strong (bright, saturated or white) pixels are the chart.
async function chartPixels(page, name) {
  await page.evaluate(() => {
    const scroller = document.querySelector("#threegpu-site-scroll");
    scroller.scrollTop += document.querySelector(".tg-stage").getBoundingClientRect().top - 40;
  });
  await pause(1200);
  await page.addStyleTag({ content: "html,body{background:#000!important} *{visibility:hidden!important} .tg-canvas,.tg-canvas *,.tg-stage-canvas,.tg-stage-canvas *{visibility:visible!important}" });
  await pause(300);
  const box = await (await page.$(".tg-stage")).boundingBox();
  const bytes = await page.screenshot({ type: "png", clip: box, path: join(artifacts, `${name}.png`) });
  const { data, info } = await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}
const strong = (a, i) => {
  const hi = Math.max(a.data[i], a.data[i + 1], a.data[i + 2]);
  const lo = Math.min(a.data[i], a.data[i + 1], a.data[i + 2]);
  return hi > 110 && (hi - lo > 40 || hi > 200);
};
try {
  const fresh = await open(FINAL.width, FINAL.height);
  const reference = await chartPixels(fresh, "fresh");
  await fresh.close();
  const again = await open(FINAL.width, FINAL.height);
  const control = await chartPixels(again, "fresh-again");
  await again.close();
  const resized = await open(1440, 1050);
  await setSiteViewport(resized, { ...FINAL, deviceScaleFactor: 1 });
  await pause(1500);
  const actual = await chartPixels(resized, "resized");
  await resized.close();
  assert.equal(actual.width, reference.width, "stage width differs after resize");
  assert.equal(actual.height, reference.height, "stage height differs after resize");
  const compare = (a, b) => {
    let only = 0, both = 0;
    for (let i = 0; i < a.data.length; i += a.channels) {
      const x = strong(a, i), y = strong(b, i);
      if (x && y) both++; else if (x || y) only++;
    }
    return { union: both + only, mismatch: only / Math.max(1, both + only) };
  };
  const same = compare(reference, control);
  const moved = compare(reference, actual);
  console.log(JSON.stringify({ control: same, resized: moved, errors }));
  assert.deepEqual(errors, []);
  assert(same.union > 1500, `too few chart pixels to judge: ${same.union}`);
  // The control proves the metric is stable: two fresh loads must agree, or the resize result means nothing.
  assert(same.mismatch < 0.1, `two fresh loads differ by ${(same.mismatch * 100).toFixed(1)}%: the metric is too noisy`);
  assert(moved.mismatch < same.mismatch + 0.1, `chart after resize differs from a fresh load at that size: ${(moved.mismatch * 100).toFixed(1)}% vs control ${(same.mismatch * 100).toFixed(1)}%`);
  console.log("PASS: chart after resize matches a fresh load at the final size");
} finally {
  writeFileSync(join(artifacts, "result.json"), JSON.stringify({ errors }));
  await browser.disconnect();
  await new Promise((r) => server.close(r));
}
