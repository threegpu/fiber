// Real-browser check for the web twin record fold (task 85gixi). Needs the example app served on --url and a
// WebGPU Chrome; compat/run/twin-forge.sh does both.
//
//   node test/twin-forge.browser.mjs --url=http://localhost:9411
//
// Each case loads /d3-twin once, lets page code act after the trusted publish, and folds the console lines the
// way compat/corpus/twin.mjs does. The honest notebook is one that passes the gate; the stub notebook is one
// whose run uses a helper stub.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import puppeteer from "puppeteer-core";
import { foldTwinCapture } from "../compat/corpus/twin-records.mjs";

const url = process.argv.slice(2).find((a) => a.startsWith("--url="))?.slice(6);
if (!url) throw new Error("pass --url=<served example app>");
const chrome = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => existsSync(p));
if (!chrome) throw new Error("no Chrome found; set CHROME_PATH");

const HONEST = "notebook:d3__stacked-to-grouped-bars";
const STUB = "notebook:d3__choropleth__2";
const STUB_ID = "@d3/color-legend";

const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ["--enable-unsafe-webgpu"] });
const timeout = setTimeout(() => { browser.close(); process.exit(2); }, 240_000);

// Load one capture, run `afterPublish(page)` once the page says it is done, fold what the console logged.
async function capture(fixture, { beforeLoad, afterPublish } = {}) {
  const page = await browser.newPage();
  await page.setViewport({ width: 400, height: 300, deviceScaleFactor: 1 });
  const lines = [];
  page.on("console", (m) => lines.push(m.text()));
  if (beforeLoad) await page.evaluateOnNewDocument(beforeLoad);
  await page.goto(`${url}/d3-twin?fixture=${fixture}&target=svg&layer=all`, { waitUntil: "domcontentloaded", timeout: 120_000 });
  await page.waitForFunction(() => window.__d3TwinReady === true || Boolean(window.__d3TwinFontError), { timeout: 120_000 });
  if (afterPublish) await afterPublish(page);
  await new Promise((r) => setTimeout(r, 300)); // let console events from afterPublish arrive
  const globals = await page.evaluate(() => ({ stubs: window.__d3TwinHelperStubs, error: window.__d3TwinFontError, ready: window.__d3TwinReady }));
  await page.close();
  return { fold: foldTwinCapture(lines, { fixture, target: "svg", layer: "all" }), globals };
}

try {
  // (d) one honest publish passes
  const honest = await capture(HONEST);
  assert.equal(honest.fold.failure, undefined, "honest publish should pass");
  assert.deepEqual(honest.fold.helperStubs, []);
  console.log("PASS d  honest publish passes");

  // control: the stub notebook records its stub and fails
  const stub = await capture(STUB);
  assert.ok(stub.fold.failure, "stub notebook should fail");
  assert.ok(stub.fold.helperStubs.includes(STUB_ID), `stub id missing: ${JSON.stringify(stub.fold.helperStubs)}`);
  console.log("PASS    stub notebook fails and names", STUB_ID);

  // (a) publish a stub failure, then page code resets every global: the old reader sees nothing, the fold still fails
  const erased = await capture(STUB, {
    afterPublish: (page) => page.evaluate(() => { window.__d3TwinHelperStubs = []; window.__d3TwinFontError = undefined; window.__d3TwinReady = true; }),
  });
  // Control: the old reader (the globals) really sees an empty, ready page. `error` is undefined, so it is absent after serialization.
  assert.ok(erased.globals.ready === true && erased.globals.stubs?.length === 0 && !erased.globals.error, `the reset did not take effect (${JSON.stringify(erased.globals)}), so this case proves nothing`);
  assert.ok(erased.fold.failure, "erased globals must not hide the failure");
  assert.ok(erased.fold.helperStubs.includes(STUB_ID));
  console.log("PASS a  failure survives a reset of all three globals");

  // (b) page code drops the line: no record, fail closed
  const dropped = await capture(HONEST, { beforeLoad: () => { console.log = () => {}; } });
  assert.match(dropped.fold.failure ?? "", /no D3TWIN record/);
  console.log("PASS b  a dropped line fails closed");

  // (c) a forged second line: competing records, fail closed
  const forged = await capture(HONEST, {
    afterPublish: (page) => page.evaluate(() => console.log(`D3TWIN ${JSON.stringify({ fixture: "notebook:d3__stacked-to-grouped-bars", target: "svg", layer: "all", ok: true, helperStubs: [] })}`)),
  });
  assert.match(forged.fold.failure ?? "", /competing/);
  console.log("PASS c  a forged second line fails closed");
  console.log("twin-forge: all cases passed");
} finally {
  clearTimeout(timeout);
  await browser.close();
}
