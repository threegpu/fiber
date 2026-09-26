import { useEffect, useMemo, useRef, type CSSProperties } from "react";
import { useLocalSearchParams } from "expo-router";
import { Platform, Text } from "react-native";
import * as THREE from "three/webgpu";
import { useFrame } from "@react-three/fiber";
import { Canvas } from "@react-native-three/fiber";
import { GpuDocument } from "@react-native-three/d3";
import { readGpuCircleInstances } from "../lib/read-gpu-circle-instances";
import {
  drawTwinFixture,
  TWIN_HEIGHT,
  TWIN_WIDTH,
  twinFixture,
  type TwinFixtureName,
} from "../lib/d3-twin-fixtures";

type TwinTarget = "svg" | "gpu";

function readTarget(value: string | string[] | undefined): TwinTarget {
  return value === "svg" ? "svg" : "gpu";
}

function SvgTwin({ fixture }: { fixture: TwinFixtureName }) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = host.current;
    if (!container) return;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", String(TWIN_WIDTH));
    svg.setAttribute("height", String(TWIN_HEIGHT));
    svg.setAttribute("viewBox", `0 0 ${TWIN_WIDTH} ${TWIN_HEIGHT}`);
    svg.style.display = "block";
    svg.style.background = "white";
    container.replaceChildren(svg);
    drawTwinFixture(fixture, svg);
    window.__d3TwinReady = true;
    return () => {
      window.__d3TwinReady = false;
      container.replaceChildren();
    };
  }, [fixture]);

  return <div ref={host} style={captureStyle} />;
}

function ReadySignal() {
  const frames = useRef(0);

  useFrame(() => {
    frames.current++;
    if (frames.current > 2) window.__d3TwinReady = true;
  });
  return null;
}

function GpuCircles({ fixture }: { fixture: TwinFixtureName }) {
  const root = useMemo(() => {
    const document = new GpuDocument();
    drawTwinFixture(fixture, document.documentElement);
    return document.documentElement;
  }, [fixture]);
  const mesh = useRef<THREE.InstancedMesh>(null);
  const syncedRoot = useRef<typeof root | undefined>(undefined);
  const { geometry, material } = useMemo(() => ({
    geometry: new THREE.CircleGeometry(1, 64),
    material: new THREE.MeshBasicMaterial({ toneMapped: false, vertexColors: true }),
  }), []);

  useEffect(() => () => {
    geometry.dispose();
    material.dispose();
  }, [geometry, material]);

  useFrame(() => {
    if (syncedRoot.current === root) return;
    const instances = readGpuCircleInstances(root);
    const target = mesh.current;
    if (!target) return;
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const scale = new THREE.Vector3();
    const color = new THREE.Color();
    target.count = instances.length;
    for (let index = 0; index < instances.length; index++) {
      const instance = instances[index];
      position.set(instance.x - TWIN_WIDTH / 2, TWIN_HEIGHT / 2 - instance.y, 0);
      scale.setScalar(instance.r);
      matrix.compose(position, new THREE.Quaternion(), scale);
      target.setMatrixAt(index, matrix);
      target.setColorAt(index, color.set(instance.fill));
    }
    target.instanceMatrix.needsUpdate = true;
    if (target.instanceColor) target.instanceColor.needsUpdate = true;
    syncedRoot.current = root;
  });

  return <instancedMesh ref={mesh} args={[geometry, material, 3]} frustumCulled={false} />;
}

function GpuTwin({ fixture }: { fixture: TwinFixtureName }) {
  useEffect(() => {
    window.__d3TwinReady = false;
  }, [fixture]);

  return (
    <Canvas
      orthographic
      flat
      dpr={[1, 1]}
      camera={{
        position: [0, 0, 10],
        left: -TWIN_WIDTH / 2,
        right: TWIN_WIDTH / 2,
        top: TWIN_HEIGHT / 2,
        bottom: -TWIN_HEIGHT / 2,
        near: 0.1,
        far: 100,
      }}
      style={canvasStyle}
    >
      <color attach="background" args={["white"]} />
      <GpuCircles fixture={fixture} />
      <ReadySignal />
    </Canvas>
  );
}

const captureStyle: CSSProperties = { width: TWIN_WIDTH, height: TWIN_HEIGHT, display: "block" };
const canvasStyle = { width: TWIN_WIDTH, height: TWIN_HEIGHT, backgroundColor: "white" } as const;

declare global {
  interface Window {
    __d3TwinReady?: boolean;
  }
}

export default function D3TwinRoute() {
  const { fixture: fixtureParameter, target: targetParameter } = useLocalSearchParams<{
    fixture?: string | string[];
    target?: string | string[];
  }>();
  const fixture = twinFixture(Array.isArray(fixtureParameter) ? fixtureParameter[0] : fixtureParameter);
  const target = readTarget(targetParameter);

  if (Platform.OS !== "web") return <Text>D3 twin rendering is web-only.</Text>;

  return (
    <div id="d3-twin-capture" style={captureStyle}>
      {target === "svg" ? <SvgTwin fixture={fixture} /> : <GpuTwin fixture={fixture} />}
    </div>
  );
}
