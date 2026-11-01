import { describe, expect, it, vi } from "vitest";
import type { WebGPURenderer } from "three/webgpu";
// @ts-expect-error Test-only stock d3-force has no declarations installed.
import { forceSimulation, forceLink } from "d3-force";
import { createForceState } from "./state";
import { createLinkForce } from "./links";
import { referenceLinks } from "../../test/force-reference";
import { assertFiniteForceSnapshot } from "../../test/force-links-proof";

function setup(maxBindings = 8) {
  const gl = { isWebGPURenderer: true, hasInitialized: () => true,
    backend: { isWebGPUBackend: true, device: { limits: { maxStorageBuffersPerShaderStage: maxBindings,
      maxBufferSize: 1 << 20, maxStorageBufferBindingSize: 1 << 20 } } }, _attributes: { delete: vi.fn() },
  } as unknown as WebGPURenderer;
  return createForceState(gl, { nodes: [{ x: 0, y: 0 }, { x: 3, y: 4 }], links: [{ source: 0, target: 1 }] });
}
describe("GPU link force", () => {
  it("rejects missing or nonfinite evidence before an error comparison can pass vacuously", () => {
    expect(() => assertFiniteForceSnapshot(new Float32Array(0), 1)).toThrow(/missing/);
    for (const value of [NaN, Infinity, -Infinity]) {
      expect(() => assertFiniteForceSnapshot(new Float32Array([0, 0, value, 0]), 1)).toThrow(/nonfinite/);
    }
    expect(() => assertFiniteForceSnapshot(new Float32Array([0, 0, 0, 0]), 1)).not.toThrow();
  });
  it("builds one invocation per node on the owning state", () => {
    const state = setup(), pass = createLinkForce(state);
    expect(pass.name).toBe("ForceLinks"); expect(pass.count).toBe(2);
    pass.dispose(); state.dispose();
  });
  it("refuses an owner with too few shader bindings", () => {
    const state = setup(5);
    expect(() => createLinkForce(state)).toThrow(/6 storage/);
    state.dispose();
  });
  it.each([-1, 2 ** 32, 0.5, NaN])("rejects invalid seed %s", (seed) => {
    const state = setup(); expect(() => createLinkForce(state, seed)).toThrow(RangeError); state.dispose();
  });
  it("rejects disposed state", () => {
    const state = setup(); state.dispose(); expect(() => createLinkForce(state)).toThrow(/disposed/);
  });
});
describe("independent snapshot link rule", () => {
  it("matches an analytical pair and stock D3 for independent links", () => {
    const input = [{ x: 0, y: 0 }, { x: 3, y: 4 }, { x: 10, y: 10 }, { x: 16, y: 18 }];
    const links = [{ source: 0, target: 1 }, { source: 2, target: 3 }];
    const result = referenceLinks(input, links, 1);
    expect(result[0]).toEqual({ x: -7.5, y: -10 }); expect(result[1]).toEqual({ x: 7.5, y: 10 });
    const stock = forceSimulation(input.map((n) => ({ ...n }))).stop().alphaDecay(0).velocityDecay(0)
      .force("links", forceLink(links.map((l) => ({ ...l })))); stock.tick();
    result.forEach((d, i) => { expect(d.x).toBeCloseTo(stock.nodes()[i].vx, 10); expect(d.y).toBeCloseTo(stock.nodes()[i].vy, 10); });
  });
  it("records the difference from sequential stock D3 for shared nodes", () => {
    const input = [{ x: 0, y: 0 }, { x: 3, y: 4 }, { x: 10, y: 12 }];
    const links = [{ source: 0, target: 1 }, { source: 0, target: 2 }];
    const snapshot = referenceLinks(input, links, 1);
    const stock = forceSimulation(input.map((n) => ({ ...n }))).stop().alphaDecay(0).velocityDecay(0)
      .force("links", forceLink(links.map((l) => ({ ...l })))); stock.tick();
    expect(Math.abs(snapshot[0].x - stock.nodes()[0].vx)).toBeGreaterThan(0.01);
    expect(snapshot.flatMap((n) => [n.x, n.y]).every(Number.isFinite)).toBe(true);
  });
});
