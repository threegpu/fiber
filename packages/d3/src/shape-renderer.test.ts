import { inputStub } from "../../fiber/test/input-stub";
import * as THREE from "three/webgpu";
import { vec4 } from "three/tsl";
import { describe, expect, it, vi } from "vitest";
import { createCanvasOverlays } from "../../fiber/src/canvas-overlay-owner";
import { cameraIdentity, cameraTransform } from "./camera";
import { GpuDocument } from "./gpu-document";
import { ShapeBatch, type ShapeOperation, type ShapePass } from "./shape-batch";
import { ShapeRenderer, type TextFont, type TextFontSlot } from "./shape-renderer";

function firstMesh(scene: THREE.Object3D): THREE.Mesh | undefined {
  let mesh: THREE.Mesh | undefined;
  scene.traverse((object) => { if (!mesh && object instanceof THREE.Mesh) mesh = object; });
  return mesh;
}

function fixture(textFont?: TextFont, placement?: { readonly current: { x: number; y: number; scale: number } }) {
  const text: TextFontSlot = { current: textFont, pending: vi.fn() };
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
  const rendered: { scene: THREE.Object3D; target: THREE.RenderTarget; clear: boolean }[] = [];
  const draw = vi.fn((scene: THREE.Object3D, _camera: THREE.Camera, target: THREE.RenderTarget, options?: { clear?: boolean }) => {
    rendered.push({ scene, target, clear: options?.clear !== false });
  });
  const owner = createCanvasOverlays(draw, inputStub());
  let resource: ShapeRenderer;
  // Canvas contains overlay failures and reports each once through the
  // registration's error channel; frame() rethrows the report so assertions
  // see the exact error the app receives.
  const reported: unknown[] = [];
  const unregister = owner.register({ order: 0, create(context) {
    resource = context.own(new ShapeRenderer(batch, 400, 300, context, text, placement));
    return { compose: (input) => resource.compose(input) };
  } }, (error) => reported.push(error));
  const input = { node: vec4(0, 0, 0, 1), width: 800, height: 600, dpr: 2, colorSpace: THREE.NoColorSpace, alpha: "premultiplied" as const };
  const frame = () => {
    const node = owner.compose(input, THREE.HalfFloatType);
    if (reported.length) throw reported.shift();
    return node;
  };
  const cleanup = () => { unregister(); owner.dispose(); };
  return { root, outer, inner, batch, rendered, draw, owner, input, frame, cleanup, text, resource: () => resource! };
}

// Frozen reference from 610cdc9, before extracting the rest projection.
function legacyCameras(width: number, height: number, placement?: { x: number; y: number; scale: number }) {
  const camera = new THREE.OrthographicCamera(-400 / 2, 400 / 2, 300 / 2, -300 / 2, 0.1, 100);
  camera.position.z = 10;
  const markCamera = camera.clone();
  if (width !== 400 || height !== 300) {
    camera.left = -width / 2; camera.right = width / 2;
    camera.top = height / 2; camera.bottom = -height / 2;
    camera.updateProjectionMatrix();
  }
  if (placement) {
    const { x, y, scale } = placement;
    markCamera.left = camera.left; markCamera.right = camera.right;
    markCamera.top = camera.top; markCamera.bottom = camera.bottom;
    markCamera.zoom = scale;
    markCamera.position.x = width * (1 / scale - 1) / 2 - x / scale;
    markCamera.position.y = height * (1 - 1 / scale) / 2 + y / scale;
    markCamera.updateProjectionMatrix();
  }
  return { camera, markCamera };
}

const restCases = [
  { viewport: [800, 600], dpr: 2 },
  { viewport: [1234, 678], dpr: 1.5 },
  { viewport: [1, 1], dpr: 1 },
] as const;

