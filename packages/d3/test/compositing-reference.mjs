// Independent, double-precision SVG source-over model. No renderer imports.
export function sourceOver(source, destination) {
  return source.map((value, channel) => value + destination[channel] * (1 - source[3]));
}
const paint = (rgb, alpha) => [...rgb.map((channel) => channel / 255 * alpha), alpha];
const scale = (pixel, alpha) => pixel.map((value) => value * alpha);
const rect = (x, y, left, top, right, bottom) => x >= left && x < right && y >= top && y < bottom;

export function referencePixel(x, y, mode, destination) {
  if (mode.startsWith("controlled:")) {
    const alpha = 0.5 ** Number(mode.split(":")[1]);
    if (rect(x, y, 16, 16, 64, 52)) return sourceOver(paint([0, 0, 0], alpha), destination);
    if (rect(x, y, 88, 16, 136, 52)) return sourceOver(paint([255, 0, 0], alpha), destination);
    return destination;
  }
  x -= 8; y -= 5;
  const empty = [0, 0, 0, 0];
  const fill = rect(x, y, 8, 10, 80, 48) ? paint([70, 130, 180], 0.5) : empty;
  const stroke = rect(x, y, 4, 6, 84, 52) && !rect(x, y, 12, 14, 76, 44) ? paint([200, 100, 50], 0.5) : empty;
  const first = sourceOver(stroke, fill);
  const second = rect(x, y, 55, 25, 129, 78) ? paint([139, 66, 204], 0.5) : empty;
  const third = (x - 36) ** 2 + (y - 84) ** 2 < 17 ** 2 ? paint([0, 0, 0], 1) : empty;
  const fourth = ((x - 111) / 23) ** 2 + ((y - 93) / 9) ** 2 < 1 ? paint([255, 255, 255], 1) : empty;
  let contents = empty;
  for (const [index, pixel] of [first, second, third, fourth].entries()) contents = sourceOver(scale(pixel, mode === "element" && index !== 3 ? 0.5 : 1), contents);
  return sourceOver(scale(contents, mode === "group" ? 0.5 : mode === "nested" ? 0.25 : 1), destination);
}

// Exclude only a one-CSS-pixel band around every fill/stroke boundary.
// This separates browser coverage from compositing for every tested pixel.
export function isEdge(x, y, mode) {
  const boxes = mode.startsWith("controlled:") ? [[16, 16, 64, 52], [88, 16, 136, 52]] : [[12, 11, 92, 57], [16, 15, 88, 53], [20, 19, 84, 49], [63, 30, 137, 83]];
  for (const [left, top, right, bottom] of boxes) {
    if (x >= left - 1 && x <= right + 1 && y >= top - 1 && y <= bottom + 1 && Math.min(Math.abs(x - left), Math.abs(x - right), Math.abs(y - top), Math.abs(y - bottom)) < 1) return true;
  }
  if (mode.startsWith("controlled:")) return false;
  return Math.abs(Math.hypot(x - 44, y - 89) - 17) < 1 || Math.abs(Math.hypot((x - 119) / 23, (y - 98) / 9) - 1) * 9 < 1;
}
