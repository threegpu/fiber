import * as THREE from "three/webgpu";
import { vec4 } from "three/tsl";
import { describe, expect, it, vi } from "vitest";
import { createCanvasOverlays } from "../../fiber/src/canvas-overlay-owner";
import { GpuDocument } from "./gpu-document";
import { ShapeBatch } from "./shape-batch";
import { ShapeRenderer } from "./shape-renderer";

function fixture(textFont?: ConstructorParameters<typeof ShapeRenderer>[4]) {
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
  const rendered: { scene: THREE.Object3D; target: THREE.RenderTarget }[] = [];
  const draw = vi.fn((scene: THREE.Object3D, _camera: THREE.Camera, target: THREE.RenderTarget) => {
    rendered.push({ scene, target });
  });
  const owner = createCanvasOverlays(draw);
  let resource: ShapeRenderer;
  const unregister = owner.register({ order: 0, create(context) {
    resource = context.own(new ShapeRenderer(batch, 400, 300, context, textFont));
    return { compose: (input) => resource.compose(input) };
  } });
  const input = { node: vec4(0, 0, 0, 1), width: 800, height: 600, dpr: 2, colorSpace: THREE.NoColorSpace, alpha: "premultiplied" as const };
  const frame = () => owner.compose(input, THREE.HalfFloatType);
  const cleanup = () => { unregister(); owner.dispose(); };
  return { root, outer, inner, batch, rendered, draw, owner, input, frame, cleanup, resource: () => resource! };
}

