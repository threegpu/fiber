import { describe, it, expect, vi } from "vitest";
import * as THREE from "three/webgpu";
import {
  cellAt,
  cellDirection,
  sphereCells,
  foliageAlphaTexture,
  plantSegments,
  allometricPlant,
  placeSpecies,
  plantFrames,
  branchSides,
  branchRings,
  branchingPlant,
  simpleTree,
  crossQuads,
  leafNodes,
  buildLeaves,
  GOLDEN_ANGLE,
  placeSphereCell,
  type LeafPreset,
  type ScatterSpecies,
  type SphereCell,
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

  it("holds the minimum distance ACROSS chunk seams, at mixed tiers (M1-06b)", () => {
    const density = 20; // trees: the density where a seam overlap is visible
    const r = poissonRadius(density) * CHUNK;
    const min2 = r * r - 1e-6;
    for (const [ox, oz] of [[0, 0], [1, 1], [-4, 3], [6, -7]]) {
      // Every chunk at its own tier: the guarantee must not depend on the
      // neighbours' LOD, or an LOD ring would break it at every step.
      const plants: [number, number][] = [];
      for (let cx = ox - 1; cx <= ox + 1; cx++) {
        for (let cz = oz - 1; cz <= oz + 1; cz++) {
          const tier = (cx + cz + 100) % 3;
          for (const m of placeSpecies(base({ density }), flat, cx, cz, CHUNK, tier)) {
            plants.push(xzOf(m));
          }
        }
      }
      expect(plants.length).toBeGreaterThan(9 * (density >> 2));
      let minimum2 = Infinity;
      for (let i = 0; i < plants.length; i++) {
        for (let j = 0; j < i; j++) {
          const dx = plants[i][0] - plants[j][0];
          const dz = plants[i][1] - plants[j][1];
          minimum2 = Math.min(minimum2, dx * dx + dz * dz);
        }
      }
      expect(minimum2, `block at (${ox},${oz})`).toBeGreaterThanOrEqual(min2);
    }
  });

  it("a chunk's plants do not change when a neighbour changes tier", () => {
    const key = (cx: number, cz: number, tier: number) =>
      placeSpecies(base({ density: 20 }), flat, cx, cz, CHUNK, tier).map((m) => m.elements.join(","));
    const centre = key(1, 1, 0);
    for (const tier of [0, 1, 2]) {
      key(0, 1, tier);
      key(2, 1, tier);
      key(1, 0, tier);
      key(1, 2, tier);
    }
    expect(key(1, 1, 0)).toEqual(centre);
  });
});

describe("placeSpecies — density is a maximum", () => {
  // The minimum distance wins over the count, so a thin species falls short in some cells. ScatterSpecies.density
  // states these bounds.
  const mean = (density: number) => {
    const species = { name: "t", geometry: new THREE.BufferGeometry(), material: new THREE.Material(), density };
    let total = 0;
    for (let x = 0; x < 20; x++) {
      for (let z = 0; z < 20; z++) {
        const placed = placeSpecies(species, { heightAt: () => 0 }, x, z, 40, 0).length;
        expect(placed).toBeLessThanOrEqual(density);
        total += placed;
      }
    }
    return total / 400 / density;
  };
  it.each([[1, 0.94], [2, 0.94], [4, 0.99], [15, 0.999]])("at %i per chunk, places at least %f of it on average", (density, least) => {
    expect(mean(density)).toBeGreaterThanOrEqual(least);
  });
});

