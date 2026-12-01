import * as THREE from "three/webgpu";
import { screenUV, texture } from "three/tsl";
import { createCanvasOverlays } from "./canvas-overlay-owner";
import type { CanvasOverlay } from "./canvas-overlay";

/** Canvas's completed display image. Scene and effect passes retain their
 * normal linear-light work; Three's output conversion lands in this image.
 * NoColorSpace keeps the display values intact in the final identity pass. */
export interface CanvasOutput {
  /** Exists only while at least one overlay is registered and a frame has
   * rendered since. With no overlay, Canvas renders exactly like plain Three. */
  readonly image: THREE.RenderTarget | undefined;
  /** A failing overlay is removed and reported once to onError (default
   * console.error); the display image still presents that frame. Among equal
   * orders, registrations with the same `slot` object keep the position the
   * slot first took; without a slot, a registration goes last. */
  register(
    overlay: CanvasOverlay,
    onError?: (error: unknown) => void,
    slot?: object,
  ): () => void;
  /** Idempotent. Restores the renderer and releases every resource. */
  dispose(): void;
}

/** A surface Canvas presents: react-native-webgpu's RNCanvasContext. */
export interface Presenter {
  present(): void;
}

/** Canvas's ownership of one surface's present(). One per surface, for the
 * surface's lifetime, so a present() captured by a `gl` factory stays bound
 * to it however often owners come and go. */
interface PresentGate {
  /** The surface's real present, for the owner's one call per frame. */
  present(): void;
  /** Owner render()/clear() calls on the stack. */
  depth: number;
  /** A real present has run since the last top-level owner call began. */
  presented: boolean;
}

interface SurfaceGate extends PresentGate {
  /** Live claims. At zero the surface has its own present() back. */
  claims: number;
  /** What the surface presented with before its first claim. */
  native: () => void;
  own: boolean;
  /** Installed as the surface's present() while claimed. */
  readonly coalesced: () => void;
}

/** One claim on a surface's present(). release() is idempotent. */
export interface PresentClaim {
  readonly gate: PresentGate;
  release(): void;
}

// Keyed on the renderer and surface objects, and shared through a global
// symbol so a hot-reloaded copy of this module finds the owner and gate the
// running Canvas installed instead of wrapping render() or present() again.
const registry: {
  outputs: WeakMap<THREE.WebGPURenderer, CanvasOutput>;
  gates: WeakMap<Presenter, SurfaceGate>;
} = ((globalThis as Record<symbol, unknown>)[
  Symbol.for("@threegpu/fiber/canvas-output")
] ??= { outputs: new WeakMap(), gates: new WeakMap() }) as never;

/** Internal lookup for commit-phase overlay registration. */
export function canvasOutputFor(
  renderer: THREE.WebGPURenderer,
): CanvasOutput | undefined {
  return registry.outputs.get(renderer);
}

/** Make the Canvas output owner the only caller whose present() reaches the
 * surface. Afterwards, `presenter.present()` from anyone else (a `gl`
 * factory that wraps render() to present, per the pre-overlay recipe) is
 * dropped while an owner render is on the stack, and dropped after one if the
 * owner already presented that frame. The owner presents once per frame,
 * after its display pass. Claims are counted: the surface gets its own
 * present() back when the last claim is released. Canvas claims before it
 * calls a `gl` factory, so a factory that captures `context.present` early
 * captures this gate. */
export function claimPresent(presenter: Presenter): PresentClaim {
  let gate = registry.gates.get(presenter);
  if (!gate) {
    const created: SurfaceGate = {
      present() {
        created.presented = true;
        created.native.call(presenter);
      },
      depth: 0,
      presented: false,
      claims: 0,
      native: presenter.present,
      own: false,
      coalesced: () => {
        // Unclaimed: a present() captured earlier reaches the surface as-is.
        if (created.claims === 0) return created.native.call(presenter);
        if (created.depth > 0 || created.presented) return;
        created.present();
      },
    };
    registry.gates.set(presenter, (gate = created));
  }
  const surface = gate;
  if (surface.claims++ === 0 && presenter.present !== surface.coalesced) {
    surface.own = Object.prototype.hasOwnProperty.call(presenter, "present");
    surface.native = presenter.present;
    presenter.present = surface.coalesced;
  }
  let released = false;
  return {
    gate: surface,
    release() {
      if (released) return;
      released = true;
      if (--surface.claims > 0 || presenter.present !== surface.coalesced)
        return;
      if (surface.own) presenter.present = surface.native;
      else delete (presenter as Partial<Presenter>).present;
    },
  };
}

