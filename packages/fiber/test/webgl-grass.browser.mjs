// Compile and draw the classic MeshStandardMaterial grass path in a real
// WebGLRenderer. Source and node tests cannot detect broken onBeforeCompile
// GLSL, so this browser gate is part of the material contract.

import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import puppeteer from "puppeteer-core";

const testDir = dirname(fileURLToPath(import.meta.url));
const chromeCandidates = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium-browser",
  "/usr/bin/chromium",
].filter(Boolean);
const executablePath = chromeCandidates.find((candidate) => existsSync(candidate));
if (!executablePath) {
  throw new Error("no Chrome found — set CHROME_PATH for the WebGL foliage gate");
}

const webglBuilt = await build({
  entryPoints: [join(testDir, "webgl-grass.browser-entry.ts")],
  bundle: true,
  format: "iife",
  platform: "browser",
  write: false,
});
const webgpuBuilt = await build({
  entryPoints: [join(testDir, "webgpu-foliage.browser-entry.ts")],
  bundle: true,
  format: "iife",
  platform: "browser",
  write: false,
});
const webglBundle = webglBuilt.outputFiles[0].contents;
const webgpuBundle = webgpuBuilt.outputFiles[0].contents;
const html = Buffer.from(
  '<!doctype html><html><head><link rel="icon" href="data:,"></head>' +
    '<body style="margin:0"><canvas width="256" height="256"></canvas>' +
    '<script src="/bundle.js"></script></body></html>',
);

const server = createServer((request, response) => {
  if (request.url === "/bundle.js") {
    response.writeHead(200, { "content-type": "text/javascript" });
    response.end(webglBundle);
    return;
  }
  if (request.url === "/webgpu.js") {
    response.writeHead(200, { "content-type": "text/javascript" });
    response.end(webgpuBundle);
    return;
  }
  if (request.url === "/webgpu") {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(Buffer.from(
      '<!doctype html><html><head><link rel="icon" href="data:,"></head>' +
        '<body><canvas width="64" height="64"></canvas>' +
        '<script src="/webgpu.js"></script></body></html>',
    ));
    return;
  }
  response.writeHead(200, { "content-type": "text/html" });
  response.end(html);
});
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});

let browser;
try {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("test server has no TCP port");
  browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: [
      ...(process.env.CI ? ["--no-sandbox"] : []),
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--enable-unsafe-webgpu",
    ],
  });
  const page = await browser.newPage();
  page.setDefaultNavigationTimeout(60_000);
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
  await page.goto(`http://127.0.0.1:${address.port}/`, { waitUntil: "networkidle0" });
  await page.waitForFunction(() => window.webglGrassResult !== undefined);
  const result = await page.evaluate(() => window.webglGrassResult);
  await page.close();

  if (!result?.ok || result.programs !== 2 || errors.length > 0) {
    throw new Error(JSON.stringify({ result, errors }, null, 2));
  }
  console.log(
    `webgl foliage gate: OK — ${result.programs} compiled programs, ` +
      `${result.drawnPixels} visible pixels, ` +
      `${result.textureChangedPixels} texture-changed pixels, ` +
      `${result.grassInstanceMismatchPixels} grass-instance mismatches, ` +
      `${result.singleLightDelta}/${result.dualLightDelta} single/dual-light delta, ` +
      `${result.canopyDrawnPixels} canopy pixels, ` +
      `${result.canopyChangedPixels} canopy-changed pixels, ` +
      `${result.canopyInstanceMismatchPixels} transformed-instance mismatches, ` +
      `zero browser errors`,
  );

  const webgpuPage = await browser.newPage();
  webgpuPage.setDefaultNavigationTimeout(60_000);
  webgpuPage.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  webgpuPage.on("pageerror", (error) => errors.push(error.stack ?? error.message));
  await webgpuPage.goto(`http://127.0.0.1:${address.port}/webgpu`, {
    waitUntil: "networkidle0",
  });
  await webgpuPage.waitForFunction(() => window.webgpuFoliageResult !== undefined);
  const webgpuResult = await webgpuPage.evaluate(() => window.webgpuFoliageResult);
  await webgpuPage.close();
  if (
    !webgpuResult?.ok ||
    webgpuResult.capacity !== 12_000 ||
    webgpuResult.planet !== true ||
    errors.length > 0
  ) {
    throw new Error(JSON.stringify({ webgpuResult, errors }, null, 2));
  }
  console.log(
    `webgpu foliage gate: OK — grass, canopy, and GPU planet compiled at ` +
      `${webgpuResult.capacity} instance capacity, zero browser errors`,
  );
} finally {
  await browser?.close().catch(() => {});
  await new Promise((resolve) => server.close(resolve));
}