describe("placeSphereCell — seam-aware tiling within a face (M1-06b)", () => {
  it("holds the minimum distance across cell seams, at mixed tiers", () => {
    // A huge planet and metre cells near the face centre: the gnomonic
    // distortion is O(u²) ≈ 1e-11, so face space IS world space here and the
    // unit-cell radius scales by cellSize exactly.
    const density = 20;
    const cellSize = 1;
    const provider = { radius: 1e6, heightAt: () => 0 };
    const tree = makeSpecies("tree", density);
    const speciesAt = () => [tree];
    const r = poissonRadius(density) * cellSize;
    const min2 = r * r - 1e-6;
    for (const [oi, oj] of [[0, 0], [1, 1], [-3, 2], [4, -5]]) {
      const plants: [number, number, number][] = [];
      for (let ci = oi - 1; ci <= oi + 1; ci++) {
        for (let cj = oj - 1; cj <= oj + 1; cj++) {
          const cell: SphereCell = { face: 0, ci, cj, ring: 0, tier: (ci + cj + 100) % 3, key: `0:${ci}:${cj}` };
          for (const batch of placeSphereCell(cell, provider, cellSize, speciesAt)) {
            for (const m of batch.matrices) {
              plants.push([
                batch.origin[0] + m.elements[12],
                batch.origin[1] + m.elements[13],
                batch.origin[2] + m.elements[14],
              ]);
            }
          }
        }
      }
      expect(plants.length).toBeGreaterThan(9 * (density >> 2));
      let minimum2 = Infinity;
      for (let i = 0; i < plants.length; i++) {
        for (let j = 0; j < i; j++) {
          const dx = plants[i][0] - plants[j][0];
          const dy = plants[i][1] - plants[j][1];
          const dz = plants[i][2] - plants[j][2];
          minimum2 = Math.min(minimum2, dx * dx + dy * dy + dz * dz);
        }
      }
      expect(minimum2, `block at (${oi},${oj})`).toBeGreaterThanOrEqual(min2);
    }
  });
});

describe("pool cache isolation between the flat and sphere paths (M1-06b)", () => {
  // The memo is module state. A fresh module is the only honest "cold" — and
  // the bug this pins (one cache for flat chunk (x,z) AND sphere face-0 cell
  // (x,z) of the same species) only shows when the other path ran first.
  async function fresh() {
    vi.resetModules();
    return import("./scatter");
  }
  const provider = { radius: 1e6, heightAt: () => 0 };
  const flat = { heightAt: () => 0 } as unknown as Parameters<typeof placeSpecies>[1];
  const cell: SphereCell = { face: 0, ci: 5, cj: 5, ring: 0, tier: 0, key: "0:5:5" };
  const shape = (batches: ReturnType<typeof placeSphereCell>) =>
    batches.flatMap((b) => b.matrices.map((m) => m.elements.join(",")));

  it("a sphere cell places the same plants whether or not the flat chunk with its coords ran first", async () => {
    const cold = await fresh();
    const species = makeSpecies("tree", 20);
    const expected = shape(cold.placeSphereCell(cell, provider, 1, () => [species]));

    const warm = await fresh();
    warm.placeSpecies(species, flat, 5, 5, 64, 0);
    const actual = shape(warm.placeSphereCell(cell, provider, 1, () => [species]));
    expect(actual).toEqual(expected);
  });

  it("a flat chunk places the same plants whether or not the sphere cell with its coords ran first", async () => {
    const cold = await fresh();
    const species = makeSpecies("tree", 20);
    const expected = cold.placeSpecies(species, flat, 5, 5, 64, 0).map((m) => m.elements.join(","));

    const warm = await fresh();
    warm.placeSphereCell(cell, provider, 1, () => [species]);
    const actual = warm.placeSpecies(species, flat, 5, 5, 64, 0).map((m) => m.elements.join(","));
    expect(actual).toEqual(expected);
  });
});

describe("plantSegments — a leafSize that is not a number", () => {
  it("falls back to the default blade length, not the old canopy card", () => {
    expect(plantSegments({ leafSize: Number.NaN }).leafCard).toBe(plantSegments().leafCard);
  });
});

