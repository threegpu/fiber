import { useMemo, useState } from "react";
import * as THREE from "three/webgpu";
import { useFrame } from "@react-three/fiber";
import { Canvas, Sky } from "@react-native-three/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";
import { ControlPanel, Group, Slider } from "./control-panel";
import {
  branchingPlant,
  allometricPlant,
  barkMaterial,
  foliageAlphaTexture,
  type BranchingPlantOptions,
} from "@react-native-three/fiber/scatter";

// PLANT SPIKE — the procedural plant generator in isolation. Three specimens
// at one seed and three sizes prove allometry (M1-04): a big tree is a stouter,
// more-branched specimen, not the small one scaled up. The pipe-model forks
// (M1-03) and Gielis leaf cutouts (M1-02) show here too.
const SUN: [number, number, number] = [30, 50, 20];
const SIZES = [0.5, 1, 2];
const SPACING = 9;

function Specimens({ seed }: { seed: number }) {
  const trees = useMemo(() => {
    // TSL FBM bark (M1-08) on the arc-length branch UV. Three's own nodes only,
    // so it draws on these plain (non-instanced) meshes as well as on Scatter.
    const bark = barkMaterial({ color: "#5d4037" });
    // Plain material + the Gielis alpha cutout — these specimens are single
    // (non-instanced) meshes, so foliageMaterial's instanced-attribute path
    // does not apply. The white RGB map is tinted by `color`; alpha is the leaf.
    const leaf = new THREE.MeshStandardMaterial({
      color: "#3a6b22", roughness: 0.9, side: THREE.DoubleSide,
      map: foliageAlphaTexture("leaves", 1, 128, "broadleaf"), alphaTest: 0.4,
    });
    const base: BranchingPlantOptions = { seed, splits: 3, crook: 0.4 };
    return SIZES.map((size, i) => {
      const geometry = branchingPlant(allometricPlant(size, base));
      return { geometry, material: [bark, leaf], x: (i - 1) * SPACING };
    });
  }, [seed]);

  return (
    <>
      {trees.map((t, i) => (
        <mesh key={i} geometry={t.geometry} material={t.material} position={[t.x, 0, 0]} />
      ))}
    </>
  );
}

function Rig() {
  useFrame(({ camera, clock }) => {
    const angle = clock.elapsedTime * 0.06;
    camera.position.set(Math.cos(angle) * 26, 9, Math.sin(angle) * 26);
    camera.lookAt(0, 4, 0);
  });
  return null;
}

export default function PlantScene() {
  const [seed, setSeed] = useState(0);

  return (
    <PerformanceHud>
      <Canvas camera={{ position: [26, 9, 0], fov: 50, near: 0.5, far: 200 }}>
        <StatsProbe />
        <color attach="background" args={["#aac4d6"]} />
        <Sky sunPosition={SUN} environment />
        <directionalLight position={SUN} intensity={3} />
        <hemisphereLight args={["#d8ecff", "#26351f", 1]} />
        <Rig />
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]}>
          <planeGeometry args={[120, 120]} />
          <meshStandardMaterial color="#6b6141" roughness={1} />
        </mesh>
        <Specimens key={seed} seed={seed} />
      </Canvas>
      <ControlPanel title="PLANT">
        <Group title="Specimen">
          <Slider label="Seed" value={seed} min={0} max={20} step={1} digits={0} onChange={(v) => setSeed(Math.round(v))} />
        </Group>
      </ControlPanel>
    </PerformanceHud>
  );
}
