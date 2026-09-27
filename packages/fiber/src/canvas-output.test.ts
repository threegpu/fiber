import { describe, expect, it, vi } from "vitest";
import * as THREE from "three/webgpu";
import { ownCanvasOutput } from "./canvas-output";

function rendererStub() {
  let target: THREE.RenderTarget | null = null;
  let output: THREE.RenderTarget | null = null;
  let cubeFace = 0;
  let mipLevel = 0;
  const clearColor = new THREE.Color(0.2, 0.3, 0.4);
  let clearAlpha = 0.7;
  const viewport = new THREE.Vector4(3, 4, 50, 40);
  const scissor = new THREE.Vector4(6, 7, 20, 30);
  const renderer = {
    depth: true,
    stencil: true,
    samples: 4,
    toneMapping: THREE.AgXToneMapping,
    toneMappingExposure: 0.7,
    outputColorSpace: THREE.SRGBColorSpace,
    autoClear: false,
    xr: { enabled: true },
    getContext: () => ({
      getCurrentTexture: () => ({ format: "rgba16float" }),
    }),
    getRenderTarget: () => target,
    getOutputRenderTarget: () => output,
    setRenderTarget: (next: THREE.RenderTarget | null, cube = 0, mip = 0) => {
      target = next;
      cubeFace = cube;
      mipLevel = mip;
    },
    setOutputRenderTarget: (next: THREE.RenderTarget | null) => {
      output = next;
    },
    getActiveCubeFace: () => cubeFace,
    getActiveMipmapLevel: () => mipLevel,
    getDrawingBufferSize: (size: THREE.Vector2) => size.set(200, 160),
    getViewport: (value: THREE.Vector4) => value.copy(viewport),
    getScissor: (value: THREE.Vector4) => value.copy(scissor),
    getScissorTest: () => true,
    getPixelRatio: () => 2,
    getClearColor: (value: THREE.Color) => value.copy(clearColor),
    getClearAlpha: () => clearAlpha,
    setClearColor: (color: THREE.ColorRepresentation, alpha: number) => {
      clearColor.set(color);
      clearAlpha = alpha;
    },
    render: vi.fn((_scene: THREE.Object3D, _camera: THREE.Camera) => {}),
    dispose: vi.fn(),
  };
  return renderer;
}
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera();

function settings(renderer: ReturnType<typeof rendererStub>) {
  return {
    target: renderer.getRenderTarget(),
    output: renderer.getOutputRenderTarget(),
    cube: renderer.getActiveCubeFace(),
    mip: renderer.getActiveMipmapLevel(),
    tone: renderer.toneMapping,
    exposure: renderer.toneMappingExposure,
    color: renderer.outputColorSpace,
    clear: renderer.autoClear,
    clearColor: renderer.getClearColor(new THREE.Color()).toArray(),
    clearAlpha: renderer.getClearAlpha(),
    xr: renderer.xr.enabled,
    viewport: renderer.getViewport(new THREE.Vector4()).toArray(),
    scissor: renderer.getScissor(new THREE.Vector4()).toArray(),
    scissorTest: renderer.getScissorTest(),
  };
}