describe("plantFrames — rotation-minimizing frames by parallel transport (M1-07)", () => {
  const options = { seed: 11, levels: 4, splits: 3, crook: 0.5, spread: 45 };

  it("is orthonormal per segment at both ends, roots on world X, and accumulates arc length", () => {
    const skeleton = plantSegments(options);
    const frames = plantFrames(skeleton);
    expect(frames.length).toBe(skeleton.segments.length);
    for (const segment of skeleton.segments) {
      const { normal, binormal, arcStart, endNormal, endBinormal } = frames[segment.index];
      expect(normal.length()).toBeCloseTo(1, 9);
      expect(binormal.length()).toBeCloseTo(1, 9);
      expect(Math.abs(normal.dot(segment.dir))).toBeLessThan(1e-9);
      expect(binormal.distanceTo(new THREE.Vector3().crossVectors(segment.dir, normal))).toBeLessThan(1e-9);
      expect(endNormal.length()).toBeCloseTo(1, 9);
      expect(Math.abs(endNormal.dot(segment.endDir))).toBeLessThan(1e-9);
      expect(endBinormal.distanceTo(new THREE.Vector3().crossVectors(segment.endDir, endNormal))).toBeLessThan(1e-9);
      // Along the arc the frame turns about the bend axis and never about the
      // tangent: its component along the bend axis is preserved.
      expect(endNormal.dot(segment.turnAxis)).toBeCloseTo(normal.dot(segment.turnAxis), 6);
      if (segment.parentIndex < 0) {
        expect(arcStart).toBe(0);
        expect(normal.x).toBeCloseTo(1, 9);
      } else {
        const parent = skeleton.segments[segment.parentIndex];
        expect(arcStart).toBeCloseTo(frames[parent.index].arcStart + parent.length, 9);
      }
    }
  });

  it("transports without twist across a fork: the normal's component along the rotation axis is preserved", () => {
    const skeleton = plantSegments(options);
    const frames = plantFrames(skeleton);
    let checked = 0;
    for (const child of skeleton.segments) {
      if (child.parentIndex < 0) continue;
      const parent = skeleton.segments[child.parentIndex];
      const axis = new THREE.Vector3().crossVectors(parent.endDir, child.dir);
      if (axis.length() < 1e-6) continue; // straight continuation, tested below
      axis.normalize();
      const n0 = frames[parent.index].endNormal;
      const n1 = frames[child.index].normal;
      expect(n1.dot(axis)).toBeCloseTo(n0.dot(axis), 6);
      expect(n1.dot(n0)).toBeGreaterThan(0); // continuity: never flips across a fork
      checked++;
    }
    expect(checked).toBeGreaterThan(10);
  });

  it("a straight child keeps its parent's frame exactly", () => {
    const skeleton = plantSegments({ seed: 1, levels: 2, splits: 1, spread: 0, crook: 0, curvature: 0 });
    const frames = plantFrames(skeleton);
    expect(skeleton.segments.length).toBe(3);
    for (let i = 1; i < 3; i++) {
      expect(frames[i].normal.distanceTo(frames[0].normal)).toBeLessThan(1e-9);
      expect(frames[i].binormal.distanceTo(frames[0].binormal)).toBeLessThan(1e-9);
      expect(frames[i].endNormal.distanceTo(frames[0].normal)).toBeLessThan(1e-9);
    }
  });
});

