import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WebGPURenderer } from "three/webgpu";
import { createForceState } from "./state";
import { createForceInteractionState, FORCE_NO_SELECTION } from "./interaction-state";

const allocation = vi.hoisted(() => ({ count: 0, failAt: Infinity }));
vi.mock("three/webgpu", async (original) => {
  const three = await original<typeof import("three/webgpu")>();
  return { ...three, StorageBufferAttribute: class extends three.StorageBufferAttribute {
    constructor(array: Float32Array | Uint32Array, size: number) {
      if (++allocation.count === allocation.failAt) throw new Error("allocation failed");
      super(array, size);
    }
  } };
});
beforeEach(() => { allocation.count = 0; allocation.failAt = Infinity; });

function owner() {
  const release = vi.fn();
  const renderer = { isWebGPURenderer: true, hasInitialized: () => true,
    backend: { isWebGPUBackend: true, device: { limits: { maxBufferSize: 1 << 20, maxStorageBufferBindingSize: 1 << 20 } } },
    _attributes: { delete: release } } as unknown as WebGPURenderer;
  return { renderer, release };
}
describe("GPU force interaction storage", () => {
  it("owns only64extra bytes and leaves node seeds unchanged", () => {
    const o = owner(), state = createForceState(o.renderer, { nodes: [{ x: 2, y: 3 }] });
    const input = [...state.buffers.nodes.array], interaction = createForceInteractionState(state);
    expect(interaction.state).toBe(state); expect(interaction.byteLength).toBe(64);
    expect([...interaction.buffers.selection.array]).toEqual([FORCE_NO_SELECTION, 0, 0, 0]);
    expect([...interaction.buffers.view.array]).toEqual([1, 0, 0, 0, 0, 0, 0, 1]);
    expect([...interaction.buffers.drag.array]).toEqual([0, 0, 0, 0]);
    expect([...state.buffers.nodes.array]).toEqual(input); expect(state.buffers.nodes.version).toBe(0);
    interaction.dispose(); state.dispose();
  });
  it("respects the caller's original aggregate budget", () => {
    const o = owner(), graph = { nodes: [{ x: 0, y: 0 }] };
    const measured = createForceState(o.renderer, graph); const bytes = measured.byteLength; measured.dispose();
    const tight = createForceState(o.renderer, graph, { maxBytes: bytes + 63 });
    expect(() => createForceInteractionState(tight)).toThrow(/budget/); tight.dispose();
    const enough = createForceState(o.renderer, graph, { maxBytes: bytes + 64 });
    const interaction = createForceInteractionState(enough); interaction.dispose(); enough.dispose();
  });
  it("adds a second drag vec4 only in 3D", () => {
    const o = owner(), state = createForceState(o.renderer, { nodes: [{ x: 1, y: 2, z: 3 }] }, { dimensions: 3 });
    const interaction = createForceInteractionState(state);
    expect(interaction.byteLength).toBe(80); expect([...interaction.buffers.drag.array]).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    interaction.dispose(); state.dispose();
  });
  it("allows one live interaction per state and fresh handles after disposal", () => {
    const o = owner(), state = createForceState(o.renderer, { nodes: [] });
    const first = createForceInteractionState(state);
    expect(() => createForceInteractionState(state)).toThrow(/already/);
    first.dispose(); first.dispose(); expect(o.release).toHaveBeenCalledTimes(3);
    const next = createForceInteractionState(state);
    expect(next.buffers.selection).not.toBe(first.buffers.selection); next.dispose(); state.dispose();
    expect(() => createForceInteractionState(state)).toThrow(/disposed/);
  });
  it("checks device limits before allocation and tries all releases after an error", () => {
    const o = owner(), state = createForceState(o.renderer, { nodes: [] });
    const device = o.renderer.backend as unknown as { device: { limits: { maxStorageBufferBindingSize: number } } };
    device.device.limits.maxStorageBufferBindingSize = 8;
    expect(() => createForceInteractionState(state)).toThrow(/limit/);
    expect(o.release).not.toHaveBeenCalled(); device.device.limits.maxStorageBufferBindingSize = 1 << 20;
    const interaction = createForceInteractionState(state);
    o.release.mockImplementationOnce(() => { throw new Error("release failed"); });
    expect(() => interaction.dispose()).toThrow(/release/); expect(o.release).toHaveBeenCalledTimes(3);
    expect(() => createForceInteractionState(state)).toThrow(/already/);
    interaction.dispose(); expect(o.release).toHaveBeenCalledTimes(3); state.dispose();
  });
  it("releases partial allocations and retries only after successful cleanup", () => {
    const o = owner(), state = createForceState(o.renderer, { nodes: [] });
    allocation.failAt = allocation.count + 2;
    expect(() => createForceInteractionState(state)).toThrow(/allocation/);
    expect(o.release).toHaveBeenCalledTimes(1);
    allocation.failAt = Infinity;
    const next = createForceInteractionState(state); next.dispose(); state.dispose();
  });
});
