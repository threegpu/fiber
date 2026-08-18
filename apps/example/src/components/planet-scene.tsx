import { useMemo, useRef } from "react";
import * as THREE from "three/webgpu";
import { useFrame } from "@react-three/fiber";
import { Canvas } from "@react-native-three/fiber";
import {
  cubeSphereMesh,
  seaLevelOnSphere,
  type PlanetSpec,
} from "@react-native-three/fiber/planet";

const SPEC: PlanetSpec = {
  seed: 42,
  radius: 3,
  frequency: 0.35,
  octaves: 6,
  amplitude: 0.6,
  waterQuantile: 0.4,
};

function Planet() {
  const ref = useRef<THREE.Mesh>(null!);
  useFrame((_s, dt) => (ref.current.rotation.y += dt * 0.08));

  const { geometry, colors } = useMemo(() => {
    const mesh = cubeSphereMesh(SPEC, 80);
    const sea = seaLevelOnSphere(SPEC);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(mesh.positions, 3));
    geo.setIndex(new THREE.Uint32BufferAttribute(mesh.indices, 1));
    geo.computeVertexNormals();

    const color = new Float32Array(mesh.positions.length);
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const r = Math.sqrt(
        mesh.positions[i] ** 2 +
        mesh.positions[i + 1] ** 2 +
        mesh.positions[i + 2] ** 2,
      );
      const h = r - SPEC.radius;
      if (h < sea - SPEC.radius) {
        color[i] = 0.1; color[i + 1] = 0.3; color[i + 2] = 0.7;
      } else if (h < sea - SPEC.radius + 0.02) {
        color[i] = 0.76; color[i + 1] = 0.7; color[i + 2] = 0.5;
      } else if (h < 0.25) {
        color[i] = 0.2; color[i + 1] = 0.5; color[i + 2] = 0.15;
      } else {
        color[i] = 0.6; color[i + 1] = 0.6; color[i + 2] = 0.6;
      }
    }
    geo.setAttribute("color", new THREE.Float32BufferAttribute(color, 3));
    return { geometry: geo, colors: true };
  }, []);

  return (
    <mesh ref={ref} geometry={geometry}>
      <meshStandardMaterial vertexColors={colors} roughness={0.85} />
    </mesh>
  );
}

export default function PlanetScene() {
  return (
    <Canvas camera={{ position: [0, 0, 8], fov: 50 }}>
      <color attach="background" args={["#0a0a1a"]} />
      <ambientLight intensity={0.3} />
      <directionalLight position={[5, 3, 5]} intensity={2} />
      <Planet />
    </Canvas>
  );
}
