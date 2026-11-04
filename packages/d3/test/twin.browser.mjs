// Browser truth for the d3 SVG/GPU twin harness. It needs a local WebGPU Chrome
// and is intentionally excluded from CI, where no GPU is available.
// Export the example first (`expo export -p web` in apps/example). By default the gate
// serves that dist on an OS-assigned port; pass --url=<dev server> to test a live server.
//   pnpm --filter fiber-example d3-twin-gate
// Calibration on local Chrome WebGPU: tolerance 128 gives 0 differing pixels
// for circles and 134 for circles-shifted. The frozen 32-pixel limit passes the
// matching render and leaves a 102-pixel margin before the shifted defect.
// Product render: circles 0, shapes 0, groups 0, and circles-shifted 168 pixels.
// Mutation audit: ignoring rx gives shapes 460; ignoring rotate gives groups 9,959.
// Keep these constants frozen.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import { captureTwin } from "./twin-viewport.mjs";
import { textMasks, masked } from "./twin-text-masks.mjs";
import { startDistServer } from "./dist-server.mjs";
import { INK_THRESHOLD, inkBox, edgeDifference } from "./text-bounds.mjs";

const WIDTH = 400;
const HEIGHT = 300;
const CHANNEL_TOLERANCE = 128;
const MAX_DIFFERING_PIXELS = 32;
// Ratified D13 full-chart text contract: ticks, axis titles, and annotations.
// D11's isolated glyph-run gate retains its separate 2px edge tolerance.
const IN_CONTEXT_CHART_TEXT_EDGE_TOLERANCE = 12;
// Frozen from measurement on the three canonical charts (per-label 0.524-1.841, per-chart
// 0.915-1.016, largest mask 252 px, total mask area 1.90% of the canvas). They catch blank,
// doubled or wrongly sized text inside a mask, which the edge tolerance cannot see.
const INK_MASS_LABEL_BAND = [0.4, 2.2];
const INK_MASS_CHART_BAND = [0.85, 1.18];
const MASK_CAPS = { singlePixels: 300, totalFraction: 0.02 };

function inkGuardFailures(rows, masks, expectedLabels) {
  const failures = [];
  if (masks.length !== expectedLabels) failures.push(`mask count ${masks.length} != text count ${expectedLabels}`);
  masks.forEach((mask, i) => { if (mask.width * mask.height > MASK_CAPS.singlePixels) failures.push(`mask ${i} covers ${mask.width * mask.height} px`); });
  const total = masks.reduce((sum, mask) => sum + mask.width * mask.height, 0);
  if (total > MASK_CAPS.totalFraction * WIDTH * HEIGHT) failures.push(`masks cover ${total} px`);
  rows.forEach((row) => {
    if (!(row.svgMass > 0)) return;
    const ratio = row.gpuMass / row.svgMass;
    if (!(ratio >= INK_MASS_LABEL_BAND[0] && ratio <= INK_MASS_LABEL_BAND[1])) failures.push(`label ${row.label} ink ratio ${ratio.toFixed(3)}`);
  });
  const svgTotal = rows.reduce((sum, row) => sum + row.svgMass, 0), gpuTotal = rows.reduce((sum, row) => sum + row.gpuMass, 0);
  const aggregate = gpuTotal / svgTotal;
  if (!(aggregate >= INK_MASS_CHART_BAND[0] && aggregate <= INK_MASS_CHART_BAND[1])) failures.push(`chart ink ratio ${aggregate.toFixed(3)}`);
  return failures;
}

function measuredTextStatus(actual, expected) {
  if (!actual || !expected) return { status: "unmeasurable-at-ink-threshold", max: null, passed: null };
  const max = edgeDifference(actual, expected);
  const passed = max <= IN_CONTEXT_CHART_TEXT_EDGE_TOLERANCE;
  return { status: passed ? "pass" : "edge-mismatch", max, passed };
}

