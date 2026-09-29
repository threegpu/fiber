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
    autoClearColor: false,
    autoClearDepth: false,
    autoClearStencil: false,
    opaque: false,
    transparent: true,
    get needsFrameBufferTarget() {
      return (
        this.toneMapping !== THREE.NoToneMapping ||
        this.outputColorSpace !== THREE.LinearSRGBColorSpace
      );
    },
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
    setViewport: (
      value: THREE.Vector4 | number,
      y?: number,
      width?: number,
      height?: number,
    ) => {
      if (typeof value === "number") viewport.set(value, y!, width!, height!);
      else viewport.copy(value);
    },
    getScissor: (value: THREE.Vector4) => value.copy(scissor),
    scissorTest: true,
    getScissorTest() {
      return this.scissorTest;
    },
    setScissorTest(value: boolean) {
      this.scissorTest = value;
    },
    getPixelRatio: () => 2,
    getClearColor: (value: THREE.Color) => value.copy(clearColor),
    getClearAlpha: () => clearAlpha,
    setClearColor: (color: THREE.ColorRepresentation, alpha: number) => {
      clearColor.set(color);
      clearAlpha = alpha;
    },
    render: vi.fn((_scene: THREE.Object3D, _camera: THREE.Camera) => {}),
    clear: vi.fn(
      (_color?: boolean, _depth?: boolean, _stencil?: boolean) => {},
    ),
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
    clearColorEnabled: renderer.autoClearColor,
    clearDepth: renderer.autoClearDepth,
    clearStencil: renderer.autoClearStencil,
    opaque: renderer.opaque,
    transparent: renderer.transparent,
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
    let capture: THREE.RenderTarget;
    original
      .mockImplementationOnce(() => {
        capture = renderer.getOutputRenderTarget()!;
        expect(capture).not.toBe(owner.image);
        expect(capture.samples).toBe(renderer.samples);
        expect(owner.image.samples).toBe(0);
        // Three's color-output path may leave its output target bound.
        renderer.setRenderTarget(capture);
      })
      .mockImplementationOnce((quad) => {
        expect((quad as THREE.QuadMesh).material.name).toBe(
          "Canvas completed image copy",
        );
        expect(renderer.getRenderTarget()).toBe(owner.image);
        expect(renderer.getOutputRenderTarget()).toBe(null);
        expect(renderer.toneMapping).toBe(THREE.NoToneMapping);
        expect(renderer.outputColorSpace).toBe(THREE.LinearSRGBColorSpace);
        expect(owner.image.viewport.toArray()).toEqual([0, 0, 200, 160]);
        expect(owner.image.scissorTest).toBe(false);
      })
      .mockImplementationOnce((quad) => {
        expect((quad as THREE.QuadMesh).isQuadMesh).toBe(true);
        expect(renderer.getRenderTarget()).toBe(null);
        expect(renderer.getOutputRenderTarget()).toBe(null);
        expect(renderer.toneMapping).toBe(THREE.NoToneMapping);
        expect(renderer.outputColorSpace).toBe(THREE.LinearSRGBColorSpace);
        expect(renderer.autoClear).toBe(false);
        expect(renderer.opaque).toBe(true);
        expect(renderer.xr.enabled).toBe(false);
        expect(renderer.getViewport(new THREE.Vector4()).toArray()).toEqual([
          0, 0, 100, 80,
        ]);
        expect(renderer.getScissorTest()).toBe(false);
        expect(present).not.toHaveBeenCalled();
      });
    renderer.render(scene, camera);
    expect(original).toHaveBeenCalledTimes(3);
    expect(present).toHaveBeenCalledTimes(1);
    expect(settings(renderer)).toEqual(before);
    expect(capture!.viewport.toArray()).toEqual([6, 8, 100, 80]);
    expect(capture!.scissor.toArray()).toEqual([12, 14, 40, 60]);
    expect(capture!.scissorTest).toBe(true);
    owner.dispose();
  });

  it.each(["capture", "snapshot", "display", "present"])(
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
      if (stage === "snapshot")
        original
          .mockImplementationOnce(() => {})
          .mockImplementationOnce(() => {
            throw failure;
          });
      if (stage === "display")
        original
          .mockImplementationOnce(() => {})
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
      const originalClear = renderer.clear;
      const present = vi.fn();
      const owner = ownCanvasOutput(renderer as never, present);
      const before = settings(renderer);
      renderer.render(scene, camera);
      renderer.clear(false, true, false);
      expect(original).toHaveBeenCalledTimes(1);
      expect(originalClear).toHaveBeenCalledTimes(1);
      expect(settings(renderer)).toEqual(before);
      expect(present).not.toHaveBeenCalled();
      owner.dispose();
      target.dispose();
    },
  );

  it.each([false, true])(
    "clears retained output with conversion=%s",
    (converted) => {
      const renderer = rendererStub();
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.outputColorSpace = converted
        ? THREE.SRGBColorSpace
        : THREE.LinearSRGBColorSpace;
      const clear = renderer.clear;
      const originalRender = renderer.render;
      const owner = ownCanvasOutput(renderer as never, vi.fn());
      const before = settings(renderer);
      clear.mockImplementationOnce((color, depth, stencil) => {
        expect([color, depth, stencil]).toEqual([true, false, false]);
        const capture = renderer.getOutputRenderTarget();
        expect(capture).not.toBe(owner.image);
        expect(capture).not.toBe(null);
        expect(renderer.getRenderTarget()).toBe(converted ? null : capture);
      });
      originalRender
        .mockImplementationOnce(() => {
          expect(renderer.getRenderTarget()).toBe(owner.image);
        })
        .mockImplementationOnce(() => {
          expect(renderer.opaque).toBe(true);
          expect(renderer.getRenderTarget()).toBe(null);
          expect(renderer.getScissorTest()).toBe(false);
          expect(renderer.getViewport(new THREE.Vector4()).toArray()).toEqual([
            0, 0, 100, 80,
          ]);
        });
      renderer.clear(true, false, false);
      expect(clear).toHaveBeenCalledTimes(1);
      expect(settings(renderer)).toEqual(before);
      owner.dispose();
      expect(renderer.clear).toBe(clear);
    },
  );

  it("restores all state if an explicit default-output clear throws", () => {
    const renderer = rendererStub();
    const clear = renderer.clear;
    const present = vi.fn();
    const owner = ownCanvasOutput(renderer as never, present);
    const before = settings(renderer);
    clear.mockImplementationOnce(() => {
      renderer.setRenderTarget(owner.image);
      throw new Error("clear failed");
    });
    expect(() => renderer.clear()).toThrow("clear failed");
    expect(settings(renderer)).toEqual(before);
    expect(present).not.toHaveBeenCalled();
    owner.dispose();
  });

  it.each([[false, true], [true, true], [false, false], [true, false]])(
    "keeps overlay drawing scoped and restores state after failure=%s, clear=%s",
    (fail, clear) => {
      const renderer = rendererStub();
      const original = renderer.render;
      const present = vi.fn();
      const owner = ownCanvasOutput(renderer as never, present);
      const resource = { dispose: vi.fn() };
      const onError = vi.fn();
      owner.register({
        order: 0,
        create(context) {
          const target = context.createTarget();
          context.own(resource);
          return {
            compose(input) {
              context.render(scene, camera, target, { clear });
              return input.node;
            },
          };
        },
      }, onError);
      const before = settings(renderer);
      original
        .mockImplementationOnce(() => {
          renderer.setRenderTarget(renderer.getOutputRenderTarget());
        })
        .mockImplementationOnce(() => {
          expect(renderer.getRenderTarget()).toBe(owner.image);
        })
        .mockImplementationOnce(() => {
          expect(renderer.getRenderTarget()).not.toBe(owner.image);
          expect(renderer.getRenderTarget()).not.toBe(null);
          expect(renderer.getOutputRenderTarget()).toBe(null);
          expect(renderer.toneMapping).toBe(THREE.NoToneMapping);
          expect(renderer.outputColorSpace).toBe(THREE.LinearSRGBColorSpace);
          expect(renderer.getClearAlpha()).toBe(0);
          expect(renderer.autoClear).toBe(clear);
          expect(renderer.autoClearColor).toBe(true);
          expect(renderer.autoClearDepth).toBe(true);
          expect(renderer.autoClearStencil).toBe(true);
          expect(renderer.getClearColor(new THREE.Color()).toArray()).toEqual([
            0, 0, 0,
          ]);
          if (fail) throw new Error("auxiliary draw");
        });
      if (fail) {
        // The failure stays inside the frame: the scene still presents,
        // and the overlay is released and reported once.
        expect(() => renderer.render(scene, camera)).not.toThrow();
        expect(resource.dispose).toHaveBeenCalledTimes(1);
        expect(present).toHaveBeenCalledTimes(1);
        expect(settings(renderer)).toEqual(before);
        for (let frame = 0; frame < 3; frame++) renderer.render(scene, camera);
        expect(onError).toHaveBeenCalledOnce();
        expect(onError.mock.calls[0][0]).toHaveProperty("message", "auxiliary draw");
      } else renderer.render(scene, camera);
      expect(settings(renderer)).toEqual(before);
      expect(present).toHaveBeenCalledTimes(fail ? 4 : 1);
      if (!fail) expect(onError).not.toHaveBeenCalled();
      owner.dispose();
      expect(resource.dispose).toHaveBeenCalledTimes(1);
    },
  );

  it("installs once and disposes its resources once before the renderer", () => {
    const renderer = rendererStub();
    const originalRender = renderer.render;
    const originalClear = renderer.clear;
    const originalDispose = renderer.dispose;
    const disposeMaterial = vi.spyOn(THREE.NodeMaterial.prototype, "dispose");
    const owner = ownCanvasOutput(renderer as never, vi.fn());
    expect(ownCanvasOutput(renderer as never, vi.fn())).toBe(owner);
    const disposeImage = vi.fn();
    owner.image.addEventListener("dispose", disposeImage);
    originalDispose.mockImplementation(() => {
      expect(disposeImage).toHaveBeenCalledTimes(1);
      expect(disposeMaterial).toHaveBeenCalledTimes(2);
    });
    renderer.dispose();
    owner.dispose();
    expect(renderer.render).toBe(originalRender);
    expect(renderer.clear).toBe(originalClear);
    expect(renderer.dispose).toBe(originalDispose);
    expect(originalDispose).toHaveBeenCalledTimes(1);
    expect(disposeImage).toHaveBeenCalledTimes(1);
    expect(disposeMaterial).toHaveBeenCalledTimes(2);
    disposeMaterial.mockRestore();
  });
});
