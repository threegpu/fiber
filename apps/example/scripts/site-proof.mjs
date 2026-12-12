import assert from "node:assert/strict";
import sharp from "sharp";
import pngjs from "pngjs";

export function paintedMarker(fullColor, weight, blue) {
  return fullColor >= 12 && weight >= 12 * blue;
}

export async function decodedDifference(a, b) {
  const [am, bm] = await Promise.all([sharp(a).metadata(), sharp(b).metadata()]);
  assert.equal(am.space, bm.space, "capture color spaces differ");
  assert.equal(am.depth, "uchar"); assert.equal(bm.depth, "uchar");
  assert.equal(Boolean(am.icc), Boolean(bm.icc), "capture color profiles differ");
  if (am.icc) assert(am.icc.equals(bm.icc), "capture color profiles differ");
  // Preserve encoded sample values. Sharp's raw pipeline can apply the PNG's
  // ICC profile; that changes the measured channel deltas on these captures.
  const left = pngjs.PNG.sync.read(a), right = pngjs.PNG.sync.read(b);
  assert.equal(left.width, right.width, "capture widths differ");
  assert.equal(left.height, right.height, "capture heights differ");
  let changedPixels = 0, maxChannelDifference = 0, nonEdgeChanges = 0;
  let minX = left.width, minY = left.height, maxX = -1, maxY = -1;
  for (let i = 0; i < left.data.length; i += 4) {
    let changed = false;
    for (let c = 0; c < 4; c++) {
      const delta = Math.abs(left.data[i + c] - right.data[i + c]);
      maxChannelDifference = Math.max(maxChannelDifference, delta);
      changed ||= delta > 0;
    }
    if (changed) {
      changedPixels++;
      const x = (i / 4) % left.width, y = Math.floor(i / 4 / left.width);
      minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
      let edgeContrast = 0;
      for (let ny = Math.max(0, y - 1); ny <= Math.min(left.height - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(left.width - 1, x + 1); nx++) {
          for (let c = 0; c < 3; c++) edgeContrast = Math.max(edgeContrast, Math.abs(left.data[i + c] - left.data[(ny * left.width + nx) * 4 + c]));
        }
      }
      if (edgeContrast < 8) nonEdgeChanges++;
    }
  }
  return { width: left.width, height: left.height, changedPixels, maxChannelDifference, nonEdgeChanges, bounds: changedPixels ? { minX, minY, maxX, maxY } : null };
}

/** Exact unless completed, held repeats actually measure edge variation. Never learn from the candidate. */
export function heldPixelMatch(candidate, repeats) {
  for (const repeat of repeats) {
    assert.equal(repeat.width, candidate.width); assert.equal(repeat.height, candidate.height);
  }
  const measured = repeats.some(r => r.nonEdgeChanges > 0) ? 0 : Math.max(0, ...repeats.map(r => r.changedPixels));
  const measuredChannel = Math.max(0, ...repeats.map(r => r.maxChannelDifference));
  const allowedPixels = measured === 0 ? 0 : Math.min(Math.floor(candidate.width * candidate.height * 0.0005), Math.ceil(measured * 1.25) + 4);
  const allowedChannel = measuredChannel === 0 ? 0 : Math.min(32, measuredChannel + 1);
  return { pass: !(candidate.nonEdgeChanges > 0) && candidate.changedPixels <= allowedPixels && candidate.maxChannelDifference <= allowedChannel, allowedPixels, allowedChannel, candidate, repeats };
}

/** WCAG sRGB contrast against every rendered background pixel beneath text. */
export function minimumTextContrast(foreground, image, rects) {
  const luminance = rgb => rgb.map(v => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0);
  const text = luminance(foreground);
  let minimum = Infinity, samples = 0;
  for (const rect of rects) {
    for (let y = Math.max(0, Math.floor(rect.y)); y < Math.min(image.height, Math.ceil(rect.y + rect.height)); y++) {
      for (let x = Math.max(0, Math.floor(rect.x)); x < Math.min(image.width, Math.ceil(rect.x + rect.width)); x++) {
        const i = (y * image.width + x) * 4;
        const background = luminance([image.data[i], image.data[i + 1], image.data[i + 2]]);
        minimum = Math.min(minimum, (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05));
        samples++;
      }
    }
  }
  assert(samples > 0, "contrast needs visible rendered pixel samples");
  return minimum;
}

