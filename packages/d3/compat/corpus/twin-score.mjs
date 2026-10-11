// Score one SVG/GPU twin: how closely the GPU render matches the browser's SVG render of the same code.
// The thresholds are the ratified D13 canonical-chart gate (packages/d3/test/twin.browser.mjs), frozen:
// they are never tuned to a notebook. A notebook that misses one is a finding, not a threshold to move.
//
// Input is already-captured images and text boxes, so this is pure and testable without a browser:
//   svg, gpu          { png, textBounds }                 the whole render, and each label's box
//   geometry, text    { svg: png, gpu: png }              the same render with only that layer drawn
// Pass = no failures, including mask caps and empty reference captures.

import sharp from "sharp";
import { edgeDifference, inkBox } from "../../test/text-bounds.mjs";
import { masked, textMasks } from "../../test/twin-text-masks.mjs";

export const FROZEN = {
  channelTolerance: 128,
  textEdgeTolerance: 12,
  inkMassLabelBand: [0.4, 2.2],
  inkMassChartBand: [0.85, 1.18],
  maskCaps: { singlePixels: 300, totalFraction: 0.02 },
};

async function raw(png, channels) {
  const image = sharp(png);
  return (channels === 4 ? image.ensureAlpha() : image.removeAlpha()).raw().toBuffer({ resolveWithObject: true });
}

async function compare(first, second, masks, width, height) {
  const [a, b] = await Promise.all([raw(first, 3), raw(second, 3)]);
  for (const info of [a.info, b.info]) if (info.width !== width || info.height !== height) throw new Error(`expected ${width}x${height} images, got ${info.width}x${info.height}`);
  const { channels } = a.info;
  let differing = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (masked(x, y, masks)) continue;
      const offset = (y * width + x) * channels;
      for (let c = 0; c < channels; c++) {
        if (Math.abs(a.data[offset + c] - b.data[offset + c]) > FROZEN.channelTolerance) {
          differing++;
          break;
        }
      }
    }
  }
  return differing;
}

// Summed coverage of a region, weighted by alpha. Text needs ink in all RGB
// channels (Math.max); geometry can have color in any channel (Math.min).
function coverage(data, width, height, region, channelValue = Math.max) {
  let sum = 0;
  for (let y = Math.max(0, Math.floor(region[1])); y < Math.min(height, Math.ceil(region[3])); y++) {
    for (let x = Math.max(0, Math.floor(region[0])); x < Math.min(width, Math.ceil(region[2])); x++) {
      const o = (y * width + x) * 4;
      sum += ((255 - channelValue(data[o], data[o + 1], data[o + 2])) * (data[o + 3] / 255)) / 255;
    }
  }
  return sum;
}

export async function scoreTwin({ svg, gpu, geometry, text, width = 400, height = 300 }) {
  const failures = [];
  const warnings = [];
  const geometryDiffPx = await compare(geometry.svg, geometry.gpu, [], width, height);
  if (geometryDiffPx !== 0) failures.push(`geometry layer differs in ${geometryDiffPx} px (must be 0)`);

  let masks;
  try {
    masks = textMasks(svg.textBounds, gpu.textBounds);
  } catch (error) {
    failures.push(`could not pair text labels: ${error.message}`);
    return { labels: svg.textBounds.length, gpuLabels: gpu.textBounds.length, nonTextDiffPx: null, geometryDiffPx, textResidualPx: null, failures, warnings };
  }

  const nonTextDiffPx = await compare(svg.png, gpu.png, masks, width, height);
  if (nonTextDiffPx !== 0) failures.push(`non-text pixels differ in ${nonTextDiffPx} px (must be 0)`);
  const textResidualPx = await compare(text.svg, text.gpu, masks, width, height);
  if (textResidualPx !== 0) failures.push(`text pixels escaped the label boxes in ${textResidualPx} px (must be 0)`);

  const [svgInk, gpuInk] = await Promise.all([text.svg, text.gpu].map(async (png) => (await raw(png, 4)).data));
  const blankLabels = [];
  const ratios = [];
  let maxEdge = 0;
  let measured = 0;
  let svgMeasured = 0;
  let svgTotal = 0;
  let gpuTotal = 0;
  masks.forEach((mask, i) => {
    const region = [mask.x - 1, mask.y - 1, mask.x + mask.width + 1, mask.y + mask.height + 1];
    const label = svg.textBounds[i].text;
    const expected = inkBox(svgInk, width, 1, region);
    const actual = inkBox(gpuInk, width, 1, region);
    if (expected) svgMeasured++;
    if (expected && !actual) {
      blankLabels.push(label);
      failures.push(`label ${JSON.stringify(label)} is blank on the GPU where the SVG has ink`);
    } else if (expected && actual) {
      measured++;
      const edge = edgeDifference(actual, expected);
      maxEdge = Math.max(maxEdge, edge);
      if (edge > FROZEN.textEdgeTolerance) failures.push(`label ${JSON.stringify(label)} ink edge differs by ${edge} px (limit ${FROZEN.textEdgeTolerance})`);
    }
    const svgMass = coverage(svgInk, width, height, region);
    const gpuMass = coverage(gpuInk, width, height, region);
    svgTotal += svgMass;
    gpuTotal += gpuMass;
    if (svgMass > 0) {
      const ratio = gpuMass / svgMass;
      ratios.push(ratio);
      const [lo, hi] = FROZEN.inkMassLabelBand;
      if (!(ratio >= lo && ratio <= hi)) failures.push(`label ${JSON.stringify(label)} ink ratio ${ratio.toFixed(3)} is outside [${lo}, ${hi}]`);
    }
  });
  if (svg.textBounds.length === 0) {
    const reference = await raw(geometry.svg, 4);
    if (coverage(reference.data, width, height, [0, 0, width, height], Math.min) === 0) {
      failures.push("empty SVG capture: no text bounds and no geometry ink");
    }
  } else if (svgMeasured === 0) {
    failures.push("empty SVG text capture: no measurable label ink");
  }

  const chartInkRatio = svgTotal > 0 ? gpuTotal / svgTotal : null;
  const [clo, chi] = FROZEN.inkMassChartBand;
  if (chartInkRatio !== null && !(chartInkRatio >= clo && chartInkRatio <= chi)) failures.push(`chart ink ratio ${chartInkRatio.toFixed(3)} is outside [${clo}, ${chi}]`);

  const area = (m) => m.width * m.height;
  const maxMaskPx = Math.max(0, ...masks.map(area));
  const maskTotalPx = masks.reduce((sum, m) => sum + area(m), 0);
  const maskTotalFraction = maskTotalPx / (width * height);
  if (maxMaskPx > FROZEN.maskCaps.singlePixels) failures.push(`largest label mask is ${maxMaskPx} px (calibration cap ${FROZEN.maskCaps.singlePixels})`);
  if (maskTotalFraction > FROZEN.maskCaps.totalFraction) failures.push(`masks cover ${(maskTotalFraction * 100).toFixed(2)}% of the canvas (calibration cap ${FROZEN.maskCaps.totalFraction * 100}%)`);

  return {
    labels: svg.textBounds.length,
    gpuLabels: gpu.textBounds.length,
    masks: masks.length,
    nonTextDiffPx,
    geometryDiffPx,
    textResidualPx,
    measuredLabels: measured,
    maxEdge,
    blankLabels,
    labelInkRatioMin: ratios.length ? Math.min(...ratios) : null,
    labelInkRatioMax: ratios.length ? Math.max(...ratios) : null,
    chartInkRatio,
    maxMaskPx,
    maskTotalFraction,
    failures,
    warnings,
  };
}
