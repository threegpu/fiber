import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three/webgpu";
import { select } from "d3-selection";
import { Canvas } from "@react-native-three/fiber";
import { GpuDocument, type GpuElement } from "@react-native-three/d3";
import { readGpuCircleInstances } from "../lib/read-gpu-circle-instances";

type CircleDatum = { id: string; x: number; y: number; r: number };

const FRAMES: CircleDatum[][] = [
  [
    { id: "a", x: -3, y: -1, r: 0.3 },
    { id: "b", x: -1, y: 1, r: 0.45 },
    { id: "c", x: 2, y: 0, r: 0.35 },
  ],
  [
    { id: "b", x: -2, y: -0.5, r: 0.55 },
    { id: "c", x: 0.5, y: 1.25, r: 0.25 },
    { id: "d", x: 3, y: -1.5, r: 0.4 },
  ],
  [],
];

function draw(root: GpuElement, data: CircleDatum[]) {
  select(root as unknown as Element)
    .selectAll<Element, CircleDatum>("circle")
    .data(data, (d) => d.id)
    .join("circle")
    .attr("id", (d) => d.id)
    .attr("cx", (d) => d.x)
    .attr("cy", (d) => d.y)
    .attr("r", (d) => d.r);
}

function D3Instances() {
  const root = useMemo(() => new GpuDocument().documentElement, []);
  const mesh = useRef<THREE.InstancedMesh>(null);
  const { geometry, material } = useMemo(() => ({
    geometry: new THREE.CircleGeometry(1, 24),
    material: new THREE.MeshBasicMaterial({ color: "#60a5fa", toneMapped: false }),
  }), []);

  useEffect(() => () => {
    geometry.dispose();
    material.dispose();
  }, [geometry, material]);

  useEffect(() => {
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const scale = new THREE.Vector3();
    const update = (data: CircleDatum[]) => {
      draw(root, data);
      const instances = readGpuCircleInstances(root);
      const target = mesh.current;
      if (!target) return;
      target.count = instances.length;
      for (let i = 0; i < instances.length; i++) {
        const { x, y, r } = instances[i];
        position.set(x, y, 0);
        scale.setScalar(r);
        matrix.compose(position, new THREE.Quaternion(), scale);
        target.setMatrixAt(i, matrix);
      }
      target.instanceMatrix.needsUpdate = true;
    };

    let frame = 0;
    update(FRAMES[frame]);
    const timer = setInterval(() => {
      frame = (frame + 1) % FRAMES.length;
      update(FRAMES[frame]);
    }, 1500);
    return () => clearInterval(timer);
  }, [root]);

  return <instancedMesh ref={mesh} args={[geometry, material, 3]} />;
}

export default function D3SelectionSpikeScene() {
  return (
    <Canvas orthographic camera={{ position: [0, 0, 10], zoom: 45, near: 0.1, far: 100 }}>
      <color attach="background" args={["#101827"]} />
      <D3Instances />
    </Canvas>
  );
}
