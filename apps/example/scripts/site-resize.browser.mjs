// Compare resized chart pixels with two fresh loads at the final size, and
// require the actual GPU document and draw input to survive every resize.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import ts from "typescript";
import { serve } from "./web-smoke.mjs";
import { setSiteViewport } from "./site-browser.mjs";
import { rewriteSceneModule, instrumentScene } from "./site-scene-test.mjs";

const artifacts = resolve(process.argv[3]);
mkdirSync(artifacts, { recursive: true });
const server = await serve(resolve(process.argv[2]));
const url = `http://127.0.0.1:${server.address().port}`;
const browser = await puppeteer.connect({
  browserURL: process.env.SITE_CHROME_URL ?? "http://localhost:9222",
  defaultViewport: null,
  protocolTimeout: 30000,
});
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const stale = process.argv.includes("--stale-viewbox");
const result = { rows: [], errors: [], substitutions: [], stale };
const pages = new Set();

function withoutResizeViewBox(source) {
  const tree = ts.createSourceFile("scene.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const calls = [];
  const visit = node => {
    if (ts.isCallExpression(node) && /\.useLayoutEffect\)$/.test(node.expression.getText(tree))) {
      const inEffect = child => {
        if (ts.isCallExpression(child) && child.expression.getText(tree).endsWith(".setAttribute") &&
            ts.isStringLiteral(child.arguments[0]) && child.arguments[0].text === "viewBox") calls.push(child);
        ts.forEachChild(child, inEffect);
      };
      ts.forEachChild(node.arguments[0], inEffect);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  assert.equal(calls.length, 1, "Fault must remove only the actual resize effect's viewBox update");
  const call = calls[0];
  return source.slice(0, call.getStart(tree)) + "void 0" + source.slice(call.end);
}

async function open(size) {
  const page = await browser.newPage();
  pages.add(page);
  await page.emulateFocusedPage(true);
  await setSiteViewport(page, { ...size, deviceScaleFactor: 1 });
  page.on("pageerror", error => result.errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") result.errors.push(message.text()); });
  const substitution = await rewriteSceneModule(page, source => {
    source = instrumentScene(source);
    return stale ? withoutResizeViewBox(source) : source;
  });
  result.substitutions.push(substitution);
  await page.goto(url, { waitUntil: "load" });
  await page.bringToFront();
  await page.waitForSelector('.tg-stage[data-status="live"]', { timeout: 40000 });
  await page.waitForFunction(() => Number(getComputedStyle(document.querySelector(".tg-poster")).opacity) === 0, { polling: 50 });
  await page.click('[data-testid="show-chart"]');
  await page.waitForSelector('.tg-stage[data-scene-state="chart"]', { timeout: 15000 });
  await page.mouse.move(1, 1);
  await page.waitForFunction(() => window.__chartRoot?.querySelectorAll("circle").length === 768, { polling: 50 });
  assert.equal(await page.evaluate(() => window.__chartDraws), 1, "A real chart must be drawn once");
  return page;
}
async function close(page) {
  await page.close();
  pages.delete(page);
}
async function chartPixels(page, name) {
  await page.evaluate(() => {
    const scroller = document.querySelector("#threegpu-site-scroll");
    scroller.scrollTop += document.querySelector(".tg-stage").getBoundingClientRect().top - 40;
  });
  await pause(600);
  await page.addStyleTag({ content: "html,body{background:#000!important} *{visibility:hidden!important} .tg-canvas,.tg-canvas *,.tg-stage-canvas,.tg-stage-canvas *{visibility:visible!important}" });
  await pause(150);
  const box = await (await page.$(".tg-stage")).boundingBox();
  const viewport = page.viewport();
  // A landscape chart is taller than the viewport. Compare the same visible
  // portion without making captureScreenshot resize the page to fit the chart.
  const clip = { x: Math.max(0, Math.floor(box.x)), y: Math.max(0, Math.floor(box.y)) };
  clip.width = Math.min(viewport.width, Math.ceil(box.x + box.width)) - clip.x;
  clip.height = Math.min(viewport.height, Math.ceil(box.y + box.height)) - clip.y;
  assert(clip.width > 200 && clip.height > 150, "A substantial chart region must be visible");
  const bytes = await page.screenshot({ type: "png", clip, captureBeyondViewport: false, path: join(artifacts, `${name}.png`) });
  const { data, info } = await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}
function compare(a, b) {
  assert.equal(a.width, b.width, "Visible chart width must match");
  assert.equal(a.height, b.height, "Visible chart height must match");
  const strong = (image, index) => {
    const hi = Math.max(image.data[index], image.data[index + 1], image.data[index + 2]);
    const lo = Math.min(image.data[index], image.data[index + 1], image.data[index + 2]);
    return hi > 110 && (hi - lo > 40 || hi > 200);
  };
  let only = 0, both = 0;
  for (let index = 0; index < a.data.length; index += a.channels) {
    const x = strong(a, index), y = strong(b, index);
    if (x && y) both++; else if (x || y) only++;
  }
  return { union: both + only, mismatch: only / Math.max(1, both + only) };
}

try {
  const desktopHeight = Number(process.env.SITE_VIEWPORT_HEIGHT ?? 1050);
  const cases = [
    ["shrink", { width: 1440, height: desktopHeight }, { width: 1000, height: 900 }],
    ["grow", { width: 1000, height: 900 }, { width: 1440, height: desktopHeight }],
    ["landscape", { width: 390, height: 844 }, { width: 844, height: 390 }],
    ["portrait", { width: 844, height: 390 }, { width: 390, height: 844 }],
  ];
  for (const [name, start, final] of (stale ? cases.slice(0, 1) : cases)) {
    const fresh = await open(final);
    const reference = await chartPixels(fresh, `${name}-fresh`);
    await close(fresh);
    const again = await open(final);
    const control = await chartPixels(again, `${name}-control`);
    await close(again);
    const resized = await open(start);
    const root = await resized.evaluateHandle(() => window.__chartRoot);
    const document = await resized.evaluateHandle(() => window.__chartRoot.ownerDocument);
    await setSiteViewport(resized, { ...final, deviceScaleFactor: 1 });
    await pause(600);
    const retained = await resized.evaluate((root, document) => ({
      root: root === window.__chartRoot,
      document: document === window.__chartRoot.ownerDocument,
      draws: window.__chartDraws,
      circles: window.__chartRoot.querySelectorAll("circle").length,
    }), root, document);
    const actual = await chartPixels(resized, `${name}-resized`);
    const row = { name, start, final, retained, control: compare(reference, control), resized: compare(reference, actual) };
    result.rows.push(row);
    console.log(JSON.stringify(row));
    await root.dispose(); await document.dispose(); await close(resized);
    assert(retained.root && retained.document && retained.draws === 1 && retained.circles === 768,
      "Resize must retain the actual GPU document and drawing input without drawing again");
    assert(row.control.union > 500 && row.resized.union > 500, "Real chart pixels are required");
    assert(row.control.mismatch < 0.1, "Two fresh loads must agree before the resize result is usable");
    assert(row.resized.mismatch < row.control.mismatch + 0.1,
      `Chart after ${name} differs from a fresh load: ${(row.resized.mismatch * 100).toFixed(1)}%`);
  }
  for (const substitution of result.substitutions) {
    assert.deepEqual(substitution.errors, []);
    assert.equal(substitution.applied, 1, "Every comparison page must load the actual instrumented scene");
  }
  assert.deepEqual(result.errors, []);
  console.log("PASS: shrink/grow and both rotation directions match fresh charts and retain the GPU document");
} finally {
  writeFileSync(join(artifacts, "result.json"), JSON.stringify(result, null, 2));
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  for (const page of pages) await page.close();
  browser.disconnect();
}
