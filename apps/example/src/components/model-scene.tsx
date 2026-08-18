import { Suspense, useState } from "react";
import { Canvas, Model, Sky } from "@react-native-three/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";
import { ControlPanel, Group, Slider, Toggle, Select } from "./control-panel";

const SUN: [number, number, number] = [40, 60, 25];
const FOX_URL = "https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/Fox/glTF-Binary/Fox.glb";
const ANIMATIONS = ["Run", "Walk", "Survey"] as const;

export default function ModelScene() {
  const [size, setSize] = useState(2);
  const [grounded, setGrounded] = useState(true);
  const [animation, setAnimation] = useState<string>("Run");

  return (
    <PerformanceHud>
      <Canvas camera={{ position: [0, 1.5, 4], fov: 50 }}>
        <StatsProbe />
        <Sky sunPosition={SUN} environment />
        <directionalLight position={SUN} intensity={3} />
        <hemisphereLight args={["#d8ecff", "#3a5f0b", 0.6]} />
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]}>
          <planeGeometry args={[20, 20]} />
          <meshStandardMaterial color="#556b2f" roughness={0.9} />
        </mesh>
        <Suspense fallback={null}>
          <Model
            key={`${size}-${grounded}-${animation}`}
            src={FOX_URL}
            size={size}
            grounded={grounded}
            animation={animation}
          />
        </Suspense>
      </Canvas>
      <ControlPanel title="MODEL">
        <Group title="Transform">
          <Slider label="Size" value={size} min={0.3} max={5} step={0.1} unit=" m" digits={1} onChange={setSize} />
          <Toggle label="Grounded" value={grounded} onChange={setGrounded} />
        </Group>
        <Group title="Animation">
          <Select label="Clip" value={animation} options={ANIMATIONS} onChange={setAnimation} />
        </Group>
      </ControlPanel>
    </PerformanceHud>
  );
}
