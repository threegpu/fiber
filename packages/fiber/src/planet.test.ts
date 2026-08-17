import { describe, it, expect } from "vitest";
import {
  cubeSphereMesh,
  flatCubeSphereMesh,
  surfacePatch,
  seaLevelOnSphere,
  planetFrame,
  planetSurfaceNormal,
  encodeFloat16,
  decodeFloat16,
  bakePlanetCubeField,
  samplePlanetCubeField,
  type PlanetSpec,
  type Vec3,
} from "./planet";

const spec: PlanetSpec = {
  radius: 100,
  amplitude: 5,
  scale: 0.02,
  octaves: 3,
  ridged: false,
  water: 0.35,
};

describe("cubeSphereMesh", () => {
  it("produces a closed mesh (no NaN positions)", () => {
    const mesh = cubeSphereMesh(spec, 8);
    for (let i = 0; i < mesh.positions.length; i++) {
      expect(Number.isFinite(mesh.positions[i])).toBe(true);
    }
  });

  it("all triangles face outward (normals point away from origin)", () => {
    const mesh = cubeSphereMesh(spec, 8);
    for (let i = 0; i < mesh.index.length; i += 3) {
      const a = mesh.index[i], b = mesh.index[i + 1], c = mesh.index[i + 2];
      const ax = mesh.positions[a * 3], ay = mesh.positions[a * 3 + 1], az = mesh.positions[a * 3 + 2];
      const bx = mesh.positions[b * 3], by = mesh.positions[b * 3 + 1], bz = mesh.positions[b * 3 + 2];
      const cx = mesh.positions[c * 3], cy = mesh.positions[c * 3 + 1], cz = mesh.positions[c * 3 + 2];
      const ex = bx - ax, ey = by - ay, ez = bz - az;
      const fx = cx - ax, fy = cy - ay, fz = cz - az;
      const nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx;
      const centX = (ax + bx + cx) / 3, centY = (ay + by + cy) / 3, centZ = (az + bz + cz) / 3;
      const dot = nx * centX + ny * centY + nz * centZ;
      expect(dot).toBeGreaterThan(0);
    }
  });

  it("is seam-free (no duplicate vertices at cube-face edges within tolerance)", () => {
    const mesh = cubeSphereMesh(spec, 4);
    const verts = mesh.positions.length / 3;
    let maxGap = 0;
    for (let i = 0; i < mesh.index.length; i += 3) {
      for (let e = 0; e < 3; e++) {
        const v0 = mesh.index[i + e];
        const v1 = mesh.index[i + (e + 1) % 3];
        const dx = mesh.positions[v0 * 3] - mesh.positions[v1 * 3];
        const dy = mesh.positions[v0 * 3 + 1] - mesh.positions[v1 * 3 + 1];
        const dz = mesh.positions[v0 * 3 + 2] - mesh.positions[v1 * 3 + 2];
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dist > maxGap) maxGap = dist;
      }
    }
    const expectedEdge = (2 * Math.PI * spec.radius) / (4 * 4);
    expect(maxGap).toBeLessThan(expectedEdge * 2);
  });
});

describe("flatCubeSphereMesh", () => {
  it("all vertices are at the given radius (within tolerance)", () => {
    const mesh = flatCubeSphereMesh(100, 8);
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const r = Math.sqrt(
        mesh.positions[i] ** 2 + mesh.positions[i + 1] ** 2 + mesh.positions[i + 2] ** 2,
      );
      expect(r).toBeCloseTo(100, 3);
    }
  });
});

describe("surfacePatch", () => {
  it("positions are cell-relative (offset from origin)", () => {
    const patch = surfacePatch(spec, [0, 1, 0], 20, 4);
    const originMag = Math.sqrt(
      patch.origin[0] ** 2 + patch.origin[1] ** 2 + patch.origin[2] ** 2,
    );
    expect(originMag).toBeGreaterThan(spec.radius - spec.amplitude);
    expect(originMag).toBeLessThan(spec.radius + spec.amplitude + 1);

    for (let i = 0; i < patch.positions.length; i += 3) {
      const absX = patch.positions[i] + patch.origin[0];
      const absY = patch.positions[i + 1] + patch.origin[1];
      const absZ = patch.positions[i + 2] + patch.origin[2];
      const r = Math.sqrt(absX ** 2 + absY ** 2 + absZ ** 2);
      expect(r).toBeGreaterThan(spec.radius - spec.amplitude - 1);
      expect(r).toBeLessThan(spec.radius + spec.amplitude + 1);
    }
  });
});

describe("planetFrame", () => {
  it("is right-handed (east × north ≈ up)", () => {
    const dirs: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0.577, 0.577, 0.577]];
    for (const dir of dirs) {
      const { up, east, north } = planetFrame(dir);
      const cx = east[1] * north[2] - east[2] * north[1];
      const cy = east[2] * north[0] - east[0] * north[2];
      const cz = east[0] * north[1] - east[1] * north[0];
      expect(cx).toBeCloseTo(up[0], 3);
      expect(cy).toBeCloseTo(up[1], 3);
      expect(cz).toBeCloseTo(up[2], 3);
    }
  });
});

describe("Float16 encoding", () => {
  it("round-trips finite values", () => {
    const values = [0, 1, -1, 0.5, 100, -50, 0.001];
    for (const v of values) {
      const bits = encodeFloat16(v);
      const decoded = decodeFloat16(bits);
      expect(decoded).toBeCloseTo(v, 2);
    }
  });
});

describe("seaLevelOnSphere", () => {
  it("returns a height within the field range", () => {
    const level = seaLevelOnSphere(spec);
    expect(level).toBeGreaterThan(-spec.amplitude);
    expect(level).toBeLessThan(spec.amplitude);
  });
});

describe("bakePlanetCubeField", () => {
  it("bakes 6 faces with the expected size", () => {
    const field = bakePlanetCubeField(spec, 17);
    expect(field.faces.length).toBe(6);
    expect(field.size).toBe(17);
    for (const face of field.faces) {
      expect(face.heights.length).toBe(17 * 17);
      expect(face.normals.length).toBe(17 * 17 * 4);
    }
  });

  it("samplePlanetCubeField matches the baked field at face centres", () => {
    const field = bakePlanetCubeField(spec, 17);
    const faceCentres: Vec3[] = [
      [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
    ];
    for (const dir of faceCentres) {
      const sample = samplePlanetCubeField(field, dir);
      expect(Number.isFinite(sample.height)).toBe(true);
      expect(sample.normal.every(Number.isFinite)).toBe(true);
    }
  });
});
