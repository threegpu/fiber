import { describe, it, expect } from "vitest";
import { tierForRing } from "./chunks";

describe("tierForRing", () => {
  const boundaries = [1, 3];

  it("ring 0 is tier 0", () => {
    expect(tierForRing(0, boundaries)).toBe(0);
  });

  it("ring 1 is tier 0 (at boundary)", () => {
    expect(tierForRing(1, boundaries)).toBe(0);
  });

  it("ring 2 is tier 1 (between boundaries)", () => {
    expect(tierForRing(2, boundaries)).toBe(1);
  });

  it("ring 3 is tier 1 (at boundary)", () => {
    expect(tierForRing(3, boundaries)).toBe(1);
  });

  it("ring 4 is tier 2 (past all boundaries)", () => {
    expect(tierForRing(4, boundaries)).toBe(2);
  });

  it("handles fractional rings (sphere scatter grid)", () => {
    expect(tierForRing(0.5, boundaries)).toBe(0);
    expect(tierForRing(1.5, boundaries)).toBe(1);
    expect(tierForRing(3.5, boundaries)).toBe(2);
  });

  it("single boundary", () => {
    expect(tierForRing(0, [2])).toBe(0);
    expect(tierForRing(2, [2])).toBe(0);
    expect(tierForRing(3, [2])).toBe(1);
  });
});
