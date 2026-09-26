import { useEffect, useMemo } from "react";
import * as THREE from "three/webgpu";
import { line, curveNatural } from "d3-shape";
import { Canvas } from "@react-native-three/fiber";
import { GpuPathContext, type PathPoint } from "../lib/gpu-path-context";

function PathLine({ points }: { points: PathPoint[] }) {
  const { geometry, material } = useMemo(() => ({
    geometry: new THREE.BufferGeometry().setFromPoints(
      points.map(({ x, y }) => new THREE.Vector3(x, y, 0)),
    ),
    material: new THREE.LineBasicMaterial({ color: "#5eead4", toneMapped: false }),
  }), [points]);

  // R3F does not dispose objects supplied through <primitive>.
  useEffect(() => () => {
    geometry.dispose();
    material.dispose();
  }, [geometry, material]);

  return (
    <line>
      <primitive attach="geometry" object={geometry} />
      <primitive attach="material" object={material} />
    </line>
  );
}

function D3Line() {
  const paths = useMemo(() => {
    const data: [number, number][] = Array.from({ length: 40 }, (_, i) => {
      const x = -4 + (i / 39) * 8;
      return [x, Math.sin(x * 1.5) * 1.4];
    });
    const ctx = new GpuPathContext();
    // d3's types require the full DOM context; curveNatural uses only path commands.
    line().curve(curveNatural).context(ctx as unknown as CanvasRenderingContext2D)(data);
    return ctx.subpaths();
  }, []);

  return <>{paths.map((points, i) => <PathLine key={i} points={points} />)}</>;
}

export default function D3ShapeSpikeScene() {
  return (
    <Canvas orthographic camera={{ position: [0, 0, 10], zoom: 35, near: 0.1, far: 100 }}>
      <color attach="background" args={["#101827"]} />
      <D3Line />
    </Canvas>
  );
}