describe("ShapeRenderer Canvas overlay", () => {
  it("reads a changed camera next frame without revising content or rebuilding retained marks", () => {
    const atlas = new THREE.Texture();
    const f = fixture({ atlas, font: { atlas: "unused", data: {
      info: { size: 20 }, common: { lineHeight: 24, base: 16, scaleW: 100, scaleH: 100 },
      chars: [{ id: 65, x: 0, y: 0, width: 10, height: 14, xoffset: 0, yoffset: 2, xadvance: 12 }],
    } } });
    const path = f.root.ownerDocument.createElement("path");
    path.setAttribute("d", "M20 20H80V80H20Z"); f.inner.appendChild(path);
    const text = f.root.ownerDocument.createElement("text");
    text.textContent = "A"; f.inner.appendChild(text);
    f.frame();
    const retained = (pass: ShapePass): Extract<ShapeOperation, { kind: "path" | "text" }>[] =>
      pass.operations.flatMap((op) => op.kind === "opacity" ? retained(op.pass) : op.kind === "path" || op.kind === "text" ? [op] : []);
    const before = retained(f.batch.pass);
    expect(before.map((op) => op.kind)).toEqual(["path", "text"]);
    expect(before.map((op) => op.mark.element)).toEqual([path, text]);
    const elements = [f.root, f.outer, f.inner, ...f.inner.children];
    elements.forEach((element) => element.clearDirty());
    const revisions = elements.map((element) => [element.revision, element.subtreeRevision]);
    const read = vi.spyOn(f.root, "__camera", "get");
    const sync = vi.spyOn(f.batch, "sync");
    const update = vi.spyOn(f.resource(), "update");
    f.draw.mockClear();
    const camera = { ...cameraIdentity, rx: 20, pivot: [10, 20, 0] as [number, number, number] };
    f.root.__camera = camera;
    expect.soft(elements.map((element) => [element.revision, element.subtreeRevision])).toEqual(revisions);
    expect.soft(elements.every((element) => !element.dirty)).toBe(true);
    expect(cameraTransform(f.inner.children[0])).toBe(camera);
    read.mockClear();
    f.frame();
    expect(read).toHaveBeenCalled();
    expect(read.mock.results.every((result) => result.type === "return" && result.value === camera)).toBe(true);
    expect.soft(sync).not.toHaveBeenCalled();
    expect.soft(update).not.toHaveBeenCalled();
    const after = retained(f.batch.pass);
    expect(after).toHaveLength(2);
    expect.soft(after[0].mark).toBe(before[0].mark);
    expect.soft(after[1].mark).toBe(before[1].mark);
    expect(f.draw).toHaveBeenCalled();
    const actual = f.resource() as unknown as ReturnType<typeof legacyCameras>;
    const expected = legacyCameras(400, 300);
    actual.camera.updateMatrixWorld(); expected.camera.updateMatrixWorld();
    expect(actual.camera.projectionMatrix.elements).toEqual(expected.camera.projectionMatrix.elements);
    expect(actual.camera.matrixWorldInverse.elements).toEqual(expected.camera.matrixWorldInverse.elements);
    f.cleanup(); atlas.dispose();
  });

  it.each(restCases)("preserves both base cameras exactly for viewport $viewport at DPR $dpr", ({ viewport, dpr }) => {
    for (const viewBox of [null, "0 0 928 500", "-80 25 123.5 456.75"]) {
      for (const current of [undefined, { x: 0, y: 0, scale: 1 }, { x: -17.25, y: 39.75, scale: 0.7 }, { x: 41, y: -52, scale: 2.3 }]) {
        const f = fixture(undefined, current && { current });
        if (viewBox) f.root.setAttribute("viewBox", viewBox);
        f.frame();
        for (const next of current ? [current, undefined] : [undefined]) {
          f.resource().placement = next && { current: next };
          // Exercise resizing both with placement and after removing it.
          for (const [pixelWidth, pixelHeight] of [[800, 600], viewport, [800, 600]]) {
            f.input.width = pixelWidth; f.input.height = pixelHeight; f.input.dpr = dpr;
            f.draw.mockClear();
            f.frame();
            const width = viewBox ? pixelWidth / dpr : 400;
            const height = viewBox ? pixelHeight / dpr : 300;
            const expected = legacyCameras(width, height, next);
            const actual = f.resource() as unknown as typeof expected;
            const drawing = f.draw.mock.calls.find(([scene]) => firstMesh(scene) instanceof THREE.InstancedMesh);
            expect(drawing).toBeDefined();
            expect(drawing![1]).toBe(next ? actual.markCamera : actual.camera);
            // A removed placement camera is unused; compare the camera drawing the marks.
            for (const name of current && !next ? ["camera"] as const : ["camera", "markCamera"] as const) {
              actual[name].updateMatrixWorld(); expected[name].updateMatrixWorld();
              for (const matrix of ["projectionMatrix", "matrixWorldInverse"] as const) {
                const values = actual[name][matrix].elements;
                expect(values).toHaveLength(16);
                expect(values.every((value, index) => Object.is(value, expected[name][matrix].elements[index]))).toBe(true);
              }
            }
          }
        }
        f.cleanup();
      }
    }
  });

  it("moves a populated document for 30 frames without collecting, updating, or rebuilding marks", () => {
    const placement = { current: { x: 0, y: 0, scale: 1 } };
    const f = fixture(undefined, placement);
    for (let i = 0; i < 5; i++) {
      const mark = f.root.ownerDocument.createElement("rect");
      mark.setAttribute("x", 10 + i * 20); mark.setAttribute("width", 12); mark.setAttribute("height", 16);
      f.inner.appendChild(mark);
    }
    // collectMarks starts every traversal by reading the root's display style.
    // Count that boundary without exposing a production-only test hook.
    const traversal = vi.spyOn(f.root.style, "getPropertyValue");
    f.frame();
    expect(f.batch.count).toBe(6);
    expect(traversal.mock.calls.filter(([name]) => name === "display").length).toBeGreaterThan(0);
    traversal.mockClear();
    const revision = f.root.subtreeRevision;
    const sync = vi.spyOn(f.batch, "sync");
    const update = vi.spyOn(f.resource(), "update");
    const rebuild = vi.spyOn(f.resource() as unknown as { rebuild(): void }, "rebuild");
    const meshDraw = f.rendered.find(({ scene }) => firstMesh(scene) instanceof THREE.InstancedMesh)!;
    const mesh = firstMesh(meshDraw.scene) as THREE.InstancedMesh;
    const matrixVersion = mesh.instanceMatrix.version;
    for (let i = 1; i <= 30; i++) {
      placement.current = { x: i * 2, y: -i, scale: 1 + i / 100 };
      f.frame();
    }
    expect.soft(f.root.subtreeRevision).toBe(revision);
    expect.soft(traversal.mock.calls.filter(([name]) => name === "display")).toHaveLength(0);
    expect.soft(sync).not.toHaveBeenCalled();
    expect.soft(update).not.toHaveBeenCalled();
    expect.soft(rebuild).not.toHaveBeenCalled();
    expect(mesh.instanceMatrix.version).toBe(matrixVersion);
    // The fast path must still notice actual document edits.
    f.inner.children[1].setAttribute("x", 99); f.frame();
    expect(update).toHaveBeenCalledOnce();
    expect(traversal.mock.calls.filter(([name]) => name === "display").length).toBeGreaterThan(0);
    f.cleanup();
  });

  it.each([
    { x: NaN, y: 0, scale: 1 }, { x: 0, y: Infinity, scale: 1 },
    { x: 0, y: 0, scale: NaN }, { x: 0, y: 0, scale: Infinity },
    { x: 0, y: 0, scale: 0 }, { x: 0, y: 0, scale: -1 },
  ])("rejects invalid placement %j on a later frame", (current) => {
    const placement = { current: { x: 0, y: 0, scale: 1 } };
    const f = fixture(undefined, placement); f.frame();
    placement.current = current;
    expect(() => f.frame()).toThrow(/D3 placement.*finite.*scale.*positive/);
    f.cleanup();
  });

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

  it("skips text until its font arrives, then draws it in the same renderer", () => {
    // Replaces "rejects text without a font": D3 now registers before its atlas
    // loads, so a missing font means "not yet", and shapes must keep drawing.
    const f = fixture(); f.frame();
    const renderer = f.resource();
    const text = f.root.ownerDocument.createElement("text"); text.textContent = "A"; f.inner.appendChild(text);
    const glyphs = () => f.rendered.filter(({ scene }) => (firstMesh(scene)?.material as THREE.Material)?.blendEquation === THREE.MaxEquation);
    const circles = () => f.rendered.filter(({ scene }) => firstMesh(scene) instanceof THREE.InstancedMesh);
    f.rendered.length = 0; expect(() => f.frame()).not.toThrow();
    expect(glyphs()).toHaveLength(0); expect(circles()).toHaveLength(1);
    expect(f.text.pending).toHaveBeenCalled();
    f.text.current = { atlas: new THREE.Texture(), font: { atlas: "unused", data: {
      info: { size: 20 }, common: { lineHeight: 24, base: 16, scaleW: 100, scaleH: 100 },
      chars: [{ id: 65, x: 0, y: 0, width: 10, height: 14, xoffset: 0, yoffset: 2, xadvance: 12 }],
    } } };
    f.rendered.length = 0; f.frame();
    expect(glyphs()).toHaveLength(1); expect(circles()).toHaveLength(1);
    expect(f.resource()).toBe(renderer);
    f.cleanup();
  });

  it("retains text geometry, replaces changed content, and rejects missing glyphs", () => {
    const atlas = new THREE.Texture();
    const f = fixture({ atlas, font: { atlas: "unused", data: {
      info: { size: 20 }, common: { lineHeight: 24, base: 16, scaleW: 100, scaleH: 100 },
      chars: [{ id: 65, x: 0, y: 0, width: 10, height: 14, xoffset: 0, yoffset: 2, xadvance: 12 }],
    } } });
    f.inner.removeChild(f.inner.children[0]);
    const text = f.root.ownerDocument.createElement("text"); text.textContent = "A"; f.inner.appendChild(text); f.frame();
    const glyph = () => f.rendered.find(({ scene }) => firstMesh(scene)?.material && (firstMesh(scene)!.material as THREE.Material).blendEquation === THREE.MaxEquation)!.scene;
    const glyphMesh = () => firstMesh(glyph())!;
    const geometry = glyphMesh().geometry;
    const disposed = vi.fn(); geometry.addEventListener("dispose", disposed);
    const targets = new Set(f.rendered.map(({ target }) => target));
    f.rendered.length = 0; f.frame(); expect(glyphMesh().geometry).toBe(geometry);
    text.textContent = "AA"; f.rendered.length = 0; f.frame(); expect(disposed).toHaveBeenCalledOnce();
    expect(new Set(f.rendered.map(({ target }) => target))).toEqual(targets);
    text.textContent = "?"; expect(() => f.frame()).toThrow('D3 font lacks glyph "?" (U+003F)');
    // Reported once: the failed overlay is removed, so later frames are quiet.
    expect(() => f.frame()).not.toThrow();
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
    const masks = () => f.rendered.filter(({ target }) => target.samples === 4);
    expect(masks().map(({ target }) => target.samples)).toEqual([4, 4]);
    const geometry = firstMesh(masks()[0].scene)!.geometry;
    const material = firstMesh(masks()[0].scene)!.material as THREE.Material;
    const maskDisposed = vi.fn(), geometryDisposed = vi.fn();
    geometry.addEventListener("dispose", geometryDisposed);
    material.addEventListener("dispose", maskDisposed);
    const targets = new Set(f.rendered.map(({ target }) => target));
    f.rendered.length = 0; f.frame();
    expect(firstMesh(masks()[0].scene)!.geometry).toBe(geometry);
    expect(geometryDisposed).not.toHaveBeenCalled();
    path.setAttribute("d", "M120 120H180V180H120Z");
    f.rendered.length = 0; f.frame();
    expect(geometryDisposed).toHaveBeenCalledOnce();
    expect(maskDisposed).not.toHaveBeenCalled();
    expect(new Set(f.rendered.map(({ target }) => target))).toEqual(targets);
    const replacement = firstMesh(masks()[0].scene)!.geometry;
    const replacementDisposed = vi.fn();
    replacement.addEventListener("dispose", replacementDisposed);
    f.cleanup();
    expect(replacementDisposed).toHaveBeenCalledOnce();
    expect(maskDisposed).toHaveBeenCalledOnce();
    expect(geometryDisposed).toHaveBeenCalledOnce();
  });
  it("keeps scratch sample counts stable when structural edits remove paths", () => {
    const f = fixture();
    f.inner.removeChild(f.inner.children[0]);
    const path = f.root.ownerDocument.createElementNS(f.root.namespaceURI, "path");
    path.setAttribute("d", "M20 20H80"); path.setAttribute("stroke", "black");
    f.inner.appendChild(path); f.frame();
    const target = f.rendered.find(({ target }) => target.samples === 4)!.target;
    expect(target.samples).toBe(4);
    const disposed = vi.fn(); target.addEventListener("dispose", disposed);
    f.inner.removeChild(path);
    f.inner.appendChild(f.root.ownerDocument.createElementNS(f.root.namespaceURI, "circle"));
    f.rendered.length = 0; f.frame();
    expect(f.rendered.every(({ target: drawn }) => drawn !== target)).toBe(true);
    expect(target.samples).toBe(4); expect(disposed).not.toHaveBeenCalled();
    f.cleanup();
    expect(disposed).toHaveBeenCalledOnce();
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
  it("clears nested accumulators then paints each isolated group once into its parent", () => {
    const f = fixture();
    f.frame();
    expect(f.rendered).toHaveLength(7);
    expect(f.rendered.map(({ clear }) => clear)).toEqual([true, true, true, false, false, false, true]);
    expect(firstMesh(f.rendered[3].scene)).toBeInstanceOf(THREE.InstancedMesh);
    expect(f.rendered[0].scene).toBe(f.resource().group);
    expect(f.rendered[3].target).toBe(f.rendered[2].target);
    expect(f.rendered[4].target).toBe(f.rendered[1].target);
    expect(f.rendered[5].target).toBe(f.rendered[0].target);
    expect(new Set(f.rendered.map(({ target }) => target)).size).toBe(4);
    for (const { target } of f.rendered) {
      expect([target.width, target.height]).toEqual([800, 600]);
      expect(target.depthBuffer).toBe(target === f.rendered[0].target);
      expect(target.texture.colorSpace).toBe(THREE.NoColorSpace);
    }
    const targets = [...new Set(f.rendered.map(({ target }) => target))];
    const disposed = targets.map(() => vi.fn());
    targets.forEach((target, index) => target.addEventListener("dispose", disposed[index]));
    f.cleanup();
    expect(disposed.every((spy) => spy.mock.calls.length === 1)).toBe(true);
    expect(f.resource().group.children).toHaveLength(0);
  });

  it("retains unchanged buffers and reuses Canvas-owned targets after structural edits", () => {
    const f = fixture();
    f.frame();
    const markDraw = f.rendered.find(({ scene }) => firstMesh(scene) instanceof THREE.InstancedMesh)!;
    const mark = firstMesh(markDraw.scene) as THREE.InstancedMesh;
    const matrixVersion = mark.instanceMatrix.version;
    const data = (mark.geometry.getAttribute("d3_fill") as THREE.InterleavedBufferAttribute).data;
    const dataVersion = data.version;
    const targets = [...new Set(f.rendered.map(({ target }) => target))];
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
    expect(f.rendered).toHaveLength(5);
    expect(f.rendered[0].target).toBe(targets[0]);
    f.inner.parentNode!.removeChild(f.inner);
    f.rendered.length = 0;
    f.frame();
    expect(f.rendered).toHaveLength(2);
    expect(f.resource().group.children).toHaveLength(1); // completed-input copy
    expect(disposed.filter((spy) => spy.mock.calls.length === 1)).toHaveLength(2);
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

  it("bounds path storage from one to 1,000 marks", () => {
    const f = fixture(); f.root.removeChild(f.outer);
    const append = () => {
      const path = f.root.ownerDocument.createElement("path");
      path.setAttribute("d", "M0 0H20V20Z"); path.setAttribute("opacity", 0.5); f.root.appendChild(path);
    };
    append(); f.frame();
    const targets = new Set(f.rendered.map(({ target }) => target));
    expect(targets.size).toBe(3); // one MSAA mask (fill only; stroke skipped), root, Canvas copy
    const bytes = [...targets].reduce((sum, target) => sum + target.width * target.height * (8 * (target.samples ? target.samples + 1 : 1) + (target.depthBuffer ? 4 : 0)), 0);
    expect(bytes).toBe(28_800_000);
    for (let i = 1; i < 1000; i++) append();
    f.rendered.length = 0; f.frame();
    expect(new Set(f.rendered.map(({ target }) => target))).toEqual(targets);
    expect(f.rendered.filter(({ clear }) => !clear)).toHaveLength(1000);
    f.cleanup();
  });

  it("bounds mixed path/text storage at 1,000 marks, resizes, and releases it", () => {
    const atlas = new THREE.Texture();
    const f = fixture({ atlas, font: { atlas: "unused", data: {
      info: { size: 20 }, common: { lineHeight: 24, base: 16, scaleW: 100, scaleH: 100 },
      chars: [{ id: 65, x: 0, y: 0, width: 10, height: 14, xoffset: 0, yoffset: 2, xadvance: 12 }],
    } } });
    f.root.removeChild(f.outer);
    const appendPair = () => {
      const path = f.root.ownerDocument.createElement("path");
      path.setAttribute("d", "M0 0H20V20Z"); path.setAttribute("stroke", "red"); path.setAttribute("opacity", 0.5);
      const text = f.root.ownerDocument.createElement("text"); text.textContent = "A";
      text.setAttribute("opacity", 0.5);
      f.root.appendChild(path); f.root.appendChild(text);
    };
    appendPair(); f.frame();
    const targets = new Set(f.rendered.map(({ target }) => target));
    // Four D3 targets plus Canvas's unchanged completed-image copy.
    expect(targets.size).toBe(5);
    const bytes = () => [...targets].reduce((sum, target) => sum + target.width * target.height * (8 * (target.samples ? target.samples + 1 : 1) + (target.depthBuffer ? 4 : 0)), 0);
    expect(bytes()).toBe(51_840_000); // RGBA16F, MSAA resolve storage, and the root depth attachment.
    for (let i = 1; i < 500; i++) appendPair();
    f.rendered.length = 0; f.frame();
    expect(new Set(f.rendered.map(({ target }) => target))).toEqual(targets);
    expect(bytes()).toBe(51_840_000);
    const paint = f.rendered.filter(({ clear }) => !clear);
    expect(paint).toHaveLength(1000);
    expect(new Set(paint.map(({ target }) => target)).size).toBe(1);
    expect(f.rendered.slice(1, 6).map(({ clear }) => clear)).toEqual([true, true, false, true, false]);
    // Each path is consumed before the text scratch or next path is drawn.
    const released = new Set<THREE.RenderTarget>();
    targets.forEach((target) => target.addEventListener("dispose", () => released.add(target)));
    f.input.width = 400; f.input.height = 300; f.rendered.length = 0; f.frame();
    expect(bytes()).toBe(12_960_000); expect(released.size).toBe(5);
    f.input.width = 800; f.input.height = 600; f.rendered.length = 0; f.frame();
    expect(bytes()).toBe(51_840_000);
    released.clear(); f.cleanup(); atlas.dispose();
    expect(released).toEqual(targets);
  });

  it("shares sibling opacity accumulators and adds one target per nested depth", () => {
    const f = fixture();
    f.root.removeChild(f.outer);
    const group = (parent: typeof f.root) => {
      const child = f.root.ownerDocument.createElement("g"); child.setAttribute("opacity", 0.5);
      const circle = f.root.ownerDocument.createElement("circle"); child.appendChild(circle); parent.appendChild(child);
      return child;
    };
    const first = group(f.root); group(f.root); f.frame();
    const targets = new Set(f.rendered.map(({ target }) => target));
    expect(targets.size).toBe(3); // root, one depth, Canvas copy
    f.rendered.length = 0; group(first); f.frame();
    expect(new Set(f.rendered.map(({ target }) => target)).size).toBe(4);
    expect(f.rendered.filter(({ clear }) => !clear)).toHaveLength(6);
    const nestedTarget = f.rendered.find(({ target }) => !targets.has(target))!.target;
    const released = vi.fn(); nestedTarget.addEventListener("dispose", released);
    first.removeChild(first.children[1]);
    f.rendered.length = 0; f.frame();
    expect(new Set(f.rendered.map(({ target }) => target))).toEqual(targets);
    expect(released).toHaveBeenCalledOnce();
    f.cleanup();
    expect(released).toHaveBeenCalledOnce();
  });

  it("lets Canvas release draw resources and targets when an offscreen render fails", () => {
    const f = fixture();
    f.frame();
    const targets = [...new Set(f.rendered.map(({ target }) => target))];
    const disposed = targets.map(() => vi.fn());
    targets.forEach((target, index) => target.addEventListener("dispose", disposed[index]));
    f.draw.mockImplementationOnce(() => { throw new Error("render failed"); });
    expect(() => f.frame()).toThrow("render failed");
    expect(f.resource().group.children).toHaveLength(0);
    expect(disposed.every((spy) => spy.mock.calls.length === 1)).toBe(true);
    f.cleanup();
    expect(disposed.every((spy) => spy.mock.calls.length === 1)).toBe(true);
  });

  it("batches same-opaque-color stroke lines and disjoint texts and updates path/text in place without rebuild", () => {
    const atlas = new THREE.Texture();
    const f = fixture({ atlas, font: { atlas: "unused", data: {
      info: { size: 20 }, common: { lineHeight: 24, base: 16, scaleW: 100, scaleH: 100 },
      chars: [{ id: 65, x: 0, y: 0, width: 10, height: 14, xoffset: 0, yoffset: 2, xadvance: 12 }],
    } } });
    f.root.removeChild(f.outer);
    const lines: ReturnType<typeof f.root.ownerDocument.createElement>[] = [];
    const texts: ReturnType<typeof f.root.ownerDocument.createElement>[] = [];
    for (let i = 0; i < 6; i++) {
      const line = f.root.ownerDocument.createElement("line");
      line.setAttribute("x1", i * 40); line.setAttribute("y1", 0);
      line.setAttribute("x2", i * 40); line.setAttribute("y2", 6);
      line.setAttribute("stroke", "#000");
      const text = f.root.ownerDocument.createElement("text");
      text.setAttribute("x", i * 40); text.setAttribute("y", 30);
      text.setAttribute("fill", "#000");
      text.textContent = "A";
      f.root.appendChild(line);
      f.root.appendChild(text);
      lines.push(line);
      texts.push(text);
    }
    f.frame();
    // 1 background + 2 stroke-batch (mask + composite) + 2 text-batch (mask + composite) + 1 final display
    expect(f.rendered.filter(({ clear }) => !clear)).toHaveLength(2);
    const rebuild = vi.spyOn(f.resource() as unknown as { rebuild(): void }, "rebuild");
    // In-place color split and text edit must not rebuild the whole document, and split single mesh keeps its scene populated.
    lines[0].setAttribute("stroke", "#ff0000");
    texts[0].textContent = "AA";
    f.rendered.length = 0;
    f.frame();
    expect(rebuild).not.toHaveBeenCalled();
    const singleStrokeMasks = f.rendered.filter(({ target, clear }) => target.samples === 4 && clear);
    expect(singleStrokeMasks.length).toBe(2); // 1 red line + 1 batch of 5 black lines
    expect(firstMesh(singleStrokeMasks[0].scene)).toBeDefined();
    f.cleanup();
    atlas.dispose();
  });
});