export function assertFlockPixels(label, visible, birds, shadows) {
  if (["flock-gate-60h", "flock-before"].includes(label)) {
    assert.deepEqual(visible, [false, false], "reveal must stay closed before 72h");
  } else {
    assert.deepEqual(visible, [true, true], "pixel isolation requires an open production gate");
    if (label === "shadows") {
      assert.equal(birds.changedPixels, 0, "a bird must not paint before the shadow lead-in");
      assert(shadows.changedPixels >= 100, "the shadows must paint on open water");
    } else {
      assert(birds.changedPixels >= 100, "the birds must paint during the reveal");
    }
  }
}

export function assertMovingBackground(difference) {
  assert(difference.changedPixels >= 100, "the rendered background must change while the pointer is at rest");
}

export function meanFrameColour(bytes) {
  const { data, width, height } = pngjs.PNG.sync.read(bytes), sums = [0, 0, 0];
  for (let i = 0; i < data.length; i += 4) for (let channel = 0; channel < 3; channel++) sums[channel] += data[i + channel];
  return sums.map(sum => sum / (width * height));
}

export function assertMeanColourStep(before, after, label) {
  const change = after.map((value, channel) => Math.abs(value - before[channel]));
  assert(change.every(value => value <= 8), `${label}: neighbouring frame mean changes exceed 8 levels: ${JSON.stringify(change)}`);
  return change;
}

export const DECORATIVE_TEXT = new Set(["·", "/", "×", "→", "↗", "←", "↑", "↓"]);

/** Sample the background under a whole text line, before any text is painted.
    The minimum reads 3x3 averages: a one-pixel star is not a reading problem, a sun or a light band is. */
export function textContrastStats(foreground, image, rects) {
  const luminance = rgb => rgb.map(v => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0);
  const alpha = foreground[3] ?? 1;
  const contrast = background => {
    const text = luminance(background.map((value, i) => foreground[i] * alpha + value * (1 - alpha))), back = luminance(background);
    return (Math.max(text, back) + 0.05) / (Math.min(text, back) + 0.05);
  };
  const around = (x, y) => {
    const sum = [0, 0, 0]; let count = 0;
    for (let ny = Math.max(0, y - 1); ny <= Math.min(image.height - 1, y + 1); ny++) for (let nx = Math.max(0, x - 1); nx <= Math.min(image.width - 1, x + 1); nx++) {
      const i = (ny * image.width + nx) * 4; count++;
      for (let channel = 0; channel < 3; channel++) sum[channel] += image.data[i + channel];
    }
    return sum.map(value => value / count);
  };
  const sums = [0, 0, 0]; let minimum = Infinity, samples = 0;
  for (const rect of rects) for (let y = Math.max(0, Math.floor(rect.y)); y < Math.min(image.height, Math.ceil(rect.y + rect.height)); y++) {
    for (let x = Math.max(0, Math.floor(rect.x)); x < Math.min(image.width, Math.ceil(rect.x + rect.width)); x++) {
      const i = (y * image.width + x) * 4, colour = [image.data[i], image.data[i + 1], image.data[i + 2]];
      minimum = Math.min(minimum, contrast(around(x, y))); colour.forEach((value, channel) => { sums[channel] += value; }); samples++;
    }
  }
  assert(samples > 0, "text contrast needs real visible line samples");
  return { minimum, mean: contrast(sums.map(value => value / samples)), samples };
}

export function transitionOffsets(radius, step) {
  const count = Math.round(radius / step);
  return Array.from({ length: count * 2 + 1 }, (_, i) => Math.round((i - count) * step * 1000) / 1000);
}
