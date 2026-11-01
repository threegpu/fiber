import { describe, expect, it, vi } from "vitest";
import { OrthographicCamera, type WebGPURenderer } from "three/webgpu";
import { createForceState } from "./state";
import { createForceInteraction } from "./interaction";
import { createForceNodeMesh } from "./node-renderer";
import { createForceIntegrator } from "./integrator";

function setup() {
  const compute = vi.fn(), release = vi.fn();
  const renderer = { compute, isWebGPURenderer: true, hasInitialized: () => true,
    backend: { isWebGPUBackend: true, device: { limits: { maxBufferSize: 1 << 20, maxStorageBufferBindingSize: 1 << 20 } } },
    _attributes: { delete: release } } as unknown as WebGPURenderer;
  const state = createForceState(renderer, { nodes: [{ x: 1, y: 2 }] });
  return { compute, release, state, interaction: createForceInteraction(state) };
}
describe("GPU pick controls", () => {
  it("requires valid viewport/pointer controls and only submits the GPU query", () => {
    const o = setup(), camera = new OrthographicCamera(-100, 100, 100, -100);
    expect(() => o.interaction.pick(1, 2)).toThrow(/viewport/);
    expect(() => o.interaction.configure(camera, 0, 100)).toThrow(/viewport/);
    o.interaction.configure(camera, 100, 100);
    for (const value of [NaN, Infinity, 1e7]) expect(() => o.interaction.pick(value, 1)).toThrow(/pointer/);
    expect(o.compute).not.toHaveBeenCalled();
    o.interaction.pick(20, 30); o.interaction.clear();
    expect(o.compute.mock.calls.map(([node]) => node.name)).toEqual(["ForcePick", "ForceClearSelection"]);
    expect(o.state.buffers.nodes.version).toBe(0);
    o.interaction.dispose(); o.interaction.dispose(); expect(o.release).toHaveBeenCalledTimes(3);
    expect(() => o.interaction.pick(20, 30)).toThrow(/disposed/); o.state.dispose();
  });
  it("binds highlighting only to its matching live state", () => {
    const a = setup(), b = setup();
    expect(() => createForceNodeMesh(a.state, { interaction: b.interaction })).toThrow(/same state/);
    const view = createForceNodeMesh(a.state, { interaction: a.interaction });
    expect(view.positionAttribute).toBe(a.state.buffers.nodes); expect(view.mesh.material.colorNode).toBeTruthy();
    view.dispose(); a.interaction.dispose();
    expect(() => createForceNodeMesh(a.state, { interaction: a.interaction })).toThrow(/live/);
    a.state.dispose(); b.interaction.dispose(); b.state.dispose();
  });
  it("dispatches drag controls on its owner and rejects stale drag constraints", () => {
    const a = setup(), b = setup(), camera = new OrthographicCamera(-100, 100, 100, -100);
    a.interaction.configure(camera, 100, 100);
    a.interaction.begin(20, 30); a.interaction.move(30, 40); a.interaction.end();
    expect(a.compute.mock.calls.map(([node]) => Array.isArray(node) ? node.map((n) => n.name) : node.name))
      .toEqual([["ForcePick", "ForceBeginDrag"], "ForceMoveDrag", "ForceEndDrag"]);
    expect(() => createForceIntegrator(a.state, {}, [], b.interaction.resources)).toThrow(/owning/);
    const integrator = createForceIntegrator(a.state, {}, [], a.interaction.resources);
    a.interaction.dispose(); expect(() => integrator.step()).toThrow(/disposed/);
    integrator.dispose(); a.state.dispose(); b.interaction.dispose(); b.state.dispose();
  });
  it("keeps pan/pinch controls bounded and dispatches them without CPU graph work", () => {
    const o = setup(), camera = new OrthographicCamera(-100, 100, 100, -100);
    o.interaction.configure(camera, 100, 100);
    expect(() => o.interaction.pinchBegin(1, 2, NaN, 3)).toThrow(/pointers/);
    expect(o.compute).not.toHaveBeenCalled();
    o.interaction.pan(10, 20); o.interaction.pinchBegin(10, 20, 30, 40); o.interaction.pinchMove(20, 30, 40, 50);
    expect(o.compute.mock.calls.map(([node]) => node.name)).toEqual(["ForceBeginPan", "ForceBeginPinch", "ForceMovePinch"]);
    expect(o.state.buffers.nodes.version).toBe(0); o.interaction.dispose(); o.state.dispose();
  });
});
