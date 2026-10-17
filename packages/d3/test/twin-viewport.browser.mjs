import { startDistServer } from "./dist-server.mjs";
// Standalone scatter viewport gate. Uses the same capture checks as the pixel gate.
// Export the example web app first. No pixel comparison runs in this check.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { captureTwin } from "./twin-viewport.mjs";

const artifacts = process.argv.find((argument) => argument.startsWith("--artifacts="))?.slice(12) ?? "/private/tmp/d13-a-viewport";
await mkdir(artifacts, { recursive: true });
const server = await startDistServer();
let browser;
const timeout = setTimeout(() => { browser?.close(); server.close(); }, 120_000);
try {
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true, args: ["--enable-unsafe-webgpu"] });
  const page = await browser.newPage();
  await page.setViewport({ width: 400, height: 300, deviceScaleFactor: 1 });
  const errors = [], results = [];
  page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
  for (const target of ["svg", "gpu"]) {
    const result = await captureTwin(page, { fixture: "scatterplot", target, url: server.url, width: 400, height: 300 });
    await writeFile(join(artifacts, `scatterplot-${target}.png`), result.png);
    results.push({ target, ...result.viewport });
  }
  const report = { fixture: "scatterplot", nominal: { width: 400, height: 300 }, results, errors, pixelDiffTaken: false };
  await writeFile(join(artifacts, "result.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  clearTimeout(timeout);
  await browser?.close();
  await server.close();
}