function textToleranceMutation(boxes, fixture) {
  const index = boxes.findIndex((box) => box.axisIndex !== null && box.actual && box.expected);
  assert.ok(index >= 0, `${fixture}: no measurable tick for tolerance mutation`);
  const { actual } = boxes[index];
  const shifted = (drift) => Object.fromEntries(Object.entries(actual).map(([edge, value]) => [edge, value + drift]));
  const boundary = measuredTextStatus(actual, shifted(12));
  const mutant = measuredTextStatus(actual, shifted(13));
  assert.equal(boundary.passed, true, `${fixture}: 12px boundary failed`);
  assert.equal(mutant.max, 13);
  assert.equal(mutant.passed, false, `${fixture}: 13px tick drift survived`);
  const unmeasurable = measuredTextStatus(actual, null);
  assert.equal(unmeasurable.passed, null, `${fixture}: unmeasurable label counted as a pass`);
  return { index, label: boxes[index].label, axisIndex: boxes[index].axisIndex, tickIndex: boxes[index].tickIndex,
    boundary, mutant, unmeasurable, restored: true };
}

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
const distServer = option("url") ? null : await startDistServer();
const url = option("url") ?? distServer.url;
const artifacts = option("artifacts") ?? "/private/tmp/d13-f-twin";
mkdirSync(artifacts, { recursive: true });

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
  const { png } = await captureTwin(page, { fixture, target, url, width: WIDTH, height: HEIGHT });
  return png;
}

// Diagnostic only: distinguish absent labels from rendered pixels that never
// cross D11's frozen 50%-black threshold. These pixels cannot pass the ink gate.
function regionPaint(data, region) {
  let darkestChannel = 255, paintedPixels = 0;
  for (let y = Math.max(0, Math.floor(region[1])); y < Math.min(HEIGHT, Math.ceil(region[3])); y++) {
    for (let x = Math.max(0, Math.floor(region[0])); x < Math.min(WIDTH, Math.ceil(region[2])); x++) {
      if (x < region[0] || x >= region[2] || y < region[1] || y >= region[3]) continue;
      const offset = (y * WIDTH + x) * 4;
      const channel = Math.max(data[offset], data[offset + 1], data[offset + 2]);
      darkestChannel = Math.min(darkestChannel, channel);
      if (channel < 255) paintedPixels++;
    }
  }
  return { darkestChannel, paintedPixels };
}

function swappedTickPositionMutation(boxes, fixture) {
  const first = boxes.findIndex((box, index) => {
    const next = boxes[index + 1];
    return next && box.axisIndex !== null && next.axisIndex === box.axisIndex && next.tickIndex === box.tickIndex + 1 &&
      box.expected && box.actual && next.expected && next.actual;
  });
  assert.ok(first >= 0, `${fixture}: no measurable adjacent ticks for position mutation`);
  const indices = [first, first + 1];
  const mutated = boxes.map((box, index) => ({ ...box,
    expected: index === first ? boxes[first + 1].expected : index === first + 1 ? boxes[first].expected : box.expected }));
  const changed = mutated.flatMap((box, index) => edgeDifference(box.actual, box.expected) !== edgeDifference(boxes[index].actual, boxes[index].expected) ? [index] : []);
  assert.deepEqual(changed, indices, `${fixture}: swapped-position mutation changed unrelated labels`);
  const drifts = indices.map((index) => edgeDifference(mutated[index].actual, mutated[index].expected));
  assert.ok(drifts.every((drift) => drift > 10), `${fixture}: adjacent expected-position swap survived`);
  // Mutated boxes are a copy; baseline positions and the canonical result stay intact.
  assert.deepEqual(boxes.map((box) => box.expected), mutated.map((box, index) =>
    index === first ? mutated[first + 1].expected : index === first + 1 ? mutated[first].expected : box.expected));
  return { indices, labels: indices.map((index) => boxes[index].label), axisIndex: boxes[first].axisIndex,
    tickIndices: indices.map((index) => boxes[index].tickIndex), drifts, changedIndices: changed, restored: true };
}

