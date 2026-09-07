import { describe, it, expect } from "vitest";
import * as THREE from "three/webgpu";
import {
  cellAt,
  cellDirection,
  sphereCells,
  foliageAlphaTexture,
  plantSegments,
  allometricPlant,
  placeSpecies,
  type LeafPreset,
  type ScatterSpecies,
} from "./scatter";
import { NoiseProvider } from "./noise";
import { poissonRadius } from "./poisson";

function makeSpecies(name: string, density = 64): ScatterSpecies {
  return {
    name,
    geometry: new THREE.PlaneGeometry(1, 1),
    material: new THREE.MeshBasicMaterial(),
    density,
    scale: [0.8, 1.2],
  };
}

describe("cellAt / cellDirection", () => {
  it("round-trips face centres", () => {
    const centres: [number, number, number][] = [
      [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
    ];
    for (let i = 0; i < centres.length; i++) {
      const [x, y, z] = centres[i];
      const { face } = cellAt(0.5, x, y, z);
      expect(face).toBe(i);
    }
  });

  it("cellDirection produces unit vectors", () => {
    for (let face = 0; face < 6; face++) {
      const [x, y, z] = cellDirection(face, 0.3, 0.7);
      const len = Math.sqrt(x * x + y * y + z * z);
      expect(len).toBeCloseTo(1, 5);
    }
  });

  it("cellAt and cellDirection are inverses at face centres", () => {
    for (let face = 0; face < 6; face++) {
      const [x, y, z] = cellDirection(face, 0, 0);
      const result = cellAt(0.5, x, y, z);
      expect(result.face).toBe(face);
    }
  });
});

describe("sphereCells", () => {
  it("returns cells around a direction", () => {
    const cells = sphereCells([0, 1, 0], 100, 200, 64, [1, 3]);
    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) {
      expect(cell.key).toMatch(/^\d+:\-?\d+:\-?\d+$/);
      expect(cell.tier).toBeGreaterThanOrEqual(0);
    }
  });

  it("no duplicate keys", () => {
    const cells = sphereCells([1, 0, 0], 100, 200, 64, [1, 3]);
    const keys = cells.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("returns empty for zero radius/extent", () => {
    expect(sphereCells([0, 1, 0], 0, 200, 64, [1, 3])).toEqual([]);
    expect(sphereCells([0, 1, 0], 100, 0, 64, [1, 3])).toEqual([]);
  });
});

describe("foliageAlphaTexture — Gielis superformula leaves", () => {
  const size = 128;
  const presets: LeafPreset[] = ["broadleaf", "needle", "lobed"];

  function alpha(tex: THREE.DataTexture): Uint8Array {
    return (tex.image.data as Uint8Array).filter((_, k) => k % 4 === 3);
  }

  it.each(presets)("%s: alpha coverage is 20–60%%", (preset) => {
    const a = alpha(foliageAlphaTexture("leaves", 1, size, preset));
    const on = a.reduce((n, v) => n + (v > 0 ? 1 : 0), 0);
    const coverage = on / a.length;
    expect(coverage).toBeGreaterThanOrEqual(0.2);
    expect(coverage).toBeLessThanOrEqual(0.6);
  });

  it.each(presets)("%s: cutout is mirror-symmetric about the midrib", (preset) => {
    const a = alpha(foliageAlphaTexture("leaves", 1, size, preset));
    let mismatches = 0;
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++) {
        if (a[j * size + i] !== a[j * size + (size - 1 - i)]) mismatches++;
      }
    }
    expect(mismatches).toBe(0);
  });

  it("is deterministic per (preset, seed)", () => {
    const a = alpha(foliageAlphaTexture("leaves", 7, size, "lobed"));
    const b = alpha(foliageAlphaTexture("leaves", 7, size, "lobed"));
    expect(a).toEqual(b);
  });

  it("distinct presets produce distinct silhouettes", () => {
    const broad = alpha(foliageAlphaTexture("leaves", 1, size, "broadleaf"));
    const lobed = alpha(foliageAlphaTexture("leaves", 1, size, "lobed"));
    const diff = broad.reduce((n, v, k) => n + (v !== lobed[k] ? 1 : 0), 0);
    expect(diff).toBeGreaterThan(0);
  });
});

describe("plantSegments — pipe-model fork radii", () => {
  it.each([0, 1, 2, 7, 42])("fork area is conserved within 5%% (seed %i)", (seed) => {
    const { segments, taper } = plantSegments({ seed, levels: 4, splits: 3, crook: 0.4 });
    let forks = 0;
    for (const parent of segments) {
      const children = segments.filter((s) => s.parentIndex === parent.index);
      if (children.length === 0) continue;
      forks++;
      const childArea = children.reduce((a, c) => a + c.radius * c.radius, 0);
      const tipArea = (parent.radius * taper) ** 2; // parent's cross-section at the fork
      expect(childArea / tipArea).toBeGreaterThanOrEqual(0.95);
      expect(childArea / tipArea).toBeLessThanOrEqual(1.05);
    }
    expect(forks).toBeGreaterThan(0);
  });

  it.each([1, 2, 3, 4, 5])("children thin as they divide (%i-way split)", (splits) => {
    const { segments, taper } = plantSegments({ seed: 3, levels: 3, splits });
    const parent = segments.find((s) => segments.some((c) => c.parentIndex === s.index))!;
    const child = segments.find((s) => s.parentIndex === parent.index)!;
    // Each equal child base = parent tip / sqrt(splits).
    expect(child.radius).toBeCloseTo((parent.radius * taper) / Math.sqrt(splits), 6);
  });

  it("total segments never exceed the 512 index-buffer ceiling", () => {
    for (const splits of [1, 2, 3, 4, 5]) {
      for (const levels of [0, 1, 2, 3, 4, 5]) {
        const { segments } = plantSegments({ seed: 1, levels, splits });
        expect(segments.length).toBeLessThanOrEqual(512);
      }
    }
  });

  it("per-branch taper is continuous and shrinking (tip < base > 0)", () => {
    const { segments, taper } = plantSegments({ seed: 5, levels: 3, splits: 3 });
    expect(taper).toBeGreaterThan(0);
    expect(taper).toBeLessThan(1);
    for (const s of segments) {
      expect(s.radius).toBeGreaterThan(0);
      expect(s.radius * taper).toBeLessThan(s.radius); // tip is thinner than base
    }
  });

  it("is deterministic per (seed, options)", () => {
    const a = plantSegments({ seed: 9, levels: 3, splits: 3 }).segments.map((s) => s.radius);
    const b = plantSegments({ seed: 9, levels: 3, splits: 3 }).segments.map((s) => s.radius);
    expect(a).toEqual(b);
  });
});

