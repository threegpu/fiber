import * as THREE from "three/webgpu";
import * as React from "react";
import {
  Canvas as R3FCanvas,
  type CanvasProps as R3FCanvasProps,
} from "@react-three/fiber";

import { setLastRenderer } from "./renderer-registry";
import { configureColorPipeline } from "./make-renderer";
import { canvasOutputFor, ownCanvasOutput } from "./canvas-output";
import { createRendererSlot } from "./renderer-per-root";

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
  // A re-render while the async factory is still initializing makes R3F call
  // it again for the same canvas; two renderers then share one swapchain and
  // the one that draws is never resized (see renderer-per-root.ts). The slot
  // gives every call for this canvas one renderer, from the default factory
  // or from a `gl` function. It is never cleared: R3F owns this root and
  // keeps its renderer across Activity hide and show.
  const [slot] = React.useState(() =>
    createRendererSlot<HTMLCanvasElement, any>({
      adopt: () => {},
      orphan: (r) => r?.dispose?.(),
    }),
  );
  const glFactory = React.useMemo(() => {
    if (gl !== undefined && typeof gl !== "function") return gl;
    const custom = gl;
    return (defaultProps: any) =>
      slot.get(defaultProps.canvas, async () => {
        if (custom) return custom(defaultProps);
        const r = new THREE.WebGPURenderer({
          antialias: true,
          ...defaultProps,
        });
        await r.init();
        setLastRenderer(r);
        return r;
      });
  }, [gl, slot]);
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
