// Web smoke: open every route of an `expo export -p web` build in headless Chrome and assert the
// first <canvas>'s wrapper has a non-zero size. A route that bundles and throws nothing can still be
// blank: `flex: 0` on a web <Canvas> style gave its wrapper height 0, and every d3 chart vanished
// while the export, the typecheck and the red-screen check stayed green.
//
// Where a route has a control panel, the performance HUD must not overlap it (the HUD sat at top-right
// under the open panel on desktop). A pair that never appears is not counted as a pass: the run reports
// how many routes it compared and fails if that is fewer than MIN_COMPARED.
//
// It measures the WRAPPER, not the <canvas> element. The element sits at the HTML default 300x150
// until the renderer sizes it, and stayed there under the flex: 0 bug, so its rect passes on a
// blank route. The wrapper is plain layout (928x0 under the bug, 928x500 fixed). This proves layout,
// not pixels; pixels stay with scripts/pixels.mjs and the twin gates.
//
//   npm run web-smoke                        exports the web build, then checks every route
//   node scripts/web-smoke.mjs <export-dir>  checks an existing `expo export -p web` build
//
// Needs Chrome: CHROME_PATH, or a standard install path.

import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import ts from "typescript";
import { DOCS } from "./site-content.config.mjs";

const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../src/app");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".ttf": "font/ttf", ".wasm": "application/wasm" };

// Routes that draw no canvas, each with the reason. Everything else in src/app must show one.
const NO_CANVAS = {
  index: "the landing page lives in src/app/(site), not at the top level",
  lab: "the scene menu",
  _layout: "the router layout, not a route",
  "d3-compat": "the probe runner: text results, no canvas",
};

// Pages that need no canvas, each with the selector that shows it has rendered. The landing page's hero canvas is
// client-only and may be absent where WebGPU is, so its text is what proves it hydrated.
export const PAGES = {
  "/": "h1",
  "/lab": 'a[href="/water"]',
  "/examples": ".sg-gallery-card",
  "/examples/scatterplot": ".sg-demo",
  "/examples/first-scene": ".sg-demo",
  "/examples/bar-chart": ".sg-demo",
  "/examples/line-chart": ".sg-demo",
  "/docs": ".sg-doc-heading h1",
  ...Object.fromEntries(DOCS.map(({ slug }) => [`/docs/${slug}`, ".sg-prose"])),
};

// The landing page's words must be in the static HTML, readable before any script runs (plan:site rule 4).
export const LANDING_TEXT = ["<h1", "Render the Impossible.", "Examples", "GitHub"];
export function landingTextMissing(dist) {
  const html = readFileSync(join(dist, "index.html"), "utf8")
    .replace(/<script[\s\S]*?<\/script>/g, "")
    .replace(/<br\s*\/?>/gi, " ");
  const words = html.replace(/<[^>]*>/g, "");
  return LANDING_TEXT.filter((text) => !(text.startsWith("<") ? html : words).includes(text));
}

/** Route URL paths, excluding the menu and layout; canvas routes only by default. */
export function routes(dir = APP_DIR, includeNoCanvas = false) {
  return readdirSync(dir)
    .filter((file) => file.endsWith(".tsx"))
    .map((file) => file.slice(0, -4))
    .filter((name) => name !== "index" && name !== "_layout" && (includeNoCanvas || !(name in NO_CANVAS)))
    .sort()
    .map((name) => `/${name}`);
}

/** Lazy route files which bypass the shared client-only scene gate. */
export function lazyRoutesWithoutGate(appDir) {
  return readdirSync(appDir).filter((file) => {
    if (!file.endsWith(".tsx")) return false;
    const source = readFileSync(join(appDir, file), "utf8");
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const hasLazy = (node) => (ts.isIdentifier(node) && node.text === "lazy") || ts.forEachChild(node, hasLazy);
    return !!hasLazy(tree);
  }).sort();
}

