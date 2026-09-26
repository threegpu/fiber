// Browser truth for the d3 SVG/GPU twin harness. It needs a local WebGPU Chrome
// and is intentionally excluded from CI, where no GPU is available.
// Run the example web server first, then:
//   pnpm --filter fiber-example d3-twin-gate -- --url=http://localhost:8081
// Calibration on local Chrome WebGPU: with a per-channel tolerance of 16,
// circles is 432/120000 (0.0036) and circles-shifted is 627/120000 (0.005225).
// 0.0045 sits between them and is frozen here before later drawing work.

import { existsSync } from "node:fs";
import puppeteer from "puppeteer-core";
import sharp from "sharp";

const WIDTH = 400;
const HEIGHT = 300;
const CHANNEL_TOLERANCE = 16;
const MAX_DIFFERING_RATIO = 0.0045;
const MASKS = [];

const chromeCandidates = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium-browser",
  "/usr/bin/chromium",
].filter(Boolean);
const executablePath = chromeCandidates.find((candidate) => existsSync(candidate));
if (!executablePath) throw new Error("no Chrome found — set CHROME_PATH for the d3 twin gate");

const option = (name) => {
  const prefix = `--${name}=`;
  return process.argv.slice(2).find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
};
const url = option("url") ?? "http://localhost:8081";

function route(fixture, target) {
  return `${url}/d3-twin?fixture=${fixture}&target=${target}`;
}

function masked(x, y, masks) {
  return masks.some((mask) => x >= mask.x && x < mask.x + mask.width && y >= mask.y && y < mask.y + mask.height);
}

async function compare(first, second, masks = []) {
  const [firstRaw, secondRaw] = await Promise.all([
    sharp(first).removeAlpha().raw().toBuffer({ resolveWithObject: true }),
    sharp(second).removeAlpha().raw().toBuffer({ resolveWithObject: true }),
  ]);
  const { width, height, channels } = firstRaw.info;
  if (width !== WIDTH || height !== HEIGHT || secondRaw.info.width !== WIDTH || secondRaw.info.height !== HEIGHT) {
    throw new Error(`expected ${WIDTH}x${HEIGHT} screenshots`);
  }
  let differingPixels = 0;
  let sampledPixels = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (masked(x, y, masks)) continue;
      const offset = (y * width + x) * channels;
      const differs = Array.from({ length: channels }, (_, channel) =>
        Math.abs(firstRaw.data[offset + channel] - secondRaw.data[offset + channel]) > CHANNEL_TOLERANCE,
      ).some(Boolean);
      if (differs) differingPixels++;
      sampledPixels++;
    }
  }
  return { differingPixels, sampledPixels, ratio: differingPixels / sampledPixels };
}

async function screenshot(page, fixture, target) {
  await page.goto(route(fixture, target), { waitUntil: "domcontentloaded", timeout: 120_000 });
  await page.waitForFunction(() => window.__d3TwinReady === true, { timeout: 120_000 });
  const capture = await page.$("#d3-twin-capture");
  if (!capture) throw new Error("d3 twin capture region is missing");
  return capture.screenshot({ type: "png" });
}

function print(name, result) {
  console.log(`${name}: differing pixels=${result.differingPixels}/${result.sampledPixels} ratio=${result.ratio}`);
}

const browser = await puppeteer.launch({
  executablePath,
  headless: true,
  args: ["--enable-unsafe-webgpu"],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: WIDTH, height: HEIGHT, deviceScaleFactor: 1 });
  page.setDefaultTimeout(120_000);
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.stack ?? error.message));

  const svg = await screenshot(page, "circles", "svg");
  const gpu = await screenshot(page, "circles", "gpu");
  const shiftedGpu = await screenshot(page, "circles-shifted", "gpu");
  const matching = await compare(svg, gpu, MASKS);
  const shifted = await compare(svg, shiftedGpu, MASKS);
  print("circles svg vs gpu", matching);
  print("circles svg vs shifted gpu", shifted);

  if (errors.length > 0 || matching.ratio > MAX_DIFFERING_RATIO || shifted.ratio <= MAX_DIFFERING_RATIO) {
    throw new Error(JSON.stringify({
      channelTolerance: CHANNEL_TOLERANCE,
      maxDifferingRatio: MAX_DIFFERING_RATIO,
      matching,
      shifted,
      errors,
    }, null, 2));
  }
} finally {
  await browser.close();
}
