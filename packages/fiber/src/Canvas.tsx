import "./install-typed-array-from";
import * as THREE from "three/webgpu";
import * as React from "react";
import {
  View,
  PanResponder,
  PixelRatio,
  StyleSheet,
  type ViewProps,
  type ViewStyle,
  type GestureResponderHandlers,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from "react-native";
import {
  Canvas as WebGPUCanvas,
  type CanvasRef,
  type RNCanvasContext,
} from "react-native-webgpu";
import {
  extend,
  createRoot,
  unmountComponentAtNode,
  events as createPointerEvents,
  type RenderProps,
  type ReconcilerRoot,
} from "@react-three/fiber";
import { FiberProvider, useContextBridge } from "its-fine";

import { CanvasShim } from "./canvas-shim";
import type { CanvasOutput } from "./canvas-output";
import { createRendererSlot } from "./renderer-per-root";
import { createRootUpdateQueue } from "./root-update-queue";
import {
  configureColorPipeline,
  createCanvasRenderer,
  type RendererFactory,
  type RendererOptions,
} from "./make-renderer";

/** Props for the `<Canvas>` component. */
export interface CanvasProps
  extends Omit<RenderProps<HTMLCanvasElement>, "size" | "gl">,
    Omit<ViewProps, "children"> {
  children?: React.ReactNode;
  style?: ViewStyle;
  /** Options for the default WebGPURenderer, or a factory returning your own
   * renderer. A factory receives the WebGPU context and DOM-shaped canvas and
   * MUST await renderer.init() before returning (three r180+ throws if the
   * frameloop renders first). Canvas presents: it calls context.present()
   * once per screen frame, after its final display pass. A factory should not
   * wrap render() to present; if it does, Canvas drops those extra calls so
   * exactly one present per frame reaches the surface. */
  gl?: RendererOptions | RendererFactory;
  /** Forwarded to react-native-webgpu's surface. */
  transparent?: boolean;
  /** The scene authors light in lux. `true` uses the 1000-lux reference;
   * a number is its lighting model's derived exposure. Leave unset for
   * unit-scale scenes, whose legacy exposure remains one. */
  physical?: boolean | number;
  /** Set to "none" to let touches pass through to your own gesture handlers
   * (disables R3F pointer events on meshes). */
  pointerEvents?: "auto" | "none" | "box-none" | "box-only";
  /** Web only; ignored on native. Stops scheduling frames while the canvas
   * is outside the viewport (or `root`, extended by `rootMargin`). See the
   * web Canvas for how each frameloop behaves. */
  pauseOffscreen?: boolean | PauseOffscreenOptions;
}

/** Where `pauseOffscreen` measures visibility: the scroll container that
 * holds the canvas (default: the viewport) and an IntersectionObserver
 * margin, for content such as an overhang drawn outside the canvas box. */
export interface PauseOffscreenOptions {
  root?: Element | null;
  rootMargin?: string;
}

interface Size {
  width: number;
  height: number;
  top: number;
  left: number;
}

// Minimal port of @react-three/fiber's internal ErrorBoundary (MIT):
// https://github.com/pmndrs/react-three-fiber/blob/v9.6.1/packages/fiber/src/core/utils.tsx
class ErrorBoundary extends React.Component<
  { set: React.Dispatch<Error | undefined>; children: React.ReactNode },
  { error: boolean }
> {
  state = { error: false };
  static getDerivedStateFromError = () => ({ error: true });
  componentDidCatch(err: Error) {
    this.props.set(err);
  }
  render() {
    return this.state.error ? null : this.props.children;
  }
}

function CanvasImpl({
  children,
  style,
  gl,
  events = createPointerEvents,
  shadows,
  linear,
  flat,
  physical,
  legacy,
  orthographic,
  frameloop,
  performance,
  raycaster,
  camera,
  scene,
  dpr,
  onPointerMissed,
  onCreated,
  transparent,
  pointerEvents,
  pauseOffscreen: _pauseOffscreen,
  ...props
}: CanvasProps) {
  React.useMemo(() => extend(THREE as any), []);
  const Bridge = useContextBridge();

  const [{ width, height, top, left }, setSize] = React.useState<Size>({
    width: 0,
    height: 0,
    top: 0,
    left: 0,
  });
  const [shim, setShim] = React.useState<CanvasShim | null>(null);
  const [bind, setBind] = React.useState<GestureResponderHandlers>();

  const contextRef = React.useRef<RNCanvasContext | null>(null);
  const shimRef = React.useRef<CanvasShim | null>(null);
  const root = React.useRef<ReconcilerRoot<HTMLCanvasElement>>(null!);
  const [updateRoot] = React.useState(() => createRootUpdateQueue(() => root.current));
  const outputRef = React.useRef<CanvasOutput | null>(null);
  // One renderer per root, however many configures ask while it initializes
  // (see renderer-per-root.ts). The adopted renderer's output is the one
  // unmount disposes; one that lands after unmount is disposed on arrival,
  // and renderer.dispose() disposes its output with it.
  const [rendererSlot] = React.useState(() =>
    createRendererSlot<
      ReconcilerRoot<HTMLCanvasElement>,
      { renderer: THREE.WebGPURenderer; output: CanvasOutput }
    >({
      adopt: ({ output }) => {
        outputRef.current = output;
      },
      orphan: ({ renderer }) => {
        try {
          renderer.dispose();
        } catch (error) {
          console.error("[@threegpu/fiber] Canvas renderer cleanup failed", error);
        }
      },
    }),
  );

  const [error, setError] = React.useState<Error | undefined>(undefined);
  if (error) throw error;

  const onPointerMissedRef = React.useRef(onPointerMissed);
  onPointerMissedRef.current = onPointerMissed;
  const onCreatedRef = React.useRef(onCreated);
  onCreatedRef.current = onCreated;

  const onLayout = React.useCallback((e: LayoutChangeEvent) => {
    const { width, height, x, y } = e.nativeEvent.layout;
    setSize({ width, height, top: y, left: x });
  }, []);

  // Once the WebGPU surface is mounted, wire context -> shim -> pointer bridge.
  // NOTE: react-native-webgpu's Canvas re-creates its imperative handle every
  // render (useImperativeHandle without deps), so this ref churns null/handle
  // constantly — treat both as no-ops after first init; real teardown happens
  // in the unmount effect below.
  const onCanvasRef = React.useCallback((canvasRef: CanvasRef | null) => {
    if (!canvasRef || contextRef.current) return;
    const context = canvasRef.getContext("webgpu");
    if (!context) throw new Error("[@threegpu/fiber] No WebGPU context");
    contextRef.current = context;

    const canvasShim = new CanvasShim(context.canvas as any);
    shimRef.current = canvasShim;
    root.current = createRoot(canvasShim as unknown as HTMLCanvasElement);

    // Feed RN touches into R3F's standard pointer-event system by
    // dispatching DOM-shaped events at the shim.
    function handleTouch(gestureEvent: GestureResponderEvent, type: string): true {
      gestureEvent.persist();
      canvasShim.dispatchEvent(
        Object.assign(gestureEvent.nativeEvent, {
          type,
          offsetX: gestureEvent.nativeEvent.locationX,
          offsetY: gestureEvent.nativeEvent.locationY,
          pointerType: "touch",
          pointerId: gestureEvent.nativeEvent.identifier,
        }) as unknown as Event,
      );
      return true;
    }

    const responder = PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponderCapture: () => true,
      onPanResponderTerminationRequest: () => true,
      onStartShouldSetPanResponderCapture: (e) => handleTouch(e, "pointercapture"),
      onPanResponderStart: (e) => handleTouch(e, "pointerdown"),
      onPanResponderMove: (e) => handleTouch(e, "pointermove"),
      onPanResponderEnd: (e, state) => {
        handleTouch(e, "pointerup");
        if (Math.hypot(state.dx, state.dy) < 20) handleTouch(e, "click");
      },
      onPanResponderRelease: (e) => handleTouch(e, "pointerleave"),
      onPanResponderTerminate: (e) => handleTouch(e, "lostpointercapture"),
      onPanResponderReject: (e) => handleTouch(e, "lostpointercapture"),
    });
    setBind(responder.panHandlers);
    setShim(canvasShim);
  }, []);

  // Configure/re-render the R3F root on every commit, like upstream's Canvas —
  // configure is idempotent and this is how size/prop changes propagate.
  React.useLayoutEffect(() => {
    if (shim && root.current && width > 0 && height > 0) {
      const currentRoot = root.current;
      const context = contextRef.current!;
      updateRoot(currentRoot, async () => {
        shim.setLayoutSize(width, height);
        await currentRoot.configure({
          gl: async () =>
            (
              await rendererSlot.get(currentRoot, () =>
                createCanvasRenderer(context, shim, gl),
              )
            ).renderer,
          events,
          shadows,
          linear,
          flat,
          legacy,
          orthographic,
          frameloop,
          performance,
          raycaster,
          camera,
          scene,
          dpr: dpr ?? PixelRatio.get(),
          size: { width, height, top, left },
          onPointerMissed: (...args) => onPointerMissedRef.current?.(...args),
          onCreated: (state) => {
            configureColorPipeline(state.gl, flat, physical);
            onCreatedRef.current?.(state);
          },
        });
        // The surface may have been torn down while configure was awaited.
        if (root.current !== currentRoot) return;
        currentRoot.render(
          <Bridge>
            <ErrorBoundary set={setError}>
              {/* Suspense must be CONTAINED here, not propagated to the RN
                  tree (upstream's Block pattern): suspending CanvasImpl
                  unmounts the native surface mid renderer.init(), and Dawn
                  then configures a swapchain on a freed CAMetalLayer —
                  SIGSEGV, not a JS error. */}
              <React.Suspense fallback={null}>{children ?? null}</React.Suspense>
            </ErrorBoundary>
          </Bridge>,
        );
      }).catch((error: unknown) => {
        // Send renderer/configure failures to the nearest error boundary.
        // The slot keeps no failure, so a remounted Canvas creates afresh.
        if (root.current === currentRoot) setError(error as Error);
      });
    }
  });

  // Unmount-only teardown: the native layer dies with the view, so kill the
  // R3F root with it. (Never do this from the ref callback — see note above.)
  React.useEffect(() => {
    return () => {
      rendererSlot.clear();
      if (root.current && shimRef.current) {
        unmountComponentAtNode(shimRef.current as unknown as HTMLCanvasElement);
      }
      outputRef.current?.dispose();
      outputRef.current = null;
      contextRef.current = null;
      root.current = null!;
      shimRef.current = null;
    };
  }, []);

  // Memoized so parent re-renders don't re-render the native surface (which
  // would churn its imperative handle).
  const surface = React.useMemo(
    () => (
      <WebGPUCanvas
        ref={onCanvasRef}
        transparent={transparent}
        style={StyleSheet.absoluteFill}
      />
    ),
    [onCanvasRef, transparent],
  );

  return (
    <View {...props} onLayout={onLayout} style={[{ flex: 1 }, style]}>
      {width > 0 && surface}
      <View style={StyleSheet.absoluteFill} pointerEvents={pointerEvents} {...bind} />
    </View>
  );
}

/**
 * A cross-platform R3F canvas rendering through WebGPU (Dawn) on React
 * Native. Accepts three.js elements as children; R3F pointer events
 * (onClick, onPointerOver, ...) work on meshes.
 */
export function Canvas(props: CanvasProps) {
  return (
    <FiberProvider>
      <CanvasImpl {...props} />
    </FiberProvider>
  );
}
