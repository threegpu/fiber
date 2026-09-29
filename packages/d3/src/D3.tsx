import * as React from "react";
import * as Fiber from "@react-native-three/fiber";
import { useCanvasOverlay, type FontSource, type CanvasOverlay } from "@react-native-three/fiber";
import { configureTextAtlas } from "@react-native-three/fiber/internal/text";
import type * as THREE from "three/webgpu";
import { GpuDocument, type GpuElement } from "./gpu-document";
import { ShapeBatch } from "./shape-batch";
import { ShapeRenderer } from "./shape-renderer";
import { defaultFont } from "./default-font";

export type D3Props = {
  width: number;
  height: number;
  /** Optional MSDF font for text marks. Overrides the bundled Roboto font. */
  font?: FontSource;
  /**
   * Runs after mount commits. Return cleanup for transitions, timers, and listeners.
   * Returned SVG nodes are ignored; only functions run during cleanup.
   * React runs cleanup on unmount and before Strict Mode replays setup.
   * Changes to draw are ignored; change the component key to create a new document.
   */
  draw: (svg: GpuElement) => void | GpuElement | (() => void);
};

/** Renders d3's SVG-shaped DOM into the active R3F canvas. */
export function D3({ width, height, draw, font }: D3Props) {
  const [documentState, setDocumentState] = React.useState<{ batch: ShapeBatch; hasText: boolean } | null>(null);
  React.useLayoutEffect(() => {
    const document = new GpuDocument();
    const result = draw(document.documentElement);
    const cleanup = typeof result === "function" ? result : undefined;
    try {
      // Compile painter-order runs and isolated opacity subtrees.
      const nextBatch = new ShapeBatch(document.documentElement);
      nextBatch.sync([width / 2, height / 2]);
      setDocumentState({ batch: nextBatch, hasText: !!document.documentElement.querySelector("text") });
    } catch (error) {
      cleanup?.();
      throw error;
    }
    return () => cleanup?.();
    // draw is intentionally mount-only. D3 transitions mutate this document in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Stable, so a parent re-render keeps the overlay and its GPU resources.
  const onTextAppeared = React.useCallback(() => {
    setDocumentState((state) => state && !state.hasText ? { batch: state.batch, hasText: true } : state);
  }, []);

  if (!documentState) return null;
  const { batch, hasText } = documentState;
  // The atlas load suspends here, not at the Canvas root, so the rest of the scene keeps drawing.
  return hasText
    ? <React.Suspense fallback={null}><D3FontOverlay batch={batch} width={width} height={height} font={font ?? defaultFont()} /></React.Suspense>
    : <D3Overlay batch={batch} width={width} height={height} onTextAppeared={onTextAppeared} />;
}

function D3FontOverlay({ font, ...props }: { batch: ShapeBatch; width: number; height: number; font: FontSource }) {
  const atlas = Fiber.useTexture(font.atlas, configureTextAtlas);
  React.useEffect(() => () => atlas.dispose(), [atlas]);
  return <D3Overlay {...props} font={font} atlas={atlas} />;
}

function D3Overlay({ batch, width, height, font, atlas, onTextAppeared }: { batch: ShapeBatch; width: number; height: number; font?: FontSource; atlas?: THREE.Texture; onTextAppeared?: () => void }) {
  const overlay = React.useMemo<CanvasOverlay>(() => ({
    order: 0,
    create(context) {
      // Register the container before allocating its children, so Canvas also
      // releases partially built resources if construction fails.
      const resource = context.own(new ShapeRenderer(batch, width, height, context, font && atlas ? { font, atlas } : undefined));
      return { compose: (input) => {
        if (onTextAppeared && batch.root.querySelector("text")) {
          onTextAppeared();
          return input.node;
        }
        return resource.compose(input);
      } };
    },
  }), [batch, width, height, font, atlas, onTextAppeared]);
  useCanvasOverlay(overlay);
  return null;
}