/** The first React hydration error, if the page reported one. */
export function hydrationProblem(problems) {
  return problems.find((problem) => /Minified React error #(?:418|419|422|423)\b|Hydration failed|did not match/i.test(problem));
}

/** Pages absent from a static export, including the scene menu. */
export function missingStaticRoutes(dist, routeList) {
  const root = resolve(dist);
  const isFile = (file) => existsSync(file) && statSync(file).isFile();
  const missing = isFile(join(root, "index.html")) ? [] : ["index.html"];
  return missing.concat(routeList.filter((route) => {
    // Accept URL path segments, never a path which normalizes to another route.
    if (!/^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+$/.test(route)) return true;
    const file = resolve(root, `.${route}`);
    return !file.startsWith(root + sep) || !(isFile(`${file}.html`) || isFile(join(file, "index.html")));
  }));
}

/** Serve static route HTML, retaining the menu fallback for unmatched paths. */
export function serve(dist) {
  const root = resolve(dist);
  const server = createServer((req, res) => {
    let path;
    try {
      path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    } catch {
      res.statusCode = 400;
      return res.end();
    }
    let file = resolve(root, `.${path}`);
    // `root + sep`: a sibling such as <root>-evil must not pass a plain prefix test.
    if (!file.startsWith(root + sep)) file = join(root, "index.html");
    else file = [file, `${file}.html`, join(file, "index.html")]
      .find((candidate) => existsSync(candidate) && statSync(candidate).isFile()) ?? join(root, "index.html");
    res.setHeader("content-type", TYPES[extname(file)] ?? "application/octet-stream");
    res.end(readFileSync(file));
  });
  // Port 0 asks the OS for a free port; tests and gates here must stay out of 8080-8089.
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}

const intersects = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/**
 * Open a route and measure it once it has settled: the first canvas's wrapper (undefined when no canvas
 * appeared), and, when the route has a control panel, the HUD and panel rects (hud undefined if it never
 * appeared within 15 s).
 */
async function measureRoute(page, url, expectsCanvas = true, ready) {
  const problems = [];
  const onError = (error) => problems.push(`pageerror: ${String(error.message ?? error).split("\n")[0]}`);
  const onConsole = (message) => message.type() === "error" && problems.push(`console: ${message.text().split("\n")[0]}`);
  page.on("pageerror", onError);
  page.on("console", onConsole);
  try {
    const measured = await measureOpenRoute(page, url, problems, expectsCanvas, ready);
    return { ...measured, problems };
  } finally {
    page.off("pageerror", onError);
    page.off("console", onConsole);
  }
}

async function measureOpenRoute(page, url, problems, expectsCanvas, ready) {
  await page.goto(url, { waitUntil: "load" });
  if (!expectsCanvas) {
    await page.waitForSelector(ready);
    await page.waitForNetworkIdle({ idleTime: 500 });
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    return {};
  }
  try {
    await page.waitForSelector("canvas", { timeout: 40_000 });
  } catch {
    return { error: problems.length ? `no canvas in 40 s; last page problem: ${problems.at(-1).slice(0, 160)}` : "no canvas in 40 s; the page reported no error" };
  }
  const hasPanel = await page.$('[data-testid="control-panel"]');
  if (hasPanel) await page.waitForSelector('[data-testid="perf-hud"]', { timeout: 15_000 }).catch(() => {});
  // Layout lands a few frames after mount, later on a busy machine. Wait up to 20 s for the wrapper to get a
  // size; the flex: 0 bug leaves it at 0 for good, so waiting cannot turn that into a pass.
  await page
    .waitForFunction(() => {
      const box = document.querySelector("canvas")?.parentElement?.getBoundingClientRect();
      return box && box.width > 0 && box.height > 0;
    }, { timeout: 20_000 })
    .catch(() => {});
  return page.evaluate(() => {
    const rect = (el) => {
      if (!el) return undefined;
      const { left, top, right, bottom, width, height } = el.getBoundingClientRect();
      return { left, top, right, bottom, width, height };
    };
    return {
      rect: rect(document.querySelector("canvas")?.parentElement),
      panel: rect(document.querySelector('[data-testid="control-panel"]')),
      hud: rect(document.querySelector('[data-testid="perf-hud"]')),
    };
  });
}

const noCanvas = (row) => !row.rect || !(row.rect.width > 0 && row.rect.height > 0);
const sized = (box) => box && box.width > 0 && box.height > 0;
const overlaps = (row) => sized(row.hud) && sized(row.panel) && intersects(row.hud, row.panel);
// The HUD mounts only once the renderer reports stats, which a GPU-less CI runner does late or not at all on
// some routes. A route whose HUD never showed is printed, not failed; the run fails if too few routes compared.
const hudMissing = (row) => row.panel && !sized(row.hud);
const MIN_COMPARED = 3;
// The runner's software WebGPU intermittently fails createBuffer on a buffer of a few hundred bytes ("size (288) is
// too large for the implementation"), tearing the canvas down on a different heavy route from one run to the next
// (/water most often, /env too). No buffer that small is too large for a real limit, so the exact message with a
// small size is the environment. A scene bug asks for a big buffer or logs another error and still fails. Such a
// route is a printed SKIP, never a pass, and a run that skips more than MAX_SKIPPED routes fails.
const ENVIRONMENT_LIMIT = /^(?:(?:console|pageerror):\s*)?(?:RangeError:\s*)?(?:Failed to execute 'createBuffer' on 'GPUDevice':\s*)?createBuffer failed, size \((\d+)\) is too large for the implementation when mappedAtCreation == true$/;
const SMALL_BUFFER_BYTES = 65_536;
export const MAX_SKIPPED = 3;
// The one other line the Ubuntu runner prints next to the known message (CI run 39077736391, /water): a WebGPU
// teardown consequence of the failed device. It counts only beside a known small-buffer message, never alone.
const TEARDOWN_COMPANION = "pageerror: OperationError: Instance dropped in popErrorScope";
const rendererFailed = (row) => {
  if (row.rect || row.error) return false;
  const problems = row.problems ?? [];
  const knownSmallBuffer = (problem) => {
    const found = ENVIRONMENT_LIMIT.exec(problem);
    return Boolean(found) && Number(found[1]) <= SMALL_BUFFER_BYTES;
  };
  return problems.some(knownSmallBuffer) && problems.every((problem) => knownSmallBuffer(problem) || problem === TEARDOWN_COMPANION);
};
export const verdict = (row) => (
  hydrationProblem(row.problems ?? []) ? "fail"
    : rendererFailed(row) ? "skip"
    : (row.route in PAGES ? row.error : noCanvas(row)) || overlaps(row) ? "fail" : "ok"
);
export const skipBudgetExceeded = (rows) => rows.filter((row) => verdict(row) === "skip").length > MAX_SKIPPED;
const failures = (rows) => rows.filter((row) => verdict(row) === "fail");

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let dist = process.argv[2];
  if (!dist) {
    dist = mkdtempSync(join(tmpdir(), "fiber-example-smoke-"));
    execSync(`npx --no-install expo export -p web --output-dir ${dist} --clear`, { cwd: resolve(APP_DIR, "../.."), stdio: "inherit" });
  }
  assert.ok(existsSync(join(dist, "index.html")), `no index.html in ${dist}: pass an \`expo export -p web\` directory`);
  const ungated = lazyRoutesWithoutGate(APP_DIR);
  assert.deepEqual(ungated, [], `lazy routes without sceneRoute:\n${ungated.join("\n")}`);
  const missing = missingStaticRoutes(dist, [...new Set([...routes(APP_DIR, true), ...Object.keys(PAGES).filter(route => route !== "/")])]);
  assert.deepEqual(missing, [], `missing static routes in ${dist}:\n${missing.join("\n")}`);
  assert.deepEqual(landingTextMissing(dist), [], "the landing page's text is not in the static HTML");
  const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((path) => path && existsSync(path));
  assert.ok(executablePath, "web smoke needs Chrome: set CHROME_PATH");

  const server = await serve(dist);
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await puppeteer.launch({ executablePath, headless: true, args: [...(process.env.CI ? ["--no-sandbox"] : []), "--enable-unsafe-webgpu"] });
  const rows = [];
  try {
    for (const route of [...Object.keys(PAGES), ...routes()]) {
      // One browser context per route, closed after it: a software-WebGPU runner that carried every route's
      // GPU memory in one page began failing createBuffer on a 288-byte buffer partway through.
      const context = await browser.createBrowserContext();
      // A route that throws mid-measure is one failed row, not a dead run.
      const measured = await (async () => {
        const page = await context.newPage();
        await page.setViewport({ width: 1280, height: 800 });
        return measureRoute(page, `${base}${route}`, !(route in PAGES), PAGES[route]);
      })().catch((error) => ({ error: String(error.message ?? error).split("\n")[0] }));
      await context.close().catch(() => {});
      rows.push({ route, ...measured });
      const row = rows.at(-1);
      const note = [row.route in PAGES ? (row.error ?? "page hydrated") : noCanvas(row) ? (row.rect ? `canvas ${Math.round(row.rect.width)}x${Math.round(row.rect.height)}` : (row.error ? `error: ${row.error}` : `no canvas after it appeared${row.problems?.length ? `; ${row.problems.length} page problem(s): ${row.problems.slice(0, 8).map((problem) => problem.slice(0, 200)).join(" | ")}` : "; the page reported no error"}`)) : `${Math.round(row.rect.width)}x${Math.round(row.rect.height)}`, overlaps(row) ? "HUD OVERLAPS PANEL" : hudMissing(row) ? "hud not seen, overlap not checked" : sized(row.hud) && sized(row.panel) ? "hud clear of panel" : "", hydrationProblem(row.problems ?? [])].filter(Boolean).join(", ");
      console.log(`${{ ok: "ok  ", skip: "SKIP", fail: "FAIL" }[verdict(row)]} ${route} ${note}`);
    }
  } finally {
    await browser.close();
    server.close();
  }
  const compared = rows.filter((row) => sized(row.hud) && sized(row.panel)).length;
  const bad = failures(rows);
  if (bad.length) {
    console.error(`\nweb smoke: FAILED — ${bad.length} of ${rows.length} routes fail hydration, draw no sized canvas or have a HUD over the control panel:\n${bad.map((row) => `  ${row.route}`).join("\n")}`);
    process.exit(1);
  }
  const withPanel = rows.filter((row) => row.panel).length;
  if (compared < MIN_COMPARED) {
    console.error(`\nweb smoke: FAILED — the HUD and a control panel were both seen on ${compared} of ${withPanel} panel routes (need ${MIN_COMPARED}), so the overlap check proved too little`);
    process.exit(1);
  }
  const skipped = rows.filter((row) => verdict(row) === "skip");
  if (skipBudgetExceeded(rows)) {
    console.error(`\nweb smoke: FAILED — ${skipped.length} routes lost their canvas to the environment's WebGPU limit (at most ${MAX_SKIPPED} may): ${skipped.map((row) => row.route).join(", ")}`);
    process.exit(1);
  }
  if (skipped.length) console.log(`\nweb smoke: SKIPPED ${skipped.length} route(s) whose renderer failed here, layout not checked: ${skipped.map((row) => row.route).join(", ")}`);
  console.log(`\nweb smoke: OK — ${rows.length - 1 - skipped.length} of ${rows.length - 1} canvas routes; menu hydration clean; HUD clear of the panel on ${compared} of ${withPanel} panel routes`);
}