describe("plantSegments — curved branches (M1-10)", () => {
  it("curvature 0 is the straight rod: end == from + dir·length, endDir == dir", () => {
    const skeleton = plantSegments({ seed: 4, levels: 3, splits: 3, curvature: 0 });
    for (const segment of skeleton.segments) {
      expect(segment.turn).toBe(0);
      const straight = segment.from.clone().addScaledVector(segment.dir, segment.length);
      expect(segment.end.distanceTo(straight)).toBeLessThan(1e-9);
      expect(segment.endDir.distanceTo(segment.dir)).toBeLessThan(1e-9);
    }
  });

  it("curvature bends without reshuffling the fork structure", () => {
    const straight = plantSegments({ seed: 4, levels: 3, splits: 3, curvature: 0 });
    const curved = plantSegments({ seed: 4, levels: 3, splits: 3, curvature: 1 });
    expect(curved.segments.length).toBe(straight.segments.length);
    let bent = 0;
    for (let i = 0; i < curved.segments.length; i++) {
      const a = straight.segments[i];
      const b = curved.segments[i];
      expect(b.radius).toBeCloseTo(a.radius, 12);
      expect(b.length).toBeCloseTo(a.length, 12);
      expect(b.depth).toBe(a.depth);
      expect(b.parentIndex).toBe(a.parentIndex);
      expect(b.turn).toBeGreaterThan(0);
      expect(Math.abs(b.turnAxis.dot(b.dir))).toBeLessThan(1e-9);
      expect(b.turnAxis.length()).toBeCloseTo(1, 9);
      // The arc really turns: the end direction leaves the start direction by `turn`.
      expect(Math.acos(Math.min(1, b.endDir.dot(b.dir)))).toBeCloseTo(b.turn, 6);
      if (b.parentIndex >= 0) {
        expect(b.from.distanceTo(curved.segments[b.parentIndex].end)).toBeLessThan(1e-9);
      }
      bent++;
    }
    expect(bent).toBeGreaterThan(10);
    // The trunk bends a third as hard as a twig.
    const trunk = curved.segments[0];
    const twig = curved.segments[curved.segments.length - 1];
    expect(trunk.turn).toBeLessThan(0.6 * 0.35 + 1e-9);
    expect(twig.turn).toBeLessThanOrEqual(0.6 + 1e-9);
  });

  it("nine seeds give nine different trunks", () => {
    const ends = new Set<string>();
    for (let seed = 0; seed < 9; seed++) {
      const { segments } = plantSegments({ seed, levels: 1 });
      ends.add(segments[0].end.toArray().map((v) => v.toFixed(6)).join(","));
    }
    expect(ends.size).toBe(9);
  });
});

