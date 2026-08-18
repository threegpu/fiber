import { useRef } from "react";
import * as THREE from "three/webgpu";
import { useFrame } from "@react-three/fiber";
import { Canvas, Sky } from "@react-native-three/fiber";
import { Water } from "./water";
import { PerformanceHud, StatsProbe } from "./performance-hud";

const SUN: [number, number, number] = [40, 60, 25];

function FloatingBoxes() {
  const ref = useRef<THREE.Group>(null!);
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    ref.current.children.forEach((child, i) => {
      child.position.y = Math.sin(t + i * 1.2) * 0.3 + 0.4;
      child.rotation.y = t * 0.3 + i;
    });
  });
  return (
    <group ref={ref}>
      {[[-3, 0, -2], [0, 0, -4], [3, 0, -1]].map(([x, y, z], i) => (
        <mesh key={i} position={[x, y, z]}>
          <boxGeometry args={[1, 1, 1]} />
          <meshStandardMaterial
            color={["#e57373", "#64b5f6", "#81c784"][i]}
            metalness={0.2}
            roughness={0.4}
          />
        </mesh>
      ))}
    </group>
  );
}

export default function WaterScene() {
  return (
    <PerformanceHud>
      <Canvas camera={{ position: [0, 5, 12], fov: 50 }}>
        <StatsProbe />
        <Sky sunPosition={SUN} environment />
        <directionalLight position={SUN} intensity={3} />
        <Water level={0} size={120} sunPosition={SUN} />
        <FloatingBoxes />
      </Canvas>
    </PerformanceHud>
  );
}
