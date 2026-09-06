import { useLayoutEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { Matrix4, Vector3 } from "three/webgpu";
import type * as THREE from "three/webgpu";
import { uniform } from "three/tsl";
import type { FocusBus } from "./focus";
import {
  createEffectsPipelineGraph,
  ownEffectsPipeline,
  resolveBloom,
  type BloomOptions,
  type EffectsPipelineGraph,
} from "./effects-graph";

// Default deep blue-green water optics for the underwater fog pass.
const UNDERWATER_ABSORPTION: [number, number, number] = [0.45, 0.15, 0.045];
const UNDERWATER_TINT: [number, number, number] = [0.015, 0.12, 0.18];
// Underwater fog is full at the surface and fades to clear this many metres above it.
const UNDERWATER_FADE_DISTANCE = 1;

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
  /**
   * Underwater depth fog. Requires a perspective camera — with any other camera
   * the fog is disabled and warns once. The fog is full at and below the water
   * surface and fades to clear one metre above it.
   */
  underwater?: {
    /** Surface world-Y; NaN holds the amount, -Infinity means no water. */
    surfaceY: () => number;
    /** Linear color the scene fogs toward. Default deep blue-green. */
    tint?: [number, number, number];
    /** Per-channel Beer-Lambert extinction; blue absorbs least. */
    absorption?: [number, number, number];
    /** Fog density multiplier. Default 1. */
    density?: number;
  };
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
  underwater,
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

  // Fog uniforms live for the component's life and update each frame; only
  // toggling underwater on/off rebuilds the pipeline. submergedHold keeps the
  // last amount when the probe has no valid reading.
  const hasUnderwater = underwater !== undefined;
  const fog = useMemo(
    () =>
      hasUnderwater
        ? {
            inverseProjection: uniform(new Matrix4()),
            absorption: uniform(new Vector3()),
            tintColor: uniform(new Vector3()),
            density: uniform(1),
            submerged: uniform(0),
          }
        : null,
    [hasUnderwater],
  );
  const submergedHold = useRef(0);
  const cameraWorldPosition = useMemo(() => new Vector3(), []);
  const warnedOrthographic = useRef(false);

  // GPU resources are commit-phase work. Allocating them in useMemo leaks any
  // graph React renders speculatively and discards before effects can clean up.
  useLayoutEffect(() => {
    const built = createEffectsPipelineGraph(gl, scene, camera, focus, bloomSettings, fog ?? undefined);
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
    fog,
  ]);

  // Priority >= 1 hands the render loop to us; drive the pipeline instead of
  // R3F's default gl.render(scene, camera).
  useFrame((_, delta) => {
    focus?.tick(camera, delta, heightAt);
    if (fog && underwater) {
      if (!(camera as THREE.PerspectiveCamera).isPerspectiveCamera) {
        submergedHold.current = 0;
        fog.submerged.value = 0;
        if (!warnedOrthographic.current) {
          console.warn("[@react-native-three/fiber] Underwater fog requires a perspective camera");
          warnedOrthographic.current = true;
        }
      } else {
        camera.getWorldPosition(cameraWorldPosition);
        fog.inverseProjection.value.copy(camera.projectionMatrixInverse);
        fog.absorption.value.set(...(underwater.absorption ?? UNDERWATER_ABSORPTION));
        fog.tintColor.value.set(...(underwater.tint ?? UNDERWATER_TINT));
        fog.density.value = underwater.density ?? 1;
        const surfaceY = underwater.surfaceY();
        if (surfaceY === -Infinity) {
          submergedHold.current = 0;
        } else if (Number.isFinite(surfaceY)) {
          // Full fog at or below the surface, fading to clear one FADE_DISTANCE
          // ABOVE it. The fade lives entirely above water, so once the camera is
          // submerged there is no partial-fog window for the empty background to
          // flash through as white.
          const amount = Math.max(0, Math.min(1,
            (surfaceY - cameraWorldPosition.y) / UNDERWATER_FADE_DISTANCE + 1,
          ));
          submergedHold.current = amount * amount * (3 - 2 * amount);
        }
        // NaN (no probe result yet, or a poor solve) holds the last amount.
        fog.submerged.value = submergedHold.current;
      }
    }
    pipeline.current?.pipeline.render();
  }, 1);

  return null;
}
