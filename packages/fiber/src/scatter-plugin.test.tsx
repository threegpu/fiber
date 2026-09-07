import { describe, it, expect, beforeAll } from "vitest";
import { createElement } from "react";
import { create, act } from "react-test-renderer";
import { PluginRegistry } from "./plugin";
import { NoiseProvider, TerrainPlugin, terrainChannelValues } from "./terrain";
import { Scatter, placeSpecies, type ScatterSpecies } from "./scatter";
import type { HeightProvider } from "./noise";

beforeAll(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
});

const provider = new NoiseProvider(14, 0.008, 5, true);

// placeSpecies reads only name/density/scale/slopeMax/heightRange/tilt — never
// geometry/material — so a placement-only species needs no real GPU resources.
const species = {
  name: "tuft",
  geometry: {} as any,
  material: {} as any,
  density: 200,
  scale: [0.8, 1.4],
  slopeMax: 0.6, // exercises the slope path (slopeAt) through the adapter
  tilt: 0.15,
} as ScatterSpecies;

describe("scatter consumes the height channel", () => {
  it("channel-adapter placement is identical to the direct provider", () => {
    // Resolve the height channel the same way <Scatter> does at runtime:
    // terrain values -> registry -> resolve -> adapter provider.
    const registry = new PluginRegistry();
    registry.register(TerrainPlugin.bind(terrainChannelValues(provider)));
    const channel = registry.resolve("height");
    expect(channel?.provider).toBe("terrain");
    const adapter: HeightProvider = { heightAt: (x, z) => channel!.cpu!(x, z) as number };

    for (const [cx, cz, tier] of [[0, 0, 0], [3, -2, 0], [-5, 7, 1]] as const) {
      const viaChannel = placeSpecies(species, adapter, cx, cz, 64, tier);
      const viaProvider = placeSpecies(species, provider, cx, cz, 64, tier);
      expect(viaChannel.length).toBe(viaProvider.length);
      expect(viaChannel.length).toBeGreaterThan(0);
      for (let i = 0; i < viaChannel.length; i++) {
        expect(viaChannel[i].elements).toEqual(viaProvider[i].elements);
      }
    }
  });

  it("places each instance at the provider's height", () => {
    const registry = new PluginRegistry();
    registry.register(TerrainPlugin.bind(terrainChannelValues(provider)));
    const channel = registry.resolve("height");
    const adapter: HeightProvider = { heightAt: (x, z) => channel!.cpu!(x, z) as number };

    const matrices = placeSpecies(species, adapter, 0, 0, 64, 0);
    for (const m of matrices) {
      // Column-major Matrix4: translation is elements 12,13,14.
      const x = m.elements[12];
      const y = m.elements[13];
      const z = m.elements[14];
      expect(y).toBe(provider.heightAt(x, z));
    }
  });
});

describe("<Scatter> dispatcher", () => {
  it("throws with no provider and no PluginScope", () => {
    expect(() => {
      act(() => {
        create(createElement(Scatter, { species: [], getFocus: () => ({ x: 0, z: 0 }) }));
      });
    }).toThrow(/needs a `provider` prop, or a `height` channel/);
  });
});
