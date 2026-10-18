// threegpu.com hero, first look (plan:site X1.3): the 3D mark from docs/brand on a dark stage.
// Each facet glows in its own gradient colour; bloom carries the glow.
//
// The magician's rule (Ty, 2026-10-18): the illusion only holds seen straight on through an
// orthographic camera, so at rest nothing may turn the mark in depth. Idle motion stays in the
// picture plane (float, a slight in-plane spin) and the light moves instead. Only prying it
// (a drag, hero-pry.ts) turns it, pulls its pieces apart, and shows how it is built; letting go
// springs it back to the exact front pose.
//
// Look settings can be tried from the URL while the look is being tuned, e.g.
// /hero?glow=0.3&bloom=0.6&spread=0.4&threshold=0.55&tone=none
import { Suspense, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import type { ViewStyle } from "react-native";
import * as THREE from "three/webgpu";
import { vertexColor } from "three/tsl";
import { Canvas, Effects, useGLTF } from "@threegpu/fiber";
import { createPry, drag, grab, piecesOf, poseMark, release, step } from "./hero-pry";
import { PerformanceHud, StatsProbe } from "./performance-hud";

const MARK = require("../../../../docs/brand/ThreeGPU_Mark.glb");
const STAGE = "#05060b";
// A touch drag pries the mark, so the page must not take it for a scroll. touchAction is a web style
// that React Native's ViewStyle does not list.
const STAGE_STYLE = { backgroundColor: STAGE, touchAction: "none" } as ViewStyle;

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

  const pieces = useMemo(() => piecesOf(mark), [mark]);
  const pry = useMemo(createPry, []);
  const grabbedAt = useRef({ x: 0, y: 0 });
  const size = useThree((state) => state.size);

  useFrame(({ clock }, delta) => {
    if (!group.current) return;
    step(pry, delta);
    poseMark(group.current, pieces, pry, clock.elapsedTime);
  });

  // Only a drag on the mark pries it. Pointer capture keeps the drag going when the pointer
  // leaves the mark, and mouse and touch arrive the same way. R3F swallows pointercancel and
  // lostpointercapture without calling the object's handlers, so while the mark is held the window
  // also listens for the end of the gesture; a cancelled touch must not leave the mark open.
  const letGo = useRef<(() => void) | null>(null);
  const end = (id: number) => {
    release(pry, id);
    letGo.current?.();
    letGo.current = null;
  };
  useEffect(() => () => letGo.current?.(), []);

  const onDown = (event: ThreeEvent<PointerEvent>) => {
    event.stopPropagation();
    const id = event.pointerId;
    if (!grab(pry, id)) return;
    (event.target as unknown as { setPointerCapture(id: number): void }).setPointerCapture(id);
    grabbedAt.current = { x: event.pointer.x, y: event.pointer.y };
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      const over = (e: PointerEvent) => {
        if (e.pointerId === id) end(id);
      };
      const lost = () => end(id);
      window.addEventListener("pointerup", over);
      window.addEventListener("pointercancel", over);
      window.addEventListener("blur", lost);
      letGo.current = () => {
        window.removeEventListener("pointerup", over);
        window.removeEventListener("pointercancel", over);
        window.removeEventListener("blur", lost);
      };
    }
  };
  const onMove = (event: ThreeEvent<PointerEvent>) => {
    const unit = Math.min(size.width, size.height);
    if (unit <= 0) return;
    drag(
      pry,
      event.pointerId,
      ((event.pointer.x - grabbedAt.current.x) * size.width) / 2 / unit,
      ((event.pointer.y - grabbedAt.current.y) * size.height) / 2 / unit,
    );
  };
  const onUp = (event: ThreeEvent<PointerEvent>) => end(event.pointerId);

  return (
    <group
      ref={group}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
    >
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
        style={STAGE_STYLE}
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
