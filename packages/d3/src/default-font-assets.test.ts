import { describe, expect, it } from "vitest";
import metrics from "./fonts/Roboto-Regular.json";
import pairedMetrics from "../test/fonts/Roboto-Regular.json";

describe("bundled default Roboto repertoire", () => {
  it("contains the finite verified repertoire without missing-glyph boxes", () => {
    const repertoire = [
      ...Array.from({ length: 95 }, (_, index) => index + 0x20),
      ...Array.from({ length: 96 }, (_, index) => index + 0xa0),
      ...Array.from("↑↓−–—‘’“”…€‰", (character) => character.codePointAt(0)!),
    ];
    expect(metrics.chars.map((glyph) => glyph.id).sort((a, b) => a - b)).toEqual(repertoire.sort((a, b) => a - b));
    expect(metrics.common.pages).toBe(1);
    for (const glyph of metrics.chars) {
      expect(glyph.index, `U+${glyph.id.toString(16).toUpperCase()}`).toBeGreaterThan(0);
      if (glyph.id === 32 || glyph.id === 160) continue;
      expect(glyph.width, `U+${glyph.id.toString(16).toUpperCase()}`).toBeGreaterThan(0);
      expect(glyph.height).toBeGreaterThan(0);
    }
    expect(metrics.chars.some((glyph) => glyph.id === 0)).toBe(false);
  });

  it("keeps the frozen browser proof paired with the runtime metrics", () => {
    expect(metrics).toEqual(pairedMetrics);
  });
});
