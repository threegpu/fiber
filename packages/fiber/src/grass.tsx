import { useMemo } from "react";
import { useThree } from "@react-three/fiber";
import * as THREE from "three";
import { GPUGrass } from "./gpu-grass";
import {
  bladeClump,
  foliageMaterial,
  Scatter,
  type ScatterSpecies,
} from "./scatter";
import { type HeightProvider } from "./noise";
import type { WindBus } from "./wind";
import { mix32 } from "./detmath";

const GPU_BASE_BLADES = 724 * 724;
const CPU_DENSITY_PER_CHUNK = 36000;

export interface GrassProps {
  color?: THREE.ColorRepresentation;
  /** Blade height in metres. */
  height?: number;
  /** 0 = bare ground, 1 = full coverage. Default 1. */
  density?: number;
  wind?: WindBus;
  /** How hard this grass answers the wind. Default 1. */
  windResponse?: number;
  /** Waxy rim. Default 0.3. */
  glaucousness?: number;
  /** Procedural texture. Default 0.75. */
  veining?: number;
  /** Terrain height field. CPU path uses it for per-blade Y; GPU path uses
   *  groundY instead (terrain sampling is Phase 2). */
  provider?: HeightProvider;
  /** Camera focus for chunk streaming (CPU path). */
  getFocus?: () => { x: number; z: number };
  /** Nothing grows below this Y. Default 0. */
  waterY?: number;
  /** Flat ground Y for the GPU path. Default 0. */
  groundY?: number;
  /** Camera-following area width in metres. Default 80. */
  areaSize?: number;
  /** Placement seed. Default 0. */
  seed?: number;
  visible?: boolean;
}

function nearestSquareAxis(target: number): number {
  return Math.max(2, Math.round(Math.sqrt(Math.max(4, target))));
}

/**
 * Dense grass field. Auto-selects GPU compute (WebGPU) or CPU instancing.
 *
 * The evaluator calls this once for ground cover. The library decides the
 * backend. New backends ship inside the library; no evaluator edit needed.
 */
export function Grass({
  color = "#7c9a4e",
  height = 1,
  density = 1,
  wind,
  windResponse = 1,
  glaucousness = 0.3,
  veining = 0.75,
  provider,
  getFocus,
  waterY = 0,
  groundY = 0,
  areaSize = 80,
  seed = 0,
  visible = true,
}: GrassProps) {
  const gl = useThree((state) => state.gl);
  const isWebGPU = typeof (gl as { compute?: unknown }).compute === "function";

  if (density <= 0 || !visible) return null;

  if (isWebGPU) {
    const axis = nearestSquareAxis(GPU_BASE_BLADES * density);
    const blades = axis * axis;
    return (
      <GPUGrass
        blades={blades}
        areaSize={areaSize}
        groundY={groundY}
        height={[height * 0.75, height]}
        color={color}
        glaucousness={glaucousness}
        veining={veining}
        wind={wind}
        visible={visible}
      />
    );
  }

  if (!provider || !getFocus) return null;
  return (
    <CpuGrass
      color={color}
      height={height}
      density={density}
      wind={wind}
      windResponse={windResponse}
      provider={provider}
      getFocus={getFocus}
      waterY={waterY}
      seed={seed}
    />
  );
}

function CpuGrass({
  color,
  height,
  density,
  wind,
  windResponse,
  provider,
  getFocus,
  waterY,
  seed,
}: {
  color: THREE.ColorRepresentation;
  height: number;
  density: number;
  wind: WindBus | undefined;
  windResponse: number;
  provider: HeightProvider;
  getFocus: () => { x: number; z: number };
  waterY: number;
  seed: number;
}) {
  const species = useMemo(() => {
    const material = foliageMaterial({
      color,
      alphaTest: 0,
      wind,
      windResponse,
      vertexColors: true,
    });
    const total = Math.max(1, Math.round(CPU_DENSITY_PER_CHUNK * density));
    const perVariant = Math.floor(total / 3);
    const remainder = total % 3;
    const out: ScatterSpecies[] = [];
    for (let v = 0; v < 3; v++) {
      out.push({
        name: `grass:cpu:${seed}:v${v}`,
        geometry: bladeClump(height, mix32(seed, v + 100)),
        material,
        density: perVariant + (v < remainder ? 1 : 0),
        maxTier: 0,
        scale: [0.85, 1.15] as [number, number],
        heightRange: [waterY + 0.2, Infinity] as [number, number],
        tilt: 0.12,
      });
    }
    return out;
  }, [color, height, density, wind, windResponse, waterY, seed]);

  return (
    <Scatter
      species={species}
      provider={provider}
      getFocus={getFocus}
      chunkSize={64}
      radius={4}
      tiers={[1, 3]}
    />
  );
}
