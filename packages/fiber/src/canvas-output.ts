import * as THREE from "three/webgpu";
import { screenUV, texture } from "three/tsl";
import { createCanvasOverlays } from "./canvas-overlay-owner";
import type { CanvasOverlay } from "./canvas-overlay";

/** Canvas's completed display image. Scene and effect passes retain their
 * normal linear-light work; Three's output conversion lands in this image.
 * NoColorSpace keeps the display values intact in the final identity pass. */
export interface CanvasOutput {
  readonly image: THREE.RenderTarget;
  register(overlay: CanvasOverlay): () => void;
  dispose(): void;
}

const outputs = new WeakMap<THREE.WebGPURenderer, CanvasOutput>();

/** Internal lookup for commit-phase overlay registration. */
export function canvasOutputFor(
  renderer: THREE.WebGPURenderer,
): CanvasOutput | undefined {
  return outputs.get(renderer);
}

/** Install once, after renderer.init(). Uses only public Three renderer APIs.
 * Explicit offscreen renders pass through, including Effects' scene passes.
 * Every screen render completes into our image, then displays and presents it. */
export function ownCanvasOutput(
  renderer: THREE.WebGPURenderer,
  present: () => void,
): CanvasOutput {
  const existing = outputs.get(renderer);
  if (existing) return existing;

  const image = new THREE.RenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    colorSpace: THREE.NoColorSpace,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: renderer.depth,
    stencilBuffer: renderer.stencil,
    samples: renderer.samples,
  });
  image.texture.name = "Canvas completed display image";
  const material = new THREE.NodeMaterial();
  material.name = "Canvas final display";
  const imageNode = texture(image.texture, screenUV);
  material.fragmentNode = imageNode;
  material.depthTest = false;
  material.depthWrite = false;
  const display = new THREE.QuadMesh(material);
  const size = new THREE.Vector2();
  const viewport = new THREE.Vector4();
  const scissor = new THREE.Vector4();
  const originalRender = renderer.render;
  const originalDispose = renderer.dispose;
  let rendering = false;
  let matchedSurface = false;
  let disposed = false;
  const overlays = createCanvasOverlays((scene, camera, target) => {
    const previousTarget = renderer.getRenderTarget();
    const previousOutput = renderer.getOutputRenderTarget();
    const cube = renderer.getActiveCubeFace();
    const mip = renderer.getActiveMipmapLevel();
    const tone = renderer.toneMapping;
    const color = renderer.outputColorSpace;
    const clear = renderer.autoClear;
    const clearColor = renderer.getClearColor(new THREE.Color());
    const clearAlpha = renderer.getClearAlpha();
    const xr = renderer.xr.enabled;
    try {
      renderer.setOutputRenderTarget(null);
      renderer.setRenderTarget(target);
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
      renderer.autoClear = true;
      renderer.setClearColor(0, 0);
      renderer.xr.enabled = false;
      originalRender.call(renderer, scene, camera);
    } finally {
      renderer.setOutputRenderTarget(previousOutput);
      renderer.setRenderTarget(previousTarget, cube, mip);
      renderer.toneMapping = tone;
      renderer.outputColorSpace = color;
      renderer.autoClear = clear;
      renderer.setClearColor(clearColor, clearAlpha);
      renderer.xr.enabled = xr;
    }
  });

  renderer.render = function (scene, camera) {
    if (
      rendering ||
      renderer.getRenderTarget() !== null ||
      renderer.getOutputRenderTarget() !== null
    ) {
      return originalRender.call(renderer, scene, camera);
    }
    if (!matchedSurface) {
      // Context configuration is lazy in Three. Ask the renderer for its
      // public context only when the first sized frame is ready to render.
      // Matching precision avoids a second rounding on 8-bit surfaces.
      const format = (
        renderer.getContext() as GPUCanvasContext
      ).getCurrentTexture().format;
      if (
        format !== "rgba16float" &&
        format !== "bgra8unorm" &&
        format !== "rgba8unorm"
      ) {
        throw new Error(
          `[@react-native-three/fiber] Unsupported Canvas output format: ${format}`,
        );
      }
      image.texture.type =
        format === "rgba16float" ? THREE.HalfFloatType : THREE.UnsignedByteType;
      matchedSurface = true;
    }
    renderer.getDrawingBufferSize(size);
    image.setSize(size.x, size.y);
    renderer.getViewport(viewport);
    renderer.getScissor(scissor);
    const scissorTest = renderer.getScissorTest();
    const pixelRatio = renderer.getPixelRatio();
    image.viewport.copy(viewport).multiplyScalar(pixelRatio).floor();
    image.scissor.copy(scissor).multiplyScalar(pixelRatio).floor();
    image.scissorTest = scissorTest;
    const cubeFace = renderer.getActiveCubeFace();
    const mipLevel = renderer.getActiveMipmapLevel();
    const toneMapping = renderer.toneMapping;
    const outputColorSpace = renderer.outputColorSpace;
    const autoClear = renderer.autoClear;
    const xrEnabled = renderer.xr.enabled;
    rendering = true;
    try {
      renderer.setOutputRenderTarget(image);
      const result = originalRender.call(renderer, scene, camera);
      const node = overlays.compose(
        Object.freeze({
          node: imageNode,
          width: size.x,
          height: size.y,
          dpr: pixelRatio,
          colorSpace: THREE.NoColorSpace,
          alpha: "premultiplied" as const,
        }),
        image.texture.type,
      );
      if (material.fragmentNode !== node) {
        material.fragmentNode = node;
        material.needsUpdate = true;
      }
      // Renderer may leave its output target bound after its color transform.
      renderer.setRenderTarget(null);
      renderer.setOutputRenderTarget(null);
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
      renderer.autoClear = false;
      renderer.xr.enabled = false;
      originalRender.call(renderer, display, display.camera);
      present();
      return result;
    } finally {
      renderer.setOutputRenderTarget(null);
      renderer.setRenderTarget(null, cubeFace, mipLevel);
      renderer.toneMapping = toneMapping;
      renderer.outputColorSpace = outputColorSpace;
      renderer.autoClear = autoClear;
      renderer.xr.enabled = xrEnabled;
      rendering = false;
    }
  };

  const owner: CanvasOutput = {
    image,
    register: (overlay) => overlays.register(overlay),
    dispose() {
      if (disposed) return;
      disposed = true;
      renderer.render = originalRender;
      renderer.dispose = originalDispose;
      outputs.delete(renderer);
      const errors: unknown[] = [];
      for (const resource of [overlays, material, image]) {
        try {
          resource.dispose();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length)
        throw new AggregateError(errors, "Canvas output cleanup failed");
    },
  };
  renderer.dispose = function () {
    try {
      owner.dispose();
    } finally {
      originalDispose.call(renderer);
    }
  };
  outputs.set(renderer, owner);
  return owner;
}