describe("branchingPlant — frame-built tubes: angle U, arc-length V, tangents (M1-07 + M1-09)", () => {
  const options = { seed: 7, levels: 3, splits: 3, crook: 0.4 };
  /** Vertex offset of each segment's tube and its ring size (M1-09 layout:
   *  three rings of sides+1 plus one cap vertex, sides by depth). */
  function layout(skeleton: ReturnType<typeof plantSegments>) {
    const offsets: number[] = [];
    const rings: number[] = []; // vertices per ring
    const counts: number[] = []; // rings per segment
    let at = 0;
    for (const segment of skeleton.segments) {
      const ring = branchSides(segment.depth) + 1;
      const count = branchRings(segment.depth);
      offsets.push(at);
      rings.push(ring);
      counts.push(count);
      at += ring * count + 1;
    }
    return { offsets, rings, counts, total: at };
  }

  it("carries a unit vec4 tangent perpendicular to the normal on every vertex, leaves included", () => {
    const geometry = branchingPlant(options);
    const position = geometry.attributes.position;
    const normal = geometry.attributes.normal;
    const tangent = geometry.attributes.tangent;
    expect(tangent).toBeDefined();
    expect(tangent.itemSize).toBe(4);
    expect(tangent.count).toBe(position.count);
    for (let i = 0; i < position.count; i++) {
      const tx = tangent.getX(i), ty = tangent.getY(i), tz = tangent.getZ(i);
      expect(Math.hypot(tx, ty, tz)).toBeCloseTo(1, 5);
      expect(tangent.getW(i)).toBe(1);
      expect(Math.abs(tx * normal.getX(i) + ty * normal.getY(i) + tz * normal.getZ(i))).toBeLessThan(1e-6);
    }
  });

  it("v is arc length from the root, continuous across forks up to the buried base; u wraps 0..1 with the seam doubled", () => {
    const skeleton = plantSegments({ ...options, leafSize: 0 });
    const geometry = branchingPlant({ ...options, leafSize: 0 });
    const uv = geometry.attributes.uv;
    const { offsets, rings, counts, total } = layout(skeleton);
    expect(geometry.attributes.position.count).toBe(total);
    const frames = plantFrames(skeleton);
    for (const segment of skeleton.segments) {
      const ring = rings[segment.index];
      const count = counts[segment.index];
      const base = offsets[segment.index];
      const tip = base + ring * (count - 1);
      const parent = segment.parentIndex >= 0 ? skeleton.segments[segment.parentIndex] : null;
      const sink = parent ? parent.radius * skeleton.taper : 0;
      expect(uv.getY(base)).toBeCloseTo(frames[segment.index].arcStart - sink, 5);
      expect(uv.getY(tip) - uv.getY(base)).toBeCloseTo(segment.length + sink, 5);
      for (let r = 1; r < count; r++) {
        expect(uv.getY(base + ring * r)).toBeGreaterThan(uv.getY(base + ring * (r - 1)));
      }
      if (parent) {
        const parentTip = offsets[parent.index] + rings[parent.index] * (counts[parent.index] - 1);
        expect(uv.getY(base) + sink).toBeCloseTo(uv.getY(parentTip), 5);
      }
      for (let i = 0; i < ring; i++) {
        for (let r = 0; r < count; r++) {
          expect(uv.getX(base + ring * r + i)).toBeCloseTo(i / (ring - 1), 6); // Float32 attribute
        }
      }
    }
  });

  it("samples the arc: ring centres chord the segment's length, and a twig is visibly curved (M1-10)", () => {
    const skeleton = plantSegments({ ...options, leafSize: 0, curvature: 1 });
    const geometry = branchingPlant({ ...options, leafSize: 0, curvature: 1 });
    const position = geometry.attributes.position;
    const { offsets, rings, counts } = layout(skeleton);
    const p = new THREE.Vector3();
    const centre = (at: number, ring: number) => {
      const c = new THREE.Vector3();
      for (let i = 0; i < ring - 1; i++) c.add(p.fromBufferAttribute(position, at + i));
      return c.divideScalar(ring - 1);
    };
    const root = skeleton.segments[0];
    const ring = rings[0];
    const count = counts[0];
    expect(count).toBe(5);
    let chords = 0;
    let previous = centre(offsets[0], ring);
    for (let r = 1; r < count; r++) {
      const next = centre(offsets[0] + ring * r, ring);
      chords += next.distanceTo(previous);
      previous = next;
    }
    // Chords of an arc: never longer than it, and within half a percent at this bend.
    expect(chords).toBeLessThanOrEqual(root.length + 1e-6);
    expect(chords).toBeGreaterThan(root.length * 0.995);
    expect(previous.distanceTo(root.end)).toBeLessThan(1e-5);
    // A whole tree at curvature 1 is not a tree of straight rods.
    const straight = root.from.clone().addScaledVector(root.dir, root.length);
    expect(root.end.distanceTo(straight)).toBeGreaterThan(0.01);
  });

  it("buries a child's base inside its parent, flares through a collar, and caps every tip (M1-09)", () => {
    const skeleton = plantSegments({ ...options, leafSize: 0 });
    const geometry = branchingPlant({ ...options, leafSize: 0 });
    const position = geometry.attributes.position;
    const normal = geometry.attributes.normal;
    const { offsets, rings, counts } = layout(skeleton);
    const p = new THREE.Vector3();
    const centre = new THREE.Vector3();
    const toBase = new THREE.Vector3();
    const ringCentre = (at: number, ring: number) => {
      centre.set(0, 0, 0);
      for (let i = 0; i < ring - 1; i++) centre.add(p.fromBufferAttribute(position, at + i));
      return centre.divideScalar(ring - 1);
    };
    const ringRadius = (at: number, ring: number, c: THREE.Vector3) =>
      p.fromBufferAttribute(position, at).distanceTo(c);
    let children = 0;
    for (const segment of skeleton.segments) {
      const ring = rings[segment.index];
      const count = counts[segment.index];
      const base = offsets[segment.index];
      const tipAt = base + ring * (count - 1);
      const cap = base + ring * count;
      const tipRadius = segment.radius * skeleton.taper;
      const tipCentre = segment.end;
      // The cap is domed past the arc's end along its end tangent, which is
      // also its normal.
      const capCentre = p.fromBufferAttribute(position, cap).clone();
      const rise = capCentre.clone().sub(tipCentre);
      expect(rise.length()).toBeGreaterThan(0);
      expect(rise.normalize().distanceTo(segment.endDir)).toBeLessThan(1e-4);
      expect(p.fromBufferAttribute(normal, cap).distanceTo(segment.endDir)).toBeLessThan(1e-5);
      expect(ringCentre(tipAt, ring).distanceTo(tipCentre)).toBeLessThan(1e-5);
      expect(ringRadius(tipAt, ring, tipCentre)).toBeCloseTo(tipRadius, 5);
      if (segment.parentIndex < 0) continue;
      const parent = skeleton.segments[segment.parentIndex];
      const parentTip = parent.radius * skeleton.taper;
      const baseCentre = ringCentre(base, ring).clone();
      const baseRadius = ringRadius(base, ring, baseCentre);
      expect(baseRadius).toBeLessThan(parentTip);
      expect(baseRadius).toBeGreaterThan(segment.radius * 0.9); // still a flare, not a pin
      // Inside the parent's wood: EVERY base-ring vertex is within the parent's
      // radius of its end tangent line and below its end. (The parent is an
      // arc; this close to its end the tangent line is its axis to well under
      // a thousandth of a radius.)
      for (let i = 0; i < ring; i++) {
        toBase.subVectors(p.fromBufferAttribute(position, base + i), parent.end);
        const along = toBase.dot(parent.endDir); // negative: below the end
        expect(along).toBeLessThan(0);
        expect(along).toBeGreaterThan(-parent.length);
        const depthBelow = -along;
        const parentRadiusThere = parentTip + (parent.radius - parentTip) * (depthBelow / parent.length);
        const offAxis = toBase.addScaledVector(parent.endDir, -along).length();
        expect(offAxis).toBeLessThan(parentRadiusThere + 1e-3 * parent.radius);
      }
      children++;
    }
    expect(children).toBeGreaterThan(10);
  });

  it("keeps the 16-bit index at the segment budget's worst case", () => {
    const geometry = branchingPlant({ ...options, levels: 5, splits: 5, leafSize: 0.9 });
    const index = geometry.index!;
    let max = 0;
    for (let k = 0; k < index.count; k++) max = Math.max(max, index.getX(k));
    expect(max).toBeLessThan(65536);
    expect(max).toBe(geometry.attributes.position.count - 1);
  });

  it("winds every bark triangle outward and keeps the 16-bit index ceiling", () => {
    const geometry = branchingPlant({ ...options, levels: 4 });
    const position = geometry.attributes.position;
    const normal = geometry.attributes.normal;
    const index = geometry.index!;
    const bark = geometry.groups[0];
    expect(bark.materialIndex).toBe(0);
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    const n = new THREE.Vector3(), face = new THREE.Vector3();
    for (let k = bark.start; k < bark.start + bark.count; k += 3) {
      const ia = index.getX(k), ib = index.getX(k + 1), ic = index.getX(k + 2);
      a.fromBufferAttribute(position, ia);
      b.fromBufferAttribute(position, ib);
      c.fromBufferAttribute(position, ic);
      face.crossVectors(b.sub(a), c.sub(a));
      n.fromBufferAttribute(normal, ia);
      expect(face.dot(n)).toBeGreaterThan(0);
    }
    let max = 0;
    for (let k = 0; k < index.count; k++) max = Math.max(max, index.getX(k));
    expect(max).toBeLessThan(65536);
    expect(max).toBe(position.count - 1);
  });

  it("simpleTree and crossQuads gain no tangent attribute", () => {
    expect(simpleTree().attributes.tangent).toBeUndefined();
    expect(crossQuads(1, 1, 3).attributes.tangent).toBeUndefined();
  });

  it("simpleTree bakes bark v in metres (uv.y == position.y on every trunk vertex), canopy untouched (M1-08)", () => {
    const tree = simpleTree({ height: 6, trunkRadius: 0.22, canopyWidth: 3.6 });
    const index = tree.index!;
    const uv = tree.attributes.uv;
    const position = tree.attributes.position;
    const [trunk, canopy] = tree.groups;
    const trunkVerts = new Set<number>();
    for (let k = trunk.start; k < trunk.start + trunk.count; k++) trunkVerts.add(index.getX(k));
    expect(trunkVerts.size).toBeGreaterThan(0);
    for (const v of trunkVerts) {
      expect(uv.getY(v)).toBeCloseTo(position.getY(v), 6);
      expect(uv.getX(v)).toBeGreaterThanOrEqual(0);
      expect(uv.getX(v)).toBeLessThanOrEqual(1);
    }
    // Canopy cards keep the 0..1 UV the leaf alpha map is authored in.
    for (let k = canopy.start; k < canopy.start + canopy.count; k++) {
      const v = index.getX(k);
      expect(uv.getY(v)).toBeGreaterThanOrEqual(0);
      expect(uv.getY(v)).toBeLessThanOrEqual(1);
    }
  });
});

