import type * as THREE from "three/webgpu";
import { useEffect, useState } from "react";
import { useThree } from "@react-three/fiber";
import { canvasOutputFor } from "./canvas-output";

/** Drawing-buffer dimensions in device pixels, with CSS/native layout DPR. */
export interface CanvasOverlaySize {
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
}

/** Already tone-mapped display values with premultiplied alpha. RGB remains
 * in the completed output's display encoding (sRGB for default Canvas and
 * built-in Effects). NoColorSpace describes storage: sampling does not decode
 * RGB. Return RGBA in the same encoding and alpha convention. Canvas copies
 * values verbatim, without color conversion, blending, or un/premultiplication.
 * This does not promise SVG source-over semantics. */
export interface CanvasOverlayImage extends CanvasOverlaySize {
  readonly node: THREE.Node;
  readonly colorSpace: typeof THREE.NoColorSpace;
  readonly alpha: "premultiplied";
}

/** Input surface shared with the Canvas renderer on web and native. */
export interface CanvasOverlayInput {
  addEventListener(type: string, listener: EventListener, options?: boolean | AddEventListenerOptions): void;
  removeEventListener(type: string, listener: EventListener, options?: boolean | EventListenerOptions): void;
  readonly clientWidth: number;
  readonly clientHeight: number;
  readonly style: Record<string, unknown> | CSSStyleDeclaration;
}

/** Canvas owns every resource given to own() or created by createTarget().
 * These functions are available only during synchronous overlay callbacks.
 * Do not give own() a shared resource or dispose an owned resource yourself.
 * Use releaseTarget() when a target is no longer needed. */
export interface CanvasOverlayContext {
  /** Readable throughout this registration's life, including from input listeners.
   * Remove listeners in dispose. A Canvas remount creates the overlay again with
   * its new input surface. */
  readonly input: CanvasOverlayInput;
  own<T extends { dispose(): void }>(resource: T): T;
  /** Full drawing-buffer target, automatically resized with Canvas. Raw RGBA
   * storage; shaders determine its RGB/alpha convention. */
  createTarget(options?: {
    depthBuffer?: boolean;
    stencilBuffer?: boolean;
    samples?: number;
  }): THREE.RenderTarget;
  /** Release this registration's target during an active callback. Removes it
   * from resize and cleanup tracking before disposing its backing storage. */
  releaseTarget(target: THREE.RenderTarget): void;
  /** Draw to this registration's target, never the display or another
   * overlay's target. Clears transparent black by default; clear:false keeps
   * prior paint for sequential composition. Disables output conversion.
   * Does not expose the renderer, present(), or render-loop ownership. */
  render(
    scene: THREE.Object3D,
    camera: THREE.Camera,
    target: THREE.RenderTarget,
    options?: { clear?: boolean },
  ): void;
}

/** Synchronous lifecycle. resize runs before the first compose and whenever
 * dimensions or DPR change. compose returns an RGBA node. Reuse the graph
 * while input.node stays unchanged; update uniforms per frame. Registration
 * changes can replace input.node and require rebuilding the graph. Canvas
 * copies the result into the next display image.
 * dispose releases non-GPU state; Canvas then disposes all owned resources,
 * even when setup, resize, compose, drawing, or dispose throws. */
export interface CanvasOverlayPass {
  resize?(size: CanvasOverlaySize): void;
  compose(input: CanvasOverlayImage): THREE.Node;
  dispose?(): void;
}

/** Lower orders run first. Equal orders run in the order their components
 * first registered (see useCanvasOverlay). The factory runs on the first
 * completed frame, never during a speculative React render. */
export interface CanvasOverlay {
  readonly order: number;
  create(context: CanvasOverlayContext): CanvasOverlayPass;
}

/** Register a capability inside Canvas. Does not subscribe to useFrame or
 * take render ownership. Keep the declaration identity stable with useMemo;
 * replacing it unregisters and disposes the old pass at React commit.
 *
 * Paint order: lower `order` paints first. Among equal orders, each component
 * instance keeps the position of its first registration for as long as it
 * stays mounted, so a replaced declaration, a StrictMode effect replay, or an
 * Activity hide/show never moves it past its siblings. A newly mounted
 * component paints after the equal-order overlays already registered.
 *
 * Failure: if create, resize, compose, or an overlay draw throws, Canvas
 * removes only this overlay and releases its resources; the scene and other
 * overlays keep rendering. The error is reported once by re-throwing it from
 * this hook's next render, so the nearest error boundary (Canvas's own, which
 * surfaces it to the app) receives it. Recover by remounting the component
 * (e.g. resetting that boundary); a fresh mount registers again. */
export function useCanvasOverlay(overlay: CanvasOverlay): void {
  const renderer = useThree((state) => state.gl);
  const invalidate = useThree((state) => state.invalidate);
  // Boxed so any thrown value (including undefined) is still a failure.
  const [failure, setFailure] = useState<{ error: unknown }>();
  // This component instance's paint-order slot among equal orders.
  const [slot] = useState(() => ({}));
  // R3F invokes onCreated in a parent layout effect, after child layout
  // effects. Passive registration waits until Canvas has installed its owner.
  useEffect(() => {
    const output = canvasOutputFor(renderer as unknown as THREE.WebGPURenderer);
    if (!output)
      throw new Error(
        "[@threegpu/fiber] Overlay requires our Canvas",
      );
    const unregister = output.register(
      overlay,
      (error) => setFailure({ error }),
      slot,
    );
    invalidate();
    return () => {
      unregister();
      invalidate();
    };
  }, [renderer, invalidate, overlay, slot]);
  if (failure) throw failure.error;
}
