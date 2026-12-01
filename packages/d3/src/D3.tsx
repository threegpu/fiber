import * as React from "react";
import * as Fiber from "@threegpu/fiber";
import { useCanvasOverlay, type FontSource, type CanvasOverlay } from "@threegpu/fiber";
import { configureTextAtlas } from "@threegpu/fiber/internal/text";
import { useThree } from "@react-three/fiber";
import { GpuDocument, type GpuElement } from "./gpu-document";
import { ShapeBatch } from "./shape-batch";
import { ShapeRenderer, type TextFontSlot } from "./shape-renderer";
import { defaultFont } from "./default-font";
import { bindRootInput } from "./gpu-events";

export type D3Props = {
  width: number;
  height: number;
  /** Optional MSDF font for text marks. Overrides the bundled Roboto font. */
  font?: FontSource;
  /** Experimental: live translation in document pixels (y down), and positive uniform scale about top-left. */
  placement?: { readonly current: { x: number; y: number; scale: number } };
  /**
   * Runs after mount commits. Return cleanup for transitions, timers, and listeners.
   * Returned SVG nodes are ignored; only functions run during cleanup.
   * React runs cleanup on unmount and before Strict Mode replays setup.
   * Changes to draw are ignored; change the component key to create a new document.
   */
  draw: (svg: GpuElement) => void | GpuElement | (() => void);
};

/** Renders d3's SVG-shaped DOM into the active R3F canvas. */
export function D3({ width, height, draw, font, placement }: D3Props) {
  const [batch, setBatch] = React.useState<ShapeBatch | null>(null);
  const [hasText, setHasText] = React.useState(false);
  // The overlay registers once, at mount, and reads the atlas from this slot.
  // Registering only after the atlas loads would let Canvas run plain Three
  // frames first, and Three keeps that canvas frame buffer for good.
  const [text] = React.useState<TextFontSlot>(() => ({ pending: () => setHasText(true) }));
  React.useLayoutEffect(() => {
    const document = new GpuDocument();
    const result = draw(document.documentElement);
    const cleanup = typeof result === "function" ? result : undefined;
    try {
      // Compile painter-order runs and isolated opacity subtrees.
      const nextBatch = new ShapeBatch(document.documentElement);
      nextBatch.sync([width / 2, height / 2]);
      setBatch(nextBatch);
      // Start the atlas load now rather than on the first frame.
      if (document.documentElement.querySelector("text")) setHasText(true);
    } catch (error) {
      cleanup?.();
      throw error;
    }
    return () => cleanup?.();
    // draw is intentionally mount-only. D3 transitions mutate this document in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!batch) return null;
  return <>
    <D3Overlay batch={batch} width={width} height={height} text={text} placement={placement} />
    {/* The atlas load suspends here, not at the Canvas root or the overlay, so shapes and the scene keep drawing. */}
    {hasText && <React.Suspense fallback={null}><D3Font font={font ?? defaultFont()} text={text} /></React.Suspense>}
  </>;
}

function D3Font({ font, text }: { font: FontSource; text: TextFontSlot }) {
  const atlas = Fiber.useTexture(font.atlas, configureTextAtlas);
  const invalidate = useThree((state) => state.invalidate);
  React.useEffect(() => {
    const current = { font, atlas };
    text.current = current;
    // The running overlay rebuilds its text on the next frame; request one.
    invalidate();
    return () => {
      if (text.current === current) text.current = undefined;
      invalidate();
    };
  }, [font, atlas, text, invalidate]);
  // Keyed on the atlas alone: a new font object with the same atlas keeps it.
  React.useEffect(() => () => atlas.dispose(), [atlas]);
  return null;
}

function D3Overlay({ batch, width, height, text, placement }: { batch: ShapeBatch; width: number; height: number; text: TextFontSlot; placement?: D3Props["placement"] }) {
  const slot = React.useRef(placement);
  const renderer = React.useRef<ShapeRenderer | null>(null);
  React.useLayoutEffect(() => {
    slot.current = placement;
    if (renderer.current) renderer.current.placement = placement;
  }, [placement]);
  // Stable, so a parent re-render keeps the overlay and its GPU resources.
  const overlay = React.useMemo<CanvasOverlay>(() => ({
    order: 0,
    create(context) {
      // Register the container before allocating its children, so Canvas also
      // releases partially built resources if construction fails.
      const resource = context.own(new ShapeRenderer(batch, width, height, context, text, slot.current));
      const unbind = bindRootInput(batch.root, context.input, width, height, () => slot.current?.current);
      renderer.current = resource;
      return { compose: (input) => resource.compose(input), dispose: unbind };
    },
  }), [batch, width, height, text]);
  useCanvasOverlay(overlay);
  return null;
}
