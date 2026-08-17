import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three/webgpu";
import { Canvas } from "@react-native-three/fiber";
import {
  GPUGrass,
  GPU_GRASS_DEFAULT_BLADES,
  type GPUGrassHandle,
  type GPUGrassLODCounts,
  type GPUGrassRenderState,
} from "@react-native-three/fiber/gpu-grass";
import { createWindBus, type WindBus } from "@react-native-three/fiber/wind";

const WIND = createWindBus({
  heading: 35,
  strength: 0.16,
  gustiness: 0.65,
  speed: 0.8,
});

const EDGE_WIND = createWindBus({
  heading: 35,
  strength: 1.6,
  gustiness: 0.65,
  speed: 0.8,
});

interface GPUGrassTelemetry {
  submittedFrames: number;
  completedFrames: number;
  renderTicks: number;
  renderDivisor: number;
  error?: string;
  readLODCounts?: () => Promise<GPUGrassLODCounts>;
  readRenderState?: () => GPUGrassRenderState;
  readRootPositions?: () => Promise<Float64Array>;
  readResourceCounts?: () => GPUGrassResourceCounts;
  setGrassMounted?: (mounted: boolean) => void;
  setCameraOffset?: (x: number, z: number) => void;
  setRenderDivisor?: (divisor: number) => void;
  setWindTime?: (time: number) => void;
}

interface GPUGrassResourceCounts {
  storageAttributes: number;
  storageAttributesSize: number;
  indirectStorageAttributes: number;
  indirectStorageAttributesSize: number;
}

type CompletionRenderer = THREE.WebGPURenderer & {
  backend: {
    device?: {
      queue?: { onSubmittedWorkDone(): Promise<void> };
    };
  };
};

function installTelemetry(telemetry: GPUGrassTelemetry): () => void {
  const root = globalThis as unknown as {
    __gpuGrassTelemetry?: GPUGrassTelemetry;
  };
  root.__gpuGrassTelemetry = telemetry;
  return () => {
    if (root.__gpuGrassTelemetry === telemetry) delete root.__gpuGrassTelemetry;
  };
}

function OrbitRig({ orbit, edge, wind, cameraOffset, fixedWindTime }: {
  orbit: boolean;
  edge: boolean;
  wind: WindBus;
  cameraOffset: readonly [number, number];
  fixedWindTime: React.RefObject<number | null>;
}) {
  const target = useMemo(() => new THREE.Vector3(0, 0.45, 0), []);
  useFrame(({ camera, clock }, delta) => {
    if (edge) {
      // Every root in the forward half of the 10 m field is below the bottom
      // frustum plane. The four-metre blade tips remain visible. This is the
      // browser regression for the maximum height, width, and wind props below.
      camera.position.set(0, 4, 8);
      target.set(0, 4, 0);
    } else if (orbit) {
      const angle = clock.elapsedTime * 0.08;
      camera.position.set(Math.cos(angle) * 13, 4.2, Math.sin(angle) * 13);
    } else {
      // The browser gate freezes the camera so changed pixels prove wind, not
      // camera motion. The normal route keeps the orbiting capability proof.
      camera.position.set(cameraOffset[0], 3.2, 8 + cameraOffset[1]);
    }
    camera.lookAt(target);
    if (fixedWindTime.current === null) wind.tick(delta);
    else wind.time.value = fixedWindTime.current;
  });
  return null;
}

function GPUCompletionProbe({
  grass,
  telemetry,
}: {
  grass: React.RefObject<GPUGrassHandle | null>;
  telemetry: GPUGrassTelemetry;
}) {
  const gl = useThree((state) => state.gl);
  useEffect(() => {
    telemetry.readLODCounts = async () => {
      if (!grass.current) throw new Error("GPUGrass ref is not ready");
      return grass.current.readLODCounts();
    };
    telemetry.readRenderState = () => {
      if (!grass.current) throw new Error("GPUGrass ref is not ready");
      return grass.current.readRenderState();
    };
    telemetry.readRootPositions = () => {
      if (!grass.current) throw new Error("GPUGrass ref is not ready");
      return grass.current.readRootPositions();
    };
    telemetry.readResourceCounts = () => {
      const memory = (gl as unknown as THREE.WebGPURenderer).info.memory;
      return {
        storageAttributes: memory.storageAttributes,
        storageAttributesSize: memory.storageAttributesSize,
        indirectStorageAttributes: memory.indirectStorageAttributes,
        indirectStorageAttributesSize: memory.indirectStorageAttributesSize,
      };
    };
    return () => {
      delete telemetry.readLODCounts;
      delete telemetry.readRenderState;
      delete telemetry.readRootPositions;
      delete telemetry.readResourceCounts;
    };
  }, [gl, grass, telemetry]);

  // A positive R3F priority owns the render. Count only frames submitted by
  // this Canvas, then advance completedFrames only when WebGPU confirms all
  // queue work through that frame has finished.
  useFrame(({ gl, scene, camera }) => {
    telemetry.renderTicks++;
    if (telemetry.renderTicks % telemetry.renderDivisor !== 0) return;
    const renderer = gl as unknown as CompletionRenderer;
    renderer.render(scene, camera);
    const submitted = ++telemetry.submittedFrames;
    const queue = renderer.backend.device?.queue;
    if (!queue) {
      telemetry.error = "WebGPU queue unavailable";
      return;
    }
    void queue.onSubmittedWorkDone().then(() => {
      telemetry.completedFrames = Math.max(telemetry.completedFrames, submitted);
    }).catch((error: unknown) => {
      telemetry.error = error instanceof Error ? error.message : String(error);
    });
  }, 1);
  return null;
}

