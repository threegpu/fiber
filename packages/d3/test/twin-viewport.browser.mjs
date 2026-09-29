// Standalone scatter viewport gate. Uses the same capture checks as the pixel gate.
// Export the example web app first. No pixel comparison runs in this check.
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { captureTwin } from "./twin-viewport.mjs";

const artifacts = process.argv.find((argument) => argument.startsWith("--artifacts="))?.slice(12) ?? "/private/tmp/d13-a-viewport";
const dist = fileURLToPath(new URL("../../../apps/example/dist/", import.meta.url));
const types = { ".js": "application/javascript", ".png": "image/png", ".json": "application/json", ".html": "text/html" };
await mkdir(artifacts, { recursive: true });
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  try {
    let data;
    try { data = await readFile(join(dist, path)); } catch { data = await readFile(join(dist, "index.html")); }
    response.setHeader("Content-Type", types[extname(path)] ?? "text/html");
    response.end(data);
  } catch (error) { response.statusCode = 500; response.end(String(error)); }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let browser;
const timeout = setTimeout(() => { browser?.close(); server.close(); }, 120_000);
try {
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true, args: ["--enable-unsafe-webgpu"] });
  const page = await browser.newPage();
  await page.setViewport({ width: 400, height: 300, deviceScaleFactor: 1 });
  const errors = [], results = [];
  page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
  for (const target of ["svg", "gpu"]) {
    const result = await captureTwin(page, { fixture: "scatterplot", target, url: `http://127.0.0.1:${server.address().port}`, width: 400, height: 300 });
    await writeFile(join(artifacts, `scatterplot-${target}.png`), result.png);
    results.push({ target, ...result.viewport });
  }
  const report = { fixture: "scatterplot", nominal: { width: 400, height: 300 }, results, errors, pixelDiffTaken: false };
  await writeFile(join(artifacts, "result.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  clearTimeout(timeout);
  await browser?.close();
  await new Promise((done) => server.close(done));
}
