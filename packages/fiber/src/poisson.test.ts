import poissonSource from "./poisson.ts?raw";
import { describe, it, expect } from "vitest";
import { poissonRadius, poissonUnitSquare, shuffled } from "./poisson";

function mulberry32(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("poissonUnitSquare", () => {
  it.each([0.03, 0.06, 0.1])("keeps minimum distance and bounds for 100 seeds at radius %s", (radius) => {
    const threshold = radius * radius - 1e-9;
    for (let seed = 0; seed < 100; seed++) {
      const points = poissonUnitSquare(mulberry32(seed), radius);
      expect(points.length).toBeGreaterThan(1);
      let minimumSquared = Infinity;
      for (let i = 0; i < points.length; i++) {
        const [u, v] = points[i];
        expect(u).toBeGreaterThanOrEqual(0);
        expect(u).toBeLessThan(1);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThan(1);
        expect(u).not.toBe(1);
        expect(v).not.toBe(1);
        // Aggregate the brute-force minimum to avoid assertions in the hot loop.
        for (let j = 0; j < i; j++) {
          const dx = u - points[j][0];
          const dy = v - points[j][1];
          minimumSquared = Math.min(minimumSquared, dx * dx + dy * dy);
        }
      }
      expect(minimumSquared, `seed=${seed}, radius=${radius}`).toBeGreaterThanOrEqual(threshold);
    }
  }, 30_000);

  it("returns identical arrays from independent generators with the same seed", () => {
    for (const seed of [0, 1, 42, 123456789, 0xffffffff]) {
      for (const radius of [0.03, 0.06, 0.1]) {
        const first = poissonUnitSquare(mulberry32(seed), radius);
        const second = poissonUnitSquare(mulberry32(seed), radius);
        expect(first).toEqual(second);
        expect(new Uint8Array(new Float64Array(first.flat()).buffer))
          .toEqual(new Uint8Array(new Float64Array(second.flat()).buffer));
      }
    }
  });

  it("keeps distance from inside, outside, and shared-cell ghosts without returning them", () => {
    const radius = 0.1;
    const ghosts = Object.freeze([
      [0.5, 0.5], [0.501, 0.501], [0.25, 0.75],
      [-0.02, 0.4], [1.02, 0.6], [0.3, -0.02], [0.7, 1.02],
    ].map((point) => Object.freeze(point as [number, number])));
    for (let seed = 0; seed < 100; seed++) {
      const points = poissonUnitSquare(mulberry32(seed), radius, ghosts);
      expect(points.length).toBeGreaterThan(1);
      for (const point of points) {
        for (const ghost of ghosts) {
          const dx = point[0] - ghost[0];
          const dy = point[1] - ghost[1];
          expect(dx * dx + dy * dy).toBeGreaterThanOrEqual(radius * radius);
          expect(point).not.toEqual(ghost);
        }
      }
      expect(points).toEqual(poissonUnitSquare(mulberry32(seed), radius, ghosts));
    }
  }, 30_000);

  it("retains every obstacle when ghosts share a cell", () => {
    // The second ghost is far enough from the first draw; the first ghost is not.
    // The trailing 0.5 draws then reseed (0.5, 0.5) once the active list drains.
    const draws = [0.215, 0.1, 0.9, 0.9];
    let index = 0;
    const points = poissonUnitSquare(() => draws[index++] ?? 0.5, 0.1, [
      [0.13, 0.1], [0.08, 0.1],
    ]);
    expect(points).toEqual([[0.9, 0.9], [0.5, 0.5]]);
  });

  it("retries obstructed seeds and terminates when ghosts cover the square", () => {
    const draws = [0.5, 0.5, 0, 0];
    let index = 0;
    expect(poissonUnitSquare(() => draws[index++] ?? 0.5, 0.1, [[0.5, 0.5]]))
      .toEqual([[0, 0]]);
    expect(poissonUnitSquare(mulberry32(1), 2, [[0.5, 0.5]])).toEqual([]);
  });

  it("preserves the initial point and excludes candidates exactly on the upper boundary", () => {
    // (1.0, 0.5) is exactly on the upper boundary and is excluded; the reseed
    // round afterwards admits (0.5, 0.5), which sits exactly r from the seed.
    const draws = [0.75, 0.5, 0, 0.75, 0.5];
    let index = 0;
    expect(poissonUnitSquare(() => draws[index++] ?? 0.5, 0.25)).toEqual([[0.75, 0.5], [0.5, 0.5]]);
  });

  it("reseeds after the active list drains instead of stranding a pocketed seed", () => {
    // A ring of eight ghosts at 1.6r around the seed leaves the seed legal but
    // puts every point of its annulus [r, 2r) within r of a ghost, so the first
    // grow round drains with one point. Single-seed Bridson returns exactly that
    // one; a reseed in the open region beyond the ring must fill the square.
    const radius = 0.1;
    const ghosts: [number, number][] = [];
    for (let k = 0; k < 8; k++) {
      const angle = (k * Math.PI) / 4;
      ghosts.push([0.5 + 1.6 * radius * Math.cos(angle), 0.5 + 1.6 * radius * Math.sin(angle)]);
    }
    const draws = [0.5, 0.5];
    let index = 0;
    const rng = mulberry32(7);
    const points = poissonUnitSquare(() => draws[index++] ?? rng(), radius, ghosts);
    expect(points[0]).toEqual([0.5, 0.5]);
    expect(points.length).toBeGreaterThan(10);
  });

  it("rejects invalid radii", () => {
    for (const radius of [0, -1, NaN, Infinity, Number.MIN_VALUE]) {
      expect(() => poissonUnitSquare(mulberry32(1), radius)).toThrow(RangeError);
    }
  });

  it("uses no transcendental math or ambient randomness on the sampling path", () => {
    const source = poissonSource;
    expect(source).toContain("export function poissonUnitSquare"); // the guard reads the real module, not an empty string
    for (const forbidden of ["Math.sin", "Math.cos", "Math.atan", "Math.hypot", "Math.pow", "Math.random", "**"]) {
      expect(source).not.toContain(forbidden);
    }
    expect(source.match(/Math\.sqrt/g)?.length ?? 0).toBeLessThanOrEqual(1);
    expect(source.slice(0, source.indexOf("export function poissonRadius"))).not.toContain("Math.sqrt");
  });
});

describe("shuffled", () => {
  it("is a deterministic permutation of its input", () => {
    const items = Array.from({ length: 50 }, (_, i) => i);
    const a = shuffled(items, mulberry32(9));
    const b = shuffled(items, mulberry32(9));
    expect(a).toEqual(b);
    expect([...a].sort((x, y) => x - y)).toEqual(items); // same multiset
    expect(a).not.toEqual(items); // actually reordered
    expect(items[0]).toBe(0); // input not mutated
  });

  it("preserves a Poisson set's minimum distance (it only reorders)", () => {
    const r = 0.08;
    const pts = poissonUnitSquare(mulberry32(3), r);
    const mixed = shuffled(pts, mulberry32(3));
    expect([...mixed].sort()).toEqual([...pts].sort());
  });
});

describe("poissonRadius", () => {
  it("handles nonpositive counts and scales with the requested oversampling", () => {
    expect(poissonRadius(0)).toBe(1);
    expect(poissonRadius(-10)).toBe(1);
    expect(poissonRadius(100, 4)).toBe(poissonRadius(100, 1) / 2);
    expect(poissonRadius(100)).toBe(poissonRadius(100, 1.35));
    for (const oversample of [0, -1, Infinity, NaN]) {
      expect(() => poissonRadius(100, oversample)).toThrow(RangeError);
    }
  });

  it.each([20, 100, 400])("never under-fills count=%s over 500 seeds", (count) => {
    const radius = poissonRadius(count);
    let total = 0;
    let minimum = Infinity;
    for (let seed = 0; seed < 500; seed++) {
      const size = poissonUnitSquare(mulberry32(seed), radius).length;
      total += size;
      minimum = Math.min(minimum, size);
    }
    console.log(`count=${count}: mean=${total / 500}, min=${minimum}`);
    expect(minimum).toBeGreaterThanOrEqual(count);
  }, 60_000);
});
