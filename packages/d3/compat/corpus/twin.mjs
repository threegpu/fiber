// Twin gate for vendored notebooks: run each notebook's unmodified chart cell as browser SVG and through
// the GPU renderer, capture both, score them with the frozen D13 thresholds (twin-score.mjs).
//
//   node compat/corpus/twin.mjs --url=http://localhost:9411 [--only=d3__bar-chart__2,...] [--json=out.json]
//                               [--artifacts=/tmp/dir] [--allow-failures]
//
// Needs the example app served on --url (`expo start --web --port 9411`, or an exported dist) and a local
// WebGPU Chrome (CHROME_PATH to override). compat/run/twin.sh does all of it. Exits 1 if any notebook
// fails, unless --allow-failures (scoring runs).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { captureTwin } from "../../test/twin-viewport.mjs";
import { foldTwinCapture } from "./twin-records.mjs";
import { scoreTwin } from "./twin-score.mjs";

const WIDTH = 400;
const HEIGHT = 300;
const here = dirname(fileURLToPath(import.meta.url));
const option = (name) => process.argv.slice(2).find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const flag = (name) => process.argv.slice(2).includes(`--${name}`);

const chrome = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome", "/usr/bin/chromium-browser", "/usr/bin/chromium"]
  .filter(Boolean)
  .find((p) => existsSync(p));
if (!chrome) throw new Error("no Chrome found; set CHROME_PATH");
const url = option("url");
if (!url) throw new Error("pass --url=<dev server or dist server>");
const artifacts = option("artifacts") ?? "/tmp/d3-compat-twin";
mkdirSync(artifacts, { recursive: true });

const manifest = JSON.parse(readFileSync(join(here, "manifest.json"), "utf8"));
const slugOf = (name) => name.replace(/^@/, "").replace(/\//g, "__");
const only = option("only")?.split(",");
const slugs = manifest.notebooks.map((n) => slugOf(n.name)).filter((s) => !only || only.includes(s));

const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ["--enable-unsafe-webgpu"] });
const rows = [];
try {
  for (const slug of slugs) {
    const fixture = `notebook:${slug}`;
    // A fresh page per notebook: a slow console error from the previous one must not land in this one's log.
    const page = await browser.newPage();
    await page.setViewport({ width: WIDTH, height: HEIGHT, deviceScaleFactor: 1 });
    page.setDefaultTimeout(180_000);
    const errors = [];
    const helperStubs = new Set();
    // The verdict comes from the D3TWIN lines each capture's page load logged, not from window.__d3Twin*,
    // which page code can reset before it is read. See twin-records.mjs.
    const recordFailures = [];
    let lines = [];
    let failFast;
    page.on("console", (m) => {
      const text = m.text();
      if (text.startsWith("D3TWIN ")) lines.push(text);
      if (m.type() === "error") errors.push(text.slice(0, 300));
    });
    page.on("pageerror", (e) => {
      errors.push(String(e.stack ?? e.message).slice(0, 300));
      failFast?.(new Error(`page error: ${String(e.message).slice(0, 300)}`));
    });
    // A page error (a missing glyph, an unsupported element) ends this notebook now, not after a 120 s wait.
    const aborted = new Promise((_, reject) => { failFast = reject; });
    aborted.catch(() => {});
    try {
      // Each capture is its own page load, so each is folded on its own lines: a fresh list per capture.
      const capture = async (target, layer = "all") => {
        lines = [];
        const own = lines;
        try { return await Promise.race([captureTwin(page, { fixture, target, layer, url, width: WIDTH, height: HEIGHT }), aborted]); }
        finally {
          const fold = foldTwinCapture(own, { fixture, target, layer });
          for (const id of fold.helperStubs) helperStubs.add(id);
          if (fold.failure) recordFailures.push(`D3TWIN ${target} ${layer}: ${fold.failure}`);
        }
      };
      const svg = await capture("svg");
      const gpu = await capture("gpu");
      const gs = await capture("svg", "geometry");
      const gg = await capture("gpu", "geometry");
      const ts = await capture("svg", "text");
      const tg = await capture("gpu", "text");
      for (const [name, c] of [["svg", svg], ["gpu", gpu], ["geometry-svg", gs], ["geometry-gpu", gg], ["text-svg", ts], ["text-gpu", tg]]) writeFileSync(join(artifacts, `${slug}-${name}.png`), c.png);
      const score = await scoreTwin({
        svg: { png: svg.png, textBounds: svg.textBounds },
        gpu: { png: gpu.png, textBounds: gpu.textBounds },
        geometry: { svg: gs.png, gpu: gg.png },
        text: { svg: ts.png, gpu: tg.png },
        width: WIDTH,
        height: HEIGHT,
      });
      score.failures.unshift(...recordFailures);
      if (errors.length) score.warnings.push(`${errors.length} browser console error(s): ${errors[0]}`);
      rows.push({ slug, ...score, helperStubs: [...helperStubs], pass: score.failures.length === 0 && helperStubs.size === 0 });
    } catch (error) {
      rows.push({ slug, helperStubs: [...helperStubs], error: String(error?.message ?? error), failures: [`capture failed: ${String(error?.message ?? error)}`], warnings: [], pass: false });
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
}

for (const r of rows) {
  console.log(`${r.pass ? "PASS" : "FAIL"} ${r.slug}`, r.error ? `(${r.error.slice(0, 160)})` : `labels=${r.labels} nonText=${r.nonTextDiffPx} geometry=${r.geometryDiffPx} textResidual=${r.textResidualPx} maxEdge=${r.maxEdge} inkChart=${r.chartInkRatio?.toFixed(3)} inkLabel=[${r.labelInkRatioMin?.toFixed(2)},${r.labelInkRatioMax?.toFixed(2)}]`);
  for (const f of r.failures.slice(0, 6)) console.log(`     - ${f}`);
  if (r.failures.length > 6) console.log(`     - ... ${r.failures.length - 6} more`);
  for (const w of r.warnings) console.log(`     ! ${w}`);
}
if (option("json")) writeFileSync(option("json"), `${JSON.stringify({ chrome, width: WIDTH, height: HEIGHT, rows }, null, 2)}\n`);
if (!flag("allow-failures") && rows.some((r) => !r.pass)) process.exit(1);