describe("leafNodes — phyllotaxis leaf attachment (L1)", () => {
  it("places consecutive leaves a golden angle apart around a straight twig", () => {
    // One straight terminal twig so the transported frame is constant along it:
    // consecutive leaf radials then differ by exactly the golden angle.
    const opts = { seed: 2, levels: 1, splits: 1, spread: 0, crook: 0, curvature: 0, height: 4 };
    const skeleton = plantSegments(opts);
    const frames = plantFrames(skeleton);
    expect(skeleton.tips.length).toBe(1);
    const twig = skeleton.tips[0];
    const nodes = leafNodes(skeleton, frames, { seed: 2, size: 0.1, spacing: 0.15 });
    expect(nodes.length).toBeGreaterThan(6);

    const axis = twig.dir.clone().normalize();
    const radialOf = (pos: THREE.Vector3) => {
      const rel = pos.clone().sub(twig.from);
      return rel.addScaledVector(axis, -rel.dot(axis)).normalize();
    };
    const expected = GOLDEN_ANGLE % (2 * Math.PI);
    for (let i = 1; i < nodes.length; i++) {
      const a = radialOf(nodes[i - 1].position);
      const b = radialOf(nodes[i].position);
      let ang = Math.acos(THREE.MathUtils.clamp(a.dot(b), -1, 1)); // unsigned 0..π
      const wrapped = Math.min(ang, 2 * Math.PI - ang);
      const target = Math.min(expected, 2 * Math.PI - expected);
      expect(wrapped).toBeCloseTo(target, 2); // EACH increment, not the mean
    }
  });

  it("caps the leaf count at the budget and scales with tip count", () => {
    const small = plantSegments({ seed: 1, levels: 2, splits: 2 });
    const big = plantSegments({ seed: 1, levels: 4, splits: 3 });
    const nSmall = leafNodes(small, plantFrames(small), { seed: 1, spacing: 0.05 }).length;
    const nBig = leafNodes(big, plantFrames(big), { seed: 1, spacing: 0.05 }).length;
    expect(big.tips.length).toBeGreaterThan(small.tips.length);
    expect(nBig).toBeGreaterThan(nSmall); // ∝ tip count

    const capped = leafNodes(big, plantFrames(big), { seed: 1, spacing: 0.01, maxLeaves: 100 });
    expect(capped.length).toBeLessThanOrEqual(100);
  });

  it("is deterministic per seed and distinct across seeds (skeleton held fixed)", () => {
    const skeleton = plantSegments({ seed: 7, levels: 3, splits: 3 });
    const frames = plantFrames(skeleton);
    const hash = (seed: number) =>
      leafNodes(skeleton, frames, { seed, spacing: 0.06 })
        .map((nd) => `${nd.position.x.toFixed(4)},${nd.position.y.toFixed(4)},${nd.position.z.toFixed(4)}`)
        .join("|");
    expect(hash(3)).toBe(hash(3)); // deterministic
    const seen = new Set<string>();
    for (let s = 0; s < 9; s++) seen.add(hash(s));
    expect(seen.size).toBe(9); // 9 seeds → 9 distinct leaf sets, same skeleton
  });

  it("droops the blade tips as gravitropism rises", () => {
    const skeleton = plantSegments({ seed: 5, levels: 3, splits: 3 });
    const frames = plantFrames(skeleton);
    const meanTipY = (droop: number) => {
      const nodes = leafNodes(skeleton, frames, { seed: 5, size: 0.12, spacing: 0.06, droop });
      let sum = 0;
      for (const nd of nodes) sum += nd.position.y + nd.midrib.y * nd.length; // blade tip y
      return sum / nodes.length;
    };
    expect(meanTipY(1.2)).toBeLessThan(meanTipY(0)); // tips fall, tested by displacement
  });

  it("leaves change nothing about the skeleton or bark buffers", () => {
    const opts = { seed: 8, levels: 3, splits: 3 };
    const bare = branchingPlant({ ...opts, leafSize: 0 });
    const leafy = branchingPlant({ ...opts, leafSize: 0.12 });
    // group 0 is bark on both; its vertices must be byte-identical.
    const barkVerts = bare.attributes.position.count;
    const a = bare.attributes.position.array as Float32Array;
    const b = leafy.attributes.position.array as Float32Array;
    for (let i = 0; i < barkVerts * 3; i++) expect(b[i]).toBe(a[i]);
    // leafSize 0 emits ONE group (bark only); leafy emits two (bark + leaves).
    expect(bare.groups.length).toBe(1);
    expect(leafy.groups.length).toBe(2);
  });
});

