import * as React from "react";
import { act, create } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
import { Group, InstancedBufferGeometry, type WebGPURenderer } from "three/webgpu";
import { createForceState } from "./state";
import { createForceNodeMesh, ForceNodes } from "./node-renderer";

const fiber = vi.hoisted(() => ({ gl: undefined as unknown }));
vi.mock("@react-three/fiber", () => ({ useThree: (select: (root: { gl: unknown }) => unknown) => select(fiber) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function state(count = 2) {
  const gl = { isWebGPURenderer: true, hasInitialized: () => true,
    backend: { isWebGPUBackend: true, device: { limits: { maxBufferSize: 1 << 20, maxStorageBufferBindingSize: 1 << 20 } } },
    _attributes: { delete: vi.fn() },
  } as unknown as WebGPURenderer;
  return createForceState(gl, { nodes: Array.from({ length: count }, (_, i) => ({ x: i, y: -i })) });
}
describe("private GPU node drawing", () => {
  it.each([0, 1, 65, 1024])("draws %i instances from the simulation's position attribute", (count) => {
    const simulation = state(count), view = createForceNodeMesh(simulation);
    expect(view.positionAttribute).toBe(simulation.buffers.nodes);
    expect(view.mesh.geometry.instanceCount).toBe(count);
    expect(view.mesh.frustumCulled).toBe(false);
    expect(view.mesh).not.toHaveProperty("instanceMatrix");
    expect(view.mesh.material.positionNode).toBeTruthy();
    view.dispose(); simulation.dispose();
  });
  it("releases only its own mesh resources, once", () => {
    const simulation = state(), view = createForceNodeMesh(simulation);
    const geometry = vi.spyOn(view.mesh.geometry, "dispose"), material = vi.spyOn(view.mesh.material, "dispose");
    view.dispose(); view.dispose();
    expect(geometry).toHaveBeenCalledTimes(1); expect(material).toHaveBeenCalledTimes(1);
    expect(simulation.disposed).toBe(false);
    simulation.dispose();
    expect(() => createForceNodeMesh(simulation)).toThrow(/disposed/);
  });
  it.each([0, -1, NaN, Infinity])("rejects invalid radius %s", (radius) => {
    const simulation = state();
    expect(() => createForceNodeMesh(simulation, { radius })).toThrow(RangeError);
    simulation.dispose();
  });
  it("recreates draw resources when React replays effects and releases them on unmount", async () => {
    const simulation = state(); fiber.gl = simulation.renderer;
    const group = new Group(), add = vi.spyOn(group, "add");
    const dispose = vi.spyOn(InstancedBufferGeometry.prototype, "dispose");
    let root!: ReturnType<typeof create>;
    try {
      await act(async () => { root = create(<React.StrictMode><ForceNodes state={simulation} /></React.StrictMode>,
        { createNodeMock: () => group }); });
      expect(add).toHaveBeenCalledTimes(2);
      expect(add.mock.calls[0][0]).not.toBe(add.mock.calls[1][0]);
      expect(dispose).toHaveBeenCalledTimes(1);
      expect(group.children).toHaveLength(1);
      await act(async () => root.unmount());
      expect(dispose).toHaveBeenCalledTimes(2);
      expect(group.children).toHaveLength(0);
      expect(simulation.disposed).toBe(false);
    } finally { dispose.mockRestore(); simulation.dispose(); }
  });
});
