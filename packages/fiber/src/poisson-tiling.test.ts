import tilingSource from "./poisson-tiling.ts?raw";
import { describe, it, expect } from "vitest";
import { mix32 } from "./detmath";
import { poissonRadius, poissonUnitSquare, shuffled } from "./poisson";
import { cellPhase, PoolCache, tiledPool, type CellPool } from "./poisson-tiling";
import { mulberry32 } from "./detmath";

const seedAt = (x: number, y: number) => mix32(mix32(x, y), 0x5eed);

/** Smallest squared distance between two pools, with `b` translated by (dx, dy). */
function crossMin2(a: CellPool, b: CellPool, dx: number, dy: number): number {
  let min2 = Infinity;
  for (const [au, av] of a) {
    for (const [bu, bv] of b) {
      const du = au - (bu + dx);
      const dv = av - (bv + dy);
      min2 = Math.min(min2, du * du + dv * dv);
    }
  }
  return min2;
}

describe("cellPhase", () => {
  it("never gives a cell the phase of any of its 8 neighbours", () => {
    for (let x = -3; x <= 3; x++) {
      for (let y = -3; y <= 3; y++) {
        const phase = cellPhase(x, y);
        expect(phase).toBeGreaterThanOrEqual(0);
        expect(phase).toBeLessThanOrEqual(3);
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            if (dx === 0 && dy === 0) continue;
            expect(cellPhase(x + dx, y + dy), `(${x},${y})+(${dx},${dy})`).not.toBe(phase);
          }
        }
      }
    }
  });
});

describe("tiledPool", () => {
  it("phase-0 cells are exactly the untiled shuffled pool (no ghosts, no rng drift)", () => {
    const radius = poissonRadius(64);
    for (const [x, y] of [[0, 0], [2, -4], [-6, 8]] as const) {
      expect(cellPhase(x, y)).toBe(0);
      const rng = mulberry32(seedAt(x, y));
      const plain = shuffled(poissonUnitSquare(rng, radius), rng);
      expect(tiledPool(new PoolCache(), seedAt, radius, x, y)).toEqual(plain);
    }
  });

  it("higher-phase cells differ from the untiled pool (ghosts actually bite)", () => {
    const radius = poissonRadius(64);
    const rng = mulberry32(seedAt(1, 1));
    const plain = shuffled(poissonUnitSquare(rng, radius), rng);
    expect(tiledPool(new PoolCache(), seedAt, radius, 1, 1)).not.toEqual(plain);
  });

  it("cold, warm, and separate caches return identical pools; the cone is memoized", () => {
    const radius = poissonRadius(64);
    const cache = new PoolCache();
    const cold = tiledPool(cache, seedAt, radius, 3, 3);
    const filled = cache.size;
    expect(filled).toBeGreaterThan(1);
    expect(filled).toBeLessThanOrEqual(17); // the phase-3 dependency cone
    const warm = tiledPool(cache, seedAt, radius, 3, 3);
    expect(warm).toBe(cold);
    expect(cache.size).toBe(filled);
    expect(tiledPool(new PoolCache(), seedAt, radius, 3, 3)).toEqual(cold);
  });

  it("evicts oldest first and recomputes bit-identically", () => {
    const radius = poissonRadius(20);
    const cache = new PoolCache(4);
    const first = tiledPool(cache, seedAt, radius, 0, 0);
    for (let x = 2; x < 12; x += 2) tiledPool(cache, seedAt, radius, x, 0);
    expect(cache.size).toBe(4);
    expect(cache.get(0, 0)).toBeUndefined();
    expect(tiledPool(cache, seedAt, radius, 0, 0)).toEqual(first);
  });

  it.each([20, 100, 400])(
    "no cross-cell pair closer than r on 3x3 blocks, count=%s (brute force)",
    (count) => {
      const radius = poissonRadius(count);
      const threshold = radius * radius - 1e-9;
      const cache = new PoolCache();
      // Blocks straddling the origin and negative coordinates, every phase as centre.
      for (const [ox, oy] of [[0, 0], [1, 0], [0, 1], [1, 1], [-3, -3], [-2, 5], [7, -8]]) {
        const pools = new Map<string, CellPool>();
        for (let x = ox - 1; x <= ox + 1; x++) {
          for (let y = oy - 1; y <= oy + 1; y++) {
            pools.set(`${x},${y}`, tiledPool(cache, seedAt, radius, x, y));
          }
        }
        for (let x = ox - 1; x <= ox + 1; x++) {
          for (let y = oy - 1; y <= oy + 1; y++) {
            const a = pools.get(`${x},${y}`)!;
            for (let dx = -1; dx <= 1; dx++) {
              for (let dy = -1; dy <= 1; dy++) {
                if (dx === 0 && dy === 0) continue;
                const b = pools.get(`${x + dx},${y + dy}`);
                if (!b) continue;
                expect(crossMin2(a, b, dx, dy), `count=${count} cell=(${x},${y}) d=(${dx},${dy})`)
                  .toBeGreaterThanOrEqual(threshold);
              }
            }
          }
        }
      }
    },
    60_000,
  );

  // Seeds scale down with count: the boundary-dominated end (20) is where the
  // tiled pool is tightest, and a 400-point cone is ~20x the work per seed.
  it.each([[20, 500], [100, 200], [400, 100]])("fills count=%s in every phase over %s seeds (pool >= count)", (count, seeds) => {
    const radius = poissonRadius(count);
    const perPhase = [Infinity, Infinity, Infinity, Infinity];
    const sums = [0, 0, 0, 0];
    for (let seed = 0; seed < seeds; seed++) {
      const seeded = (x: number, y: number) => mix32(mix32(x, y), seed);
      const cache = new PoolCache();
      // The 2x2 block at (10..11, 10..11) covers all four phases; the cone
      // around it is computed on demand.
      for (const [x, y] of [[10, 10], [11, 10], [10, 11], [11, 11]] as const) {
        const phase = cellPhase(x, y);
        const size = tiledPool(cache, seeded, radius, x, y).length;
        perPhase[phase] = Math.min(perPhase[phase], size);
        sums[phase] += size;
      }
    }
    console.log(
      `count=${count}: min per phase=${perPhase.join("/")} mean per phase=${sums.map((s) => (s / seeds).toFixed(1)).join("/")}`,
    );
    for (let phase = 0; phase < 4; phase++) {
      expect(perPhase[phase], `phase ${phase}`).toBeGreaterThanOrEqual(count);
    }
  }, 60_000);

  it("uses no transcendental math or ambient randomness", () => {
    const source = tilingSource;
    expect(source).toContain("export function cellPhase"); // the guard reads the real module, not an empty string
    for (const forbidden of ["Math.sin", "Math.cos", "Math.atan", "Math.hypot", "Math.pow", "Math.sqrt", "Math.random", "**"]) {
      expect(source).not.toContain(forbidden);
    }
  });
});
