import { useMemo, useRef, useState } from "react";
import * as THREE from "three/webgpu";
import { useFrame } from "@react-three/fiber";
import { Canvas } from "@react-native-three/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";
import { ControlPanel, Group, Slider, Toggle } from "./control-panel";
import {
  cubeSphereMesh,
  seaLevelOnSphere,
  type PlanetSpec,
} from "@react-native-three/fiber/planet";

function Planet({ spec }: { spec: PlanetSpec }) {
  const ref = useRef<THREE.Mesh>(null!);
  useFrame((_s, dt) => (ref.current.rotation.y += dt * 0.08));

  const geometry = useMemo(() => {
    const mesh = cubeSphereMesh(spec, 80);
    const seaHeight = seaLevelOnSphere(spec);
    const seaRadius = spec.radius + seaHeight;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(mesh.positions, 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(mesh.normals, 3));
    geo.setIndex(new THREE.Uint32BufferAttribute(mesh.index, 1));

    const vertexCount = mesh.positions.length / 3;
    const color = new Float32Array(vertexCount * 3);
    for (let v = 0; v < vertexCount; v++) {
      const px = mesh.positions[v * 3];
      const py = mesh.positions[v * 3 + 1];
      const pz = mesh.positions[v * 3 + 2];
      const r = Math.sqrt(px * px + py * py + pz * pz);
      const h = r - spec.radius;
      let cr: number, cg: number, cb: number;
      if (r < seaRadius) {
        cr = 0.1; cg = 0.3; cb = 0.7;
      } else if (h < seaHeight + 0.03) {
        cr = 0.76; cg = 0.7; cb = 0.5;
      } else if (h < 0.3) {
        cr = 0.2; cg = 0.5; cb = 0.15;
      } else {
        cr = 0.6; cg = 0.6; cb = 0.6;
      }
      color[v * 3] = cr;
      color[v * 3 + 1] = cg;
      color[v * 3 + 2] = cb;
    }
    geo.setAttribute("color", new THREE.Float32BufferAttribute(color, 3));
    return geo;
  }, [spec]);

  return (
    <mesh ref={ref} geometry={geometry}>
      <meshStandardMaterial vertexColors roughness={0.85} />
    </mesh>
  );
}

export default function PlanetScene() {
  const [seed, setSeed] = useState(42);
  const [amplitude, setAmplitude] = useState(0.6);
  const [scale, setScale] = useState(0.35);
  const [octaves, setOctaves] = useState(6);
  const [water, setWater] = useState(0.4);
  const [ridged, setRidged] = useState(true);

  const spec = useMemo<PlanetSpec>(
    () => ({ seed, radius: 3, scale, octaves, amplitude, ridged, water }),
    [seed, amplitude, scale, octaves, water, ridged],
  );

  return (
    <PerformanceHud>
      <Canvas camera={{ position: [0, 0, 8], fov: 50 }}>
        <StatsProbe />
        <color attach="background" args={["#0a0a1a"]} />
        <ambientLight intensity={0.3} />
        <directionalLight position={[5, 3, 5]} intensity={2} />
        <Planet key={JSON.stringify(spec)} spec={spec} />
      </Canvas>
      <ControlPanel title="PLANET">
        <Group title="Terrain">
          <Slider label="Seed" value={seed} min={0} max={100} step={1} digits={0} onChange={setSeed} />
          <Slider label="Amplitude" value={amplitude} min={0.1} max={2} step={0.05} onChange={setAmplitude} />
          <Slider label="Scale" value={scale} min={0.05} max={1} step={0.01} onChange={setScale} />
          <Slider label="Octaves" value={octaves} min={1} max={10} step={1} digits={0} onChange={setOctaves} />
          <Toggle label="Ridged" value={ridged} onChange={setRidged} />
        </Group>
        <Group title="Water">
          <Slider label="Water level" value={water} min={0} max={0.8} step={0.05} onChange={setWater} />
        </Group>
      </ControlPanel>
    </PerformanceHud>
  );
}
