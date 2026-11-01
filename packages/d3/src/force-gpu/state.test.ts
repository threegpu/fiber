import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WebGPURenderer } from "three/webgpu";
import { createForceState, FORCE_MAX_NODES, FORCE_MAX_LINKS, type ForceGraph } from "./state";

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

function owner() {
  const release = vi.fn();
  const renderer = {
    isWebGPURenderer: true, hasInitialized: () => true,
    backend: { isWebGPUBackend: true, device: { limits: {
      maxBufferSize: 1 << 20, maxStorageBufferBindingSize: 1 << 20,
    } } },
    _attributes: { delete: release },
  };
  return { renderer, release, gl: renderer as unknown as WebGPURenderer };
}
beforeEach(() => { allocation.count = 0; allocation.failAt = Infinity; });

describe("private GPU force state", () => {
  it("packs positions, velocities and independent zero-coordinate pins", () => {
    const o = owner();
    const state = createForceState(o.gl, { nodes: [
      { x: 3, y: 4, vx: 2, vy: -1, fx: 0 }, { x: -3, y: -4, fy: 0, charge: 12 },
    ] });
    expect([...state.buffers.nodes.array]).toEqual([0, 4, 0, -1, -3, 0, 0, 0]);
    expect([...state.buffers.pins.array]).toEqual([0, 0, 1, 0, 0, 0, 0, 1]);
    expect([...state.buffers.charge.array]).toEqual([-30, 12]);
    expect([...state.buffers.alpha.array]).toEqual([1]);
    expect(state.buffers.nodes.itemSize).toBe(4);
    expect(state.count).toBe(2);
    expect(state.renderer).toBe(o.gl);
    expect(o.release).not.toHaveBeenCalled();
  });

  it("builds degree-biased adjacency, preserving duplicate links", () => {
    const state = createForceState(owner().gl, {
      nodes: [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }],
      links: [{ source: 0, target: 1 }, { source: 0, target: 2 }, { source: 0, target: 1, distance: 4, strength: 0.5 }],
    });
    expect([...state.buffers.offsets.array]).toEqual([0, 3, 5, 6]);
    expect([...state.buffers.endpoints.array]).toEqual([0, 1, 0, 2, 0, 1]);
    expect([...state.buffers.incidence.array]).toEqual([
      1, 0, 1, 0, 2, 1, 1, 0, 1, 2, 1, 0,
      0, 0, 0, 0, 0, 2, 0, 0, 0, 1, 0, 0,
    ]);
    expect([...state.buffers.links.array]).toEqual([
      30, 0.5, Math.fround(3 / 5), 0, 30, 1, 0.75, 0, 4, 0.5, Math.fround(3 / 5), 0,
    ]);
  });

  it.each([0, 1, FORCE_MAX_NODES])("allocates bounded state for %i nodes", (count) => {
    const state = createForceState(owner().gl, { nodes: Array.from({ length: count }, () => ({ x: 0, y: 0 })) });
    expect(state.count).toBe(count);
    expect(state.buffers.nodes.count).toBe(Math.max(1, count));
    expect(Object.values(state.buffers).every((a) => a.array.byteLength > 0 && a.array.byteLength % 4 === 0)).toBe(true);
    expect(state.byteLength).toBe(Object.values(state.buffers).reduce((n, a) => n + a.array.byteLength, 0));
  });

  it.each([
    { nodes: [{ x: NaN, y: 0 }] }, { nodes: [{ x: 1e40, y: 0 }] },
    { nodes: [{ x: 0, y: 0, fx: Infinity }] }, { nodes: [{ x: 0, y: 0, charge: 101 }] },
    { nodes: Array.from({ length: FORCE_MAX_NODES + 1 }, () => ({ x: 0, y: 0 })) },
    { nodes: [{ x: 0, y: 0 }], links: [{ source: 0, target: 1 }] },
    { nodes: [{ x: 0, y: 0 }], links: [{ source: 0, target: 0 }] },
    { nodes: [{ x: 0, y: 0 }], links: [{ source: 0.5, target: 0 }] },
    { nodes: [{ x: 0, y: 0 }, { x: 1, y: 1 }], links: [{ source: 0, target: 1, strength: NaN }] },
    { nodes: [{ x: 0, y: 0 }, { x: 1, y: 1 }], links: [{ source: 0, target: 1, distance: -1 }] },
  ])("rejects invalid graph before attribute allocation: %j", (graph) => {
    expect(() => createForceState(owner().gl, graph as ForceGraph)).toThrow(RangeError);
    expect(allocation.count).toBe(0);
  });

  it("checks every device binding and the aggregate budget before allocating", () => {
    const o = owner();
    o.renderer.backend.device.limits.maxStorageBufferBindingSize = 8;
    expect(() => createForceState(o.gl, { nodes: [{ x: 0, y: 0 }] })).toThrow(/buffer limit/);
    expect(() => createForceState(owner().gl, { nodes: [] }, { maxBytes: 4 })).toThrow(/budget/);
    expect(allocation.count).toBe(0);
  });

  it("checks the link cap and both owner limits", () => {
    const graph = { nodes: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
      links: Array.from({ length: FORCE_MAX_LINKS }, () => ({ source: 0, target: 1 })) };
    const state = createForceState(owner().gl, graph);
    expect(state.linkCount).toBe(FORCE_MAX_LINKS);
    expect(state.buffers.incidence.count).toBe(FORCE_MAX_LINKS * 2);
    const o = owner(); o.renderer.backend.device.limits.maxBufferSize = 16;
    expect(() => createForceState(o.gl, graph)).toThrow(/buffer limit/);
    expect(() => createForceState(owner().gl, { ...graph, links: [...graph.links, graph.links[0]] })).toThrow(/cap/);
  });

  it.each([-1, NaN, Infinity, 1.01])("rejects invalid alpha %s before allocating", (alpha) => {
    expect(() => createForceState(owner().gl, { nodes: [] }, { alpha })).toThrow(/alpha/);
    expect(allocation.count).toBe(0);
  });

  it("rejects unavailable ownership, limits or cleanup instead of creating another device", () => {
    for (const change of [
      (o: ReturnType<typeof owner>) => { o.renderer.isWebGPURenderer = false; },
      (o: ReturnType<typeof owner>) => { o.renderer.hasInitialized = () => false; },
      (o: ReturnType<typeof owner>) => { o.renderer.backend.isWebGPUBackend = false; },
      (o: ReturnType<typeof owner>) => { o.renderer.backend.device.limits.maxBufferSize = NaN; },
      (o: ReturnType<typeof owner>) => { o.renderer._attributes = null as never; },
    ]) {
      const o = owner(); change(o);
      expect(() => createForceState(o.gl, { nodes: [] })).toThrow(/initialized|limits|release/);
    }
    expect(allocation.count).toBe(0);
  });

  it("releases earlier attributes after partial allocation failure", () => {
    const o = owner(); allocation.failAt = 3;
    expect(() => createForceState(o.gl, { nodes: [{ x: 0, y: 0 }] })).toThrow("allocation failed");
    expect(o.release).toHaveBeenCalledTimes(2);
    expect(new Set(o.release.mock.calls.map(([a]) => a)).size).toBe(2);
  });

  it("disposes once and uses fresh handles for a new lifetime", () => {
    const o = owner();
    const first = createForceState(o.gl, { nodes: [{ x: 1, y: 2 }] });
    const attributes = Object.values(first.buffers);
    first.dispose(); first.dispose();
    expect(first.disposed).toBe(true);
    expect(o.release.mock.calls.map(([a]) => a)).toEqual(attributes);
    const next = createForceState(o.gl, { nodes: [{ x: 1, y: 2 }] });
    expect(next.buffers.nodes).not.toBe(first.buffers.nodes);
    expect(next.disposed).toBe(false);
    expect(first.disposed).toBe(true);
  });

  it("tries all releases when one fails, without double-disposal", () => {
    const o = owner(); const state = createForceState(o.gl, { nodes: [] });
    const count = Object.values(state.buffers).length;
    o.release.mockImplementationOnce(() => { throw new Error("release failed"); });
    expect(() => state.dispose()).toThrow(/release/);
    expect(o.release).toHaveBeenCalledTimes(count);
    state.dispose(); expect(o.release).toHaveBeenCalledTimes(count);
  });
});

