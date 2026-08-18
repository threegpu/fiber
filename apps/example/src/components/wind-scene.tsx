import { useMemo, useState } from "react";
import * as THREE from "three/webgpu";
import { useFrame } from "@react-three/fiber";
import { Canvas, Sky } from "@react-native-three/fiber";
import { Grass } from "@react-native-three/fiber/grass";
import { createWindBus, type WindConfig } from "@react-native-three/fiber/wind";
import { PerformanceHud, StatsProbe } from "./performance-hud";
import { ControlPanel, Group, Slider } from "./control-panel";

const SUN: [number, number, number] = [40, 60, 25];

function WindGrassField({ config }: { config: WindConfig }) {
  const wind = useMemo(() => createWindBus(config), [config]);

  useFrame(({ camera }, delta) => {
    camera.position.set(0, 3.5, 9);
    camera.lookAt(0, 0.5, 0);
    wind.tick(delta);
  });

  return (
    <Grass
      color="#7c9a4e"
      height={1.2}
      density={0.5}
      wind={wind}
      areaSize={40}
      groundY={0}
    />
  );
}

export default function WindScene() {
  const [heading, setHeading] = useState(45);
  const [strength, setStrength] = useState(0.2);
  const [gustiness, setGustiness] = useState(0.7);
  const [speed, setSpeed] = useState(1);

  const config = useMemo<WindConfig>(
    () => ({ heading, strength, gustiness, speed }),
    [heading, strength, gustiness, speed],
  );

  return (
    <PerformanceHud>
      <Canvas camera={{ position: [0, 3.5, 9], fov: 48, near: 0.1, far: 80 }}>
        <StatsProbe />
        <color attach="background" args={["#91aec2"]} />
        <fog attach="fog" args={["#91aec2", 30, 60]} />
        <Sky sunPosition={SUN} environment />
        <directionalLight position={SUN} intensity={3} />
        <hemisphereLight args={["#d8ecff", "#26351f", 1.2]} />
        <WindGrassField key={`${heading}-${strength}-${gustiness}-${speed}`} config={config} />
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.01, 0]}>
          <planeGeometry args={[80, 80]} />
          <meshStandardMaterial color="#26351f" roughness={1} />
        </mesh>
      </Canvas>
      <ControlPanel title="WIND">
        <Group title="Wind bus">
          <Slider label="Heading" value={heading} min={0} max={360} step={5} unit="°" digits={0} onChange={setHeading} />
          <Slider label="Strength" value={strength} min={0} max={1.5} step={0.01} onChange={setStrength} />
          <Slider label="Gustiness" value={gustiness} min={0} max={1} step={0.01} onChange={setGustiness} />
          <Slider label="Speed" value={speed} min={0} max={3} step={0.05} unit="×" onChange={setSpeed} />
        </Group>
      </ControlPanel>
    </PerformanceHud>
  );
}
