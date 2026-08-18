import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three/webgpu";
import * as CANNON from "cannon-es";
import { useThree } from "@react-three/fiber";
import { Canvas, Sky, useAnimations, useGLTF } from "@react-native-three/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";
import { NoiseProvider, Terrain } from "@react-native-three/fiber/terrain";

// M-motion (wow layer 4): a rigged, skinned GLTF driven by AnimationMixer —
// WebGPU skinning + the animation system on native. The Khronos Fox (model
// CC0 by PixelMannen; rig + animations CC-BY 4.0 AsoboStudio/scurest) ships
// three clips: Survey, Walk, Run. Tap the fox to cycle them with a crossfade.
// No shadows here on purpose — this route stays sim-verifiable (catalog #29).
const SUN: [number, number, number] = [40, 60, 25];
const FOX_AT = { x: 0, z: 0 };
const FADE = 0.35; // crossfade seconds between clips

function AimAt({ x, y, z }: { x: number; y: number; z: number }) {
  const camera = useThree((state) => state.camera);
  useEffect(() => {
    camera.lookAt(x, y, z);
  }, [camera, x, y, z]);
  return null;
}

function Fox({ groundY }: { groundY: number }) {
  const { scene, animations } = useGLTF("https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/Fox/glTF-Binary/Fox.glb");
  const { actions, names } = useAnimations(animations, scene);
  const [clip, setClip] = useState(2); // start on Run so motion is obvious
  const prev = useRef<string | null>(null);

  // Fox is authored in centimeters (~150 units nose to tail).
  const model = useMemo(() => {
    scene.scale.setScalar(0.02);
    return scene;
  }, [scene]);

  useEffect(() => {
    const name = names[clip % names.length];
    const next = actions[name];
    if (!next) return;
    next.reset().fadeIn(FADE).play();
    if (prev.current && prev.current !== name) {
      actions[prev.current]?.fadeOut(FADE);
    }
    prev.current = name;
    return () => void next.fadeOut(FADE);
  }, [actions, names, clip]);

  return (
    <primitive
      object={model}
      position={[FOX_AT.x, groundY, FOX_AT.z]}
      rotation={[0, Math.PI / 3, 0]}
      onPointerDown={() => setClip((c) => c + 1)}
    />
  );
}

export default function MotionScene() {
  const world = useRef(new CANNON.World()).current;
  const provider = useRef(new NoiseProvider()).current;
  // Stand the fox on the actual terrain surface — same provider the mesh and
  // physics sample, so it can't float or sink.
  const groundY = provider.heightAt(FOX_AT.x, FOX_AT.z);
  return (
    <PerformanceHud>
    <Canvas camera={{ position: [FOX_AT.x + 3, groundY + 2, FOX_AT.z + 6], fov: 50 }}>
      <StatsProbe />
      <AimAt x={FOX_AT.x} y={groundY + 1} z={FOX_AT.z} />
      <Sky sunPosition={SUN} />
      <directionalLight position={SUN} intensity={2.5} color="#fff2df" />
      <Terrain world={world} provider={provider} />
      <Fox groundY={groundY} />
    </Canvas>
    </PerformanceHud>
  );
}
