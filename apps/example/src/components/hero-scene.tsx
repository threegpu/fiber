// threegpu.com hero, first look (plan:site X1.3): the 3D mark from docs/brand on a dark stage.
// Each facet glows in its own gradient colour; bloom carries the glow. It sways gently through a
// long lens, so it reads as one solid object and only hints at the depth trick (X1.5 reveals it).
//
// Look settings can be tried from the URL while the look is being tuned, e.g.
// /hero?glow=0.3&bloom=0.6&spread=0.4&threshold=0.55&tone=none
import { Suspense, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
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
    group.current.rotation.y = Math.sin(t * 0.35) * 0.22;
    group.current.rotation.x = Math.sin(t * 0.27) * 0.08;
  });

  return (
    <group ref={group}>
      <primitive object={mark} />
    </group>
  );
}

export default function HeroScene() {
  const look = useMemo(readLook, []);
  return (
    <PerformanceHud>
      <Canvas
        camera={{ position: [0, 0, 16], fov: 16 }}
        style={{ backgroundColor: STAGE }}
        onCreated={({ gl }) => {
          gl.toneMapping = look.tone;
        }}
      >
        <StatsProbe />
        <color attach="background" args={[STAGE]} />
        <ambientLight intensity={0.35} />
        <directionalLight position={[3, 4, 6]} intensity={look.light} />
        <Suspense fallback={null}>
          <Mark glow={look.glow} />
        </Suspense>
        <Effects strength={look.bloom} radius={look.spread} threshold={look.threshold} />
      </Canvas>
    </PerformanceHud>
  );
}