/** Storage and passes that exist only while overlays are registered. */
interface DisplaySurface {
  readonly captureImage: THREE.RenderTarget;
  readonly image: THREE.RenderTarget;
  readonly snapshotMaterial: THREE.NodeMaterial;
  readonly snapshot: THREE.QuadMesh;
  readonly material: THREE.NodeMaterial;
  readonly imageNode: THREE.Node;
  readonly display: THREE.QuadMesh;
}

/** Install after renderer.init(). Idempotent per renderer: returns the
 * installed owner until its dispose() (renderer.dispose() calls it). Install
 * again after dispose() and a fresh owner wraps the renderer once more; a
 * surface keeps one present gate throughout. Uses only public Three APIs.
 * With no overlay registered, a screen render is plain Three plus present(),
 * and nothing else is allocated or drawn. With overlays, explicit offscreen
 * renders (including Effects' scene passes) pass through, and every screen
 * render completes into our image, then displays and presents it.
 *
 * Pass the surface itself (a Presenter) to own its present(): exactly one
 * present per top-level screen frame reaches it, whoever else wrapped render()
 * to call present (see claimPresent). A plain function is called as-is; web
 * surfaces pass a no-op because the browser presents. */
export function ownCanvasOutput(
  renderer: THREE.WebGPURenderer,
  presenter: Presenter | (() => void),
): CanvasOutput {
  const existing = registry.outputs.get(renderer);
  if (existing) return existing;

  const claim: PresentClaim =
    typeof presenter === "function"
      ? {
          gate: {
            present() {
              claim.gate.presented = true;
              presenter();
            },
            depth: 0,
            presented: false,
          },
          release() {},
        }
      : claimPresent(presenter);
  const gate = claim.gate;
  const present = () => gate.present();

  const size = new THREE.Vector2();
  const viewport = new THREE.Vector4();
  const scissor = new THREE.Vector4();
  const originalRender = renderer.render;
  const originalClear = renderer.clear;
  const originalDispose = renderer.dispose;
  let rendering = false;
  // Surface precision, read once from the context on the first composed frame.
  let surfaceType: THREE.TextureDataType | undefined;
  let surface: DisplaySurface | undefined;
  let releaseQueued = false;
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
  }, renderer.domElement);

  function allocate(type: THREE.TextureDataType): DisplaySurface {
    // Three retains scene samples (and its linear conversion buffer) here.
    // Presentation must never render into this storage.
    const captureImage = new THREE.RenderTarget(1, 1, {
      type,
      colorSpace: THREE.NoColorSpace,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: renderer.depth,
      stencilBuffer: renderer.stencil,
      samples: renderer.samples,
    });
    captureImage.texture.name = "Canvas scene output capture";
    const image = new THREE.RenderTarget(1, 1, {
      type,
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
    const material = new THREE.NodeMaterial();
    material.name = "Canvas final display";
    const imageNode = texture(image.texture, screenUV);
    material.fragmentNode = imageNode;
    material.depthTest = false;
    material.depthWrite = false;
    return {
      captureImage,
      image,
      snapshotMaterial,
      snapshot: new THREE.QuadMesh(snapshotMaterial),
      material,
      imageNode,
      display: new THREE.QuadMesh(material),
    };
  }

  function release(): unknown[] {
    const current = surface;
    surface = undefined;
    const errors: unknown[] = [];
    if (!current) return errors;
    for (const resource of [
      current.material,
      current.snapshotMaterial,
      current.image,
      current.captureImage,
    ]) {
      try {
        resource.dispose();
      } catch (error) {
        errors.push(error);
      }
    }
    return errors;
  }

  // Release when the last overlay leaves, deferred to a microtask so that a
  // React commit which unregisters and re-registers (a changed declaration)
  // keeps its storage instead of reallocating a full-screen surface.
  function releaseWhenEmpty() {
    if (releaseQueued || !surface || overlays.size > 0) return;
    releaseQueued = true;
    queueMicrotask(() => {
      releaseQueued = false;
      if (disposed || overlays.size > 0) return;
      const errors = release();
      if (errors.length)
        console.error(
          "[@threegpu/fiber] Canvas output release failed",
          new AggregateError(errors, "Canvas output release failed"),
        );
    });
  }

  function surfaceFor(): DisplaySurface {
    if (surfaceType === undefined) {
      // Context configuration is lazy in Three. Ask the renderer for its
      // public context only when the first composed frame is ready to render.
      // Matching precision avoids a second rounding on 8-bit surfaces.
      const context = renderer.getContext() as Partial<GPUCanvasContext> | null;
      if (typeof context?.getCurrentTexture !== "function") {
        throw new Error(
          "[@threegpu/fiber] Canvas overlay composition requires a WebGPU renderer context (getCurrentTexture is unavailable).",
        );
      }
      const format = context.getCurrentTexture().format;
      if (
        format !== "rgba16float" &&
        format !== "bgra8unorm" &&
        format !== "rgba8unorm"
      ) {
        throw new Error(
          `[@threegpu/fiber] Unsupported Canvas output format: ${format}`,
        );
      }
      surfaceType =
        format === "rgba16float" ? THREE.HalfFloatType : THREE.UnsignedByteType;
    }
    return (surface ??= allocate(surfaceType));
  }

  const isExplicitTarget = () =>
    rendering ||
    renderer.getRenderTarget() !== null ||
    renderer.getOutputRenderTarget() !== null;

  function capture(draw: () => void, compose: boolean, clearColor = false) {
    const { captureImage, image, snapshot, material, imageNode, display } =
      surfaceFor();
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
      // A failing overlay may have been the last one.
      releaseWhenEmpty();
    }
  }

  // While an owner call is on the stack, a claimed surface drops every
  // present() but the owner's own: a render() wrapper installed by a `gl`
  // factory runs inside ours, and would otherwise present mid-capture and
  // again after the display pass.
  // A disposed owner whose wrapper someone else has since wrapped cannot be
  // unwrapped; it passes straight through instead.
  const render: typeof renderer.render = function (scene, camera) {
    if (disposed) return originalRender.call(renderer, scene, camera);
    if (gate.depth++ === 0) gate.presented = false;
    try {
      if (!rendering && overlays.size === 0) {
        // No overlay: the pre-overlay path, byte for byte. Present only the
        // frame that lands on the swapchain; post-processing renders its
        // scene pass offscreen through this same render(), and presenting
        // then would flush a blank surface.
        const result = originalRender.call(renderer, scene, camera);
        if (renderer.getRenderTarget() === null) present();
        return result;
      }
      if (isExplicitTarget())
        return originalRender.call(renderer, scene, camera);
      return capture(() => originalRender.call(renderer, scene, camera), true);
    } finally {
      gate.depth--;
    }
  };

  const clear: typeof renderer.clear = function (
    color = true,
    depth = true,
    stencil = true,
  ) {
    if (disposed) return originalClear.call(renderer, color, depth, stencil);
    if (gate.depth++ === 0) gate.presented = false;
    try {
      if (overlays.size === 0 || isExplicitTarget())
        return originalClear.call(renderer, color, depth, stencil);
      return capture(
        () => originalClear.call(renderer, color, depth, stencil),
        false,
        color,
      );
    } finally {
      gate.depth--;
    }
  };

  const owner: CanvasOutput = {
    get image() {
      return surface?.image;
    },
    register(overlay, onError, slot) {
      const unregister = overlays.register(overlay, onError, slot);
      return () => {
        unregister();
        releaseWhenEmpty();
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (renderer.render === render) renderer.render = originalRender;
      if (renderer.clear === clear) renderer.clear = originalClear;
      if (renderer.dispose === disposeRenderer)
        renderer.dispose = originalDispose;
      if (registry.outputs.get(renderer) === owner)
        registry.outputs.delete(renderer);
      claim.release();
      const errors: unknown[] = [];
      try {
        overlays.dispose();
      } catch (error) {
        errors.push(error);
      }
      errors.push(...release());
      if (errors.length)
        throw new AggregateError(errors, "Canvas output cleanup failed");
    },
  };
  const disposeRenderer: typeof renderer.dispose = function () {
    try {
      owner.dispose();
    } finally {
      originalDispose.call(renderer);
    }
  };
  renderer.render = render;
  renderer.clear = clear;
  renderer.dispose = disposeRenderer;
  registry.outputs.set(renderer, owner);
  return owner;
}
