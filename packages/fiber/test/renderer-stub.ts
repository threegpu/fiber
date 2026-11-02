import { inputStub } from "./input-stub";
import { vi } from "vitest";
import * as THREE from "three/webgpu";

/** The WebGPURenderer surface the Canvas output owner uses, with non-default
 * state so tests can prove the owner restores it. render/clear/dispose are
 * spies. */
export function rendererStub() {
  let target: THREE.RenderTarget | null = null;
  let output: THREE.RenderTarget | null = null;
  let cubeFace = 0;
  let mipLevel = 0;
  const clearColor = new THREE.Color(0.2, 0.3, 0.4);
  let clearAlpha = 0.7;
  const viewport = new THREE.Vector4(3, 4, 50, 40);
  const scissor = new THREE.Vector4(6, 7, 20, 30);
  const renderer = {
    domElement: inputStub(),
    depth: true,
    stencil: true,
    samples: 4,
    toneMapping: THREE.AgXToneMapping as THREE.ToneMapping,
    toneMappingExposure: 0.7,
    outputColorSpace: THREE.SRGBColorSpace as THREE.ColorSpace,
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
