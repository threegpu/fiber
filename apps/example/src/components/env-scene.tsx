import { useRef, useState } from "react";
import * as THREE from "three/webgpu";
import { useFrame } from "@react-three/fiber";
import { Canvas, Effects, Environment } from "@react-native-three/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";
import { ControlPanel, Group, Slider } from "./control-panel";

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

function EmissiveOrbs({ intensity }: { intensity: number }) {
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
            emissiveIntensity={intensity}
            toneMapped={false}
          />
        </mesh>
      ))}
    </group>
  );
}

export default function EnvScene() {
  const [strength, setStrength] = useState(1.1);
  const [radius, setRadius] = useState(0.6);
  const [threshold, setThreshold] = useState(1);
  const [emissiveIntensity, setEmissiveIntensity] = useState(3);

  return (
    <PerformanceHud>
      <Canvas camera={{ position: [0, 1.5, 9], fov: 50 }}>
        <StatsProbe />
        <Environment files={require("../assets/venice_sunset_1k.hdr")} background />
        <Spheres />
        <EmissiveOrbs intensity={emissiveIntensity} />
        <Effects strength={strength} radius={radius} threshold={threshold} />
      </Canvas>
      <ControlPanel title="EFFECTS">
        <Group title="Bloom">
          <Slider label="Strength" value={strength} min={0} max={3} step={0.05} onChange={setStrength} />
          <Slider label="Radius" value={radius} min={0} max={1} step={0.01} onChange={setRadius} />
          <Slider label="Threshold" value={threshold} min={0} max={3} step={0.05} onChange={setThreshold} />
        </Group>
        <Group title="Emissive">
          <Slider label="Intensity" value={emissiveIntensity} min={0} max={10} step={0.1} unit="×" onChange={setEmissiveIntensity} />
        </Group>
      </ControlPanel>
    </PerformanceHud>
  );
}