describe("ShapeRenderer Canvas overlay", () => {
  it("uses CSS viewport dimensions for viewBox and remaps retained marks on resize", () => {
    const f = fixture();
    f.root.setAttribute("viewBox", "0 0 928 500");
    f.frame();
    expect(f.batch.buffer.channels.a[0]).toBeCloseTo(400 / 928);
    expect(f.batch.buffer.channels.d[0]).toBeCloseTo(400 / 928);
    expect(f.batch.buffer.channels.f[0]).toBeCloseTo((300 - 500 * 400 / 928) / 2);
    f.input.height = 800;
    f.frame();
    expect(f.batch.buffer.channels.f[0]).toBeCloseTo((400 - 500 * 400 / 928) / 2);
    f.cleanup();
  });

  it("rejects text added later without a resolved font", () => {
    const f = fixture(); f.frame();
    const text = f.root.ownerDocument.createElement("text"); text.textContent = "A"; f.inner.appendChild(text);
    expect(() => f.frame()).toThrow("D3 text requires a supplied font: FontSource"); f.cleanup();
  });

  it("retains text geometry, replaces changed content, and rejects missing glyphs", () => {
    const atlas = new THREE.Texture();
    const f = fixture({ atlas, font: { atlas: "unused", data: {
      info: { size: 20 }, common: { lineHeight: 24, base: 16, scaleW: 100, scaleH: 100 },
      chars: [{ id: 65, x: 0, y: 0, width: 10, height: 14, xoffset: 0, yoffset: 2, xadvance: 12 }],
    } } });
    f.inner.removeChild(f.inner.children[0]);
    const text = f.root.ownerDocument.createElement("text"); text.textContent = "A"; f.inner.appendChild(text); f.frame();
    const geometry = (f.rendered[0].scene.children[0] as THREE.Mesh).geometry;
    const disposed = vi.fn(); geometry.addEventListener("dispose", disposed);
    const targets = new Set(f.rendered.map(({ target }) => target));
    f.rendered.length = 0; f.frame(); expect((f.rendered[0].scene.children[0] as THREE.Mesh).geometry).toBe(geometry);
    text.textContent = "AA"; f.rendered.length = 0; f.frame(); expect(disposed).toHaveBeenCalledOnce();
    expect(new Set(f.rendered.map(({ target }) => target))).toEqual(targets);
    text.textContent = "?"; expect(() => f.frame()).toThrow('D3 font lacks glyph "?" (U+003F)');
    f.cleanup(); atlas.dispose(); expect(disposed).toHaveBeenCalledOnce();
  });

  it("retains path coverage resources on unchanged frames and releases replaced geometry", () => {
    const f = fixture();
    f.inner.removeChild(f.inner.children[0]);
    const path = f.root.ownerDocument.createElementNS(f.root.namespaceURI, "path");
    path.setAttribute("d", "M20 20H80V80H20Z");
    path.setAttribute("stroke", "red");
    path.setAttribute("stroke-width", 8);
    f.inner.appendChild(path);
    f.frame();
    expect(f.rendered.slice(0, 2).map(({ target }) => target.samples)).toEqual([4, 4]);
    const geometry = (f.rendered[0].scene.children[0] as THREE.Mesh).geometry;
    const material = (f.rendered[0].scene.children[0] as THREE.Mesh).material as THREE.Material;
    const maskDisposed = vi.fn(), geometryDisposed = vi.fn();
    geometry.addEventListener("dispose", geometryDisposed);
    material.addEventListener("dispose", maskDisposed);
    const targets = new Set(f.rendered.map(({ target }) => target));
    f.rendered.length = 0; f.frame();
    expect((f.rendered[0].scene.children[0] as THREE.Mesh).geometry).toBe(geometry);
    expect(geometryDisposed).not.toHaveBeenCalled();
    path.setAttribute("d", "M120 120H180V180H120Z");
    f.rendered.length = 0; f.frame();
    expect(geometryDisposed).toHaveBeenCalledOnce();
    expect(maskDisposed).toHaveBeenCalledOnce();
    expect(new Set(f.rendered.map(({ target }) => target))).toEqual(targets);
    const replacement = (f.rendered[0].scene.children[0] as THREE.Mesh).geometry;
    const replacementDisposed = vi.fn();
    replacement.addEventListener("dispose", replacementDisposed);
    f.cleanup();
    expect(replacementDisposed).toHaveBeenCalledOnce();
    expect(geometryDisposed).toHaveBeenCalledOnce();
  });
  it("resets sample storage when structural edits reuse a path mask for composition", () => {
    const f = fixture();
    f.inner.removeChild(f.inner.children[0]);
    const path = f.root.ownerDocument.createElementNS(f.root.namespaceURI, "path");
    path.setAttribute("d", "M20 20H80"); path.setAttribute("stroke", "black");
    f.inner.appendChild(path); f.frame();
    const target = f.rendered[0].target;
    expect(target.samples).toBe(4);
    const disposed = vi.fn(); target.addEventListener("dispose", disposed);
    f.inner.removeChild(path);
    f.inner.appendChild(f.root.ownerDocument.createElementNS(f.root.namespaceURI, "circle"));
    f.rendered.length = 0; f.frame();
    expect(f.rendered[0].target).toBe(target);
    expect(target.samples).toBe(0); expect(disposed).toHaveBeenCalledOnce();
    f.cleanup();
  });
  it("copies completed premultiplied input through a raw fragment before SVG paint", () => {
    const f = fixture();
    f.frame();
    const background = f.resource().group.children[0] as THREE.Mesh<THREE.PlaneGeometry, THREE.NodeMaterial>;
    expect(background.material.fragmentNode).toBe(f.input.node);
    expect(background.material.transparent).toBe(false);
    expect(background.material.depthTest).toBe(false);
    expect(background.material.depthWrite).toBe(false);
    const materialDisposed = vi.fn(), geometryDisposed = vi.fn();
    background.material.addEventListener("dispose", materialDisposed);
    background.geometry.addEventListener("dispose", geometryDisposed);
    f.cleanup();
    expect(materialDisposed).toHaveBeenCalledOnce();
    expect(geometryDisposed).toHaveBeenCalledOnce();
  });
  it("draws nested targets before parents and root, using Canvas target dimensions", () => {
    const f = fixture();
    f.frame();
    expect(f.rendered).toHaveLength(4); // two groups, root, Canvas composition
    expect(f.rendered[0].scene.children[0]).toBeInstanceOf(THREE.InstancedMesh);
    expect(f.rendered[1].scene.children[0]).toBeInstanceOf(THREE.Mesh);
    expect(f.rendered[2].scene).toBe(f.resource().group);
    expect(new Set(f.rendered.map(({ target }) => target)).size).toBe(4);
    for (const { target } of f.rendered) {
      expect([target.width, target.height]).toEqual([800, 600]);
      expect(target.depthBuffer).toBe(false);
      expect(target.texture.colorSpace).toBe(THREE.NoColorSpace);
    }
    const disposed = f.rendered.map(() => vi.fn());
    f.rendered.forEach(({ target }, index) => target.addEventListener("dispose", disposed[index]));
    f.cleanup();
    expect(disposed.every((spy) => spy.mock.calls.length === 1)).toBe(true);
    expect(f.resource().group.children).toHaveLength(0);
  });

  it("retains unchanged buffers and reuses Canvas-owned targets after structural edits", () => {
    const f = fixture();
    f.frame();
    const mark = f.rendered[0].scene.children[0] as THREE.InstancedMesh;
    const matrixVersion = mark.instanceMatrix.version;
    const data = (mark.geometry.getAttribute("d3_fill") as THREE.InterleavedBufferAttribute).data;
    const dataVersion = data.version;
    const targets = f.rendered.map(({ target }) => target);
    const disposed = targets.map(() => vi.fn());
    targets.forEach((target, index) => target.addEventListener("dispose", disposed[index]));
    f.frame();
    expect(f.batch.buffer.uploads).toBe(0);
    expect(mark.instanceMatrix.version).toBe(matrixVersion);
    expect(data.version).toBe(dataVersion);
    f.outer.setAttribute("opacity", 0.6);
    f.frame();
    expect(data.version).toBe(dataVersion);
    f.outer.setAttribute("opacity", 1);
    f.rendered.length = 0;
    f.frame();
    expect(f.rendered).toHaveLength(3);
    expect(f.rendered[0].target).toBe(targets[0]);
    f.inner.parentNode!.removeChild(f.inner);
    f.rendered.length = 0;
    f.frame();
    expect(f.rendered).toHaveLength(2);
    expect(f.resource().group.children).toHaveLength(1); // completed-input copy
    expect(disposed.every((spy) => spy.mock.calls.length === 0)).toBe(true);
    f.cleanup();
    expect(disposed.every((spy) => spy.mock.calls.length === 1)).toBe(true);
  });

  it("reuses its composition graph until the completed input changes", () => {
    const f = fixture();
    f.frame();
    const material = (f.rendered.at(-1)!.scene as THREE.QuadMesh).material as THREE.NodeMaterial;
    const graph = material.fragmentNode;
    f.frame();
    expect(material.fragmentNode).toBe(graph);
    f.owner.compose({ ...f.input, node: vec4(1, 0, 0, 1) }, THREE.HalfFloatType);
    expect(material.fragmentNode).not.toBe(graph);
    f.cleanup();
  });

  it("lets Canvas release draw resources and targets when an offscreen render fails", () => {
    const f = fixture();
    f.frame();
    const disposed = f.rendered.map(() => vi.fn());
    f.rendered.forEach(({ target }, index) => target.addEventListener("dispose", disposed[index]));
    f.draw.mockImplementationOnce(() => { throw new Error("render failed"); });
    expect(() => f.frame()).toThrow("render failed");
    expect(f.resource().group.children).toHaveLength(0);
    expect(disposed.every((spy) => spy.mock.calls.length === 1)).toBe(true);
    f.cleanup();
    expect(disposed.every((spy) => spy.mock.calls.length === 1)).toBe(true);
  });
});
