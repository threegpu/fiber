import { describe, it, expect, beforeAll } from "vitest";
import { createElement } from "react";
import { create, act } from "react-test-renderer";
import { PluginScope, Plugin, useChannel } from "./plugin";
import {
  NoiseProvider,
  TerrainPlugin,
  TerrainHeightChannel,
  terrainChannelValues,
  terrainNormalAt,
  buildTerrainChunkGeometry,
} from "./terrain";

beforeAll(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
});

const provider = new NoiseProvider(14, 0.008, 5, true);
const POINTS: [number, number][] = [
  [0, 0],
  [37, -12],
  [-128.5, 64.25],
  [500, 500],
];

describe("terrainChannelValues", () => {
  it("height.cpu is exactly the provider", () => {
    const values = terrainChannelValues(provider);
    for (const [x, z] of POINTS) {
      expect(values.height.cpu!(x, z)).toBe(provider.heightAt(x, z));
    }
  });

  it("normal.cpu is the central-difference normal, unit length, up-facing", () => {
    const values = terrainChannelValues(provider);
    for (const [x, z] of POINTS) {
      const n = values.normal.cpu!(x, z) as THREEVector3;
      const expected = terrainNormalAt(provider, x, z);
      expect(n.x).toBeCloseTo(expected.x, 12);
      expect(n.y).toBeCloseTo(expected.y, 12);
      expect(n.z).toBeCloseTo(expected.z, 12);
      expect(Math.hypot(n.x, n.y, n.z)).toBeCloseTo(1, 6);
      expect(n.y).toBeGreaterThan(0); // never points into the ground
    }
  });
});

// Minimal structural shape — avoids importing three just for a type here.
interface THREEVector3 {
  x: number;
  y: number;
  z: number;
}

// Reads the height channel and renders its value at a fixed point, so the test
// can assert the resolved cpu view equals the provider through the registry.
function HeightProbe({ x, z }: { x: number; z: number }) {
  const channel = useChannel("height");
  const value = channel?.cpu ? (channel.cpu(x, z) as number) : NaN;
  return createElement("text", null, `${channel?.provider ?? "none"}:${value}`);
}

describe("TerrainPlugin in a PluginScope", () => {
  it("resolves the height channel to the terrain provider", () => {
    let root: ReturnType<typeof create>;
    act(() => {
      root = create(
        createElement(
          PluginScope,
          null,
          createElement(Plugin, { def: TerrainPlugin, values: terrainChannelValues(provider) }),
          createElement(HeightProbe, { x: 37, z: -12 }),
        ),
      );
    });
    const text = root!.root.findByType("text" as any);
    expect(text.children).toEqual([`terrain:${provider.heightAt(37, -12)}`]);
  });
});

// The load-bearing A2 claim: the `normal` channel IS the mesh normal, so a
// consumer orienting to it sits flush on the drawn ground. terrainNormalAt and
// buildTerrainChunkGeometry compute the normal separately; this binds their
// OUTPUTS so the two can never silently diverge (shared NORMAL_EPS guards the
// offset; this guards the formula).
describe("channel normal binds the mesh normal", () => {
  it("mesh normal attribute equals terrainNormalAt at a lattice vertex", () => {
    // chunkSize 128 / segments 64 → step 2, n = 65. Main-grid vertex (i=1, j=1)
    // sits at world (2, 2), buffer index j*n + i = 66.
    const g = buildTerrainChunkGeometry(provider, 0, 0, 128, 64, { heightRange: [-20, 20] });
    const normals = g.attributes.normal;
    const idx = 1 * 65 + 1;
    const expected = terrainNormalAt(provider, 2, 2);
    // 6 digits: the mesh stores normals as Float32, terrainNormalAt is Float64,
    // so they agree only to float32 precision (~1e-7). A real formula/eps
    // divergence would move a normal component by far more than that.
    expect(normals.getX(idx)).toBeCloseTo(expected.x, 6);
    expect(normals.getY(idx)).toBeCloseTo(expected.y, 6);
    expect(normals.getZ(idx)).toBeCloseTo(expected.z, 6);
  });
});

describe("TerrainHeightChannel standalone", () => {
  it("renders null and does not throw with no PluginScope", () => {
    let root: ReturnType<typeof create>;
    act(() => {
      root = create(createElement(TerrainHeightChannel, { provider }));
    });
    expect(root!.toJSON()).toBeNull();
  });
});
