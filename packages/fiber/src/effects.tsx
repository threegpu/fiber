import { useLayoutEffect, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import type { FocusBus } from "./focus";
import {
  createEffectsPipelineGraph,
  ownEffectsPipeline,
  resolveBloom,
  type BloomOptions,
  type EffectsPipelineGraph,
} from "./effects-graph";

/** Props for the `<Effects>` component (bloom and depth of field). */
export interface EffectsProps {
  /** Bloom settings. Omit to disable bloom. */
  bloom?: BloomOptions;
  /** Depth of field settings. Omit to disable DoF. */
  dof?: {
    /** FocusBus instance — shares focus state with the rest of the scene. */
    focus: FocusBus;
    /** Optional flat-world terrain height used by auto focus. */
    heightAt?: (x: number, z: number) => number;
  };
  /** Legacy flat bloom intensity. */
  strength?: number;
  /** Legacy flat bloom spread radius (0-1). */
  radius?: number;
  /** Legacy flat luminance threshold below which pixels don't bloom. */
  threshold?: number;
}

/**
 * WebGPU post-processing (depth of field and bloom) for a Canvas scene, on
 * native and web.
 *
 *   <Canvas>
 *     <Environment files={require("...hdr")} background />
 *     <mesh>...emissive stuff...</mesh>
 *     <Effects strength={1.2} />
 *   </Canvas>
 *
 * Builds a RenderPipeline (three r183's rename of PostProcessing) whose output
 * is the scene pass through optional DoF then optional bloom. It takes over
 * R3F's render loop with a priority useFrame so the pipeline drives every
 * frame instead of the default gl.render. Presenting is handled by our
 * screen-aware present() wrapper: the
 * pipeline's scene pass renders offscreen (skipped), the final composite lands
 * on the swapchain (presented).
 */
export function Effects({
  bloom: bloomProps,
  dof: dofProps,
  strength,
  radius,
  threshold,
}: EffectsProps) {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  const camera = useThree((state) => state.camera);
  const focus = dofProps?.focus;
  const heightAt = dofProps?.heightAt;
  const bloomSettings = resolveBloom({
    bloom: bloomProps,
    hasDof: dofProps !== undefined,
    strength,
    radius,
    threshold,
  });
  const pipeline = useRef<EffectsPipelineGraph | null>(null);

  // GPU resources are commit-phase work. Allocating them in useMemo leaks any
  // graph React renders speculatively and discards before effects can clean up.
  useLayoutEffect(() => {
    const built = createEffectsPipelineGraph(gl, scene, camera, focus, bloomSettings);
    return ownEffectsPipeline(pipeline, built);
  }, [
    gl,
    scene,
    camera,
    focus,
    bloomSettings.enabled,
    bloomSettings.strength,
    bloomSettings.radius,
    bloomSettings.threshold,
  ]);

  // Priority >= 1 hands the render loop to us; drive the pipeline instead of
  // R3F's default gl.render(scene, camera).
  useFrame((_, delta) => {
    focus?.tick(camera, delta, heightAt);
    pipeline.current?.pipeline.render();
  }, 1);

  return null;
}