describe("allometricPlant — one size driver, coherent trees", () => {
  const sizes = [0.25, 0.5, 1, 2, 4];

  it("size=1 is the identity (base passed through)", () => {
    const base = { height: 6, trunkRadius: 0.18, levels: 3, leafSize: 0.9 };
    const o = allometricPlant(1, base);
    expect(o.height).toBeCloseTo(6, 10);
    expect(o.trunkRadius).toBeCloseTo(0.18, 10);
    expect(o.levels).toBe(3);
    expect(o.leafSize).toBeCloseTo(0.9, 10);
  });

  it("every derived dimension is monotonic (non-decreasing) in size", () => {
    const plants = sizes.map((s) => allometricPlant(s));
    for (let i = 1; i < plants.length; i++) {
      expect(plants[i].height!).toBeGreaterThan(plants[i - 1].height!);
      expect(plants[i].trunkRadius!).toBeGreaterThan(plants[i - 1].trunkRadius!);
      expect(plants[i].leafSize!).toBeGreaterThan(plants[i - 1].leafSize!);
      expect(plants[i].levels!).toBeGreaterThanOrEqual(plants[i - 1].levels!);
    }
  });

  it("is a coherent tree, not a stretched clone: girth/height ratio rises with size", () => {
    const ratios = sizes.map((s) => {
      const o = allometricPlant(s);
      return o.trunkRadius! / o.height!;
    });
    for (let i = 1; i < ratios.length; i++) {
      expect(ratios[i]).toBeGreaterThan(ratios[i - 1]); // girth exp > 1 → stouter big trees
    }
  });

  it("adds branch orders as size grows by decades", () => {
    expect(allometricPlant(0.1).levels).toBe(1); // 3 + round(-1*2)
    expect(allometricPlant(1).levels).toBe(3);
    expect(allometricPlant(10).levels).toBe(5); // 3 + round(1*2)
  });

  it("guards non-finite / non-positive size to identity", () => {
    for (const bad of [0, -2, NaN, Infinity]) {
      expect(allometricPlant(bad).height).toBeCloseTo(6, 10);
    }
  });
});

describe("placeSpecies — Bridson blue-noise placement (M1-06a)", () => {
  const flat = { heightAt: () => 0 } as unknown as Parameters<typeof placeSpecies>[1];
  const base = (over: Partial<ScatterSpecies> = {}): ScatterSpecies => ({
    name: "tree",
    geometry: new THREE.PlaneGeometry(1, 1),
    material: new THREE.MeshBasicMaterial(),
    density: 64,
    scale: [0.8, 1.2],
    ...over,
  });
  const CHUNK = 64;
  const xzOf = (m: THREE.Matrix4): [number, number] => [m.elements[12], m.elements[14]];

  it("is deterministic per (species, chunk, tier)", () => {
    const a = placeSpecies(base(), flat, 2, -3, CHUNK, 0);
    const b = placeSpecies(base(), flat, 2, -3, CHUNK, 0);
    expect(a.map((m) => m.elements)).toEqual(b.map((m) => m.elements));
  });

  it("with no rejection, count == density >> tier", () => {
    for (const tier of [0, 1, 2, 3]) {
      const out = placeSpecies(base({ density: 64 }), flat, 0, 0, CHUNK, tier);
      expect(out.length).toBe(64 >> tier);
    }
  });

  it("tier N is a strict prefix-subset of tier 0 (same plants, exact matrices)", () => {
    const t0 = placeSpecies(base(), flat, 5, 7, CHUNK, 0).map((m) => m.elements.join(","));
    const t1 = placeSpecies(base(), flat, 5, 7, CHUNK, 1).map((m) => m.elements.join(","));
    expect(t1.length).toBeLessThan(t0.length);
    for (const plant of t1) expect(t0).toContain(plant);
  });

  it("survivors hold the blue-noise minimum distance in world space", () => {
    const density = 64;
    const r = poissonRadius(density) * CHUNK; // unit-square radius → world metres
    const min2 = r * r - 1e-6;
    for (let seed = 0; seed < 30; seed++) {
      const out = placeSpecies(base({ density }), flat, seed, seed * 3, CHUNK, 0);
      const pts = out.map(xzOf);
      for (let i = 0; i < pts.length; i++) {
        for (let j = 0; j < i; j++) {
          const dx = pts[i][0] - pts[j][0];
          const dz = pts[i][1] - pts[j][1];
          expect(dx * dx + dz * dz).toBeGreaterThanOrEqual(min2);
        }
      }
    }
  });
});