async function canonicalProof(page, fixture) {
  const capture = (target, layer = "all") => captureTwin(page, { fixture, target, layer, url, width: WIDTH, height: HEIGHT });
  const reference = await capture("svg"), actual = await capture("gpu");
  const fontProof = reference.fontProof;
  assert.ok(fontProof?.faces.every((face) => face.status === "loaded"), `${fixture}: paired reference fonts not loaded`);
  assert.ok(fontProof.textFamilies.length > 0 && fontProof.textFamilies.every((family) => family === fontProof.family), `${fixture}: reference text family not applied`);
  const masks = textMasks(reference.textBounds, actual.textBounds);
  assert.ok(masks.length > 0, `${fixture}: missing text bounds`);
  const unmasked = await compare(reference.png, actual.png);
  const result = await compare(reference.png, actual.png, masks);
  const geometryReference = await capture("svg", "geometry"), geometryActual = await capture("gpu", "geometry");
  // Check the whole geometry layer without masks, including geometry under labels.
  const geometry = await compare(geometryReference.png, geometryActual.png);
  const textReference = await capture("svg", "text"), textActual = await capture("gpu", "text");
  const textResidual = await compare(textReference.png, textActual.png, masks);
  const [svgInk, gpuInk] = await Promise.all([textReference, textActual].map(({ png }) => sharp(png).ensureAlpha().raw().toBuffer()));
  const boxes = masks.map((mask, i) => {
    const region = [mask.x - 1, mask.y - 1, mask.x + mask.width + 1, mask.y + mask.height + 1];
    const expected = inkBox(svgInk, WIDTH, 1, region), actual = inkBox(gpuInk, WIDTH, 1, region);
    const { text: label, domIndex, axisIndex, tickIndex } = reference.textBounds[i];
    const expectedPaint = regionPaint(svgInk, region), actualPaint = regionPaint(gpuInk, region);
    return { label, domIndex, axisIndex, tickIndex, expected, actual, expectedPaint, actualPaint,
      ...measuredTextStatus(actual, expected) };
  });
  // Ink mass: summed coverage (255 - darkest channel) per label region, SVG vs GPU.
  const coverage = (data, region) => {
    let sum = 0;
    for (let y = Math.max(0, Math.floor(region[1])); y < Math.min(HEIGHT, Math.ceil(region[3])); y++) for (let x = Math.max(0, Math.floor(region[0])); x < Math.min(WIDTH, Math.ceil(region[2])); x++) {
      const o = (y * WIDTH + x) * 4; sum += (255 - Math.max(data[o], data[o + 1], data[o + 2])) * (data[o + 3] / 255) / 255;
    }
    return sum;
  };
  const inkMass = masks.map((mask, i) => {
    const region = [mask.x - 1, mask.y - 1, mask.x + mask.width + 1, mask.y + mask.height + 1];
    const svgMass = coverage(svgInk, region), gpuMass = coverage(gpuInk, region);
    return { label: reference.textBounds[i].text, svgMass, gpuMass, ratio: svgMass > 0 ? gpuMass / svgMass : null };
  });
  const labelCount = reference.textBounds.length;
  const guard = inkGuardFailures(inkMass, masks, labelCount);
  assert.deepEqual(guard, [], `${fixture}: ink-mass guard`);
  const guardMutations = {
    blankLabel: inkGuardFailures(inkMass.map((row, i) => i === 0 ? { ...row, gpuMass: 0 } : row), masks, labelCount),
    doubledText: inkGuardFailures(inkMass.map((row, i) => i === 0 ? { ...row, gpuMass: row.svgMass * 2.5 } : row), masks, labelCount),
    allTextThin: inkGuardFailures(inkMass.map((row) => ({ ...row, gpuMass: row.gpuMass * 0.7 })), masks, labelCount),
    inflatedMask: inkGuardFailures(inkMass, masks.map((mask, i) => i === 0 ? { ...mask, width: mask.width + 40, height: mask.height + 20 } : mask), labelCount),
    droppedMask: inkGuardFailures(inkMass, masks.slice(1), labelCount),
  };
  for (const [name, failures] of Object.entries(guardMutations)) assert.ok(failures.length > 0, `${fixture}: ink guard mutation ${name} survived`);
  if (process.env.D3_INK_MASS_REPORT) console.log(`${fixture} ink-mass ratios: ${JSON.stringify(inkMass.map((row) => [row.label, +row.svgMass.toFixed(2), +row.gpuMass.toFixed(2), row.ratio && +row.ratio.toFixed(3)]))}`);
  const swappedTickPositions = swappedTickPositionMutation(boxes, fixture);
  const textTolerance = textToleranceMutation(boxes, fixture);
  // A missing/misplaced mask must leave text pixels in the pixel gate, even when
  // that count happens to fall below the frozen 32-pixel product threshold.
  const wrongMask = await compare(textReference.png, textActual.png, masks.map((mask) => ({ ...mask, x: mask.x + WIDTH })));
  const missingMask = await compare(textReference.png, textActual.png);
  assert.ok(missingMask.differingPixels > 0 && wrongMask.differingPixels > 0, `${fixture}: mask mutations survived`);
  // A defect outside the masks must still be detected by the real comparator.
  const mutation = await sharp(actual.png).removeAlpha().raw().toBuffer();
  const svgPixels = await sharp(reference.png).removeAlpha().raw().toBuffer();
  let injected = 0;
  for (let y = 0; y < HEIGHT && injected < 33; y++) for (let x = 0; x < WIDTH && injected < 33; x++) {
    if (masked(x, y, masks)) continue;
    const offset = (y * WIDTH + x) * 3;
    mutation[offset] = svgPixels[offset] > 127 ? 0 : 255;
    injected++;
  }
  const mutant = await sharp(mutation, { raw: { width: WIDTH, height: HEIGHT, channels: 3 } }).png().toBuffer();
  const outsideMaskMutation = await compare(reference.png, mutant, masks);
  assert.ok(outsideMaskMutation.differingPixels > MAX_DIFFERING_PIXELS, `${fixture}: outside-mask geometry mutation survived`);
  for (const [name, row] of [["svg", reference], ["gpu", actual], ["geometry-svg", geometryReference], ["geometry-gpu", geometryActual], ["text-svg", textReference], ["text-gpu", textActual]]) writeFileSync(join(artifacts, `${fixture}-${name}.png`), row.png);
  const proof = { fixture, ...result, fontProof, unmasked, geometry, textResidual, masks, svgBounds: reference.textBounds, gpuBounds: actual.textBounds, boxes,
    maxMeasuredTextEdgeDifference: Math.max(...boxes.filter((box) => box.max !== null).map((box) => box.max)),
    missingInkBoxes: boxes.filter((box) => !box.actual || !box.expected).length,
    pairing: "same-axis/tick/DOM-index; text-content-assertion-only", unmatchedTextIdentities: 0,
    measuredFailedLabels: boxes.filter((box) => box.status === "edge-mismatch").length,
    failedLabels: boxes.filter((box) => box.passed === false).length,
    measuredLabels: boxes.filter((box) => box.max !== null).length,
    passedLabels: boxes.filter((box) => box.passed === true).length,
    unmeasurableLabels: boxes.filter((box) => box.status === "unmeasurable-at-ink-threshold").length,
    nullExpectedWithRenderedPixels: boxes.filter((box) => !box.expected && box.expectedPaint.paintedPixels > 0).length,
    nullActualWithRenderedPixels: boxes.filter((box) => !box.actual && box.actualPaint.paintedPixels > 0).length,
    inkThreshold: INK_THRESHOLD,
    textBboxPassed: boxes.filter((box) => box.max !== null).every((box) => box.passed),
    textEdgeTolerance: IN_CONTEXT_CHART_TEXT_EDGE_TOLERANCE,
    textToleranceScope: "canonical-full-chart-text: ticks, axis titles, and annotations; unmeasurable labels excluded",
    inkMass, inkGuard: { labelBand: INK_MASS_LABEL_BAND, chartBand: INK_MASS_CHART_BAND, maskCaps: MASK_CAPS, failures: guard },
    mutations: { missingMask, wrongMask, outsideMaskMutation, swappedTickPositions, textTolerance, guardMutations } };
  writeFileSync(join(artifacts, `${fixture}.json`), JSON.stringify(proof, null, 2));
  assert.equal(textResidual.differingPixels, 0, `${fixture}: text pixels escaped masks`);
  assert.equal(geometry.differingPixels, 0, `${fixture}: geometry regressed`);
  print(`${fixture} svg vs gpu (non-text)`, result);
  assert.ok(proof.measuredLabels > 0, `${fixture}: no measurable text labels`);
  // A label the SVG inks but the GPU leaves blank must fail, not drop out as "unmeasurable".
  const blankGpu = (rows) => rows.filter((box) => box.expected && !box.actual);
  assert.deepEqual(blankGpu(boxes).map((box) => box.label), [], `${fixture}: GPU labels blank where SVG has ink`);
  const blankMutation = blankGpu(boxes.map((box, i) => i === boxes.findIndex((row) => row.actual && row.expected) ? { ...box, actual: null } : box));
  assert.equal(blankMutation.length, 1, `${fixture}: blank-GPU-label mutation survived`);
  console.log(`${fixture} text boxes: measured=${proof.measuredLabels}, excluded=${proof.unmeasurableLabels}, max measured edge difference=${proof.maxMeasuredTextEdgeDifference}, <=${IN_CONTEXT_CHART_TEXT_EDGE_TOLERANCE}px passed=${proof.textBboxPassed}`);
  return proof;
}

