import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three/webgpu";
import { select } from "d3-selection";
import "d3-transition";
import { useFrame } from "@react-three/fiber";
import { Canvas } from "@react-native-three/fiber";
import { GpuDocument } from "@react-native-three/d3";
import { readGpuCircleInstances } from "../lib/read-gpu-circle-instances";

const TARGETS = [
  { x: -3, y: -1.2, r: 0.35 },
  { x: 0.4, y: 1.5, r: 0.7 },
  { x: 3, y: -0.6, r: 0.45 },
];

function D3TransitionInstance() {
  const root = useMemo(() => {
    const document = new GpuDocument();
    const circle = document.createElementNS(document.documentElement.namespaceURI, "circle");
    circle.setAttribute("id", "moving");
    circle.setAttribute("cx", TARGETS[0].x);
    circle.setAttribute("cy", TARGETS[0].y);
    circle.setAttribute("r", TARGETS[0].r);
    document.documentElement.appendChild(circle);
    return document.documentElement;
  }, []);
  const mesh = useRef<THREE.InstancedMesh>(null);
  const { geometry, material } = useMemo(() => ({
    geometry: new THREE.CircleGeometry(1, 24),
    material: new THREE.MeshBasicMaterial({ color: "#38bdf8", toneMapped: false }),
  }), []);
  const instanceTransform = useMemo(() => ({
    matrix: new THREE.Matrix4(),
    position: new THREE.Vector3(),
    rotation: new THREE.Quaternion(),
    scale: new THREE.Vector3(),
  }), []);

  useEffect(() => () => {
    geometry.dispose();
    material.dispose();
  }, [geometry, material]);

  useEffect(() => {
    const circle = root.children[0];
    let stopped = false;
    let target = 1;

    const animate = async () => {
      while (!stopped) {
        const next = TARGETS[target];
        try {
          await select(circle as unknown as Element)
            .transition()
            .duration(750)
            .attr("cx", next.x)
            .attr("cy", next.y)
            .attr("r", next.r)
            .end();
        } catch {
          return;
        }
        target = (target + 1) % TARGETS.length;
      }
    };

    void animate();
    return () => {
      stopped = true;
      select(circle as unknown as Element).interrupt();
    };
  }, [root]);

  useFrame(() => {
    const instance = readGpuCircleInstances(root)[0];
    const target = mesh.current;
    if (!target || !instance) return;
    target.count = 1;
    instanceTransform.position.set(instance.x, instance.y, 0);
    instanceTransform.scale.setScalar(instance.r);
    instanceTransform.matrix.compose(
      instanceTransform.position,
      instanceTransform.rotation,
      instanceTransform.scale,
    );
    target.setMatrixAt(0, instanceTransform.matrix);
    target.instanceMatrix.needsUpdate = true;
  });

  return <instancedMesh ref={mesh} args={[geometry, material, 1]} />;
}

export default function D3TransitionSpikeScene() {
  return (
    <Canvas orthographic camera={{ position: [0, 0, 10], zoom: 45, near: 0.1, far: 100 }}>
      <color attach="background" args={["#101827"]} />
      <D3TransitionInstance />
    </Canvas>
  );
}
