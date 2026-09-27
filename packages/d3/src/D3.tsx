import * as React from "react";
import { useCanvasOverlay, type CanvasOverlay } from "@react-native-three/fiber";
import { GpuDocument, type GpuElement } from "./gpu-document";
import { ShapeBatch } from "./shape-batch";
import { ShapeRenderer } from "./shape-renderer";

export type D3Props = {
  width: number;
  height: number;
  /**
   * Runs after mount commits. Return cleanup for transitions, timers, and listeners.
   * React runs cleanup on unmount and before Strict Mode replays setup.
   * Changes to draw are ignored; change the component key to create a new document.
   */
  draw: (svg: GpuElement) => void | (() => void);
};

/** Renders d3's SVG-shaped DOM into the active R3F canvas. */
export function D3({ width, height, draw }: D3Props) {
  const [batch, setBatch] = React.useState<ShapeBatch | null>(null);
  React.useLayoutEffect(() => {
    const document = new GpuDocument();
    const cleanup = draw(document.documentElement);
    try {
      // Compile painter-order runs and isolated opacity subtrees.
      const nextBatch = new ShapeBatch(document.documentElement);
      nextBatch.sync([width / 2, height / 2]);
      setBatch(nextBatch);
    } catch (error) {
      cleanup?.();
      throw error;
    }
    return () => cleanup?.();
    // draw is intentionally mount-only. D3 transitions mutate this document in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return batch ? <D3Overlay batch={batch} width={width} height={height} /> : null;
}

function D3Overlay({ batch, width, height }: { batch: ShapeBatch; width: number; height: number }) {
  const overlay = React.useMemo<CanvasOverlay>(() => ({
    order: 0,
    create(context) {
      // Register the container before allocating its children, so Canvas also
      // releases partially built resources if construction fails.
      const resource = context.own(new ShapeRenderer(batch, width, height, context));
      return { compose: (input) => resource.compose(input) };
    },
  }), [batch, width, height]);
  useCanvasOverlay(overlay);
  return null;
}