function print(name, result) {
  console.log(`${name}: differing pixels=${result.differingPixels}/${result.sampledPixels}`);
}

async function fontLoadMutation(page, fixture, source) {
  let intercepted = 0;
  const intercept = (request) => {
    if (request.url().includes(source) && request.url().endsWith(".ttf")) {
      intercepted++;
      void request.respond({ status: 200, contentType: "font/ttf", body: "missing font" });
    } else void request.continue();
  };
  await page.setRequestInterception(true);
  page.on("request", intercept);
  try {
    await assert.rejects(() => captureTwin(page, { fixture, target: "svg", url, width: WIDTH, height: HEIGHT }), /source bytes differ from the pinned atlas source/);
    assert.ok(intercepted > 0, `${fixture}: font mutation did not run`);
    assert.equal(await page.evaluate(() => window.__d3TwinReady), false, `${fixture}: missing font became capture-ready`);
    return { fixture, source, intercepted, rejected: true, captureReady: false };
  } finally {
    page.off("request", intercept);
    await page.setRequestInterception(false);
  }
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

  if (option("fixtures") === "examples") {
    const results = [];
    for (const fixture of ["bar-chart", "line-chart", "scatterplot"]) results.push(await canonicalProof(page, fixture));
    const fontLoadMutations = [await fontLoadMutation(page, "bar-chart", "Roboto-Regular"), await fontLoadMutation(page, "scatterplot", "NotoSansSymbols-Regular")];
    writeFileSync(join(artifacts, "result.json"), JSON.stringify({ channelTolerance: CHANNEL_TOLERANCE, maxDifferingPixels: MAX_DIFFERING_PIXELS, results, fontLoadMutations, errors }, null, 2));
    assert.deepEqual(errors, []);
    assert.ok(results.every((row) => row.differingPixels === 0), "Canonical non-text parity failed");
    assert.ok(results.every((row) => row.textBboxPassed), "Canonical in-situ text bbox gap; inspect per-label evidence in result.json");
  } else {

  const barGridReference = await captureTwin(page, { fixture: "bar-grid-at-rest", target: "svg", url, width: WIDTH, height: HEIGHT });
  const barGridSvg = barGridReference.png;
  assert.equal(await page.$$eval("#d3-twin-capture svg rect", (rects) => rects.length), 48, "bar-grid-at-rest must draw all 12 months x 4 regions");
  const barGridActual = await captureTwin(page, { fixture: "bar-grid-at-rest", target: "gpu", url, width: WIDTH, height: HEIGHT });
  const barGridGpu = barGridActual.png;
  const barGrid = await compare(barGridSvg, barGridGpu);
  // The final four GPU labels belong to the collapsed depth axis, omitted by the SVG reference.
  const barGridOutsideText = await compare(barGridSvg, barGridGpu,
    textMasks(barGridReference.textBounds, barGridActual.textBounds.slice(0, barGridReference.textBounds.length)));
  print("bar-grid-at-rest svg vs gpu", barGrid);
  print("bar-grid-at-rest outside text (diagnostic only)", barGridOutsideText);
  writeFileSync(join(artifacts, "bar-grid-at-rest.json"), JSON.stringify({ ...barGrid, outsideText: barGridOutsideText }, null, 2));
  writeFileSync(join(artifacts, "bar-grid-at-rest-svg.png"), barGridSvg);
  writeFileSync(join(artifacts, "bar-grid-at-rest-gpu.png"), barGridGpu);

  const svg = await screenshot(page, "circles", "svg");
  const gpu = await screenshot(page, "circles", "gpu");
  const shiftedGpu = await screenshot(page, "circles-shifted", "gpu");
  const shapesSvg = await screenshot(page, "shapes", "svg");
  const shapesGpu = await screenshot(page, "shapes", "gpu");
  const depthAtRestSvg = await screenshot(page, "depth-at-rest", "svg");
  const depthAtRestGpu = await screenshot(page, "depth-at-rest", "gpu");
  const boxesAtRestSvg = await screenshot(page, "boxes-at-rest", "svg");
  const boxesAtRestGpu = await screenshot(page, "boxes-at-rest", "gpu");
  const linesAtRestSvg = await screenshot(page, "lines-at-rest", "svg");
  const linesAtRestGpu = await screenshot(page, "lines-at-rest", "gpu");
  const depthAxisSvg = await screenshot(page, "depth-axis-at-rest", "svg");
  const depthAxisGpu = await screenshot(page, "depth-axis-at-rest", "gpu");
  const groupsSvg = await screenshot(page, "groups", "svg");
  const groupsGpu = await screenshot(page, "groups", "gpu");
  const pathsSvg = await screenshot(page, "paths", "svg");
  const pathsGpu = await screenshot(page, "paths", "gpu");
  const paintOrderSvg = await screenshot(page, "paint-order", "svg");
  const paintOrderGpu = await screenshot(page, "paint-order", "gpu");
  const reversedGpu = await screenshot(page, "paint-order-reversed", "gpu");
  const untransformedGpu = await screenshot(page, "root-untransformed", "gpu");
  const capture = (fixture, target) => captureTwin(page, { fixture, target, url, width: WIDTH, height: HEIGHT });
  const overlapSvg = await capture("text-translucent", "svg"), overlapGpu = await capture("text-translucent", "gpu");
  const overlapReversed = await capture("text-translucent-reversed", "gpu");
  for (const [name, row] of [["svg", overlapSvg], ["gpu", overlapGpu], ["reversed-gpu", overlapReversed]]) writeFileSync(join(artifacts, `text-translucent-${name}.png`), row.png);
  const overlapMasks = textMasks(overlapSvg.textBounds, overlapGpu.textBounds);
  assert.ok(overlapMasks.length === 1, `text-translucent: expected one label, got ${overlapMasks.length} (svg ${overlapSvg.textBounds.length}, gpu ${overlapGpu.textBounds.length})`);
  const textOverTranslucent = await compare(overlapSvg.png, overlapGpu.png, overlapMasks);
  const textOverReversed = await compare(overlapSvg.png, overlapReversed.png, overlapMasks);
  // Text must stay dark on top of the bar: a bar drawn over it tints ink above the threshold.
  const inkPixels = async (png) => {
    const data = await sharp(png).removeAlpha().raw().toBuffer(); let count = 0;
    for (let y = overlapMasks[0].y; y < overlapMasks[0].y + overlapMasks[0].height; y++) for (let x = overlapMasks[0].x; x < overlapMasks[0].x + overlapMasks[0].width; x++) {
      const o = (y * WIDTH + x) * 3; if (Math.max(data[o], data[o + 1], data[o + 2]) < 80) count++;
    }
    return count;
  };
  const [svgInk, gpuInk] = [await inkPixels(overlapSvg.png), await inkPixels(overlapGpu.png)];
  // Reversed order puts the label under the bar; its ink must fall out of the dark range.
  const reversedInk = await inkPixels(overlapReversed.png);
  const textOverInk = { svgInk, gpuInk, reversedInk, passed: svgInk > 0 && gpuInk >= svgInk * 0.5 && reversedInk < svgInk * 0.5 };
  print("text-translucent svg vs gpu (outside label)", textOverTranslucent);
  print("text-translucent svg vs reversed gpu (outside label)", textOverReversed);
  console.log(`text-translucent dark ink pixels: svg=${svgInk} gpu=${gpuInk} reversed=${reversedInk} passed=${textOverInk.passed}`);
  writeFileSync(join(artifacts, "text-translucent.json"), JSON.stringify({ textOverTranslucent, textOverReversed, textOverInk, masks: overlapMasks }, null, 2));
  const paintOrder = await compare(paintOrderSvg, paintOrderGpu);
  const reversed = await compare(paintOrderSvg, reversedGpu);
  const untransformed = await compare(paintOrderSvg, untransformedGpu);
  const opacityResults = [];
  const exampleResults = [];
  for (const fixture of ["bar-chart", "line-chart", "scatterplot"]) {
    const result = await canonicalProof(page, fixture);
    exampleResults.push({ fixture, ...result });
    print(`${fixture} svg vs gpu`, result);
  }
  for (const fixture of ["nested-opacity", "element-group-opacity", "transparent-color", "translucent-stroke"]) {
    const reference = await screenshot(page, fixture, "svg");
    const actual = await screenshot(page, fixture, "gpu");
    const result = await compare(reference, actual);
    opacityResults.push({ fixture, ...result });
    print(`${fixture} svg vs gpu`, result);
  }
  const matching = await compare(svg, gpu);
  const shifted = await compare(svg, shiftedGpu);
  const shapes = await compare(shapesSvg, shapesGpu);
  const depthAtRest = await compare(depthAtRestSvg, depthAtRestGpu);
  const boxesAtRest = await compare(boxesAtRestSvg, boxesAtRestGpu);
  const linesAtRest = await compare(linesAtRestSvg, linesAtRestGpu);
  const depthAxis = await compare(depthAxisSvg, depthAxisGpu);
  const groups = await compare(groupsSvg, groupsGpu);
  const paths = await compare(pathsSvg, pathsGpu);
  print("circles svg vs gpu", matching);
  print("circles svg vs shifted gpu", shifted);
  print("shapes svg vs gpu", shapes);
  print("depth-at-rest svg vs gpu", depthAtRest);
  print("boxes-at-rest svg vs gpu", boxesAtRest);
  print("lines-at-rest svg vs gpu", linesAtRest);
  print("depth-axis-at-rest svg vs gpu", depthAxis);
  print("groups svg vs gpu", groups);
  print("paths svg vs gpu", paths);
  print("paint-order svg vs gpu", paintOrder);
  print("paint-order svg vs reversed gpu", reversed);
  print("paint-order svg vs untransformed gpu", untransformed);
  writeFileSync(join(artifacts, "result.json"), JSON.stringify({ channelTolerance: CHANNEL_TOLERANCE, maxDifferingPixels: MAX_DIFFERING_PIXELS,
    results: exampleResults, opacityResults, barGrid, matching, shifted, shapes, depthAtRest, boxesAtRest, linesAtRest, depthAxis, groups, paths, paintOrder, reversed, untransformed, errors }, null, 2));

  if (
    errors.length > 0 ||
    barGrid.differingPixels > MAX_DIFFERING_PIXELS ||
    exampleResults.some((result) => result.differingPixels > MAX_DIFFERING_PIXELS || !result.textBboxPassed) ||
    opacityResults.some((result) => result.differingPixels > MAX_DIFFERING_PIXELS) ||
    matching.differingPixels > MAX_DIFFERING_PIXELS ||
    shapes.differingPixels > MAX_DIFFERING_PIXELS ||
    depthAtRest.differingPixels > MAX_DIFFERING_PIXELS ||
    boxesAtRest.differingPixels > MAX_DIFFERING_PIXELS ||
    linesAtRest.differingPixels > MAX_DIFFERING_PIXELS ||
    depthAxis.differingPixels > MAX_DIFFERING_PIXELS ||
    groups.differingPixels > MAX_DIFFERING_PIXELS ||
    paths.differingPixels > MAX_DIFFERING_PIXELS ||
    paintOrder.differingPixels > MAX_DIFFERING_PIXELS ||
    reversed.differingPixels <= MAX_DIFFERING_PIXELS ||
    textOverTranslucent.differingPixels > MAX_DIFFERING_PIXELS ||
    textOverReversed.differingPixels <= MAX_DIFFERING_PIXELS ||
    !textOverInk.passed ||
    untransformed.differingPixels <= MAX_DIFFERING_PIXELS ||
    shifted.differingPixels <= MAX_DIFFERING_PIXELS
  ) {
    throw new Error(JSON.stringify({
      channelTolerance: CHANNEL_TOLERANCE,
      maxDifferingPixels: MAX_DIFFERING_PIXELS,
      opacityResults,
      barGrid,
      exampleResults: exampleResults.map(({ fixture, differingPixels, geometry, maxMeasuredTextEdgeDifference, missingInkBoxes, textBboxPassed }) =>
        ({ fixture, differingPixels, geometry, maxMeasuredTextEdgeDifference, missingInkBoxes, textBboxPassed })),
      matching,
      shifted,
      shapes,
      depthAtRest,
      boxesAtRest,
      linesAtRest,
      depthAxis,
      groups,
      paths,
      paintOrder,
      reversed,
      untransformed,
      errors,
    }, null, 2));
  }
  }
} finally {
  await browser.close();
  await distServer?.close();
}
