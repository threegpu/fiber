import { useMemo, useRef, useState } from "react";
import * as THREE from "three/webgpu";
import { useFrame } from "@react-three/fiber";
import { Canvas, Sky } from "@react-native-three/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";
import { ControlPanel, Group, Slider, Toggle } from "./control-panel";

function sunFromElevation(elev: number, azim: number): [number, number, number] {
  const eRad = (elev * Math.PI) / 180;
  const aRad = (azim * Math.PI) / 180;
  return [Math.cos(eRad) * Math.sin(aRad) * 100, Math.sin(eRad) * 100, Math.cos(eRad) * Math.cos(aRad) * 100];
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
  const [azimuth, setAzimuth] = useState(150);
  const [turbidity, setTurbidity] = useState(2);
  const [rayleigh, setRayleigh] = useState(1);
  const [mieCoefficient, setMieCoefficient] = useState(0.005);
  const [mieG, setMieG] = useState(0.8);
  const [cloudCoverage, setCloudCoverage] = useState(0.3);
  const [cloudDensity, setCloudDensity] = useState(0.4);
  const [cloudScale, setCloudScale] = useState(0.0002);
  const [cloudSpeed, setCloudSpeed] = useState(0.0001);
  const [sunDisc, setSunDisc] = useState(true);

  const sun = useMemo(() => sunFromElevation(elevation, azimuth), [elevation, azimuth]);

  return (
    <PerformanceHud>
      <Canvas camera={{ position: [0, 1, 8], fov: 50 }}>
        <StatsProbe />
        <Sky
          sunPosition={sun}
          turbidity={turbidity}
          rayleigh={rayleigh}
          mieCoefficient={mieCoefficient}
          mieDirectionalG={mieG}
          cloudCoverage={cloudCoverage}
          cloudDensity={cloudDensity}
          cloudScale={cloudScale}
          cloudSpeed={cloudSpeed}
          sunDisc={sunDisc}
          environment
        />
        <directionalLight position={sun} intensity={3} />
        <Spheres />
        <Floor />
      </Canvas>
      <ControlPanel title="SKY">
        <Group title="Sun">
          <Slider label="Elevation" value={elevation} min={-10} max={90} step={0.5} unit="°" digits={1} onChange={setElevation} />
          <Slider label="Azimuth" value={azimuth} min={0} max={360} step={1} unit="°" digits={0} onChange={setAzimuth} />
          <Toggle label="Sun disc" value={sunDisc} onChange={setSunDisc} />
        </Group>
        <Group title="Atmosphere">
          <Slider label="Turbidity" value={turbidity} min={0} max={20} step={0.1} onChange={setTurbidity} />
          <Slider label="Rayleigh" value={rayleigh} min={0} max={4} step={0.01} onChange={setRayleigh} />
          <Slider label="Mie" value={mieCoefficient} min={0} max={0.05} step={0.0005} digits={4} onChange={setMieCoefficient} />
          <Slider label="Mie G" value={mieG} min={0} max={0.99} step={0.005} digits={3} onChange={setMieG} />
        </Group>
        <Group title="Clouds">
          <Slider label="Coverage" value={cloudCoverage} min={0} max={1} step={0.05} onChange={setCloudCoverage} />
          <Slider label="Density" value={cloudDensity} min={0} max={1} step={0.05} onChange={setCloudDensity} />
          <Slider label="Scale" value={cloudScale} min={0.00005} max={0.001} step={0.00001} digits={5} onChange={setCloudScale} />
          <Slider label="Speed" value={cloudSpeed} min={0} max={0.001} step={0.00001} digits={5} onChange={setCloudSpeed} />
        </Group>
      </ControlPanel>
    </PerformanceHud>
  );
}
