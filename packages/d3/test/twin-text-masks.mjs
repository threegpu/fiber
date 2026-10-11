import assert from "node:assert/strict";

export function pairTextBounds(reference, actual) {
  assert.equal(actual.length, reference.length, "Text label count differs between twins");
  return reference.map((svg, i) => {
    const gpu = actual[i];
    const identity = ({ domIndex, axisIndex, tickIndex }) => ({ domIndex, axisIndex, tickIndex });
    assert.ok(Number.isInteger(svg.domIndex) && Number.isInteger(gpu.domIndex), "Missing DOM text identity");
    assert.deepEqual(identity(gpu), identity(svg), `Text label ${i} axis/tick/DOM identity differs`);
    // Content is a sanity check after positional pairing, never a lookup key.
    assert.equal(gpu.text, svg.text, `Text label ${i} differs`);
    assert.ok([svg, gpu].every((box) => [box.x, box.y, box.width, box.height].every(Number.isFinite)), "Invalid text bounds");
    return { svg, gpu };
  });
}

export function textMasks(reference, actual) {
  return pairTextBounds(reference, actual).map(({ svg, gpu }) => {
    // Cover both renderers' actual layout bounds, including GPU atlas padding.
    // Round outwards to include partial edge pixels; never widen to an axis strip.
    const x = Math.floor(Math.min(svg.x, gpu.x)), y = Math.floor(Math.min(svg.y, gpu.y));
    const right = Math.ceil(Math.max(svg.x + svg.width, gpu.x + gpu.width));
    const bottom = Math.ceil(Math.max(svg.y + svg.height, gpu.y + gpu.height));
    return { x, y, width: right - x, height: bottom - y };
  });
}

export function masked(x, y, masks) {
  return masks.some((mask) => x >= mask.x && x < mask.x + mask.width && y >= mask.y && y < mask.y + mask.height);
}
