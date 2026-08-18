// Ocean component: FFT spectral ocean with Fresnel reflection, subsurface
// scatter, and Jacobian foam. See docs/ocean-design.md for the full API.

import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { PlaneGeometry, Color, Vector3 } from "three/webgpu";
import { uniform } from "three/tsl";
import { OceanFFT, FFT_DEFAULTS } from "./ocean-fft";
import type { OceanFFTConfig } from "./ocean-fft";
import {
  createOceanMaterial,
  makeDetailTexture,
  type ShadingUniforms,
} from "./ocean-material";
import type { ColorRepresentation } from "three";

// ── Props ──────────────────────────────────────────────────────────────

export interface OceanProps {
  tier?: "full" | "surface" | "choppy";
  size?: number;
  segments?: number;
  resolution?: 64 | 128 | 256 | 512;
  windSpeed?: number;
  windDirection?: number;
  fetch?: number;
  depth?: number;
  swell?: number;
  swellDirection?: number;
  directionality?: number;
  amplitude?: number;
  choppiness?: number;
  timeScale?: number;
  foamThreshold?: number;
  foamCoverage?: number;
  foamDecay?: number;
  waterColor?: ColorRepresentation;
  scatterColor?: ColorRepresentation;
  foamColor?: ColorRepresentation;
  subsurface?: number;
  detailNoise?: number;
  level?: number;
  sunDirection?: [number, number, number];
}

// ── Presets ─────────────────────────────────────────────────────────────

export const TROPICAL: Partial<OceanProps> = {
  windSpeed: 5,
  swell: 0.2,
  waterColor: "#003322",
  scatterColor: "#007755",
  subsurface: 2,
  foamCoverage: 0.5,
};

export const STORM: Partial<OceanProps> = {
  windSpeed: 25,
  swell: 0.8,
  amplitude: 1.5,
  foamCoverage: 4,
  foamDecay: 0.05,
  waterColor: "#001108",
};

export const GOLDEN_HOUR: Partial<OceanProps> = {
  windSpeed: 8,
  swell: 0.4,
  subsurface: 2.5,
  scatterColor: "#884422",
  sunDirection: [0.37, 0.19, 0.61],
};

export const GLASS: Partial<OceanProps> = {
  windSpeed: 1,
  swell: 0.05,
  subsurface: 2.5,
  foamCoverage: 0.2,
  detailNoise: 0.05,
};

// ── Tier → FFT config ──────────────────────────────────────────────────

const TIER_CONFIG: Record<string, { resolution: number; cascadeCount: number }> = {
  full: { resolution: 256, cascadeCount: 3 },
  surface: { resolution: 256, cascadeCount: 3 },
  choppy: { resolution: 64, cascadeCount: 3 },
};

// ── Component ──────────────────────────────────────────────────────────

export function Ocean({
  tier = "surface",
  size = 500,
  segments = 128,
  resolution,
  windSpeed = 10,
  windDirection = 180,
  fetch = 500,
  depth = 200,
  swell = 0.3,
  swellDirection = 220,
  directionality = 0.7,
  amplitude = 1,
  choppiness = 1.5,
  timeScale = 1,
  foamThreshold = 0.4,
  foamCoverage = 1,
  foamDecay = 0.1,
  waterColor = "#001e0f",
  scatterColor = "#00443a",
  foamColor = "#ffffff",
  subsurface = 1.5,
  detailNoise = 0.15,
  level = 0,
  sunDirection = [0.58, 0.58, 0],
}: OceanProps) {
  const gl = useThree((s) => s.gl);
  const [ready, setReady] = useState(false);

  const tc = TIER_CONFIG[tier] ?? TIER_CONFIG.surface;
  const res = resolution ?? tc.resolution;

  // Shading uniforms (stable refs, values updated per frame)
  const u = useMemo<ShadingUniforms>(
    () => ({
      time: uniform(0),
      sunDir: uniform(new Vector3(0.58, 0.58, 0)),
      deepColor: uniform(new Color("#001e0f")),
      scatterColor: uniform(new Color("#00443a")),
      foamColor: uniform(new Color("#ffffff")),
      sssStrength: uniform(1.5),
      foamThreshold: uniform(0.4),
      foamScale: uniform(1),
      detail: uniform(0.15),
      horizon: uniform(new Color(0x9fb8cc)),
      zenith: uniform(new Color(0x2a5b9c)),
      sunColor: uniform(new Color(0xfff1dc)),
      level: uniform(0),
    }),
    [],
  );

  const detailTex = useMemo(() => makeDetailTexture(), []);

  // OceanFFT — recreated on tier or resolution change
  const ocean = useMemo(
    () =>
      new OceanFFT(gl, {
        ...FFT_DEFAULTS,
        resolution: res,
        cascadeCount: tc.cascadeCount,
        windSpeed,
        windDirection,
        fetch,
        depth,
        swell,
        swellDirection,
        directionality,
        amplitude,
        choppiness,
        foamDecay,
      }),
    // Only recreate on tier/resolution change — spectrum params update via updateSpectrum
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gl, res, tc.cascadeCount],
  );

  // Init spectrum (async) on creation
  useEffect(() => {
    let active = true;
    setReady(false);
    ocean.initSpectrum().then(() => {
      if (active) setReady(true);
    });
    return () => {
      active = false;
      ocean.dispose();
    };
  }, [ocean]);

  // Update spectrum when params change (skip the initial render — init covers it)
  const spectrumInitialized = useRef(false);
  useEffect(() => {
    if (!ready) return;
    if (!spectrumInitialized.current) {
      spectrumInitialized.current = true;
      return;
    }
    ocean.updateSpectrum({
      windSpeed,
      windDirection,
      fetch,
      depth,
      swell,
      swellDirection,
      directionality,
      amplitude,
      choppiness,
      foamDecay,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    ready,
    windSpeed,
    windDirection,
    fetch,
    depth,
    swell,
    swellDirection,
    directionality,
    amplitude,
    choppiness,
    foamDecay,
  ]);

  // Surface material — recreated when ocean instance changes
  const material = useMemo(
    () => createOceanMaterial(ocean.cascadeOutputs, u, detailTex),
    [ocean, u, detailTex],
  );

  const geometry = useMemo(
    () => new PlaneGeometry(size, size, segments, segments),
    [size, segments],
  );

  // Per-frame: update shading uniforms + evolve FFT
  useFrame(({ clock }, delta) => {
    if (!ready) return;

    u.time.value = clock.elapsedTime;
    u.sunDir.value.set(...sunDirection).normalize();
    u.deepColor.value.set(waterColor);
    u.scatterColor.value.set(scatterColor);
    u.foamColor.value.set(foamColor);
    u.sssStrength.value = subsurface;
    u.foamThreshold.value = foamThreshold;
    u.foamScale.value = foamCoverage;
    u.detail.value = detailNoise;
    u.level.value = level;

    ocean.evolve(clock.elapsedTime * timeScale, delta);
  });

  return <mesh geometry={geometry} material={material} position={[0, level, 0]} />;
}