describe("private GPU force state in 3D", () => {
  it("keeps 2D exactly as before: no depth buffer, same bytes", () => {
    const graph = { nodes: [{ x: 3, y: 4 }, { x: -3, y: -4 }] };
    const flat = createForceState(owner().gl, graph), explicit = createForceState(owner().gl, graph, { dimensions: 2 });
    expect(flat.dimensions).toBe(2); expect(flat.buffers.depth).toBeUndefined();
    expect(explicit.byteLength).toBe(flat.byteLength);
  });

  it("packs depth as (z, vz, fz, pinned) beside the unchanged 2D layout", () => {
    const state = createForceState(owner().gl, { nodes: [
      { x: 3, y: 4, z: 5, vx: 2, vy: -1, vz: 7 }, { x: -3, y: -4, z: -5, vz: 9, fz: 2 },
    ] }, { dimensions: 3 });
    expect(state.dimensions).toBe(3);
    expect([...state.buffers.nodes.array]).toEqual([3, 4, 2, -1, -3, -4, 0, 0]);
    expect([...state.buffers.depth!.array]).toEqual([5, 7, 0, 0, 2, 0, 2, 1]);
    const flat = createForceState(owner().gl, { nodes: [{ x: 3, y: 4 }, { x: -3, y: -4 }] });
    expect(state.byteLength).toBe(flat.byteLength + 2 * 16);
    expect(state.byteLength).toBe(Object.values(state.buffers).reduce((n, a) => n + a.array.byteLength, 0));
  });

  it("never mutates the caller's nodes", () => {
    const nodes = [{ x: 1, y: 2, z: 3, fz: 4 }], copy = structuredClone(nodes);
    createForceState(owner().gl, { nodes }, { dimensions: 3 });
    expect(nodes).toEqual(copy);
  });

  it.each([
    [{ nodes: [{ x: 0, y: 0 }] }, /z/], [{ nodes: [{ x: 0, y: 0, z: NaN }] }, /z/],
    [{ nodes: [{ x: 0, y: 0, z: 1e5 }] }, /z/], [{ nodes: [{ x: 0, y: 0, z: 0, fz: Infinity }] }, /fz/],
  ])("needs a finite z for every 3D node before allocating: %j", (graph, message) => {
    expect(() => createForceState(owner().gl, graph as ForceGraph, { dimensions: 3 })).toThrow(message);
    expect(allocation.count).toBe(0);
  });

  it.each([1, 4, NaN])("rejects dimensions %s", (dimensions) => {
    expect(() => createForceState(owner().gl, { nodes: [] }, { dimensions: dimensions as 2 })).toThrow(/dimensions/);
  });

  it("counts depth in the budget and releases it with the rest", () => {
    const graph = { nodes: [{ x: 0, y: 0, z: 0 }] };
    const exact = createForceState(owner().gl, graph, { dimensions: 3 }).byteLength;
    expect(() => createForceState(owner().gl, graph, { dimensions: 3, maxBytes: exact - 1 })).toThrow(/budget/);
    const o = owner(), state = createForceState(o.gl, graph, { dimensions: 3, maxBytes: exact });
    state.dispose(); expect(o.release.mock.calls.map(([a]) => a)).toContain(state.buffers.depth);
  });
});
