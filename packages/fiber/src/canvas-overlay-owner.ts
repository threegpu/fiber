import * as THREE from "three/webgpu";
import { screenUV, texture } from "three/tsl";
import type {
  CanvasOverlay,
  CanvasOverlayContext,
  CanvasOverlayImage,
  CanvasOverlayInput,
  CanvasOverlayPass,
} from "./canvas-overlay";

function release(resources: Iterable<{ dispose(): void }>): unknown[] {
  const errors: unknown[] = [];
  for (const resource of resources) {
    try {
      resource.dispose();
    } catch (error) {
      errors.push(error);
    }
  }
  return errors;
}

function reportOverlayError(error: unknown) {
  console.error("[@threegpu/fiber] Canvas overlay failed and was removed", error);
}

interface OverlayEntry {
  readonly order: number;
  /** Tie-break among equal orders: the registration's slot position. */
  readonly sequence: number;
  dispose(): void;
  compose(input: CanvasOverlayImage, type: THREE.TextureDataType): THREE.Node;
}

/** Internal ordered compositor. Only Canvas supplies the draw capability. */
export function createCanvasOverlays(
  draw: (
    scene: THREE.Object3D,
    camera: THREE.Camera,
    target: THREE.RenderTarget,
    options?: { clear?: boolean },
  ) => void,
  input: CanvasOverlayInput,
) {
  const entries = new Set<OverlayEntry>();
  const reporters = new WeakMap<OverlayEntry, (error: unknown) => void>();
  // First position each slot took among registrations. Weak, so a slot is
  // released with the component instance that holds it.
  const slots = new WeakMap<object, number>();
  let sequence = 0;
  let disposed = false;
  let composing = false;

  function entry(overlay: CanvasOverlay, position: number): OverlayEntry {
    let pass: CanvasOverlayPass | undefined;
    let active = false;
    let dead = false;
    let dimensions = "";
    let inputImage: CanvasOverlayImage;
    const resources = new Set<{ dispose(): void }>();
    const targets = new Set<THREE.RenderTarget>();
    let output: THREE.RenderTarget | undefined;
    let material: THREE.NodeMaterial | undefined;
    let quad: THREE.QuadMesh | undefined;
    let outputNode: THREE.Node | undefined;
    function assertActive() {
      if (!active || dead)
        throw new Error(
          "[@threegpu/fiber] Overlay capability used outside its callback",
        );
    }
    const context: CanvasOverlayContext = Object.freeze<CanvasOverlayContext>({
      input,
      own<T extends { dispose(): void }>(resource: T): T {
        assertActive();
        resources.add(resource);
        return resource;
      },
      createTarget(options = {}) {
        assertActive();
        const target = context.own(
          new THREE.RenderTarget(inputImage.width, inputImage.height, {
            type: textureType,
            colorSpace: THREE.NoColorSpace,
            minFilter: THREE.NearestFilter,
            magFilter: THREE.NearestFilter,
            depthBuffer: false,
            ...options,
          }),
        );
        targets.add(target);
        return target;
      },
      releaseTarget(target) {
        assertActive();
        if (!targets.delete(target))
          throw new Error("[@threegpu/fiber] Overlay release requires its own live target");
        resources.delete(target);
        target.dispose();
      },
      render(scene, camera, target, options) {
        assertActive();
        if (!targets.has(target))
          throw new Error(
            "[@threegpu/fiber] Overlay draw requires its own target",
          );
        draw(scene, camera, target, options);
      },
    });
    let textureType: THREE.TextureDataType;
    return {
      order: overlay.order,
      sequence: position,
      dispose() {
        if (dead) return;
        dead = true;
        entries.delete(this);
        const cleanup = pass?.dispose
          ? [{ dispose: () => pass!.dispose!() }]
          : [];
        const errors = release([
          ...cleanup,
          ...Array.from(resources).reverse(),
        ]);
        resources.clear();
        targets.clear();
        if (errors.length)
          throw new AggregateError(errors, "Overlay cleanup failed");
      },
      compose(input: CanvasOverlayImage, type: THREE.TextureDataType) {
        inputImage = input;
        textureType = type;
        active = true;
        try {
          if (!pass) {
            output = context.createTarget();
            material = context.own(new THREE.NodeMaterial());
            material.depthTest = false;
            material.depthWrite = false;
            material.name = "Canvas overlay composition";
            quad = new THREE.QuadMesh(material);
            outputNode = texture(output.texture, screenUV);
            pass = overlay.create(context);
            if (!pass || typeof pass.compose !== "function")
              throw new Error("Invalid Canvas overlay pass");
          }
          const nextDimensions = `${input.width}:${input.height}:${input.dpr}`;
          if (dimensions !== nextDimensions) {
            for (const target of targets)
              target.setSize(input.width, input.height);
            pass.resize?.(
              Object.freeze({
                width: input.width,
                height: input.height,
                dpr: input.dpr,
              }),
            );
            dimensions = nextDimensions;
          }
          const node = pass.compose(input);
          if (!node?.isNode)
            throw new Error("Canvas overlay must return an RGBA node");
          if (material!.fragmentNode !== node) {
            material!.fragmentNode = node;
            material!.needsUpdate = true;
          }
          draw(quad!, quad!.camera, output!);
          return outputNode!;
        } catch (error) {
          try {
            this.dispose();
          } catch (cleanup) {
            throw new AggregateError([error, cleanup], "Canvas overlay failed");
          }
          throw error;
        } finally {
          active = false;
        }
      },
    };
  }

  return {
    /** Live registrations, including ones whose pass is not created yet. */
    get size() {
      return entries.size;
    },
    /** A registration that throws while composing or drawing is disposed and
     * removed; the frame continues without it. Its error (with any cleanup
     * failure aggregated) goes to onError once, after composition finishes.
     * Without onError, it goes to console.error. Register again to recover.
     * Equal orders paint in registration order, except that a registration
     * with a `slot` seen before takes that slot's first position, so an
     * unregister and register again by the same owner keeps its place. */
    register(
      overlay: CanvasOverlay,
      onError: (error: unknown) => void = reportOverlayError,
      slot?: object,
    ): () => void {
      if (disposed || composing)
        throw new Error(
          "Canvas overlay registration requires a live frame boundary",
        );
      if (!Number.isFinite(overlay.order))
        throw new Error("Canvas overlay order must be finite");
      let position = slot === undefined ? undefined : slots.get(slot);
      if (position === undefined) {
        position = sequence++;
        if (slot !== undefined) slots.set(slot, position);
      }
      const registered = entry(overlay, position);
      entries.add(registered);
      reporters.set(registered, onError);
      return () => {
        if (composing)
          throw new Error(
            "Canvas overlay unregister requires a frame boundary",
          );
        registered.dispose();
      };
    },
    compose(
      image: CanvasOverlayImage,
      type: THREE.TextureDataType,
    ): THREE.Node {
      if (disposed) throw new Error("Canvas overlay owner is disposed");
      composing = true;
      let node = image.node;
      const failures: [(error: unknown) => void, unknown][] = [];
      try {
        for (const registered of [...entries].sort(
          (a, b) => a.order - b.order || a.sequence - b.sequence,
        )) {
          try {
            node = registered.compose(Object.freeze({ ...image, node }), type);
          } catch (error) {
            // entry.compose has already disposed and removed itself, so this
            // registration never composes (or reports) again. Later overlays
            // receive the previous stage's image.
            failures.push([reporters.get(registered)!, error]);
          }
        }
        return node;
      } finally {
        composing = false;
        // Report outside composition so a reporter may register/unregister.
        for (const [report, error] of failures) {
          try {
            report(error);
          } catch (reportError) {
            reportOverlayError(
              new AggregateError([error, reportError], "Canvas overlay error report failed"),
            );
          }
        }
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      const errors = release([...entries]);
      if (errors.length)
        throw new AggregateError(errors, "Canvas overlay cleanup failed");
    },
  };
}
