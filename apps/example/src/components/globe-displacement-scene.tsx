// Gating spike for GPU globe displacement. This route answers only three
// platform questions: can TSL sample a cube texture in the vertex stage with
// explicit LOD, how much does that fetch cost, and does R16F visibly terrace?

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three/webgpu";
import { float, positionLocal } from "three/tsl";
import { Canvas } from "@react-native-three/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";
import {
  PLANET_CUBE_SIZE,
  bakePlanetCubeField,
  type PlanetSpec,
} from "@react-native-three/fiber/planet";
import { createPlanetGpuResources } from "@react-native-three/fiber/planet-gpu";

const RADIUS = 500_000;
const HEIGHT_SCALE = 12_000;
const WIDTH_SEGMENTS = 192;
const HEIGHT_SEGMENTS = 128;
const WARMUP_FRAMES = 24;
const SAMPLE_FRAMES = 48;
const COST_LIMIT_MS_PER_10K = 0.5;

type TextureFormat = "r16f" | "r32f";

type TimingResult =
  | { status: "measuring" }
  | { status: "unavailable"; reason: string }
  | {
      status: "complete";
      baselineMs: number;
      displacedMs: number;
      costMsPer10k: number;
      passed: boolean;
    };

type TimedRenderer = THREE.WebGPURenderer & {
  backend: THREE.WebGPURenderer["backend"] & { trackTimestamp: boolean };
};

const PLANET_SPEC: PlanetSpec = {
  amplitude: HEIGHT_SCALE,
  scale: 1.6,
  octaves: 6,
  ridged: true,
  radius: RADIUS,
  seed: 3,
  water: 0.42,
  power: 1.7,
  terraceSteps: 8,
  terraceRamp: 0.3,
};

function median(values: number[]): number {
  const ordered = [...values].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 === 0
    ? (ordered[middle - 1] + ordered[middle]) / 2
    : ordered[middle];
}

