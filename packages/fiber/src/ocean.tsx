// Ocean component: FFT spectral ocean with Fresnel reflection, subsurface
// scatter, and Jacobian foam. See docs/ocean-design.md for the full API.

import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { PlaneGeometry, Color, Vector3, type WebGPURenderer } from "three/webgpu";
import { WaterMesh } from "three/addons/objects/WaterMesh.js";
import { uniform } from "three/tsl";
import { OceanFFT, FFT_DEFAULTS } from "./ocean-fft";
import {
  createOceanMaterial,
  makeDetailTexture,
  makeWaterNormals,
  type ShadingUniforms,
} from "./ocean-material";
import type { ColorRepresentation } from "three";
import { HeightProbe } from "./ocean-underwater";
import { definePlugin, Plugin, useOptionalRegistry } from "./plugin";

// Readback every third frame is about 50 ms at 60 fps; height() holds the result.
const HEIGHT_PROBE_FRAME_INTERVAL = 3;

// ── Props ──────────────────────────────────────────────────────────────

export interface OceanProps {
  tier?: "full" | "surface" | "choppy" | "simple";
  size?: number;
  segments?: number;
  /** FFT compute grid. 128 and 512 are held back pending the odd-log2(N)
   * transform fix (see the ocean-hardening milestone); the tiers use 256/64. */
  resolution?: 64 | 256;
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
  /** Snell's-window underwater pass. Undefined uses the tier default. */
  underwater?: boolean;
  /**
   * Caustic projection onto surfaces below the water. Undefined uses the tier
   * default. The projection itself is consumed by terrain (a terrain task, per
   * docs/ocean-design.md scope exclusions); on the `simple` tier it has no FFT
   * maps to project and forcing it on logs a dev warning.
   */
  caustics?: boolean;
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

// ── Tier → budget preset ────────────────────────────────────────────────
// Each tier sets the FFT resolution and cascade count plus which render
// passes are active. Individual props still override. `simple` has no FFT —
// it falls back to three's reflective WaterMesh. See the tier table in
// docs/ocean-design.md.

interface TierConfig {
  fft: boolean;
  resolution: number;
  cascadeCount: number;
  caustics: boolean;
  underwater: boolean;
}

const TIER_CONFIG: Record<NonNullable<OceanProps["tier"]>, TierConfig> = {
  full: { fft: true, resolution: 256, cascadeCount: 3, caustics: true, underwater: true },
  surface: { fft: true, resolution: 256, cascadeCount: 3, caustics: false, underwater: false },
  choppy: { fft: true, resolution: 64, cascadeCount: 3, caustics: false, underwater: false },
  simple: { fft: false, resolution: 0, cascadeCount: 0, caustics: false, underwater: false },
};

// ── Component ──────────────────────────────────────────────────────────
// Ocean dispatches on tier: the FFT tiers render the spectral surface; the
// `simple` tier renders a reflective WaterMesh. The two paths do not share
// hooks (the FFT path allocates GPU compute the simple path must not), so the
// split is a component boundary, not a conditional inside one component.

export function Ocean(props: OceanProps) {
  const tier = props.tier ?? "surface";
  const tc = TIER_CONFIG[tier] ?? TIER_CONFIG.surface;

  if (!tc.fft) {
    if (props.caustics === true) {
      console.warn(
        "[@react-native-three/fiber] Ocean: caustics have no effect on the " +
          "'simple' tier (no FFT surface to refract through).",
      );
    }
    return (
      <OceanSimple
        size={props.size ?? 500}
        level={props.level ?? 0}
        waterColor={props.waterColor ?? "#001e0f"}
        sunDirection={props.sunDirection ?? [0.58, 0.58, 0]}
      />
    );
  }

  return (
    <OceanFFTSurface
      {...props}
      resolution={props.resolution ?? tc.resolution}
      cascadeCount={tc.cascadeCount}
      underwater={props.underwater ?? tc.underwater}
    />
  );
}

// ── Simple tier: reflective WaterMesh (no FFT, no compute) ──────────────

function OceanSimple({
  size,
  level,
  waterColor,
  sunDirection,
}: {
  size: number;
  level: number;
  waterColor: ColorRepresentation;
  sunDirection: [number, number, number];
}) {
  const normals = useMemo(() => makeWaterNormals(), []);

  const water = useMemo(() => {
    const mesh = new WaterMesh(new PlaneGeometry(size, size), {
      waterNormals: normals,
      sunDirection: new Vector3(...sunDirection).normalize(),
      sunColor: 0xffffff,
      waterColor: new Color(waterColor).getHex(),
      distortionScale: 3.7,
    });
    mesh.rotation.x = -Math.PI / 2; // plane authored XY, laid into XZ
    return mesh;
  }, [normals, size, waterColor, sunDirection]);

  useEffect(() => () => normals.dispose(), [normals]);

  return <primitive object={water} position={[0, level, 0]} />;
}

// ── FFT tiers: spectral surface ─────────────────────────────────────────

// Internal props: the tier layer resolves resolution to a concrete number
// (from the prop or the tier default), so it widens past OceanProps' public
// 64|128|256|512 union — Omit lets the internal value be a plain number.
type FFTSurfaceProps = Omit<OceanProps, "resolution"> & {
  resolution: number;
  cascadeCount: number;
  underwater: boolean;
};

// The ocean publishes its displaced surface height as a plugin channel, so
// consumers (underwater fog now; buoyancy, shoreline foam later) read it by
// token instead of point-to-point wiring. The cpu view is a CAMERA-LOCKED
// height() sample — the (x, z) generalization lands with buoyancy (see
// docs/ocean-design.md). This is the plugin contract's first real use.
const OceanPlugin = definePlugin({
  name: "ocean",
  provides: { waterHeight: { cpu: "() => number" } },
});

// Registers waterHeight only when Ocean is composed inside a <PluginScope>.
// A standalone <Ocean> finds no registry and renders no channel — it still
// works, it just provides nothing to consume.
function OceanHeightChannel({ height }: { height: () => number }) {
  const registry = useOptionalRegistry();
  if (!registry) return null;
  return <Plugin def={OceanPlugin} values={{ waterHeight: { cpu: height } }} />;
}

function OceanFFTSurface({
  size = 500,
  segments = 128,
  resolution,
  cascadeCount,
  underwater,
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
}: FFTSurfaceProps) {
  const gl = useThree((s) => s.gl);
  const camera = useThree((s) => s.camera);
  const [ready, setReady] = useState(false);
  const cameraWorldPosition = useMemo(() => new Vector3(), []);
  // Zero wind makes the spectrum's peak frequency infinite.
  const spectrumWindSpeed = Math.max(windSpeed, 1e-3);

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
  useEffect(() => () => detailTex.dispose(), [detailTex]);

  // OceanFFT — recreated on resolution or cascade-count change
  const ocean = useMemo(
    () =>
      new OceanFFT(gl, {
        ...FFT_DEFAULTS,
        resolution,
        cascadeCount,
        windSpeed: spectrumWindSpeed,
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
    // Only recreate on resolution/cascade change — spectrum params update via updateSpectrum
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gl, resolution, cascadeCount],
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
      windSpeed: spectrumWindSpeed,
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
    spectrumWindSpeed,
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

  // Surface material — recreated when the ocean instance or underwater pass changes
  const material = useMemo(
    () => createOceanMaterial(ocean.cascadeOutputs, u, detailTex, underwater),
    [ocean, u, detailTex, underwater],
  );

  const geometry = useMemo(
    () => new PlaneGeometry(size, size, segments, segments),
    [size, segments],
  );
  // These raw resources are owned here, including across keyed mesh remounts.
  useEffect(() => () => material.dispose(), [material]);
  useEffect(() => () => geometry.dispose(), [geometry]);

  // Height probe — the CPU view of the waterHeight channel. Created once the
  // spectrum is ready (displacement textures are valid); recreated if the
  // ocean instance or level changes. probeRef + a stable heightFn let the
  // channel keep one closure identity, so it never re-registers per frame.
  const probe = useMemo(
    // R3F types gl as WebGLRenderer; our renderer is WebGPURenderer. Cast at
    // this R3F boundary (the same friction OceanFFT sidesteps with `unknown`).
    () => (ready ? new HeightProbe(gl as unknown as WebGPURenderer, ocean.cascadeOutputs, level) : null),
    [gl, ocean, ready, level],
  );
  const probeRef = useRef(probe);
  const probeFrame = useRef(0);
  probeRef.current = probe;
  const heightFn = useMemo(() => () => probeRef.current?.height() ?? NaN, []);
  useEffect(() => () => probe?.dispose(), [probe]);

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
    if (probeFrame.current === 0) {
      camera.getWorldPosition(cameraWorldPosition);
      probe?.update(cameraWorldPosition);
    }
    probeFrame.current = (probeFrame.current + 1) % HEIGHT_PROBE_FRAME_INTERVAL;
  });

  return (
    <>
      <mesh
        key={`${geometry.uuid}-${material.uuid}`}
        geometry={geometry}
        material={material}
        position={[0, level, 0]}
        dispose={null}
      />
      {probe && <OceanHeightChannel height={heightFn} />}
    </>
  );
}
