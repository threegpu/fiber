import { useEffect, useRef } from "react";
import * as THREE from "three/webgpu";
import { useFrame, useThree } from "@react-three/fiber";
import { Canvas, Effects, Environment } from "@react-native-three/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";

// M1 (light) + M2 (glow). A CC0 Venice-sunset HDR (Poly Haven) lights and
// backs the scene; the metallic spheres run mirror (roughness 0) to matte
// (roughness 1) so PMREM's roughness convolution shows. The emissive orbs push
// values past the bloom threshold, so <Effects> makes them glow.

function Spheres() {
  const ref = useRef<THREE.Group>(null!);
  useFrame((_state, delta) => (ref.current.rotation.y += delta * 0.15));
  const roughnesses = [0, 0.25, 0.5, 0.75, 1];
  return (
    <group ref={ref}>
      {roughnesses.map((roughness, i) => (
        <mesh key={roughness} position={[(i - 2) * 2.4, 0, 0]}>
          <sphereGeometry args={[1, 64, 64]} />
          <meshStandardMaterial metalness={1} roughness={roughness} />
        </mesh>
      ))}
    </group>
  );
}

function EmissiveOrbs() {
  const ref = useRef<THREE.Group>(null!);
  useFrame((_state, delta) => (ref.current.rotation.y -= delta * 0.4));
  const orbs: Array<[number, string]> = [
    [-3, "#00e5ff"],
    [0, "#ff2d95"],
    [3, "#ffb300"],
  ];
  return (
    <group ref={ref} position={[0, 1.6, 3]}>
      {orbs.map(([x, color]) => (
        <mesh key={color} position={[x, 0, 0]}>
          <sphereGeometry args={[0.45, 32, 32]} />
          <meshStandardMaterial
            color={color}
            emissive={color}
            emissiveIntensity={3}
            toneMapped={false}
          />
        </mesh>
      ))}
    </group>
  );
}

export default function EnvScene() {
  return (
    <PerformanceHud>
      <Canvas camera={{ position: [0, 1.5, 9], fov: 50 }}>
        <StatsProbe />
        <Environment files={require("../assets/venice_sunset_1k.hdr")} background />
        <Spheres />
        <EmissiveOrbs />
        <Effects strength={1.1} radius={0.6} threshold={1} />
      </Canvas>
    </PerformanceHud>
  );
}
