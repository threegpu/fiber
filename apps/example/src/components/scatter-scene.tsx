import { useMemo, useState } from "react";
import * as THREE from "three/webgpu";
import { useFrame } from "@react-three/fiber";
import { Canvas, Sky } from "@react-native-three/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";
import { ControlPanel, Slider } from "./control-panel";
import { NoiseProvider, Terrain, quantileHeight } from "@react-native-three/fiber/terrain";
import {
  Scatter,
  simpleTree,
  foliageMaterial,
  crossQuads,
  type ScatterSpecies,
} from "@react-native-three/fiber/scatter";
import { createWindBus } from "@react-native-three/fiber/wind";

const SUN: [number, number, number] = [40, 60, 25];
const provider = new NoiseProvider(7, 0.012, 4, true);
const WATER_Y = quantileHeight(provider, 512, 0.35);
const WIND = createWindBus({ heading: 30, strength: 0.12, gustiness: 0.5, speed: 0.8 });
const FOCUS = { x: 0, z: 0 };

function ScatterVegetation({
  treeDensity,
  shrubDensity,
  treeHeight,
  windResponse,
}: {
  treeDensity: number;
  shrubDensity: number;
  treeHeight: number;
  windResponse: number;
}) {
  const species = useMemo<ScatterSpecies[]>(() => {
    const bark = new THREE.MeshStandardMaterial({ color: "#5d4037", roughness: 0.95 });
    const canopyMat = foliageMaterial({
      color: "#3a6b22",
      alphaTest: 0.4,
      wind: WIND,
      windResponse,
    });
    const shrubMat = foliageMaterial({
      color: "#4a7a2e",
      alphaTest: 0.3,
      wind: WIND,
      windResponse: windResponse * 1.3,
    });

    return [
      {
        name: "tree",
        geometry: simpleTree({ height: treeHeight, trunkRadius: 0.22, canopyWidth: 3.6 }),
        material: [bark, canopyMat],
        density: treeDensity,
        maxTier: 3,
        scale: [0.7, 1.3],
        slopeMax: 0.6,
        heightRange: [WATER_Y + 0.5, Infinity],
        tilt: 0.08,
      },
      {
        name: "shrub",
        geometry: crossQuads(1.2, 1, 3),
        material: shrubMat,
        density: shrubDensity,
        maxTier: 1,
        scale: [0.6, 1.1],
        slopeMax: 0.8,
        heightRange: [WATER_Y + 0.3, Infinity],
        tilt: 0.1,
      },
    ];
  }, [treeDensity, shrubDensity, treeHeight, windResponse]);

  return (
    <Scatter
      species={species}
      provider={provider}
      getFocus={() => FOCUS}
      chunkSize={64}
      radius={3}
      tiers={[1, 2]}
    />
  );
}

function Rig() {
  const target = useMemo(() => new THREE.Vector3(0, 2, 0), []);
  useFrame(({ camera, clock }, delta) => {
    const angle = clock.elapsedTime * 0.05;
    camera.position.set(Math.cos(angle) * 50, 20, Math.sin(angle) * 50);
    camera.lookAt(target);
    WIND.tick(delta);
  });
  return null;
}

export default function ScatterScene() {
  const [treeDensity, setTreeDensity] = useState(120);
  const [shrubDensity, setShrubDensity] = useState(400);
  const [treeHeight, setTreeHeight] = useState(6);
  const [windResponse, setWindResponse] = useState(0.6);

  return (
    <PerformanceHud>
      <Canvas camera={{ position: [50, 20, 0], fov: 50, near: 0.5, far: 300 }}>
        <StatsProbe />
        <color attach="background" args={["#91aec2"]} />
        <fog attach="fog" args={["#91aec2", 80, 200]} />
        <Sky sunPosition={SUN} environment />
        <directionalLight position={SUN} intensity={3} />
        <hemisphereLight args={["#d8ecff", "#26351f", 1]} />
        <Rig />
        <Terrain provider={provider} size={220} segments={120} waterLevel={WATER_Y} />
        <ScatterVegetation
          key={`${treeDensity}-${shrubDensity}-${treeHeight}-${windResponse}`}
          treeDensity={treeDensity}
          shrubDensity={shrubDensity}
          treeHeight={treeHeight}
          windResponse={windResponse}
        />
      </Canvas>
      <ControlPanel>
        <Slider label="Trees" value={treeDensity} min={10} max={500} step={10} onChange={setTreeDensity} />
        <Slider label="Shrubs" value={shrubDensity} min={50} max={1000} step={50} onChange={setShrubDensity} />
        <Slider label="Tree height" value={treeHeight} min={2} max={12} step={0.5} onChange={setTreeHeight} />
        <Slider label="Wind resp." value={windResponse} min={0} max={1} step={0.05} onChange={setWindResponse} />
      </ControlPanel>
    </PerformanceHud>
  );
}
