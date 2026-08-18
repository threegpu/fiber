import { useRef } from "react";
import * as THREE from "three/webgpu";
import { useFrame } from "@react-three/fiber";
import { Canvas, Sky } from "@react-native-three/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";

const SUN: [number, number, number] = [100, 60, 100];

function Spheres() {
  const ref = useRef<THREE.Group>(null!);
  useFrame((_s, dt) => (ref.current.rotation.y += dt * 0.15));
  const roughnesses = [0, 0.25, 0.5, 0.75, 1];
  return (
    <group ref={ref}>
      {roughnesses.map((r, i) => (
        <mesh key={r} position={[(i - 2) * 2.4, 0, 0]}>
          <sphereGeometry args={[1, 64, 64]} />
          <meshStandardMaterial metalness={1} roughness={r} />
        </mesh>
      ))}
    </group>
  );
}

function Floor() {
  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -1.5, 0]}>
      <planeGeometry args={[40, 40]} />
      <meshStandardMaterial color="#556b2f" roughness={0.9} />
    </mesh>
  );
}

export default function SkyScene() {
  return (
    <PerformanceHud>
      <Canvas camera={{ position: [0, 1, 8], fov: 50 }}>
        <StatsProbe />
        <Sky
          sunPosition={SUN}
          turbidity={2}
          rayleigh={1}
          cloudCoverage={0.3}
          environment
        />
        <directionalLight position={SUN} intensity={3} />
        <Spheres />
        <Floor />
      </Canvas>
    </PerformanceHud>
  );
}
