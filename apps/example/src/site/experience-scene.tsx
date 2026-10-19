import { Suspense, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { Canvas, Effects, MorphPoints, useGLTF } from "@threegpu/fiber";
import { D3, type GpuElement } from "@threegpu/d3";
import * as THREE from "three/webgpu";
import { vertexColor } from "three/tsl";
import { MeshSurfaceSampler } from "three/addons/math/MeshSurfaceSampler.js";
import {
  createPry,
  drag,
  dropIfLost,
  grab,
  piecesOf,
  poseMark,
  release,
  step,
} from "../components/hero-pry";
import {
  CHART_HEIGHT,
  CHART_WIDTH,
  DATA,
  PALETTE,
  WORLD_WIDTH,
  chartPosition,
  drawChart,
  random,
} from "./chart";

const MARK = require("../../../../docs/brand/ThreeGPU_Mark.glb");
export type JourneyControl = {
  target: 0 | 1;
  progress: number;
  highlight: number;
};
type Props = {
  control: JourneyControl;
  active: boolean;
  onReady: () => void;
  onSettled: (mode: "mark" | "chart") => void;
};
const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function Journey({ control, onReady, onSettled }: Omit<Props, "active">) {
  const { scene } = useGLTF(MARK);
  const group = useRef<THREE.Group>(null);
  const floor = useRef<THREE.Group>(null);
  const root = useRef<GpuElement | null>(null);
  const progress = useMemo(() => ({ value: 0 }), []);
  const pointOpacity = useMemo(() => ({ value: 0 }), []);
  const pry = useMemo(createPry, []);
  const origin = useRef({ x: 0, y: 0 });
  const ready = useRef(false);
  const settled = useRef(0);
  const previousHighlight = useRef(-1);
  const { size, camera } = useThree();
  const mark = useMemo(() => {
    const model = scene.clone(true);
    const material = new THREE.MeshStandardNodeMaterial({
      roughness: 0.27,
      metalness: 0.12,
      transparent: true,
    });
    material.colorNode = vertexColor();
    material.emissiveNode = vertexColor().mul(0.32);
    model.traverse((node) => {
      if ((node as THREE.Mesh).isMesh) (node as THREE.Mesh).material = material;
    });
    return { model, material, pieces: piecesOf(model) };
  }, [scene]);
  useEffect(() => () => mark.material.dispose(), [mark]);
  const samples = useMemo(() => {
    scene.updateMatrixWorld(true);
    const meshes: THREE.Mesh[] = [];
    scene.traverse((node) => {
      if ((node as THREE.Mesh).isMesh) meshes.push(node as THREE.Mesh);
    });
    const rng = random(31);
    const samplers = meshes.map((mesh) => {
      // The pinned runtime exposes this public method; @types/three omits it.
      const sampler = new MeshSurfaceSampler(mesh) as MeshSurfaceSampler & {
        setRandomGenerator: (random: () => number) => MeshSurfaceSampler;
      };
      return sampler.setRandomGenerator(rng).build();
    });
    const from = new Float32Array(DATA.length * 3);
    const to = new Float32Array(from.length);
    const via = new Float32Array(from.length);
    const colors = new Float32Array(from.length);
    const targetColors = new Float32Array(from.length);
    const point = new THREE.Vector3();
    const normal = new THREE.Vector3();
    const color = new THREE.Color();
    DATA.forEach((datum, i) => {
      const mesh = meshes[i % meshes.length];
      samplers[i % meshes.length].sample(point, normal, color);
      point
        .applyMatrix4(mesh.matrixWorld)
        .multiplyScalar(1.17)
        .toArray(from, i * 3);
      color.toArray(colors, i * 3);
      to.set(chartPosition(datum), i * 3);
      for (let axis = 0; axis < 3; axis++)
        via[i * 3 + axis] = (rng() - 0.5) * (axis === 2 ? 5 : 11);
      color.set(PALETTE[datum.group]).toArray(targetColors, i * 3);
    });
    return { from, to, via, colors, targetColors };
  }, [scene]);
  const chart = useMemo(() => (svg: GpuElement) => drawChart(svg, root), []);
  useLayoutEffect(() => {
    camera.zoom = size.width / WORLD_WIDTH;
    camera.updateProjectionMatrix();
  }, [camera, size.width]);

  useFrame(({ clock, internal }, dt) => {
    const p = control.progress;
    const next =
      p +
      Math.sign(control.target - p) *
        Math.min(Math.abs(control.target - p), Math.min(dt, 0.05) / 2.1);
    control.progress = next;
    progress.value = smooth(0, 1, next);
    pointOpacity.value = smooth(0.01, 0.16, next) * (1 - smooth(0.94, 1, next));
    mark.material.opacity = 1 - smooth(0, 0.18, next);
    if (floor.current) {
      floor.current.visible = next < 0.55;
      for (const child of floor.current.children) {
        ((child as THREE.Mesh).material as THREE.Material).opacity =
          0.2 * (1 - smooth(0.1, 0.5, next));
      }
    }
    if (group.current) {
      dropIfLost(pry, (id) => internal.capturedMap.has(id));
      if (next > 0 && pry.pointer !== null) release(pry, pry.pointer);
      step(pry, dt);
      poseMark(group.current, mark.pieces, pry, clock.elapsedTime);
      group.current.position.y *= 1 - smooth(0, 0.12, next);
      group.current.rotation.z *= 1 - smooth(0, 0.12, next);
      group.current.visible = next < 0.2;
    }
    if (root.current) {
      root.current.setAttribute("opacity", String(smooth(0.65, 0.95, next)));
      root.current
        .querySelector(".chart-dots")
        ?.setAttribute("opacity", String(smooth(0.94, 1, next)));
      if (control.highlight !== previousHighlight.current) {
        const circles = root.current.querySelectorAll("circle");
        for (const index of [previousHighlight.current, control.highlight]) {
          if (index >= 0)
            circles[index]?.setAttribute(
              "r",
              index === control.highlight ? "5" : "2.5",
            );
        }
        previousHighlight.current = control.highlight;
      }
    }
    if (next === control.target && settled.current !== next) {
      settled.current = next;
      onSettled(next ? "chart" : "mark");
    }
    if (!ready.current && clock.elapsedTime > 0.15) {
      ready.current = true;
      // Called on the next browser frame, after Canvas has submitted this one.
      requestAnimationFrame(onReady);
    }
  }, -1);

  const down = (event: ThreeEvent<PointerEvent>) => {
    if (control.progress > 0 || !grab(pry, event.pointerId)) return;
    event.stopPropagation();
    (
      event.target as unknown as { setPointerCapture: (id: number) => void }
    ).setPointerCapture(event.pointerId);
    origin.current = { x: event.pointer.x, y: event.pointer.y };
  };
  return (
    <>
      <group
        name="ImpossibleMark"
        ref={group}
        scale={1.17}
        onPointerDown={down}
        onPointerMove={(event) =>
          drag(
            pry,
            event.pointerId,
            ((event.pointer.x - origin.current.x) * size.width) /
              2 /
              Math.min(size.width, size.height),
            ((event.pointer.y - origin.current.y) * size.height) /
              2 /
              Math.min(size.width, size.height),
          )
        }
        onPointerUp={(event) => release(pry, event.pointerId)}
      >
        <primitive object={mark.model} />
      </group>
      <MorphPoints
        {...samples}
        progress={progress}
        opacity={pointOpacity}
        size={(WORLD_WIDTH * 5) / CHART_WIDTH}
      />
      <group ref={floor} position={[0, -2.25, -0.6]} rotation={[1.27, 0, 0]}>
        {[1.65, 1.95, 2.6].map((radius, i) => (
          <mesh key={radius}>
            <torusGeometry args={[radius, 0.005, 4, 96]} />
            <meshBasicMaterial
              color={i === 1 ? "#9572ea" : "#4dc8e0"}
              transparent
              opacity={0.2}
              toneMapped={false}
            />
          </mesh>
        ))}
      </group>
      <D3 width={CHART_WIDTH} height={CHART_HEIGHT} draw={chart} />
    </>
  );
}

export default function ExperienceScene({
  control,
  active,
  onReady,
  onSettled,
}: Props) {
  return (
    <Canvas
      orthographic
      camera={{ position: [0, 0, 15], near: 0.1, far: 60 }}
      dpr={[1, 1.5]}
      frameloop={active ? "always" : "never"}
      style={{ backgroundColor: "transparent" }}
      onCreated={({ gl }) => {
        gl.toneMapping = THREE.NeutralToneMapping;
      }}
    >
      <color attach="background" args={["#06080e"]} />
      <ambientLight intensity={0.75} />
      <directionalLight position={[-3, 4, 7]} intensity={2} color="#d7f5ff" />
      <directionalLight position={[4, -2, 4]} intensity={1.4} color="#c38aff" />
      <Suspense fallback={null}>
        <Journey control={control} onReady={onReady} onSettled={onSettled} />
      </Suspense>
      <Effects strength={0.36} radius={0.32} threshold={0.7} />
    </Canvas>
  );
}
