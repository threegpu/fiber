// Web smoke: open every route of an `expo export -p web` build in headless Chrome and assert the
// first <canvas>'s wrapper has a non-zero size. A route that bundles and throws nothing can still be
// blank: `flex: 0` on a web <Canvas> style gave its wrapper height 0, and every d3 chart vanished
// while the export, the typecheck and the red-screen check stayed green.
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

const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../src/app");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".ttf": "font/ttf", ".wasm": "application/wasm" };

// Routes that draw no canvas, each with the reason. Everything else in src/app must show one.
const NO_CANVAS = {
  index: "the scene menu",
  _layout: "the router layout, not a route",
  "d3-compat": "the probe runner: text results, no canvas",
};

/** Every route file in src/app, as a URL path. */
export function routes(dir = APP_DIR) {
  return readdirSync(dir)
    .filter((file) => file.endsWith(".tsx"))
    .map((file) => file.slice(0, -4))
    .filter((name) => !(name in NO_CANVAS))
    .sort()
    .map((name) => `/${name}`);
}

/** Static server for a single-page export: a path that is not a file gets index.html. */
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
    if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) file = join(root, "index.html");
    res.setHeader("content-type", TYPES[extname(file)] ?? "application/octet-stream");
    res.end(readFileSync(file));
  });
  // Port 0 asks the OS for a free port; tests and gates here must stay out of 8080-8089.
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}

/** The size of the first canvas's wrapper once its route has settled, or undefined when no canvas appeared. */
async function firstCanvasRect(page, url) {
  await page.goto(url, { waitUntil: "load" });
  try {
    await page.waitForSelector("canvas", { timeout: 20_000 });
  } catch {
    return undefined;
  }
  // Give layout one frame pair after mount.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  return page.evaluate(() => {
    const { width, height } = document.querySelector("canvas").parentElement.getBoundingClientRect();
    return { width, height };
  });
}

const failures = (rows) => rows.filter((row) => !row.rect || !(row.rect.width > 0 && row.rect.height > 0));

if (realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let dist = process.argv[2];
  if (!dist) {
    dist = mkdtempSync(join(tmpdir(), "fiber-example-smoke-"));
    execSync(`npx --no-install expo export -p web --output-dir ${dist} --clear`, { cwd: resolve(APP_DIR, "../.."), stdio: "inherit" });
  }
  assert.ok(existsSync(join(dist, "index.html")), `no index.html in ${dist}: pass an \`expo export -p web\` directory`);
  const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((path) => path && existsSync(path));
  assert.ok(executablePath, "web smoke needs Chrome: set CHROME_PATH");

  const server = await serve(dist);
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await puppeteer.launch({ executablePath, headless: true, args: [...(process.env.CI ? ["--no-sandbox"] : []), "--enable-unsafe-webgpu"] });
  const rows = [];
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    for (const route of routes()) {
      rows.push({ route, rect: await firstCanvasRect(page, `${base}${route}`) });
      const { rect } = rows.at(-1);
      console.log(`${rect && rect.width > 0 && rect.height > 0 ? "ok  " : "FAIL"} ${route} ${rect ? `${Math.round(rect.width)}x${Math.round(rect.height)}` : "no canvas"}`);
    }
  } finally {
    await browser.close();
    server.close();
  }
  const bad = failures(rows);
  if (bad.length) {
    console.error(`\nweb smoke: FAILED — ${bad.length} of ${rows.length} routes draw no sized canvas:\n${bad.map((row) => `  ${row.route}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`\nweb smoke: OK — ${rows.length} routes, each with a non-zero canvas`);
}
