import { useMemo, useState } from "react";
import * as THREE from "three/webgpu";
import { useFrame } from "@react-three/fiber";
import { Canvas, Sky } from "@react-native-three/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";
import { ControlPanel, Group, Slider } from "./control-panel";
import { NoiseProvider, Terrain, quantileHeight } from "@react-native-three/fiber/terrain";
import {
  Scatter,
  branchingPlant,
  allometricPlant,
  barkMaterial,
  foliageMaterial,
  foliageAlphaTexture,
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
  treeDensity, shrubDensity, treeHeight, branchSpread, windResponse,
}: {
  treeDensity: number; shrubDensity: number; treeHeight: number;
  branchSpread: number; windResponse: number;
}) {
  const species = useMemo<ScatterSpecies[]>(() => {
    // Bark and leaves share one windResponse: branchingPlant bakes ONE flex curve
    // across both parts, so two responses would slide the crown off the trunk.
    const bark = barkMaterial({ color: "#5d4037", wind: WIND, windResponse });
    const canopyMat = foliageMaterial({
      color: "#3a6b22", alphaTest: 0.4, wind: WIND, windResponse,
      map: foliageAlphaTexture("leaves", 1, 128, "broadleaf"),
      // Rounded normals are baked into the leaves; no instance-matrix lookup.
      canopyBias: 0,
    });
    const shrubMat = foliageMaterial({
      color: "#4a7a2e", alphaTest: 0.3, wind: WIND, windResponse: windResponse * 1.3,
    });
    return [
      {
        name: "tree",
        // Same growth and leaf settings as /plant, with size driven by height.
        geometry: branchingPlant(allometricPlant(treeHeight / 6, {
          seed: 0, splits: 3, crook: 0.4, spread: branchSpread,
        })),
        material: [bark, canopyMat],
        density: treeDensity, maxTier: 6, impostor: true, scale: [0.7, 1.3],
        // The cylindrical impostor shares this upright pose and random yaw.
        slopeMax: 0.6, heightRange: [WATER_Y + 0.5, Infinity], tilt: 0,
      },
      {
        name: "shrub",
        geometry: crossQuads(1.2, 1, 3),
        material: shrubMat,
        density: shrubDensity, maxTier: 1, scale: [0.6, 1.1],
        slopeMax: 0.8, heightRange: [WATER_Y + 0.3, Infinity], tilt: 0.1,
      },
    ];
  }, [treeDensity, shrubDensity, treeHeight, branchSpread, windResponse]);

  return (
    <Scatter species={species} provider={provider} getFocus={() => FOCUS}
      chunkSize={64} radius={6} tiers={[1, 2, 3, 4, 5]} />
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
  const [branchSpread, setBranchSpread] = useState(38);
  const [windResponse, setWindResponse] = useState(0.6);

  return (
    <PerformanceHud>
      <Canvas camera={{ position: [50, 20, 0], fov: 50, near: 0.5, far: 650 }}>
        <StatsProbe />
        <color attach="background" args={["#91aec2"]} />
        <fog attach="fog" args={["#91aec2", 120, 420]} />
        <Sky sunPosition={SUN} environment />
        <directionalLight position={SUN} intensity={3} />
        <hemisphereLight args={["#d8ecff", "#26351f", 1]} />
        <Rig />
        <Terrain provider={provider} size={900} segments={240} waterLevel={WATER_Y} />
        <ScatterVegetation
          key={`${treeDensity}-${shrubDensity}-${treeHeight}-${branchSpread}-${windResponse}`}
          treeDensity={treeDensity} shrubDensity={shrubDensity}
          treeHeight={treeHeight} branchSpread={branchSpread} windResponse={windResponse}
        />
      </Canvas>
      <ControlPanel title="SCATTER">
        <Group title="Trees">
          <Slider label="Density" value={treeDensity} min={10} max={500} step={10} unit="/chunk" digits={0} onChange={setTreeDensity} />
          <Slider label="Height" value={treeHeight} min={2} max={14} step={0.5} unit=" m" digits={1} onChange={setTreeHeight} />
          <Slider label="Branch spread" value={branchSpread} min={10} max={75} step={1} unit="°" digits={0} onChange={setBranchSpread} />
        </Group>
        <Group title="Shrubs">
          <Slider label="Density" value={shrubDensity} min={50} max={1500} step={50} unit="/chunk" digits={0} onChange={setShrubDensity} />
        </Group>
        <Group title="Wind">
          <Slider label="Response" value={windResponse} min={0} max={1} step={0.05} onChange={setWindResponse} />
        </Group>
      </ControlPanel>
    </PerformanceHud>
  );
}
