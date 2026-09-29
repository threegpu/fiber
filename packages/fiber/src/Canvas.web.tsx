import * as THREE from "three/webgpu";
import * as React from "react";
import {
  Canvas as R3FCanvas,
  type CanvasProps as R3FCanvasProps,
} from "@react-three/fiber";

import { setLastRenderer } from "./renderer-registry";
import { configureColorPipeline } from "./make-renderer";
import { canvasOutputFor, ownCanvasOutput } from "./canvas-output";

export interface CanvasProps extends Omit<R3FCanvasProps, "gl"> {
  gl?: R3FCanvasProps["gl"];
  /** The scene authors light in lux. `true` uses the 1000-lux reference;
   * a number is its lighting model's derived exposure. Leave unset for
   * unit-scale scenes, whose legacy exposure remains one. */
  physical?: boolean | number;
}

/**
 * Web entry: R3F's own Canvas, defaulted to three's WebGPURenderer so the
 * same code renders through WebGPU on every platform. WebGPU only: there is
 * no WebGL2 fallback, and Canvas output capture requires a WebGPU context.
 */
// A re-render while the async factory is still initializing can make R3F
// invoke the factory again for the same canvas. Two renderers then share one
// swapchain: the one that draws is never resized, and every frame fails with
// "depth stencil attachment size does not match" GPU validation errors.
// Dedupe by canvas so every invocation gets the same renderer promise.
const renderers = new WeakMap<
  HTMLCanvasElement,
  Promise<THREE.WebGPURenderer>
>();

export function Canvas({ gl, flat, physical, onCreated, ...props }: CanvasProps) {
  // The output owner is installed whenever R3F's root mounts (onCreated) and
  // disposed one microtask after this Canvas's effects are cleaned up and
  // not set up again. StrictMode replays and Fast Refresh re-run setup in the
  // same flush, while R3F's root (its own reconciler) keeps rendering the
  // overlays registered with the owner, so those keep it. Unmount and
  // Activity hide dispose it; on show R3F mounts its root again and
  // onCreated installs a fresh owner.
  const renderer = React.useRef<THREE.WebGPURenderer | null>(null);
  const mounted = React.useRef(false);
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queueMicrotask(() => {
        if (mounted.current || !renderer.current) return;
        canvasOutputFor(renderer.current)?.dispose();
      });
    };
  }, []);
  const glFactory = React.useMemo(
    () =>
      gl ??
      ((defaultProps: any) => {
        const canvas: HTMLCanvasElement = defaultProps.canvas;
        let renderer = canvas ? renderers.get(canvas) : undefined;
        if (!renderer) {
          renderer = (async () => {
            const r = new THREE.WebGPURenderer({
              antialias: true,
              ...defaultProps,
            });
            await r.init();
            setLastRenderer(r);
            return r;
          })();
          if (canvas) renderers.set(canvas, renderer);
        }
        return renderer;
      }),
    [gl],
  );
  return (
    <R3FCanvas
      gl={glFactory as R3FCanvasProps["gl"]}
      flat={flat}
      onCreated={(state) => {
        configureColorPipeline(state.gl, flat, physical);
        renderer.current = state.gl as unknown as THREE.WebGPURenderer;
        ownCanvasOutput(renderer.current, () => {});
        onCreated?.(state);
      }}
      {...props}
    />
  );
}
