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
  /** Stop scheduling frames while the canvas is outside the viewport (or
   * `root`, extended by `rootMargin`). Watching starts after the first
   * frame. Offscreen the frameloop is "never"; back in view it returns to
   * yours, and "demand" draws once so changes made offscreen appear. It never
   * turns "demand" or "never" into "always", and never blocks advance(). */
  pauseOffscreen?: boolean | PauseOffscreenOptions;
}

export interface PauseOffscreenOptions {
  root?: Element | null;
  rootMargin?: string;
}

/**
 * Web entry: R3F's own Canvas, defaulted to three's WebGPURenderer so the
 * same code renders through WebGPU on every platform. WebGPU only: there is
 * no WebGL2 fallback, and Canvas output capture requires a WebGPU context.
 */
export function Canvas({ gl, flat, physical, onCreated, frameloop, pauseOffscreen, ...props }: CanvasProps) {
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
  // Visibility is watched only once the root exists: re-rendering this owner
  // while the renderer initializes would start a second one.
  const [created, setCreated] = React.useState<{ canvas: HTMLCanvasElement; invalidate: () => void } | null>(null);
  const [visible, setVisible] = React.useState(true);
  const pause = pauseOffscreen ? (pauseOffscreen === true ? {} : pauseOffscreen) : null;
  const root = pause?.root, rootMargin = pause?.rootMargin;
  React.useEffect(() => {
    if (!pause || !created) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { root, rootMargin });
    observer.observe(created.canvas);
    return () => { observer.disconnect(); setVisible(true); };
  }, [!!pause, created, root, rootMargin]);
  // R3F applies the frameloop prop in its own layout effect, before this runs.
  React.useEffect(() => {
    if (visible && created && pause && frameloop !== "never") created.invalidate();
  }, [visible]);
  return (
    <R3FCanvas
      gl={glFactory as R3FCanvasProps["gl"]}
      flat={flat}
      frameloop={pause && !visible ? "never" : frameloop}
      onCreated={(state) => {
        configureColorPipeline(state.gl, flat, physical);
        renderer.current = state.gl as unknown as THREE.WebGPURenderer;
        ownCanvasOutput(renderer.current, () => {});
        if (pauseOffscreen) setCreated({ canvas: state.gl.domElement as HTMLCanvasElement, invalidate: state.invalidate });
        onCreated?.(state);
      }}
      {...props}
    />
  );
}
