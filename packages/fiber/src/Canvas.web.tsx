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
   * `root`, extended by `rootMargin`). Watching starts once the renderer is
   * ready. Offscreen the frameloop is "never" and the clock's elapsed time
   * pauses; back in view the frameloop returns to yours, and "demand" draws
   * once so changes made offscreen appear. It never turns "demand" or "never"
   * into "always", and never blocks advance(). */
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
    const isRendererInstance = (value: unknown) =>
      typeof value === "object" &&
      value !== null &&
      typeof (value as { render?: unknown }).render === "function";
    if (isRendererInstance(gl)) return gl;
    const custom = typeof gl === "function" ? gl : undefined;
    const glOptions =
      typeof gl === "object" && gl !== null
        ? (gl as Record<string, unknown>)
        : undefined;
    return (defaultProps: any) =>
      slot.get(defaultProps.canvas, async () => {
        if (custom) return custom(defaultProps);
        if (typeof navigator === "undefined" || !("gpu" in navigator) || !navigator.gpu) {
          throw new Error(
            "[@threegpu/fiber] WebGPU is unavailable in this browser. ThreeGPU is WebGPU-only and does not fall back to WebGL.",
          );
        }
        const r = new THREE.WebGPURenderer({
          antialias: true,
          ...defaultProps,
          ...glOptions,
          forceWebGL: false,
        });
        await r.init();
        if ((r.backend as { isWebGPUBackend?: boolean } | undefined)?.isWebGPUBackend !== true) {
          r.dispose();
          throw new Error(
            "[@threegpu/fiber] WebGPURenderer fell back to a non-WebGPU backend. ThreeGPU requires WebGPU.",
          );
        }
        setLastRenderer(r);
        return r;
      });
  }, [gl, slot]);
  // Visibility is watched only once the root exists: re-rendering this owner
  // while the renderer initializes would start a second one. The ref lets the
  // prop be turned on later without a re-render for Canvases that never use it.
  const root3 = React.useRef<{ canvas: HTMLCanvasElement; invalidate: () => void; clock: { elapsedTime: number } } | null>(null);
  // Counts roots: Activity show creates a new one, and the observer must follow it.
  const [created, setCreated] = React.useState(0);
  const [visible, setVisible] = React.useState(true);
  // R3F's setFrameloop restarts the clock from 0; keep the time it had offscreen.
  // "never" is never switched, and advance() owns its clock, so it is left alone.
  const pausedAt = React.useRef<number | null>(null);
  const keepsClock = frameloop !== "never";
  const pause = pauseOffscreen ? (pauseOffscreen === true ? {} : pauseOffscreen) : null;
  const root = pause?.root, rootMargin = pause?.rootMargin;
  React.useEffect(() => {
    const r = root3.current;
    if (!pause || !r) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting && keepsClock && pausedAt.current === null) pausedAt.current = r.clock.elapsedTime;
      setVisible(entry.isIntersecting);
    }, { root, rootMargin });
    observer.observe(r.canvas);
    return () => { observer.disconnect(); setVisible(true); };
  }, [!!pause, keepsClock, created, root, rootMargin]);
  // R3F applies the frameloop prop in its own (child) layout effect, before
  // this one, so the clock is restored in the same commit that reset it.
  React.useLayoutEffect(() => {
    const r = root3.current;
    if (!visible || !r) return;
    if (pausedAt.current !== null) { r.clock.elapsedTime = pausedAt.current; pausedAt.current = null; }
    if (pause && frameloop !== "never") r.invalidate();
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
        root3.current = { canvas: state.gl.domElement as HTMLCanvasElement, invalidate: state.invalidate, clock: state.clock };
        if (pauseOffscreen) setCreated((n) => n + 1);
        onCreated?.(state);
      }}
      {...props}
    />
  );
}
