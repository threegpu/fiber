import { RenderPipeline } from "three/webgpu";
import type * as THREE from "three/webgpu";
import { min, pass } from "three/tsl";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { dof } from "three/addons/tsl/display/DepthOfFieldNode.js";
import type { FocusBus } from "./focus";
import { underwaterFog } from "./ocean-underwater";

export interface BloomOptions {
  strength?: number;
  radius?: number;
  threshold?: number;
}

export interface ResolvedBloom {
  enabled: boolean;
  strength: number;
  radius: number;
  threshold: number;
}

/**
 * Uniform nodes driving the underwater fog pass. The Effects component owns
 * these and updates them each frame; the graph only reads them.
 */
export interface UnderwaterFogSettings {
  near: unknown;
  far: unknown;
  inverseProjection: unknown;
  absorption: unknown;
  tintColor: unknown;
  density: unknown;
  submerged: unknown;
}

/** Resolve the additive object API without changing the historical flat API. */
export function resolveBloom(input: {
  bloom?: BloomOptions;
  hasDof: boolean;
  strength?: number;
  radius?: number;
  threshold?: number;
}): ResolvedBloom {
  const flatSpecified = input.strength !== undefined || input.radius !== undefined || input.threshold !== undefined;
  return {
    // A bare <Effects /> keeps historical bloom. DoF opts into the object API,
    // where omitting bloom means DoF alone.
    enabled: input.bloom !== undefined || flatSpecified || !input.hasDof,
    strength: input.bloom?.strength ?? input.strength ?? 0.8,
    radius: input.bloom?.radius ?? input.radius ?? 0.5,
    threshold: input.bloom?.threshold ?? input.threshold ?? 0,
  };
}

// Three's full TSL generics collapse under strict tsc, so composition stays
// behind these small local boundaries, like WindBus arithmetic does.
interface EffectNode {
  add(node: unknown): EffectNode;
}
const effectNode = (node: unknown): EffectNode => node as EffectNode;
interface ScalarNode {
  mul(node: number | ScalarNode): ScalarNode;
}
const scalarNode = (node: unknown): ScalarNode => node as ScalarNode;

/** Maps the default physical aperture to the default 8 px artistic radius. */
const BOKEH_PIXELS_PER_APERTURE = 400;

export interface EffectsPipelineGraph {
  pipeline: RenderPipeline;
  scenePass: ReturnType<typeof pass>;
  dofPass?: ReturnType<typeof dof>;
  bloomPass?: ReturnType<typeof bloom>;
  outputNode: EffectNode;
  stages: readonly ("underwater" | "dof" | "bloom")[];
  dispose(): void;
}

interface EffectsPipelineHolder {
  current: EffectsPipelineGraph | null;
}

/**
 * Give a committed graph to React and return its exact unmount/rebuild cleanup.
 * Kept beside the graph owner so the lifecycle contract is testable headlessly.
 */
export function ownEffectsPipeline(
  holder: EffectsPipelineHolder,
  graph: EffectsPipelineGraph,
): () => void {
  holder.current = graph;
  return () => {
    if (holder.current === graph) holder.current = null;
    graph.dispose();
  };
}

/**
 * Build the exact graph Effects renders. Call only after React commits; the
 * returned owner must be disposed as one unit.
 */
export function createEffectsPipelineGraph(
  renderer: unknown,
  scene: THREE.Scene,
  camera: THREE.Camera,
  focus: FocusBus | undefined,
  bloomSettings: ResolvedBloom,
  underwater?: UnderwaterFogSettings,
): EffectsPipelineGraph {
  const pipeline = new RenderPipeline(renderer as never);
  const scenePass = pass(scene, camera);
  const stages: ("underwater" | "dof" | "bloom")[] = [];
  let output = effectNode(scenePass.getTextureNode());
  let dofPass: ReturnType<typeof dof> | undefined;
  let bloomPass: ReturnType<typeof bloom> | undefined;

  // Underwater fog composites FIRST, so DoF and bloom act on the fogged image.
  // Its submerged uniform gates it — above water the scene passes through.
  if (underwater) {
    const depth = (scenePass.getTextureNode("depth") as { r: unknown }).r;
    output = effectNode(
      underwaterFog(
        output,
        depth,
        underwater.near,
        underwater.far,
        underwater.inverseProjection,
        underwater.absorption,
        underwater.tintColor,
        underwater.density,
        underwater.submerged,
      ),
    );
    stages.push("underwater");
  }

  if (focus) {
    // Three's bokehScale is a pixel radius. Aperture requests the radius;
    // maxBlur is the hard cap. Defaults resolve to a visible 8 px maximum.
    const bokehScale = min(
      scalarNode(focus.aperture).mul(BOKEH_PIXELS_PER_APERTURE) as never,
      focus.maxBlur as never,
    );
    dofPass = dof(
      output as never,
      scenePass.getViewZNode(),
      focus.focusDistance,
      focus.focalLength,
      bokehScale,
    );
    output = effectNode(dofPass);
    stages.push("dof");
  }

  if (bloomSettings.enabled) {
    bloomPass = bloom(
      output as never,
      bloomSettings.strength,
      bloomSettings.radius,
      bloomSettings.threshold,
    );
    output = effectNode(output.add(bloomPass));
    stages.push("bloom");
  }

  pipeline.outputNode = output as never;
  return {
    pipeline,
    scenePass,
    dofPass,
    bloomPass,
    outputNode: output,
    stages,
    dispose() {
      bloomPass?.dispose();
      dofPass?.dispose();
      scenePass.dispose();
      pipeline.dispose();
    },
  };
}
