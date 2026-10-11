import { describe, expect, it } from "vitest";
import { createTextGeometry, type BmFontData } from "./text-resource";

const font: BmFontData = {
  info: { size: 20 }, common: { base: 16, lineHeight: 24, scaleW: 100, scaleH: 100 },
  chars: [{ id: 65, x: 0, y: 0, width: 10, height: 14, xoffset: 1, yoffset: 2, xadvance: 12 }],
  kernings: [{ first: 65, second: 65, amount: -2 }],
};
describe("shared MSDF geometry", () => {
  it("preserves Text line-height sizing, kerning and baseline", () => {
    const geometry = createTextGeometry("AA", font, 24, "left", "baseline");
    const positions = geometry.getAttribute("position");
    expect(positions.getX(0)).toBe(1); expect(positions.getX(4)).toBe(11);
    expect(positions.getY(0)).toBe(0); expect(positions.getY(2)).toBe(14);
    geometry.dispose();
  });
  it.each([["left", 1], ["center", -5], ["right", -11]] as const)("applies %s anchors to the advance width", (anchor, left) => {
    const geometry = createTextGeometry("A", font, 24, anchor, "baseline");
    expect(geometry.getAttribute("position").getX(0)).toBe(left); geometry.dispose();
  });
  it("shares baseline-relative glyph metrics with top-of-line metrics", () => {
    const baseline = { ...font, chars: [{ ...font.chars[0], yoffset: -14 }] };
    const first = createTextGeometry("A", font, 24, "left", "baseline");
    const second = createTextGeometry("A", baseline, 24, "left", "baseline");
    expect(second.getAttribute("position").array).toEqual(first.getAttribute("position").array);
    first.dispose(); second.dispose();
  });
});
