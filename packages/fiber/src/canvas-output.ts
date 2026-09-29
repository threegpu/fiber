import * as THREE from "three/webgpu";
import { screenUV, texture } from "three/tsl";
import { createCanvasOverlays } from "./canvas-overlay-owner";
import type { CanvasOverlay } from "./canvas-overlay";

/** Canvas's completed display image. Scene and effect passes retain their
 * normal linear-light work; Three's output conversion lands in this image.
 * NoColorSpace keeps the display values intact in the final identity pass. */
export interface CanvasOutput {
  readonly image: THREE.RenderTarget;
  /** A failing overlay is removed and reported once to onError (default
   * console.error); the display image still presents that frame. */
  register(
    overlay: CanvasOverlay,
    onError?: (error: unknown) => void,
  ): () => void;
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

  // Three retains scene samples (and its linear conversion buffer) here.
  // Presentation must never render into this storage.
  const captureImage = new THREE.RenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    colorSpace: THREE.NoColorSpace,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: renderer.depth,
    stencilBuffer: renderer.stencil,
    samples: renderer.samples,
  });
  captureImage.texture.name = "Canvas scene output capture";
  const image = new THREE.RenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    colorSpace: THREE.NoColorSpace,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: false,
  });
  image.texture.name = "Canvas completed display image";
  const snapshotMaterial = new THREE.NodeMaterial();
  snapshotMaterial.name = "Canvas completed image copy";
  snapshotMaterial.fragmentNode = texture(captureImage.texture, screenUV);
  snapshotMaterial.depthTest = false;
  snapshotMaterial.depthWrite = false;
  const snapshot = new THREE.QuadMesh(snapshotMaterial);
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
  const originalClear = renderer.clear;
  const originalDispose = renderer.dispose;
  let rendering = false;
  let matchedSurface = false;
  let disposed = false;
  const overlays = createCanvasOverlays((scene, camera, target, options) => {
    const previousTarget = renderer.getRenderTarget();
    const previousOutput = renderer.getOutputRenderTarget();
    const cube = renderer.getActiveCubeFace();
    const mip = renderer.getActiveMipmapLevel();
    const tone = renderer.toneMapping;
    const color = renderer.outputColorSpace;
    const clear = renderer.autoClear;
    const clearColorEnabled = renderer.autoClearColor;
    const clearDepth = renderer.autoClearDepth;
    const clearStencil = renderer.autoClearStencil;
    const clearColor = renderer.getClearColor(new THREE.Color());
    const clearAlpha = renderer.getClearAlpha();
    const xr = renderer.xr.enabled;
    try {
      renderer.setOutputRenderTarget(null);
      renderer.setRenderTarget(target);
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
      renderer.autoClear = options?.clear !== false;
      renderer.autoClearColor = true;
      renderer.autoClearDepth = true;
      renderer.autoClearStencil = true;
      renderer.setClearColor(0, 0);
      renderer.xr.enabled = false;
      originalRender.call(renderer, scene, camera);
    } finally {
      renderer.setOutputRenderTarget(previousOutput);
      renderer.setRenderTarget(previousTarget, cube, mip);
      renderer.toneMapping = tone;
      renderer.outputColorSpace = color;
      renderer.autoClear = clear;
      renderer.autoClearColor = clearColorEnabled;
      renderer.autoClearDepth = clearDepth;
      renderer.autoClearStencil = clearStencil;
      renderer.setClearColor(clearColor, clearAlpha);
      renderer.xr.enabled = xr;
    }
  });

  const isExplicitTarget = () =>
    rendering ||
    renderer.getRenderTarget() !== null ||
    renderer.getOutputRenderTarget() !== null;

  function capture(draw: () => void, compose: boolean, clearColor = false) {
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
      captureImage.texture.type = image.texture.type;
      matchedSurface = true;
    }
    renderer.getDrawingBufferSize(size);
    image.setSize(size.x, size.y);
    captureImage.setSize(size.x, size.y);
    renderer.getViewport(viewport);
    renderer.getScissor(scissor);
    const scissorTest = renderer.getScissorTest();
    const pixelRatio = renderer.getPixelRatio();
    captureImage.viewport.copy(viewport).multiplyScalar(pixelRatio).floor();
    captureImage.scissor.copy(scissor).multiplyScalar(pixelRatio).floor();
    captureImage.scissorTest = scissorTest;
    const cubeFace = renderer.getActiveCubeFace();
    const mipLevel = renderer.getActiveMipmapLevel();
    const toneMapping = renderer.toneMapping;
    const outputColorSpace = renderer.outputColorSpace;
    const autoClear = renderer.autoClear;
    const opaque = renderer.opaque;
    const xrEnabled = renderer.xr.enabled;
    const needsFrameBuffer = renderer.needsFrameBufferTarget;
    rendering = true;
    try {
      renderer.setOutputRenderTarget(captureImage);
      // Without an output conversion, Three.clear() uses its render target
      // directly. With one, leave that target null so Three clears the same
      // retained conversion buffer that the preceding scene render used.
      if (!compose && !needsFrameBuffer) renderer.setRenderTarget(captureImage);
      const result = draw();
      // Snapshot the retained output into single-sample display storage.
      // A full-size identity copy keeps untouched pixels exact and never
      // performs output conversion a second time.
      renderer.setOutputRenderTarget(null);
      renderer.setRenderTarget(image);
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
      renderer.autoClear = false;
      renderer.opaque = true;
      renderer.xr.enabled = false;
      originalRender.call(renderer, snapshot, snapshot.camera);
      const node =
        compose || !clearColor
          ? overlays.compose(
              Object.freeze({
                node: imageNode,
                width: size.x,
                height: size.y,
                dpr: pixelRatio,
                colorSpace: THREE.NoColorSpace,
                alpha: "premultiplied" as const,
              }),
              image.texture.type,
            )
          : imageNode;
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
      // This is a copy of completed output, independent of which scene
      // material lists the caller chose to render.
      renderer.opaque = true;
      renderer.xr.enabled = false;
      // The completed image owns partial-frame retention. Present all of it
      // on each fresh swapchain surface; only the scene draw is partial.
      renderer.setViewport(0, 0, size.x / pixelRatio, size.y / pixelRatio);
      renderer.setScissorTest(false);
      originalRender.call(renderer, display, display.camera);
      present();
      return result;
    } finally {
      renderer.setOutputRenderTarget(null);
      renderer.setRenderTarget(null, cubeFace, mipLevel);
      renderer.toneMapping = toneMapping;
      renderer.outputColorSpace = outputColorSpace;
      renderer.autoClear = autoClear;
      renderer.opaque = opaque;
      renderer.xr.enabled = xrEnabled;
      renderer.setViewport(viewport);
      renderer.setScissorTest(scissorTest);
      rendering = false;
    }
  }

  renderer.render = function (scene, camera) {
    if (isExplicitTarget()) return originalRender.call(renderer, scene, camera);
    return capture(() => originalRender.call(renderer, scene, camera), true);
  };

  renderer.clear = function (color = true, depth = true, stencil = true) {
    if (isExplicitTarget())
      return originalClear.call(renderer, color, depth, stencil);
    return capture(
      () => originalClear.call(renderer, color, depth, stencil),
      false,
      color,
    );
  };

  const owner: CanvasOutput = {
    image,
    register: (overlay, onError) => overlays.register(overlay, onError),
    dispose() {
      if (disposed) return;
      disposed = true;
      renderer.render = originalRender;
      renderer.clear = originalClear;
      renderer.dispose = originalDispose;
      outputs.delete(renderer);
      const errors: unknown[] = [];
      for (const resource of [
        overlays,
        material,
        snapshotMaterial,
        image,
        captureImage,
      ]) {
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