function BenchmarkProbe({
  mesh,
  geometry,
  baselineMaterial,
  displacedMaterial,
  vertices,
  onFeatureSupport,
  onResult,
}: {
  mesh: React.RefObject<THREE.Mesh | null>;
  geometry: THREE.BufferGeometry;
  baselineMaterial: THREE.Material;
  displacedMaterial: THREE.Material;
  vertices: number;
  onFeatureSupport: (float32Filterable: boolean) => void;
  onResult: (result: TimingResult) => void;
}) {
  const renderer = useThree((state) => state.gl) as unknown as TimedRenderer;
  const timestampSupported = useRef<boolean | null>(null);
  const pending = useRef(false);
  const stage = useRef<"baseline-warmup" | "baseline" | "displaced-warmup" | "displaced" | "done">("baseline-warmup");
  const stageFrames = useRef(0);
  const baselineSamples = useRef<number[]>([]);
  const displacedSamples = useRef<number[]>([]);
  const benchmark = useMemo(() => {
    const benchmarkScene = new THREE.Scene();
    const benchmarkMesh = new THREE.Mesh(geometry, baselineMaterial);
    benchmarkScene.add(new THREE.AmbientLight(0xffffff, 0.65));
    benchmarkScene.add(new THREE.DirectionalLight(0xffffff, 2.3));
    benchmarkScene.add(benchmarkMesh);
    return {
      mesh: benchmarkMesh,
      scene: benchmarkScene,
      target: new THREE.RenderTarget(1, 1, { depthBuffer: true }),
    };
  }, [baselineMaterial, geometry]);

  useEffect(() => {
    const timestamps = renderer.hasFeature("timestamp-query");
    timestampSupported.current = timestamps;
    renderer.backend.trackTimestamp = false;
    onFeatureSupport(renderer.hasFeature("float32-filterable"));
    if (!timestamps) {
      stage.current = "done";
      onResult({ status: "unavailable", reason: "WebGPU timestamp-query is unavailable" });
    }
    return () => {
      renderer.backend.trackTimestamp = false;
    };
  }, [onFeatureSupport, onResult, renderer]);

  useEffect(() => () => benchmark.target.dispose(), [benchmark]);

  useFrame(({ scene, camera }) => {
    const target = mesh.current;
    if (!target) return;

    const currentStage = stage.current;
    // Keep the visible proof stable while the cost probe runs separately.
    renderer.backend.trackTimestamp = false;
    renderer.setRenderTarget(null);
    target.material = displacedMaterial;
    renderer.render(scene, camera);

    if (pending.current || currentStage === "done" || timestampSupported.current !== true) return;

    // A 1×1 target keeps the full vertex workload while making raster cost
    // effectively constant. The signed baseline delta is therefore the cube
    // texture fetch cost, not the cost of shading a high-DPI browser canvas.
    benchmark.mesh.material = currentStage.startsWith("baseline")
      ? baselineMaterial
      : displacedMaterial;
    renderer.setRenderTarget(benchmark.target);
    renderer.backend.trackTimestamp = true;
    renderer.render(benchmark.scene, camera);
    renderer.setRenderTarget(null);

    pending.current = true;
    const timestamp = renderer.resolveTimestampsAsync(THREE.TimestampQuery.RENDER);
    renderer.backend.trackTimestamp = false;
    void timestamp.then((duration) => {
      pending.current = false;
      if (typeof duration !== "number" || !Number.isFinite(duration)) {
        stage.current = "done";
        renderer.backend.trackTimestamp = false;
        onResult({ status: "unavailable", reason: "WebGPU returned no render timestamp" });
        return;
      }

      stageFrames.current++;
      if (currentStage === "baseline-warmup") {
        if (stageFrames.current >= WARMUP_FRAMES) {
          stageFrames.current = 0;
          stage.current = "baseline";
        }
        return;
      }
      if (currentStage === "baseline") {
        baselineSamples.current.push(duration);
        if (baselineSamples.current.length >= SAMPLE_FRAMES) {
          stageFrames.current = 0;
          stage.current = "displaced-warmup";
        }
        return;
      }
      if (currentStage === "displaced-warmup") {
        if (stageFrames.current >= WARMUP_FRAMES) {
          stageFrames.current = 0;
          stage.current = "displaced";
        }
        return;
      }

      displacedSamples.current.push(duration);
      if (displacedSamples.current.length >= SAMPLE_FRAMES) {
        const baselineMs = median(baselineSamples.current);
        const displacedMs = median(displacedSamples.current);
        // Keep the signed delta visible. A small negative result means the fetch
        // is below run-to-run noise; clamping it would hide measurement quality.
        const costMsPer10k = (displacedMs - baselineMs) * (10_000 / vertices);
        stage.current = "done";
        renderer.backend.trackTimestamp = false;
        target.material = displacedMaterial;
        onResult({
          status: "complete",
          baselineMs,
          displacedMs,
          costMsPer10k,
          passed: costMsPer10k < COST_LIMIT_MS_PER_10K,
        });
      }
    }).catch((error: unknown) => {
      pending.current = false;
      stage.current = "done";
      renderer.backend.trackTimestamp = false;
      onResult({
        status: "unavailable",
        reason: error instanceof Error ? error.message : String(error),
      });
    });
  }, 1);

  return null;
}

function Globe({
  format,
  spinning,
  onFeatureSupport,
  onResult,
}: {
  format: TextureFormat;
  spinning: boolean;
  onFeatureSupport: (float32Filterable: boolean) => void;
  onResult: (result: TimingResult) => void;
}) {
  const mesh = useRef<THREE.Mesh>(null);
  const geometry = useMemo(
    () => new THREE.SphereGeometry(RADIUS, WIDTH_SEGMENTS, HEIGHT_SEGMENTS),
    [],
  );
  const gpu = useMemo(() => {
    const color = format === "r16f"
      ? [0.34, 0.71, 0.93] as const
      : [0.46, 0.84, 0.6] as const;
    const field = bakePlanetCubeField(PLANET_SPEC, PLANET_CUBE_SIZE, () => color);
    return createPlanetGpuResources(field, {
      heightFormat: format,
      roughness: 0.72,
      metalness: 0,
    });
  }, [format]);

  const baselineMaterial = useMemo(() => {
    const material = new THREE.MeshStandardNodeMaterial({
      color: "#4f9be8",
      roughness: 0.72,
      metalness: 0,
    });
    const direction = positionLocal.normalize();
    material.positionNode = positionLocal.add(direction.mul(float(HEIGHT_SCALE * 0.5)));
    return material;
  }, []);

  const displacedMaterial = gpu.material;

  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => gpu.dispose(), [gpu]);
  useEffect(() => () => baselineMaterial.dispose(), [baselineMaterial]);

  useFrame((_state, delta) => {
    if (spinning && mesh.current) mesh.current.rotation.y += delta * 0.09;
  });

  return (
    <>
      <ambientLight intensity={0.65} />
      <directionalLight position={[800_000, 550_000, 900_000]} intensity={2.3} />
      <mesh ref={mesh} geometry={geometry} material={displacedMaterial} rotation={[0.15, -0.55, 0]} />
      <BenchmarkProbe
        mesh={mesh}
        geometry={geometry}
        baselineMaterial={baselineMaterial}
        displacedMaterial={displacedMaterial}
        vertices={geometry.getAttribute("position").count}
        onFeatureSupport={onFeatureSupport}
        onResult={onResult}
      />
    </>
  );
}

