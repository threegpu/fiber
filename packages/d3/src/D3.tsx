import * as React from "react";
import * as THREE from "three/webgpu";
import { useFrame, useThree } from "@react-three/fiber";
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

  return (
    <>
      <D3Camera width={width} height={height} />
      {batch && (
        <D3MarkMesh
          batch={batch}
          width={width}
          height={height}
        />
      )}
    </>
  );
}

function D3Camera({ width, height }: { width: number; height: number }) {
  const set = useThree((state) => state.set);
  const get = useThree((state) => state.get);
  const previousCamera = React.useRef<ReturnType<typeof get>["camera"] | undefined>(undefined);
  const camera = React.useMemo(() => {
    const next = new THREE.OrthographicCamera(-width / 2, width / 2, height / 2, -height / 2, 0.1, 100);
    next.position.z = 10;
    return next;
  }, [width, height]);
  React.useLayoutEffect(() => {
    previousCamera.current ??= get().camera;
    set({ camera });
    return () => set({ camera: previousCamera.current! });
  }, [camera, get, set]);
  return null;
}

function D3MarkMesh({ batch, width, height }: { batch: ShapeBatch; width: number; height: number }) {
  const group = React.useMemo(() => new THREE.Group(), []);
  const resource = React.useRef<ShapeRenderer | null>(null);
  React.useLayoutEffect(() => {
    const next = new ShapeRenderer(batch, width, height, group);
    resource.current = next;
    return () => {
      resource.current = null;
      next.dispose();
    };
  }, [batch, width, height, group]);

  // Negative priority runs before the canvas draw without taking over R3F's loop.
  useFrame((state) => {
    const result = batch.sync([width / 2, height / 2]);
    resource.current?.update(result);
    resource.current?.renderOpacityPasses(state.gl as unknown as THREE.WebGPURenderer);
  }, -1);

  return <primitive object={group} />;
}
