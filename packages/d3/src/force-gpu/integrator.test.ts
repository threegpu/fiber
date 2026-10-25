import { describe, expect, it, vi } from "vitest";
import type { WebGPURenderer } from "three/webgpu";
import { createForceState } from "./state";
import { createForceIntegrator } from "./integrator";
// @ts-expect-error The installed test-only d3-force 3.0.0 has no declarations.
import { forceSimulation, forceX, forceY } from "d3-force";
import { referenceStep } from "../../test/force-reference";

function setup(count = 1) {
  const compute = vi.fn();
  const gl = { isWebGPURenderer: true, hasInitialized: () => true, compute,
    backend: { isWebGPUBackend: true, device: { limits: {
      maxBufferSize: 1 << 20, maxStorageBufferBindingSize: 1 << 20,
    } } }, _attributes: { delete: vi.fn() },
  } as unknown as WebGPURenderer;
  const state = createForceState(gl, { nodes: Array.from({ length: count }, () => ({ x: 2, y: 3, vx: 4, vy: 5 })) });
  return { state, compute };
}

describe("private GPU force integrator host controls", () => {
  it("orders GPU cooling before node integration and never updates CPU positions", () => {
    const { state, compute } = setup(); const initial = [...state.buffers.nodes.array];
    const integrator = createForceIntegrator(state);
    integrator.step(); integrator.step();
    expect(compute).toHaveBeenCalledTimes(2);
    const passes = compute.mock.calls[0][0];
    expect(passes).toHaveLength(2);
    expect(passes.map((p: { name: string }) => p.name)).toEqual(["ForceCooling", "ForceIntegrate"]);
    expect(passes.every((p: { isComputeNode: boolean }) => p.isComputeNode)).toBe(true);
    expect([...state.buffers.nodes.array]).toEqual(initial);
    expect(state.buffers.nodes.version).toBe(0);
    integrator.dispose(); state.dispose();
  });

  it("does not dispatch while paused, empty or disposed", () => {
    const { state, compute } = setup(); const integrator = createForceIntegrator(state);
    integrator.setControls({ paused: true }); integrator.step(); expect(compute).not.toHaveBeenCalled();
    integrator.setControls({ paused: false }); integrator.step(); expect(compute).toHaveBeenCalledTimes(1);
    integrator.dispose(); expect(() => integrator.step()).toThrow(/disposed/);
    expect(() => integrator.setControls({ targetX: 0 })).toThrow(/disposed/);
    const empty = setup(0); const noNodes = createForceIntegrator(empty.state); noNodes.step();
    expect(empty.compute).not.toHaveBeenCalled();
    state.dispose(); noNodes.dispose(); empty.state.dispose();
  });

  it("rejects disposed state and bad controls without dispatch", () => {
    const { state, compute } = setup();
    expect(() => createForceIntegrator(state, { retention: 1.1 })).toThrow(RangeError);
    const integrator = createForceIntegrator(state);
    for (const patch of [{ targetX: NaN }, { strengthY: -1 }, { alphaDecay: Infinity }, { paused: 1 }]) {
      expect(() => integrator.setControls(patch as never)).toThrow();
    }
    expect(compute).not.toHaveBeenCalled();
    state.dispose(); expect(() => integrator.step()).toThrow(/disposed/);
    expect(() => createForceIntegrator(state)).toThrow(/disposed/);
    integrator.dispose();
  });

  it("changes only pin/alpha records on explicit user controls", () => {
    const { state } = setup(); const integrator = createForceIntegrator(state);
    integrator.setPin(0, { fx: 0 });
    expect([...state.buffers.pins.array]).toEqual([0, 0, 1, 0]);
    expect(state.buffers.pins.version).toBe(1);
    expect(state.buffers.nodes.version).toBe(0);
    integrator.reheat(0.75); expect(state.buffers.alpha.array[0]).toBe(0.75);
    expect(state.buffers.alpha.version).toBe(1);
    expect(() => integrator.setPin(1, { fx: 3 })).toThrow(RangeError);
    expect(() => integrator.reheat(NaN)).toThrow(RangeError);
    integrator.dispose(); state.dispose();
  });
});

describe("independent scalar reference", () => {
  it("has an analytical velocity-only step", () => {
    const result = referenceStep([{ x: 2, y: 3, vx: 4, vy: 5 }], 1,
      { alphaDecay: 0, retention: 0.5, strengthX: 0, strengthY: 0 });
    expect(result.nodes[0]).toMatchObject({ x: 4, y: 5.5, vx: 2, vy: 2.5 });
  });
  it("matches stock D3 for the supported forceX/forceY subset", () => {
    const input = [{ x: 4, y: -3, vx: 1, vy: -2 }, { x: -8, y: 7, vx: 2, vy: 3, fx: 0 }];
    const stock = forceSimulation(input.map((n) => ({ ...n }))).stop().alphaDecay(0.02).alphaTarget(0.1)
      .velocityDecay(0.4).force("x", forceX(10).strength(0.07)).force("y", forceY(-5).strength(0.03));
    let reference: ReturnType<typeof referenceStep> = { nodes: input, alpha: 1 };
    for (let i = 0; i < 100; i++) {
      stock.tick(); reference = referenceStep(reference.nodes, reference.alpha,
        { alphaDecay: 0.02, alphaTarget: 0.1, targetX: 10, targetY: -5, strengthX: 0.07, strengthY: 0.03 });
    }
    for (let i = 0; i < input.length; i++) for (const key of ["x", "y", "vx", "vy"] as const) {
      expect(reference.nodes[i][key]).toBeCloseTo(stock.nodes()[i][key]!, 10);
    }
    expect(reference.alpha).toBeCloseTo(stock.alpha(), 12);
  });
});
