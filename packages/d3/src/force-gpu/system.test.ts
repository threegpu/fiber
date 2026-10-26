import { describe, expect, it, vi } from "vitest";
import { Group, type WebGPURenderer } from "three/webgpu";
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
