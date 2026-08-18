import { useMemo, useRef, useState } from "react";
import * as THREE from "three/webgpu";
import { useFrame } from "@react-three/fiber";
import { Canvas, Sky } from "@react-native-three/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";
import { ControlPanel, Slider, Toggle } from "./control-panel";

function sunFromElevation(deg: number): [number, number, number] {
  const rad = (deg * Math.PI) / 180;
  return [Math.cos(rad) * 100, Math.sin(rad) * 100, 100];
}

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
  const [elevation, setElevation] = useState(30);
  const [turbidity, setTurbidity] = useState(2);
  const [rayleigh, setRayleigh] = useState(1);
  const [cloudCoverage, setCloudCoverage] = useState(0.3);
  const [cloudDensity, setCloudDensity] = useState(0.4);
  const [sunDisc, setSunDisc] = useState(true);

  const sun = useMemo(() => sunFromElevation(elevation), [elevation]);

  return (
    <PerformanceHud>
      <Canvas camera={{ position: [0, 1, 8], fov: 50 }}>
        <StatsProbe />
        <Sky
          sunPosition={sun}
          turbidity={turbidity}
          rayleigh={rayleigh}
          cloudCoverage={cloudCoverage}
          cloudDensity={cloudDensity}
          sunDisc={sunDisc}
          environment
        />
        <directionalLight position={sun} intensity={3} />
        <Spheres />
        <Floor />
      </Canvas>
      <ControlPanel>
        <Slider label="Sun elev." value={elevation} min={-10} max={90} step={1} onChange={setElevation} />
        <Slider label="Turbidity" value={turbidity} min={0} max={20} step={0.5} onChange={setTurbidity} />
        <Slider label="Rayleigh" value={rayleigh} min={0} max={4} step={0.1} onChange={setRayleigh} />
        <Slider label="Clouds" value={cloudCoverage} min={0} max={1} step={0.05} onChange={setCloudCoverage} />
        <Slider label="Cloud dens." value={cloudDensity} min={0} max={1} step={0.05} onChange={setCloudDensity} />
        <Toggle label="Sun disc" value={sunDisc} onChange={setSunDisc} />
      </ControlPanel>
    </PerformanceHud>
  );
}
