import { useMemo, useRef, useState } from "react";
import * as THREE from "three/webgpu";
import { useFrame } from "@react-three/fiber";
import { Canvas, Sky } from "@react-native-three/fiber";
import { Water } from "./water";
import { PerformanceHud, StatsProbe } from "./performance-hud";
import { ControlPanel, Group, Slider, ColorPicker } from "./control-panel";

function sunFromElevation(elev: number, azim: number): [number, number, number] {
  const eRad = (elev * Math.PI) / 180;
  const aRad = (azim * Math.PI) / 180;
  return [Math.cos(eRad) * Math.sin(aRad) * 40, Math.sin(eRad) * 60, Math.cos(eRad) * Math.cos(aRad) * 25];
}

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

const WATER_COLORS = ["#001e0f", "#004466", "#001133", "#003322", "#112244"] as const;

export default function WaterScene() {
  const [elevation, setElevation] = useState(30);
  const [azimuth, setAzimuth] = useState(150);
  const [distortion, setDistortion] = useState(3.7);
  const [level, setLevel] = useState(0);
  const [size, setSize] = useState(120);
  const [waterColor, setWaterColor] = useState<string>("#001e0f");

  const sun = useMemo(() => sunFromElevation(elevation, azimuth), [elevation, azimuth]);

  return (
    <PerformanceHud>
      <Canvas camera={{ position: [0, 5, 12], fov: 50 }}>
        <StatsProbe />
        <Sky sunPosition={sun} environment />
        <directionalLight position={sun} intensity={3} />
        <Water
          key={`${size}-${waterColor}`}
          level={level}
          size={size}
          sunPosition={sun}
          waterColor={waterColor}
          distortionScale={distortion}
        />
        <FloatingBoxes />
      </Canvas>
      <ControlPanel title="WATER">
        <Group title="Sun">
          <Slider label="Elevation" value={elevation} min={-10} max={90} step={1} unit="°" digits={0} onChange={setElevation} />
          <Slider label="Azimuth" value={azimuth} min={0} max={360} step={1} unit="°" digits={0} onChange={setAzimuth} />
        </Group>
        <Group title="Surface">
          <Slider label="Distortion" value={distortion} min={0} max={10} step={0.1} onChange={setDistortion} />
          <Slider label="Water Y" value={level} min={-5} max={5} step={0.1} unit=" m" digits={1} onChange={setLevel} />
          <Slider label="Size" value={size} min={20} max={500} step={10} unit=" m" digits={0} onChange={setSize} />
          <ColorPicker label="Color" value={waterColor} colors={WATER_COLORS} onChange={setWaterColor} />
        </Group>
      </ControlPanel>
    </PerformanceHud>
  );
}