describe("Canvas completed output owner", () => {
  it.each(["rgba8unorm", "bgra8unorm", "rgba16float"])(
    "matches the %s surface precision on its first frame",
    (format) => {
      const renderer = rendererStub();
      renderer.getContext = () => ({ getCurrentTexture: () => ({ format }) });
      const owner = ownCanvasOutput(renderer as never, vi.fn());
      renderer.render(scene, camera);
      expect(owner.image.texture.type).toBe(
        format === "rgba16float" ? THREE.HalfFloatType : THREE.UnsignedByteType,
      );
      owner.dispose();
    },
  );

  it("captures before display, presents once, and restores all changed state", () => {
    const renderer = rendererStub();
    const original = renderer.render;
    const present = vi.fn();
    const owner = ownCanvasOutput(renderer as never, present);
    const before = settings(renderer);
    original
      .mockImplementationOnce(() => {
        expect(renderer.getOutputRenderTarget()).toBe(owner.image);
        // Three's color-output path may leave its output target bound.
        renderer.setRenderTarget(owner.image);
      })
      .mockImplementationOnce((quad) => {
        expect((quad as THREE.QuadMesh).isQuadMesh).toBe(true);
        expect(renderer.getRenderTarget()).toBe(null);
        expect(renderer.getOutputRenderTarget()).toBe(null);
        expect(renderer.toneMapping).toBe(THREE.NoToneMapping);
        expect(renderer.outputColorSpace).toBe(THREE.LinearSRGBColorSpace);
        expect(renderer.autoClear).toBe(false);
        expect(renderer.xr.enabled).toBe(false);
        expect(present).not.toHaveBeenCalled();
      });
    renderer.render(scene, camera);
    expect(original).toHaveBeenCalledTimes(2);
    expect(present).toHaveBeenCalledTimes(1);
    expect(settings(renderer)).toEqual(before);
    expect(owner.image.viewport.toArray()).toEqual([6, 8, 100, 80]);
    expect(owner.image.scissor.toArray()).toEqual([12, 14, 40, 60]);
    expect(owner.image.scissorTest).toBe(true);
    owner.dispose();
  });

  it.each(["capture", "display", "present"])(
    "restores state and does not present after a failure in %s",
    (stage) => {
      const renderer = rendererStub();
      const original = renderer.render;
      const failure = new Error(stage);
      const present = vi.fn(() => {
        if (stage === "present") throw failure;
      });
      const owner = ownCanvasOutput(renderer as never, present);
      const before = settings(renderer);
      if (stage === "capture")
        original.mockImplementationOnce(() => {
          renderer.setRenderTarget(owner.image);
          throw failure;
        });
      if (stage === "display")
        original
          .mockImplementationOnce(() => {})
          .mockImplementationOnce(() => {
            throw failure;
          });
      expect(() => renderer.render(scene, camera)).toThrow(failure);
      expect(settings(renderer)).toEqual(before);
      expect(present).toHaveBeenCalledTimes(stage === "present" ? 1 : 0);
      owner.dispose();
    },
  );

  it.each(["render", "output"])(
    "leaves an explicit %s target with its owner",
    (kind) => {
      const renderer = rendererStub();
      const target = new THREE.RenderTarget(10, 10);
      if (kind === "render") renderer.setRenderTarget(target, 2, 3);
      else renderer.setOutputRenderTarget(target);
      const original = renderer.render;
      const present = vi.fn();
      const owner = ownCanvasOutput(renderer as never, present);
      const before = settings(renderer);
      renderer.render(scene, camera);
      expect(original).toHaveBeenCalledTimes(1);
      expect(settings(renderer)).toEqual(before);
      expect(present).not.toHaveBeenCalled();
      owner.dispose();
      target.dispose();
    },
  );

  it.each([false, true])(
    "keeps overlay drawing scoped and restores state after failure=%s",
    (fail) => {
      const renderer = rendererStub();
      const original = renderer.render;
      const present = vi.fn();
      const owner = ownCanvasOutput(renderer as never, present);
      const resource = { dispose: vi.fn() };
      owner.register({
        order: 0,
        create(context) {
          const target = context.createTarget();
          context.own(resource);
          return {
            compose(input) {
              context.render(scene, camera, target);
              return input.node;
            },
          };
        },
      });
      const before = settings(renderer);
      original
        .mockImplementationOnce(() => {
          renderer.setRenderTarget(owner.image);
        })
        .mockImplementationOnce(() => {
          expect(renderer.getRenderTarget()).not.toBe(owner.image);
          expect(renderer.getRenderTarget()).not.toBe(null);
          expect(renderer.getOutputRenderTarget()).toBe(null);
          expect(renderer.toneMapping).toBe(THREE.NoToneMapping);
          expect(renderer.outputColorSpace).toBe(THREE.LinearSRGBColorSpace);
          expect(renderer.getClearAlpha()).toBe(0);
          expect(renderer.getClearColor(new THREE.Color()).toArray()).toEqual([
            0, 0, 0,
          ]);
          if (fail) throw new Error("auxiliary draw");
        });
      if (fail) {
        expect(() => renderer.render(scene, camera)).toThrow("auxiliary draw");
        expect(resource.dispose).toHaveBeenCalledTimes(1);
        expect(present).not.toHaveBeenCalled();
        // Failed registration has been removed, so the next scene still draws.
        renderer.render(scene, camera);
      } else renderer.render(scene, camera);
      expect(settings(renderer)).toEqual(before);
      expect(present).toHaveBeenCalledTimes(1);
      owner.dispose();
      expect(resource.dispose).toHaveBeenCalledTimes(1);
    },
  );

  it("installs once and disposes its resources once before the renderer", () => {
    const renderer = rendererStub();
    const originalRender = renderer.render;
    const originalDispose = renderer.dispose;
    const disposeMaterial = vi.spyOn(THREE.NodeMaterial.prototype, "dispose");
    const owner = ownCanvasOutput(renderer as never, vi.fn());
    expect(ownCanvasOutput(renderer as never, vi.fn())).toBe(owner);
    const disposeImage = vi.fn();
    owner.image.addEventListener("dispose", disposeImage);
    originalDispose.mockImplementation(() => {
      expect(disposeImage).toHaveBeenCalledTimes(1);
      expect(disposeMaterial).toHaveBeenCalledTimes(1);
    });
    renderer.dispose();
    owner.dispose();
    expect(renderer.render).toBe(originalRender);
    expect(renderer.dispose).toBe(originalDispose);
    expect(originalDispose).toHaveBeenCalledTimes(1);
    expect(disposeImage).toHaveBeenCalledTimes(1);
    expect(disposeMaterial).toHaveBeenCalledTimes(1);
    disposeMaterial.mockRestore();
  });
});