function PerformanceHud({ blades, telemetry }: {
  blades: number;
  telemetry: GPUGrassTelemetry;
}) {
  const [fps, setFps] = useState(0);
  useEffect(() => {
    let frames = telemetry.completedFrames;
    let start = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      const completed = telemetry.completedFrames;
      setFps(((completed - frames) * 1000) / (now - start));
      frames = completed;
      start = now;
    }, 1000);
    return () => clearInterval(timer);
  }, [telemetry]);

  return (
    <View style={styles.hud}>
      <Text style={styles.hudText}>
        {`${blades.toLocaleString()} GPU blades · LOD 12 / 4 / 2 · ${fps.toFixed(1)} completed fps`}
      </Text>
    </View>
  );
}

export default function GPUGrassScene() {
  const params = typeof window === "undefined"
    ? new URLSearchParams()
    : new URLSearchParams(window.location.search);
  const orbit = params.get("orbit") !== "0";
  const edge = params.get("edge") === "1";
  const transformed = params.get("transform") === "1";
  const windTimeParam = params.get("windTime");
  const blades = edge ? 64 * 1024 : GPU_GRASS_DEFAULT_BLADES;
  const wind = edge ? EDGE_WIND : WIND;
  const grass = useRef<GPUGrassHandle>(null);
  const fixedWindTime = useRef<number | null>(
    windTimeParam === null ? null : Number(windTimeParam),
  );
  const [grassMounted, setGrassMounted] = useState(true);
  const [cameraOffset, setCameraOffset] = useState<readonly [number, number]>([0, 0]);
  const telemetry = useMemo<GPUGrassTelemetry>(() => ({
    submittedFrames: 0,
    completedFrames: 0,
    renderTicks: 0,
    renderDivisor: 1,
  }), []);
  useEffect(() => installTelemetry(telemetry), [telemetry]);
  useEffect(() => {
    telemetry.setGrassMounted = setGrassMounted;
    telemetry.setCameraOffset = (x, z) => setCameraOffset([x, z]);
    telemetry.setRenderDivisor = (divisor) => {
      if (!Number.isInteger(divisor) || divisor < 1) {
        throw new Error("render divisor must be a positive integer");
      }
      telemetry.renderDivisor = divisor;
    };
    telemetry.setWindTime = (time) => {
      if (!Number.isFinite(time)) throw new Error("wind time must be finite");
      fixedWindTime.current = time;
    };
    return () => {
      delete telemetry.setGrassMounted;
      delete telemetry.setCameraOffset;
      delete telemetry.setRenderDivisor;
      delete telemetry.setWindTime;
    };
  }, [telemetry]);

  const grassField = grassMounted ? (
    <GPUGrass
      ref={grass}
      blades={blades}
      areaSize={edge ? 10 : 80}
      lodDistances={edge ? [2, 4] : undefined}
      width={edge ? [1, 1] : undefined}
      height={edge ? [4, 4] : undefined}
      wind={wind}
    />
  ) : null;

  return (
    <View style={styles.root}>
      <Canvas camera={{
        position: edge ? [0, 4, 8] : [13, 4.2, 0],
        fov: 48,
        near: 0.1,
        far: 120,
      }}>
        <color attach="background" args={["#91aec2"]} />
        <fog attach="fog" args={["#91aec2", 45, 82]} />
        <hemisphereLight args={["#d8ecff", "#26351f", 1.2]} />
        <directionalLight position={[16, 24, 10]} intensity={3.2} />
        <OrbitRig
          orbit={orbit}
          edge={edge}
          wind={wind}
          cameraOffset={cameraOffset}
          fixedWindTime={fixedWindTime}
        />
        {transformed ? (
          <group position={[2, 0.35, -1]} rotation={[0.1, 0.35, -0.08]} scale={[1.15, 0.8, 0.72]}>
            <group position={[0.4, 0.1, 0.2]} rotation={[-0.04, 0.12, 0.06]}>
              {grassField}
            </group>
          </group>
        ) : grassField}
        <GPUCompletionProbe grass={grass} telemetry={telemetry} />
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.015, 0]}>
          <planeGeometry args={[110, 110]} />
          <meshStandardMaterial color={edge ? "#4a2635" : "#26351f"} roughness={1} />
        </mesh>
      </Canvas>
      <PerformanceHud blades={blades} telemetry={telemetry} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  hud: { position: "absolute", top: 40, left: 0, right: 0, alignItems: "center" },
  hudText: {
    color: "#ffffff",
    backgroundColor: "#00000099",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    fontSize: 14,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
});
