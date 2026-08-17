import { describe, it, expect } from "vitest";
import {
  AIR,
  skinBlock,
  fillHeightfieldChunk,
  meshVoxelChunk,
  type FaceColorTable,
} from "./voxel-core";
import { sampleNoiseHeight, type NoiseSpec } from "./noise";

const SURFACE: NoiseSpec = {
  amplitude: 6,
  scale: 0.015,
  octaves: 2,
  ridged: false,
};

const PALETTE: FaceColorTable = {
  1: [0.3, 0.6, 0.2, 0.3, 0.6, 0.2, 0.3, 0.8, 0.2, 0.3, 0.6, 0.2, 0.3, 0.6, 0.2, 0.3, 0.6, 0.2],
  2: [0.5, 0.35, 0.2, 0.5, 0.35, 0.2, 0.5, 0.35, 0.2, 0.5, 0.35, 0.2, 0.5, 0.35, 0.2, 0.5, 0.35, 0.2],
  3: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
  4: [0.8, 0.7, 0.5, 0.8, 0.7, 0.5, 0.8, 0.7, 0.5, 0.8, 0.7, 0.5, 0.8, 0.7, 0.5, 0.8, 0.7, 0.5],
  5: [0.9, 0.9, 0.95, 0.9, 0.9, 0.95, 0.9, 0.9, 0.95, 0.9, 0.9, 0.95, 0.9, 0.9, 0.95, 0.9, 0.9, 0.95],
};

describe("skinBlock", () => {
  it("surface block (depthFromAir=0) in mid-range is grass (1)", () => {
    expect(skinBlock(5, 0, -10, 50)).toBe(1);
  });

  it("surface block at sand level is sand (4)", () => {
    expect(skinBlock(-9, 0, -10, 50)).toBe(4);
  });

  it("surface block at snow level is snow (5)", () => {
    expect(skinBlock(50, 0, -10, 50)).toBe(5);
  });

  it("depth 1-3 below surface is dirt (2)", () => {
    expect(skinBlock(5, 1, -10, 50)).toBe(2);
    expect(skinBlock(5, 3, -10, 50)).toBe(2);
  });

  it("depth 4+ below surface is stone (3)", () => {
    expect(skinBlock(5, 4, -10, 50)).toBe(3);
    expect(skinBlock(5, 10, -10, 50)).toBe(3);
  });
});

describe("fillHeightfieldChunk", () => {
  it("fills a chunk with non-zero blocks below the height field", () => {
    const cs = 4;
    const height = 16;
    const sx = cs + 2, sy = height + 2, sz = cs + 2;
    const out = new Uint8Array(sx * sy * sz);
    const heightAt = (x: number, z: number) => sampleNoiseHeight(SURFACE, x, z);

    fillHeightfieldChunk(-50, 50, heightAt, 0, -4, 0, sx, sy, sz, out);

    let nonAir = 0;
    for (let i = 0; i < out.length; i++) {
      if (out[i] !== AIR) nonAir++;
    }
    expect(nonAir).toBeGreaterThan(0);
  });

  it("is deterministic", () => {
    const cs = 4;
    const height = 16;
    const sx = cs + 2, sy = height + 2, sz = cs + 2;
    const a = new Uint8Array(sx * sy * sz);
    const b = new Uint8Array(sx * sy * sz);
    const heightAt = (x: number, z: number) => sampleNoiseHeight(SURFACE, x, z);

    fillHeightfieldChunk(-50, 50, heightAt, 0, -4, 0, sx, sy, sz, a);
    fillHeightfieldChunk(-50, 50, heightAt, 0, -4, 0, sx, sy, sz, b);

    expect(Array.from(a)).toEqual(Array.from(b));
  });
});

describe("meshVoxelChunk", () => {
  // meshVoxelChunk(blocks, chunkSize, minY, height, voxelSize, baseX, baseZ, faceColors)
  // internally: sx = chunkSize+2, sy = height+2, buffer = sx*sy*(chunkSize+2)
  // index = lz * sy * sx + ly * sx + lx (1-voxel padding border)

  function makeFilledBuffer(chunkSize: number, height: number): Uint8Array {
    const sx = chunkSize + 2;
    const sy = height + 2;
    const sz = chunkSize + 2;
    const buf = new Uint8Array(sx * sy * sz);
    // Fill interior (skip 1-voxel padding border) with stone
    for (let lz = 1; lz <= chunkSize; lz++) {
      for (let ly = 1; ly <= Math.min(3, height); ly++) {
        for (let lx = 1; lx <= chunkSize; lx++) {
          buf[lz * sy * sx + ly * sx + lx] = 3;
        }
      }
    }
    return buf;
  }

  it("produces geometry from a filled buffer", () => {
    const cs = 4, height = 8;
    const blocks = makeFilledBuffer(cs, height);

    const result = meshVoxelChunk(blocks, cs, 0, height, 1, 0, 0, PALETTE);

    expect(result).not.toBeNull();
    expect(result!.positions.length).toBeGreaterThan(0);
    expect(result!.index.length).toBeGreaterThan(0);
  });

  it("returns null for an all-air chunk", () => {
    const cs = 4, height = 8;
    const sx = cs + 2, sy = height + 2, sz = cs + 2;
    const blocks = new Uint8Array(sx * sy * sz);

    const result = meshVoxelChunk(blocks, cs, 0, height, 1, 0, 0, PALETTE);

    expect(result).toBeNull();
  });

  it("is deterministic", () => {
    const cs = 4, height = 8;

    const a = meshVoxelChunk(makeFilledBuffer(cs, height), cs, 0, height, 1, 0, 0, PALETTE);
    const b = meshVoxelChunk(makeFilledBuffer(cs, height), cs, 0, height, 1, 0, 0, PALETTE);

    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(Array.from(a!.positions)).toEqual(Array.from(b!.positions));
    expect(Array.from(a!.index)).toEqual(Array.from(b!.index));
  });
});
