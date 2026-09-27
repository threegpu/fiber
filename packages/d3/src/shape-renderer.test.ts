import * as THREE from "three/webgpu";
import { describe, expect, it, vi } from "vitest";
import { GpuDocument } from "./gpu-document";
import { ShapeBatch } from "./shape-batch";
import { ShapeRenderer } from "./shape-renderer";

function fixture() {
  const root = new GpuDocument().documentElement;
  const outer = root.ownerDocument.createElementNS(root.namespaceURI, "g");
  const inner = root.ownerDocument.createElementNS(root.namespaceURI, "g");
  outer.setAttribute("opacity", 0.5);
  inner.setAttribute("opacity", 0.25);
  root.appendChild(outer);
  outer.appendChild(inner);
  inner.appendChild(root.ownerDocument.createElementNS(root.namespaceURI, "circle"));
  const batch = new ShapeBatch(root);
  batch.sync();
  const group = new THREE.Group();
  const resource = new ShapeRenderer(batch, 400, 300, group);
  return { root, outer, inner, batch, group, resource };
}

function rendererMock() {
  const previousTarget = new THREE.RenderTarget(20, 10);
  let currentTarget: THREE.RenderTarget | null = previousTarget;
  const rendered: { scene: THREE.Scene; target: THREE.RenderTarget }[] = [];
  const renderer = {
    autoClear: false,
    autoClearColor: false,
    getRenderTarget: () => currentTarget,
    getActiveCubeFace: () => 2,
    getActiveMipmapLevel: () => 1,
    setRenderTarget: vi.fn((target: THREE.RenderTarget | null) => { currentTarget = target; }),
    getClearColor: (color: THREE.Color) => color.setRGB(0.1, 0.2, 0.3),
    getClearAlpha: () => 0.7,
    setClearColor: vi.fn(),
    getDrawingBufferSize: (size: THREE.Vector2) => size.set(800, 600),
    render: vi.fn((scene: THREE.Scene) => {
      expect(renderer.autoClear).toBe(true);
      expect(renderer.autoClearColor).toBe(true);
      rendered.push({ scene, target: currentTarget! });
    }),
  };
  return { renderer, previousTarget, rendered };
}

describe("ShapeRenderer opacity targets", () => {
  it("renders nested targets before parents and restores renderer state", () => {
    const { resource } = fixture();
    const { renderer, previousTarget, rendered } = rendererMock();
    resource.renderOpacityPasses(renderer as unknown as THREE.WebGPURenderer);
    expect(rendered).toHaveLength(2);
    expect(rendered[0].scene.children[0]).toBeInstanceOf(THREE.InstancedMesh);
    expect(rendered[1].scene.children[0]).toBeInstanceOf(THREE.Mesh);
    expect(rendered[0].target).not.toBe(rendered[1].target);
    for (const { target } of rendered) {
      expect([target.width, target.height]).toEqual([800, 600]);
      expect(target.depthBuffer).toBe(false);
    }
    expect(renderer.getRenderTarget()).toBe(previousTarget);
    expect(renderer.setRenderTarget).toHaveBeenLastCalledWith(previousTarget, 2, 1);
    expect(renderer.autoClear).toBe(false);
    expect(renderer.autoClearColor).toBe(false);
    expect(renderer.setClearColor).toHaveBeenLastCalledWith(new THREE.Color().setRGB(0.1, 0.2, 0.3), 0.7);
    const disposed = rendered.map(() => vi.fn());
    rendered.forEach(({ target }, index) => target.addEventListener("dispose", disposed[index]));
    resource.dispose();
    expect(disposed.every((spy) => spy.mock.calls.length === 1)).toBe(true);
    previousTarget.dispose();
  });

  it("keeps unchanged mark buffers untouched and disposes removed/replaced targets", () => {
    const { resource, outer, inner, batch, group } = fixture();
    const { renderer, rendered, previousTarget } = rendererMock();
    resource.renderOpacityPasses(renderer as unknown as THREE.WebGPURenderer);
    const mark = rendered[0].scene.children[0] as THREE.InstancedMesh;
    const matrixVersion = mark.instanceMatrix.version;
    const data = (mark.geometry.getAttribute("d3_fill") as THREE.InterleavedBufferAttribute).data;
    const dataVersion = data.version;
    const disposed = rendered.map(() => vi.fn());
    rendered.forEach(({ target }, index) => target.addEventListener("dispose", disposed[index]));
    resource.update(batch.sync());
    expect(batch.buffer.uploads).toBe(0);
    expect(mark.instanceMatrix.version).toBe(matrixVersion);
    expect(data.version).toBe(dataVersion);
    outer.setAttribute("opacity", 0.6);
    resource.update(batch.sync());
    expect(data.version).toBe(dataVersion);
    expect(disposed.every((spy) => spy.mock.calls.length === 0)).toBe(true);
    outer.setAttribute("opacity", 1);
    resource.update(batch.sync());
    expect(disposed.every((spy) => spy.mock.calls.length === 1)).toBe(true);
    rendered.length = 0;
    resource.renderOpacityPasses(renderer as unknown as THREE.WebGPURenderer);
    expect(rendered).toHaveLength(1);
    const finalDispose = vi.fn();
    rendered[0].target.addEventListener("dispose", finalDispose);
    inner.parentNode!.removeChild(inner);
    resource.update(batch.sync());
    expect(finalDispose).toHaveBeenCalledTimes(1);
    expect(group.children).toHaveLength(0);
    resource.dispose();
    previousTarget.dispose();
  });

  it("restores renderer state even when an offscreen render fails", () => {
    const { resource } = fixture();
    const { renderer, previousTarget } = rendererMock();
    renderer.render.mockImplementationOnce(() => { throw new Error("render failed"); });
    expect(() => resource.renderOpacityPasses(renderer as unknown as THREE.WebGPURenderer)).toThrow("render failed");
    expect(renderer.getRenderTarget()).toBe(previousTarget);
    expect(renderer.setRenderTarget).toHaveBeenLastCalledWith(previousTarget, 2, 1);
    expect(renderer.autoClear).toBe(false);
    expect(renderer.autoClearColor).toBe(false);
    resource.dispose();
    previousTarget.dispose();
  });
});
