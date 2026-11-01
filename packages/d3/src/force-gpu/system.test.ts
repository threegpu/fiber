import { describe, expect, it, vi } from "vitest";
import { Group, OrthographicCamera, type WebGPURenderer } from "three/webgpu";
import { createForceSystem, forceLossSubscriberCount } from "./system";

function owner(bindings = 8) {
  let lose!: (info: { reason: string; message: string }) => void;
  const lost = new Promise<{ reason: string; message: string }>((resolve) => { lose = resolve; });
  const compute = vi.fn(), release = vi.fn();
  const renderer = { isWebGPURenderer: true, hasInitialized: () => true, compute,
    backend: { isWebGPUBackend: true, device: { lost, limits: {
      maxBufferSize: 1 << 20, maxStorageBufferBindingSize: 1 << 20, maxStorageBuffersPerShaderStage: bindings,
    } } }, _attributes: { delete: release },
  } as unknown as WebGPURenderer;
  return { renderer, compute, release, lose };
}
const graph = { nodes: [{ x: -10, y: -5 }, { x: 10, y: 5 }], links: [{ source: 0, target: 1 }] };

describe("private force system lifetime", () => {
  it("opts into same-state interaction and permits paused input without stepping the solver", () => {
    const o = owner(), plain = createForceSystem(o.renderer, graph);
    expect(plain.input).toBeUndefined(); expect(plain.interaction).toBeUndefined(); plain.dispose();
    const system = createForceSystem(o.renderer, graph, undefined, { interactive: true });
    expect(system.interaction?.state).toBe(system.state);
    expect(system.interaction?.state.renderer).toBe(o.renderer);
    const camera = new OrthographicCamera(-100, 100, 100, -100, 0.1, 100); camera.position.z = 10;
    camera.updateMatrixWorld(true); system.configure(camera, 200, 200);
    system.setPaused(true); const input = system.input!;
    input.down(input.generation, 1, 90, 105, true); input.move(input.generation, 1, 110, 110); input.up(input.generation, 1);
    system.tick();
    expect(o.compute.mock.calls.map(([p]) => Array.isArray(p) ? p.map((n) => n.name) : p.name))
      .toEqual([["ForcePick", "ForceBeginDrag"], "ForceMoveDrag", "ForceEndDrag"]);
    expect(system.state.buffers.nodes.version).toBe(0);
    system.dispose(); expect(o.release).toHaveBeenCalledTimes(21);
    const calls = o.compute.mock.calls.length;
    input.down(input.generation, 1, 1, 2, true); expect(o.compute).toHaveBeenCalledTimes(calls);
  });
  it("clears on background and submits no input or cleanup after device loss", async () => {
    const o = owner(), system = createForceSystem(o.renderer, graph, undefined, { interactive: true });
    const camera = new OrthographicCamera(); camera.updateMatrixWorld(true); system.configure(camera, 200, 200);
    const input = system.input!, g = input.generation;
    input.down(g, 1, 1, 2, true); system.setForeground(false);
    expect(o.compute.mock.calls.slice(-2).map(([p]) => p.name)).toEqual(["ForceEndDrag", "ForceClearSelection"]);
    const count = o.compute.mock.calls.length;
    input.down(input.generation, 2, 3, 4, true); input.move(g, 1, 3, 4); expect(o.compute).toHaveBeenCalledTimes(count);
    system.setForeground(true); input.down(input.generation, 3, 5, 6, true);
    o.lose({ reason: "unknown", message: "test loss" }); await Promise.resolve();
    const afterLoss = o.compute.mock.calls.length;
    input.move(input.generation, 3, 7, 8); input.cancel(); system.setForeground(true); system.tick(); system.dispose();
    expect(o.compute).toHaveBeenCalledTimes(afterLoss); expect(o.release).toHaveBeenCalledTimes(12);
  });
  it("releases an interactive partial construction and continues cleanup after errors", () => {
    const o = owner(5);
    expect(() => createForceSystem(o.renderer, graph, undefined, { interactive: true })).toThrow(/6 storage/);
    expect(o.release).toHaveBeenCalledTimes(12);
    const next = owner(), system = createForceSystem(next.renderer, graph, undefined, { interactive: true });
    next.release.mockImplementationOnce(() => { throw new Error("destroy failed"); });
    expect(() => system.dispose()).toThrow(/release/); expect(next.release).toHaveBeenCalledTimes(12);
  });
  it("owns the same state for all ordered kernels and both draw batches", () => {
    const o = owner(), system = createForceSystem(o.renderer, graph);
    expect(system.group.children).toHaveLength(2);
    expect(system.state.renderer).toBe(o.renderer);
    system.tick();
    expect(o.compute.mock.calls[0][0].map((p: { name: string }) => p.name)).toEqual([
      "ForceCooling", "ForceRepulsion", "ForceLinks", "ForceIntegrate",
    ]);
    expect(system.state.buffers.nodes.version).toBe(0);
    system.dispose();
  });
  it("pauses without dispatch and applies explicit controls without CPU positions", () => {
    const o = owner(), system = createForceSystem(o.renderer, graph);
    system.setPaused(true);
    for (let i = 0; i < 100; i++) system.tick();
    expect(o.compute).not.toHaveBeenCalled();
    system.reheat(); system.setPin(0, { fx: 0, fy: 0 });
    expect(system.state.buffers.nodes.version).toBe(0);
    system.setPaused(false); system.tick(); expect(o.compute).toHaveBeenCalledTimes(1);
    system.dispose();
  });
  it("releases partial construction if a later kernel cannot bind", () => {
    const o = owner(5);
    expect(() => createForceSystem(o.renderer, graph)).toThrow(/6 storage/);
    expect(o.release).toHaveBeenCalledTimes(9);
    expect(new Set(o.release.mock.calls.map(([a]) => a)).size).toBe(9);
  });
  it("removes the scene objects and disposes each state once", () => {
    const o = owner(), system = createForceSystem(o.renderer, graph), parent = new Group();
    parent.add(system.group); system.tick();
    system.dispose(); system.dispose();
    expect(parent.children).toHaveLength(0); expect(system.group.children).toHaveLength(0);
    expect(system.disposed).toBe(true); expect(system.state.disposed).toBe(true);
    expect(o.release).toHaveBeenCalledTimes(9);
    expect(() => system.tick()).toThrow(/disposed/);
    const next = createForceSystem(o.renderer, graph);
    expect(next.state.buffers.nodes).not.toBe(system.state.buffers.nodes);
    next.dispose();
  });
  it("notifies only the active generation and cannot resume a lost device", async () => {
    const o = owner(), oldLost = vi.fn(), currentLost = vi.fn();
    const old = createForceSystem(o.renderer, graph, oldLost); old.dispose();
    expect(forceLossSubscriberCount(o.renderer)).toBe(0);
    const current = createForceSystem(o.renderer, graph, currentLost); current.tick();
    expect(forceLossSubscriberCount(o.renderer)).toBe(1);
    o.lose({ reason: "unknown", message: "test loss" }); await Promise.resolve();
    expect(oldLost).not.toHaveBeenCalled(); expect(currentLost).toHaveBeenCalledTimes(1);
    expect(current.lost).toBe(true);
    current.setPaused(false); current.tick(); expect(o.compute).toHaveBeenCalledTimes(1);
    current.dispose(); expect(forceLossSubscriberCount(o.renderer)).toBe(0);
  });
  it("tries the remaining cleanup after a resource release throws", () => {
    const o = owner(), system = createForceSystem(o.renderer, graph);
    o.release.mockImplementationOnce(() => { throw new Error("destroy failed"); });
    expect(() => system.dispose()).toThrow(/release/);
    expect(system.disposed).toBe(true); expect(o.release).toHaveBeenCalledTimes(9);
    system.dispose(); expect(o.release).toHaveBeenCalledTimes(9);
  });
});
