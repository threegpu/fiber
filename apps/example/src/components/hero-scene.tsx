// threegpu.com hero, first look (plan:site X1.3): the 3D mark from docs/brand on a dark stage.
// Each facet glows in its own gradient colour; bloom carries the glow.
//
// The magician's rule (Ty, 2026-10-18): the illusion only holds seen straight on through an
// orthographic camera, so at rest nothing may turn the mark in depth. Idle motion stays in the
// picture plane (float, a slight in-plane spin) and the light moves instead. Only prying it
// (a drag, X1.4) turns it and shows how it is built.
//
// Look settings can be tried from the URL while the look is being tuned, e.g.
// /hero?glow=0.3&bloom=0.6&spread=0.4&threshold=0.55&tone=none
import { Suspense, useLayoutEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three/webgpu";
import { vertexColor } from "three/tsl";
import { Canvas, Effects, useGLTF } from "@threegpu/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";

const MARK = require("../../../../docs/brand/ThreeGPU_Mark.glb");
const STAGE = "#05060b";

const TONE: Record<string, THREE.ToneMapping> = {
  none: THREE.NoToneMapping,
  neutral: THREE.NeutralToneMapping,
  agx: THREE.AgXToneMapping,
  aces: THREE.ACESFilmicToneMapping,
};

function readLook() {
  const q = new URLSearchParams(typeof window === "undefined" ? "" : window.location.search);
  const num = (key: string, fallback: number) => {
    const value = Number(q.get(key));
    return q.has(key) && Number.isFinite(value) ? value : fallback;
  };
  return {
    glow: num("glow", 0.3),
    bloom: num("bloom", 0.6),
    spread: num("spread", 0.4),
    threshold: num("threshold", 0.55),
    light: num("light", 1.2),
    tone: TONE[q.get("tone") ?? "neutral"] ?? THREE.NeutralToneMapping,
  };
}

function Mark({ glow }: { glow: number }) {
  const { scene } = useGLTF(MARK);
  const group = useRef<THREE.Group>(null);

  const mark = useMemo(() => {
    const root = scene.clone(true);
    // The facets' gradient lives in their vertex colours. Light them with it and let them glow with it.
    const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.35, metalness: 0 });
    material.colorNode = vertexColor();
    material.emissiveNode = vertexColor().mul(glow);
    root.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (mesh.isMesh) mesh.material = material;
    });
    return root;
  }, [scene, glow]);

  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    if (!group.current) return;
    // Picture-plane motion only: never rotation.x or rotation.y at rest.
    group.current.position.y = Math.sin(t * 0.6) * 0.06;
    group.current.rotation.z = Math.sin(t * 0.25) * 0.03;
  });

  return (
    <group ref={group}>
      <primitive object={mark} />
    </group>
  );
}

/** The light drifts round the mark, and leans toward the pointer: the mark itself stays put. */
function MovingLight({ intensity }: { intensity: number }) {
  const light = useRef<THREE.DirectionalLight>(null);
  useFrame(({ clock, pointer }) => {
    if (!light.current) return;
    const t = clock.elapsedTime * 0.3;
    light.current.position.set(Math.cos(t) * 3 + pointer.x * 4, Math.sin(t) * 2 + pointer.y * 3, 6);
  });
  return <directionalLight ref={light} intensity={intensity} />;
}

/** Orthographic zoom that keeps the mark at a steady share of the shorter screen side. */
function FitMark() {
  const camera = useThree((state) => state.camera);
  const size = useThree((state) => state.size);
  useLayoutEffect(() => {
    camera.zoom = (Math.min(size.width, size.height) * 0.62) / 3.6; // the mark spans about 3.6 units
    camera.updateProjectionMatrix();
  }, [camera, size.width, size.height]);
  return null;
}

export default function HeroScene() {
  const look = useMemo(readLook, []);
  return (
    <PerformanceHud>
      <Canvas
        orthographic
        camera={{ position: [0, 0, 10], near: 0.1, far: 50 }}
        style={{ backgroundColor: STAGE }}
        onCreated={({ gl }) => {
          gl.toneMapping = look.tone;
        }}
      >
        <StatsProbe />
        <FitMark />
        <color attach="background" args={[STAGE]} />
        <ambientLight intensity={0.35} />
        <MovingLight intensity={look.light} />
        <Suspense fallback={null}>
          <Mark glow={look.glow} />
        </Suspense>
        <Effects strength={look.bloom} radius={look.spread} threshold={look.threshold} />
      </Canvas>
    </PerformanceHud>
  );
}
