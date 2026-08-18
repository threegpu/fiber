import { useMemo, useState } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three/webgpu";
import { Canvas, Sky } from "@react-native-three/fiber";
import { Grass } from "@react-native-three/fiber/grass";
import { createWindBus } from "@react-native-three/fiber/wind";
import { PerformanceHud, StatsProbe } from "./performance-hud";
import { ControlPanel, Group, Slider, ColorPicker } from "./control-panel";

const SUN: [number, number, number] = [40, 60, 25];
const WIND = createWindBus({ heading: 35, strength: 0.16, gustiness: 0.65, speed: 0.8 });
const GRASS_COLORS = ["#7c9a4e", "#5a7a2e", "#8db860", "#4a6b22", "#a0c050"] as const;

function OrbitRig() {
  const target = new THREE.Vector3(0, 0.5, 0);
  useFrame(({ camera, clock }, delta) => {
    const angle = clock.elapsedTime * 0.1;
    camera.position.set(Math.cos(angle) * 12, 4, Math.sin(angle) * 12);
    camera.lookAt(target);
    WIND.tick(delta);
  });
  return null;
}

export default function CpuGrassScene() {
  const [density, setDensity] = useState(0.6);
  const [height, setHeight] = useState(1);
  const [color, setColor] = useState<string>("#7c9a4e");
  const [areaSize, setAreaSize] = useState(60);
  const [glaucousness, setGlaucousness] = useState(0.3);
  const [veining, setVeining] = useState(0.75);

  return (
    <PerformanceHud>
      <Canvas camera={{ position: [12, 4, 0], fov: 48, near: 0.1, far: 100 }}>
        <StatsProbe />
        <color attach="background" args={["#91aec2"]} />
        <fog attach="fog" args={["#91aec2", 40, 75]} />
        <Sky sunPosition={SUN} environment />
        <directionalLight position={SUN} intensity={3} />
        <hemisphereLight args={["#d8ecff", "#26351f", 1.2]} />
        <OrbitRig />
        <Grass
          key={`${color}-${areaSize}`}
          color={color}
          height={height}
          density={density}
          wind={WIND}
          areaSize={areaSize}
          groundY={0}
          glaucousness={glaucousness}
          veining={veining}
        />
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.01, 0]}>
          <planeGeometry args={[100, 100]} />
          <meshStandardMaterial color="#26351f" roughness={1} />
        </mesh>
      </Canvas>
      <ControlPanel title="GRASS">
        <Group title="Placement">
          <Slider label="Density" value={density} min={0.1} max={1} step={0.05} onChange={setDensity} />
          <Slider label="Height" value={height} min={0.2} max={3} step={0.1} unit=" m" digits={1} onChange={setHeight} />
          <Slider label="Area size" value={areaSize} min={20} max={100} step={5} unit=" m" digits={0} onChange={setAreaSize} />
        </Group>
        <Group title="Shading">
          <ColorPicker label="Color" value={color} colors={GRASS_COLORS} onChange={setColor} />
          <Slider label="Glaucousness" value={glaucousness} min={0} max={1} step={0.05} onChange={setGlaucousness} />
          <Slider label="Veining" value={veining} min={0} max={1} step={0.05} onChange={setVeining} />
        </Group>
      </ControlPanel>
    </PerformanceHud>
  );
}
