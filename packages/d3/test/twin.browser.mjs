// Browser truth for the d3 SVG/GPU twin harness. It needs a local WebGPU Chrome
// and is intentionally excluded from CI, where no GPU is available.
// Run the example web server first, then:
//   pnpm --filter fiber-example d3-twin-gate -- --url=http://localhost:8081
// Calibration on local Chrome WebGPU: tolerance 128 gives 0 differing pixels
// for circles and 134 for circles-shifted. The frozen 32-pixel limit passes the
// matching render and leaves a 102-pixel margin before the shifted defect.
// Product render: circles 0, shapes 0, groups 0, and circles-shifted 168 pixels.
// Mutation audit: ignoring rx gives shapes 460; ignoring rotate gives groups 9,959.
// Keep these constants frozen.

import { existsSync } from "node:fs";
import puppeteer from "puppeteer-core";
import sharp from "sharp";

const WIDTH = 400;
const HEIGHT = 300;
const CHANNEL_TOLERANCE = 128;
const MAX_DIFFERING_PIXELS = 32;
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
    throw new Error(`expected ${WIDTH}x${HEIGHT} screenshots: ${JSON.stringify({ first: firstRaw.info, second: secondRaw.info })}`);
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
  return { differingPixels, sampledPixels };
}

async function screenshot(page, fixture, target) {
  await page.goto(route(fixture, target), { waitUntil: "domcontentloaded", timeout: 120_000 });
  await page.waitForFunction(() => window.__d3TwinReady === true, { timeout: 120_000 });
  const capture = await page.$("#d3-twin-capture");
  if (!capture) throw new Error("d3 twin capture region is missing");
  return capture.screenshot({ type: "png" });
}

function print(name, result) {
  console.log(`${name}: differing pixels=${result.differingPixels}/${result.sampledPixels}`);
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
  const shapesSvg = await screenshot(page, "shapes", "svg");
  const shapesGpu = await screenshot(page, "shapes", "gpu");
  const groupsSvg = await screenshot(page, "groups", "svg");
  const groupsGpu = await screenshot(page, "groups", "gpu");
  const pathsSvg = await screenshot(page, "paths", "svg");
  const pathsGpu = await screenshot(page, "paths", "gpu");
  const paintOrderSvg = await screenshot(page, "paint-order", "svg");
  const paintOrderGpu = await screenshot(page, "paint-order", "gpu");
  const reversedGpu = await screenshot(page, "paint-order-reversed", "gpu");
  const untransformedGpu = await screenshot(page, "root-untransformed", "gpu");
  const paintOrder = await compare(paintOrderSvg, paintOrderGpu, MASKS);
  const reversed = await compare(paintOrderSvg, reversedGpu, MASKS);
  const untransformed = await compare(paintOrderSvg, untransformedGpu, MASKS);
  const opacityResults = [];
  const exampleResults = [];
  for (const fixture of ["bar-chart", "line-chart", "scatterplot"]) {
    const reference = await screenshot(page, fixture, "svg");
    const actual = await screenshot(page, fixture, "gpu");
    const result = await compare(reference, actual, MASKS);
    exampleResults.push({ fixture, ...result });
    print(`${fixture} svg vs gpu`, result);
  }
  for (const fixture of ["nested-opacity", "element-group-opacity", "transparent-color", "translucent-stroke"]) {
    const reference = await screenshot(page, fixture, "svg");
    const actual = await screenshot(page, fixture, "gpu");
    const result = await compare(reference, actual, MASKS);
    opacityResults.push({ fixture, ...result });
    print(`${fixture} svg vs gpu`, result);
  }
  const matching = await compare(svg, gpu, MASKS);
  const shifted = await compare(svg, shiftedGpu, MASKS);
  const shapes = await compare(shapesSvg, shapesGpu, MASKS);
  const groups = await compare(groupsSvg, groupsGpu, MASKS);
  const paths = await compare(pathsSvg, pathsGpu, MASKS);
  print("circles svg vs gpu", matching);
  print("circles svg vs shifted gpu", shifted);
  print("shapes svg vs gpu", shapes);
  print("groups svg vs gpu", groups);
  print("paths svg vs gpu", paths);
  print("paint-order svg vs gpu", paintOrder);
  print("paint-order svg vs reversed gpu", reversed);
  print("paint-order svg vs untransformed gpu", untransformed);

  if (
    errors.length > 0 ||
    exampleResults.some((result) => result.differingPixels > MAX_DIFFERING_PIXELS) ||
    opacityResults.some((result) => result.differingPixels > MAX_DIFFERING_PIXELS) ||
    matching.differingPixels > MAX_DIFFERING_PIXELS ||
    shapes.differingPixels > MAX_DIFFERING_PIXELS ||
    groups.differingPixels > MAX_DIFFERING_PIXELS ||
    paths.differingPixels > MAX_DIFFERING_PIXELS ||
    paintOrder.differingPixels > MAX_DIFFERING_PIXELS ||
    reversed.differingPixels <= MAX_DIFFERING_PIXELS ||
    untransformed.differingPixels <= MAX_DIFFERING_PIXELS ||
    shifted.differingPixels <= MAX_DIFFERING_PIXELS
  ) {
    throw new Error(JSON.stringify({
      channelTolerance: CHANNEL_TOLERANCE,
      maxDifferingPixels: MAX_DIFFERING_PIXELS,
      opacityResults,
      exampleResults,
      matching,
      shifted,
      shapes,
      groups,
      paths,
      paintOrder,
      reversed,
      untransformed,
      errors,
    }, null, 2));
  }
} finally {
  await browser.close();
}