describe("buildLeaves — folded leaf geometry (L2)", () => {
  const skeleton = plantSegments({ seed: 4, levels: 3, splits: 3 });
  const frames = plantFrames(skeleton);
  const nodes = leafNodes(skeleton, frames, { seed: 4, size: 0.12, spacing: 0.06 });

  it("emits 6 verts / 4 triangles per leaf with finite unit normals", () => {
    const g = buildLeaves(nodes);
    expect(g.attributes.position.count).toBe(nodes.length * 6);
    expect(g.index!.count).toBe(nodes.length * 12);
    const n = g.attributes.normal;
    for (let i = 0; i < n.count; i++) {
      const len = Math.hypot(n.getX(i), n.getY(i), n.getZ(i));
      expect(Number.isFinite(len)).toBe(true);
      expect(len).toBeCloseTo(1, 4);
    }
  });

  it("every triangle has nonzero area", () => {
    const g = buildLeaves(nodes);
    const pos = g.attributes.position;
    const idx = g.index!;
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (let k = 0; k < idx.count; k += 3) {
      a.fromBufferAttribute(pos, idx.getX(k));
      b.fromBufferAttribute(pos, idx.getX(k + 1));
      c.fromBufferAttribute(pos, idx.getX(k + 2));
      const area = b.sub(a).cross(c.sub(a)).length() * 0.5;
      expect(area).toBeGreaterThan(0);
    }
  });

  it("index never wraps across every supported levels/splits, and maxIndex === count-1", () => {
    for (let levels = 0; levels <= 5; levels++) {
      for (let splits = 1; splits <= 5; splits++) {
        const g = branchingPlant({ seed: 1, levels, splits, leafSize: 0.12, leafSpacing: 0.04 });
        const idx = g.index!;
        let max = 0;
        for (let i = 0; i < idx.count; i++) max = Math.max(max, idx.getX(i));
        expect(max).toBeLessThan(65536);
        expect(max).toBe(g.attributes.position.count - 1); // wrap detector
      }
    }
  });

  it("the merged tree carries a leaf group and unit tangents", () => {
    const g = branchingPlant({ seed: 4, levels: 3, splits: 3, leafSize: 0.12 });
    expect(g.groups.length).toBe(2); // bark + leaves, one draw call each
    const t = g.attributes.tangent;
    expect(t).toBeTruthy();
    for (let i = 0; i < t.count; i++) {
      const len = Math.hypot(t.getX(i), t.getY(i), t.getZ(i));
      expect(len).toBeCloseTo(1, 3); // synthesised for the leaf part by the merge
    }
  });
});
