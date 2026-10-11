// D11's raster ink bounds. Shared by isolated text and canonical twin gates.
export const INK_THRESHOLD = 127;
export function inkBox(data, width, dpr, region = [0, 0, width / dpr, data.length / 4 / width / dpr]) {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (let i = 0; i < data.length; i += 4) if (data[i] <= INK_THRESHOLD && data[i + 1] <= INK_THRESHOLD && data[i + 2] <= INK_THRESHOLD) {
    const x = i / 4 % width, y = Math.floor(i / 4 / width);
    if (x < region[0] * dpr || x >= region[2] * dpr || y < region[1] * dpr || y >= region[3] * dpr) continue;
    left = Math.min(left, x); right = Math.max(right, x + 1); top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
  }
  return Number.isFinite(left) ? { left: left / dpr, top: top / dpr, right: right / dpr, bottom: bottom / dpr } : null;
}
export function edgeDifference(actual, expected) {
  return actual && expected ? Math.max(...Object.keys(actual).map((edge) => Math.abs(actual[edge] - expected[edge]))) : actual === expected ? 0 : Infinity;
}
