import { describe, it, expect } from "vitest";
import {
  hash2,
  valueNoise,
  voronoiNoise,
  sampleNoiseHeight,
  sampleNoiseHeight3,
  reshape,
  NoiseProvider,
  quantileHeight,
  type NoiseSpec,
} from "./noise";

describe("hash2", () => {
  it("is deterministic", () => {
    expect(hash2(10, 20)).toBe(hash2(10, 20));
    expect(hash2(10, 20, 42)).toBe(hash2(10, 20, 42));
  });

  it("returns values in [0, 1]", () => {
    for (let i = -50; i < 50; i++) {
      const h = hash2(i, i * 7);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThanOrEqual(1);
    }
  });

  it("salt 0 is identity (does not shift the field)", () => {
    expect(hash2(5, 10, 0)).toBe(hash2(5, 10));
  });

  it("different salts produce different values", () => {
    expect(hash2(5, 10, 1)).not.toBe(hash2(5, 10, 2));
  });
});

describe("valueNoise", () => {
  it("is deterministic", () => {
    expect(valueNoise(1.5, 2.7)).toBe(valueNoise(1.5, 2.7));
  });

  it("returns values in [0, 1]", () => {
    for (let i = 0; i < 100; i++) {
      const n = valueNoise(i * 0.37, i * 0.53);
      expect(n).toBeGreaterThanOrEqual(0);
      expect(n).toBeLessThanOrEqual(1);
    }
  });

  it("interpolates smoothly (no discontinuities at lattice boundaries)", () => {
    const a = valueNoise(4.999, 3.0);
    const b = valueNoise(5.001, 3.0);
    expect(Math.abs(a - b)).toBeLessThan(0.01);
  });
});

describe("voronoiNoise", () => {
  it("is deterministic", () => {
    expect(voronoiNoise(1.5, 2.7)).toBe(voronoiNoise(1.5, 2.7));
  });

  it("returns values in [0, 1]", () => {
    for (let i = 0; i < 100; i++) {
      const n = voronoiNoise(i * 0.37, i * 0.53);
      expect(n).toBeGreaterThanOrEqual(0);
      expect(n).toBeLessThanOrEqual(1);
    }
  });
});

describe("sampleNoiseHeight", () => {
  const spec: NoiseSpec = {
    amplitude: 6,
    scale: 0.015,
    octaves: 4,
    ridged: false,
  };

  it("is deterministic — same spec and coords produce the same height", () => {
    const h1 = sampleNoiseHeight(spec, 100, 200);
    const h2 = sampleNoiseHeight(spec, 100, 200);
    expect(h1).toBe(h2);
  });

  it("output is bounded by amplitude", () => {
    for (let i = 0; i < 200; i++) {
      const h = sampleNoiseHeight(spec, i * 3.7, i * 5.3);
      expect(Math.abs(h)).toBeLessThanOrEqual(spec.amplitude + 0.001);
    }
  });

  it("different seeds produce different fields", () => {
    const specA = { ...spec, seed: 1 };
    const specB = { ...spec, seed: 2 };
    const hA = sampleNoiseHeight(specA, 50, 50);
    const hB = sampleNoiseHeight(specB, 50, 50);
    expect(hA).not.toBe(hB);
  });

  it("ridged mode produces sharper peaks", () => {
    const flat = { ...spec, ridged: false };
    const ridged = { ...spec, ridged: true };
    let flatVariance = 0;
    let ridgedVariance = 0;
    const n = 100;
    const flatSamples: number[] = [];
    const ridgedSamples: number[] = [];
    for (let i = 0; i < n; i++) {
      flatSamples.push(sampleNoiseHeight(flat, i * 1.1, i * 1.3));
      ridgedSamples.push(sampleNoiseHeight(ridged, i * 1.1, i * 1.3));
    }
    const flatMean = flatSamples.reduce((a, b) => a + b) / n;
    const ridgedMean = ridgedSamples.reduce((a, b) => a + b) / n;
    for (let i = 0; i < n; i++) {
      flatVariance += (flatSamples[i] - flatMean) ** 2;
      ridgedVariance += (ridgedSamples[i] - ridgedMean) ** 2;
    }
    expect(ridgedVariance).not.toBe(flatVariance);
  });

  it("pinned hash: default spec at (0, 0) is stable", () => {
    const h = sampleNoiseHeight(spec, 0, 0);
    expect(h).toBeCloseTo(-3.6924635622865667, 10);
  });
});

describe("sampleNoiseHeight3 (spherical)", () => {
  const spec: NoiseSpec = {
    amplitude: 6,
    scale: 0.015,
    octaves: 4,
    ridged: false,
  };

  it("is deterministic", () => {
    const h1 = sampleNoiseHeight3(spec, 0, 1, 0);
    const h2 = sampleNoiseHeight3(spec, 0, 1, 0);
    expect(h1).toBe(h2);
  });

  it("output is bounded by amplitude", () => {
    const dirs = [
      [1, 0, 0], [0, 1, 0], [0, 0, 1],
      [-1, 0, 0], [0, -1, 0], [0, 0, -1],
    ] as const;
    for (const [x, y, z] of dirs) {
      const h = sampleNoiseHeight3(spec, x, y, z);
      expect(Math.abs(h)).toBeLessThanOrEqual(spec.amplitude + 0.001);
    }
  });
});

describe("reshape", () => {
  const base: NoiseSpec = { amplitude: 6, scale: 0.015, octaves: 4, ridged: false };

  it("power 1 is identity", () => {
    expect(reshape(base, 0.5)).toBeCloseTo(0.5, 10);
  });

  it("power > 1 sinks midrange", () => {
    const spec = { ...base, power: 2 };
    expect(reshape(spec, 0.5)).toBeLessThan(0.5);
  });

  it("terraces quantize the height", () => {
    const spec = { ...base, terraceSteps: 4, terraceRamp: 0.0 };
    const a = reshape(spec, 0.1);
    const b = reshape(spec, 0.2);
    expect(a).toBe(b);
  });
});

describe("NoiseProvider", () => {
  it("matches sampleNoiseHeight for the same spec", () => {
    const provider = new NoiseProvider(6, 0.015, 4, false);
    const direct = sampleNoiseHeight(provider.spec, 10, 20);
    expect(provider.heightAt(10, 20)).toBe(direct);
  });

  it("accepts options object", () => {
    const provider = new NoiseProvider({ amplitude: 10, seed: 42 });
    expect(provider.spec.amplitude).toBe(10);
    expect(provider.spec.seed).toBe(42);
  });
});

describe("quantileHeight", () => {
  it("returns a height within the field's range", () => {
    const provider = new NoiseProvider(6, 0.015, 4, false);
    const level = quantileHeight(provider, 100, 0.35);
    expect(level).toBeGreaterThan(-6);
    expect(level).toBeLessThan(6);
  });

  it("higher quantile gives higher or equal height", () => {
    const provider = new NoiseProvider(6, 0.015, 4, false);
    const low = quantileHeight(provider, 100, 0.2);
    const high = quantileHeight(provider, 100, 0.8);
    expect(high).toBeGreaterThanOrEqual(low);
  });
});