function resultLabel(result: TimingResult): string {
  if (result.status === "measuring") return "GPU timing: warming and sampling…";
  if (result.status === "unavailable") return `GPU timing: FAIL — ${result.reason}`;
  return [
    `GPU fetch: ${result.passed ? "PASS" : "FAIL"} — ${result.costMsPer10k.toFixed(3)} ms / 10k vertices`,
    `baseline ${result.baselineMs.toFixed(3)} ms · displaced ${result.displacedMs.toFixed(3)} ms`,
  ].join("\n");
}

export default function GlobeDisplacementScene() {
  const [format, setFormat] = useState<TextureFormat>("r16f");
  const [float32Filterable, setFloat32Filterable] = useState(false);
  const [result, setResult] = useState<TimingResult>({ status: "measuring" });
  const onFeatureSupport = useCallback((supported: boolean) => setFloat32Filterable(supported), []);
  const onResult = useCallback((next: TimingResult) => setResult(next), []);
  const switchFormat = useCallback(() => {
    setResult({ status: "measuring" });
    setFormat((current) => current === "r16f" ? "r32f" : "r16f");
  }, []);

  return (
    <PerformanceHud>
      <View style={styles.root}>
      <Canvas camera={{ position: [0, 120_000, 1_180_000], fov: 48, near: 100, far: 3_000_000 }}>
        <StatsProbe />
        <Globe
          key={format}
          format={format}
          spinning={result.status !== "measuring"}
          onFeatureSupport={onFeatureSupport}
          onResult={onResult}
        />
      </Canvas>
      <View style={styles.hud}>
        <Text style={styles.title}>GPU globe displacement · {format.toUpperCase()}</Text>
        <Text style={result.status === "complete" && result.passed ? styles.pass : styles.detail}>
          {resultLabel(result)}
        </Text>
        <Text style={styles.detail}>
          Inspect the moving limb and broad slopes. Smooth = R16F precision passes; visible height steps = fail.
        </Text>
        {float32Filterable ? (
          <Pressable
            accessibilityRole="button"
            onPress={switchFormat}
            style={styles.button}
          >
            <Text style={styles.buttonText}>Show {format === "r16f" ? "R32F" : "R16F"}</Text>
          </Pressable>
        ) : (
          <Text style={styles.muted}>R32F comparison unavailable: float32-filterable is not exposed.</Text>
        )}
      </View>
      </View>
    </PerformanceHud>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#07111f" },
  hud: { position: "absolute", left: 16, top: 16, maxWidth: 390, gap: 7 },
  title: { color: "#eef8ff", fontSize: 17, fontWeight: "700" },
  detail: { color: "#b8cbe0", fontSize: 12, fontVariant: ["tabular-nums"] },
  pass: { color: "#80e0a7", fontSize: 12, fontVariant: ["tabular-nums"] },
  muted: { color: "#73879d", fontSize: 11 },
  button: {
    alignSelf: "flex-start",
    borderColor: "#75d59a",
    borderRadius: 6,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  buttonText: { color: "#dff9e8", fontSize: 12, fontWeight: "600" },
});
