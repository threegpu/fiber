import { describe, it, expect } from "vitest";
import * as THREE from "three/webgpu";
import { cellAt, cellDirection, sphereCells, type ScatterSpecies } from "./scatter";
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
