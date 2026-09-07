import { describe, it, expect } from "vitest";
import * as THREE from "three/webgpu";
import {
  cellAt,
  cellDirection,
  sphereCells,
  foliageAlphaTexture,
  type LeafPreset,
  type ScatterSpecies,
} from "./scatter";
import { NoiseProvider } from "./noise";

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
