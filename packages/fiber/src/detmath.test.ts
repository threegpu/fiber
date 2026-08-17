import { describe, it, expect } from "vitest";
import { fsin, fcos, ftan, fatan, fatan2, fhypot, mulberry32, mix32, seed01 } from "./detmath";

describe("fsin / fcos", () => {
  it("matches Math.sin within 1e-4 over a full period", () => {
    for (let x = -Math.PI; x <= Math.PI; x += 0.1) {
      expect(fsin(x)).toBeCloseTo(Math.sin(x), 3);
    }
  });

  it("matches Math.cos within 1e-4 over a full period", () => {
    for (let x = -Math.PI; x <= Math.PI; x += 0.1) {
      expect(fcos(x)).toBeCloseTo(Math.cos(x), 3);
    }
  });

  it("handles large inputs (range reduction)", () => {
    expect(fsin(1000)).toBeCloseTo(Math.sin(1000), 3);
    expect(fcos(1000)).toBeCloseTo(Math.cos(1000), 3);
  });
});

describe("fatan2", () => {
  it("matches Math.atan2 in all quadrants", () => {
    const cases: [number, number][] = [
      [1, 1], [-1, 1], [-1, -1], [1, -1],
      [0, 1], [1, 0], [0, -1], [-1, 0],
    ];
    for (const [y, x] of cases) {
      expect(fatan2(y, x)).toBeCloseTo(Math.atan2(y, x), 3);
    }
  });
});

describe("fhypot", () => {
  it("matches Math.hypot for small values", () => {
    expect(fhypot(3, 4)).toBeCloseTo(5, 10);
    expect(fhypot(1, 1, 1)).toBeCloseTo(Math.sqrt(3), 10);
  });
});

describe("mulberry32", () => {
  it("is deterministic", () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    for (let i = 0; i < 10; i++) {
      expect(a()).toBe(b());
    }
  });

  it("returns values in [0, 1)", () => {
    const rng = mulberry32(123);
    for (let i = 0; i < 1000; i++) {
      const v = rng();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it("different seeds produce different sequences", () => {
    const a = mulberry32(1);
    const b = mulberry32(2);
    let same = 0;
    for (let i = 0; i < 10; i++) {
      if (a() === b()) same++;
    }
    expect(same).toBeLessThan(3);
  });
});

describe("mix32", () => {
  it("is deterministic", () => {
    expect(mix32(10, 20)).toBe(mix32(10, 20));
  });

  it("is asymmetric", () => {
    expect(mix32(10, 20)).not.toBe(mix32(20, 10));
  });
});

describe("seed01", () => {
  it("is deterministic", () => {
    expect(seed01(42)).toBe(seed01(42));
  });

  it("returns values in [0, 1]", () => {
    for (let i = 0; i < 1000; i++) {
      const v = seed01(i);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });
});
