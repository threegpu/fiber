import { describe, it, expect, vi } from "vitest";
import type { WebGPURenderer } from "three/webgpu";
// @ts-expect-error The installed test-only d3-force has no declarations.
import { forceSimulation, forceManyBody } from "d3-force";
// @ts-expect-error The installed test-only d3-force-3d has no declarations.
import { forceSimulation as forceSimulation3d, forceManyBody as forceManyBody3d } from "d3-force-3d";
import { createForceState } from "./state";
import { createRepulsion } from "./repulsion";
import { createForceIntegrator } from "./integrator";
import { pairJitter, referenceRepulsion } from "../../test/force-reference";

function setup(count = 65) {
  const compute = vi.fn();
  const gl = { isWebGPURenderer: true, hasInitialized: () => true, compute,
    backend: { isWebGPUBackend: true, device: { limits: { maxBufferSize: 1 << 20, maxStorageBufferBindingSize: 1 << 20 } } },
    _attributes: { delete: vi.fn() },
  } as unknown as WebGPURenderer;
  return { state: createForceState(gl, { nodes: Array.from({ length: count }, (_, i) => ({ x: i, y: i * 2 })) }), compute };
}
describe("bounded GPU repulsion", () => {
  it.each([[1, 1], [63, 1], [64, 1], [65, 2], [1024, 16]])("dispatches %i nodes as %i full groups without early returns", (count, groups) => {
    const { state } = setup(count), pass = createRepulsion(state);
    expect(pass.count).toBeNull();
    expect(pass.dispatchSize).toEqual([groups]);
    expect(pass.workgroupSize[0]).toBe(64);
    pass.dispose(); state.dispose();
  });
  it("orders the charge pass between cooling and integration", () => {
    const { state, compute } = setup(); const pass = createRepulsion(state);
    const integrator = createForceIntegrator(state, {}, [pass]);
    integrator.step();
    expect(compute.mock.calls[0][0].map((p: { name: string }) => p.name)).toEqual(["ForceCooling", "ForceRepulsion", "ForceIntegrate"]);
    integrator.dispose(); pass.dispose(); state.dispose();
  });
  it.each([{ distanceMin: 0 }, { distanceMax: 10001 }, { distanceMin: 10, distanceMax: 5 }, { seed: -1 }, { seed: 2 ** 32 }, { seed: 1.1 }])("rejects bad controls %j", (options) => {
    const { state } = setup(); expect(() => createRepulsion(state, options)).toThrow(RangeError); state.dispose();
  });
  it("rejects a disposed state", () => {
    const { state } = setup(); state.dispose(); expect(() => createRepulsion(state)).toThrow(/disposed/);
  });
});
describe("independent charge reference", () => {
  it("matches a two-node analytical solution", () => {
    const result = referenceRepulsion([{ x: 0, y: 0 }, { x: 3, y: 4 }], 1);
    expect(result[0].x).toBeCloseTo(-3.6); expect(result[0].y).toBeCloseTo(-4.8);
    expect(result[1].x).toBeCloseTo(3.6); expect(result[1].y).toBeCloseTo(4.8);
  });
  it("matches exact stock D3 without axis-zero jitter", () => {
    const input = [{ x: -4, y: -3 }, { x: 2, y: 5 }, { x: 8, y: 1 }];
    const stock = forceSimulation(input.map((n) => ({ ...n }))).stop().alphaDecay(0).velocityDecay(0)
      .force("charge", forceManyBody().theta(0)); stock.tick();
    const result = referenceRepulsion(input, 1);
    result.forEach((d, i) => { expect(d.x).toBeCloseTo(stock.nodes()[i].vx, 10); expect(d.y).toBeCloseTo(stock.nodes()[i].vy, 10); });
  });
  it("matches a 3D analytical pair: 30 (3,4,12)/169", () => {
    const [a, b] = referenceRepulsion([{ x: 0, y: 0, z: 0 }, { x: 3, y: 4, z: 12 }], 1);
    for (const [key, d] of [["x", 3], ["y", 4], ["z", 12]] as const) { expect(a[key]).toBeCloseTo(-30 * d / 169, 12); expect(b[key]).toBeCloseTo(30 * d / 169, 12); }
  });
  it("matches exact stock d3-force-3d in 3D without axis-zero jitter", () => {
    const input = [{ x: -4, y: -3, z: 2 }, { x: 2, y: 5, z: -1 }, { x: 8, y: 1, z: 6 }];
    const stock = forceSimulation3d(input.map((n) => ({ ...n })), 3).stop().alphaDecay(0).velocityDecay(0)
      .force("charge", forceManyBody3d().theta(0)); stock.tick();
    const result = referenceRepulsion(input, 1);
    result.forEach((d, i) => {
      const n = stock.nodes()[i];
      expect(d.x).toBeCloseTo(n.vx, 10); expect(d.y).toBeCloseTo(n.vy, 10); expect(d.z).toBeCloseTo(n.vz, 10);
    });
  });
  it("has finite, deterministic, opposite jitter for coincident pairs", () => {
    for (let i = 0; i < 65; i++) for (let j = i + 1; j < 65; j++) for (let axis = 0; axis < 2; axis++) {
      const value = pairJitter(i, j, axis, 123);
      expect(Number.isFinite(value) && value !== 0).toBe(true);
      expect(value).toBe(-pairJitter(j, i, axis, 123));
    }
    const result = referenceRepulsion([{ x: 0, y: 0 }, { x: 0, y: 0 }], 1);
    expect(result[0].x).toBe(-result[1].x); expect(result[0].y).toBe(-result[1].y);
  });
});
