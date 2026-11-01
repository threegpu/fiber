import { describe, expect, it, vi } from "vitest";
import type { WebGPURenderer } from "three/webgpu";
import { createForceState } from "./state";
import { createForceEdgeMesh } from "./edge-renderer";

function simulation(links = true) {
  const gl = { isWebGPURenderer: true, hasInitialized: () => true,
    backend: { isWebGPUBackend: true, device: { limits: { maxBufferSize: 1 << 20, maxStorageBufferBindingSize: 1 << 20 } } },
    _attributes: { delete: vi.fn() },
  } as unknown as WebGPURenderer;
  return createForceState(gl, { nodes: [{ x: 0, y: 0 }, { x: 3, y: 4 }],
    links: links ? [{ source: 0, target: 1 }, { source: 1, target: 0 }] : [] });
}
describe("direct GPU edge drawing", () => {
  it.each([false, true])("reads the same positions and ordered endpoints, links=%s", (links) => {
    const state = simulation(links), view = createForceEdgeMesh(state);
    expect(view.positionAttribute).toBe(state.buffers.nodes);
    expect(view.endpointAttribute).toBe(state.buffers.endpoints);
    expect(view.mesh.geometry.instanceCount).toBe(links ? 2 : 0);
    expect(view.mesh.geometry.getAttribute("position").count).toBe(2);
    expect(view.mesh.renderOrder).toBe(-1); expect(view.mesh.frustumCulled).toBe(false);
    expect(view.mesh.material.depthWrite).toBe(false); expect(view.mesh.material.opacity).toBe(1);
    view.dispose(); state.dispose();
  });
  it("releases only view resources once, leaving simulation lifetime with its owner", () => {
    const state = simulation(), view = createForceEdgeMesh(state);
    const geometry = vi.spyOn(view.mesh.geometry, "dispose"), material = vi.spyOn(view.mesh.material, "dispose");
    view.dispose(); view.dispose();
    expect(geometry).toHaveBeenCalledTimes(1); expect(material).toHaveBeenCalledTimes(1);
    expect(state.disposed).toBe(false);
    state.dispose(); expect(() => createForceEdgeMesh(state)).toThrow(/disposed/);
  });
});
