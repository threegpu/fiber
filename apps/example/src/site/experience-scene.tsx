import {
  Suspense,
  type CSSProperties,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  useFrame,
  useThree,
  type ThreeEvent,
  type CanvasProps as WebCanvasProps,
} from "@react-three/fiber";
import { Canvas, Effects, MorphPoints, useGLTF } from "@threegpu/fiber";
import { D3, type GpuElement } from "@threegpu/d3";
import * as THREE from "three/webgpu";
import { max, pass, vec4, vertexColor } from "three/tsl";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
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
  CHART_WIDTH,
  DATA,
  PALETTE,
  WORLD_WIDTH,
  chartPosition,
  drawChart,
  random,
} from "./chart";

import { Globe } from "./globe";
import { WorldScene } from "./world-scene";
import { browserWorldClock } from "./world-state";
import { STAGE_PADDING, stageViewport } from "./viewport";

const MARK = require("../../../../docs/brand/ThreeGPU_Mark.glb");
export type JourneyControl = {
  target: 0 | 1 | 2;
  progress: number;
  highlight: number;
  pointer: { x: number; y: number };
  scroll: number;
  eventSource?: HTMLElement;
};
type Props = {
  visit: ReturnType<typeof browserWorldClock>;
  control: JourneyControl;
  active: boolean;
  onReady: () => void;
  onSettled: (mode: "mark" | "chart" | "globe") => void;
  onFailed: () => void;
};
const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function Journey({ control, onReady, onSettled }: Omit<Props, "active" | "onFailed" | "visit">) {
  const { scene } = useGLTF(MARK);
  const group = useRef<THREE.Group>(null);
  const floor = useRef<THREE.Group>(null);
  const root = useRef<GpuElement | null>(null);
  const progress = useMemo(() => ({ value: 0 }), []);
  const pointOpacity = useMemo(() => ({ value: 0 }), []);
  const pry = useMemo(createPry, []);
  const eventSource = control.eventSource;
  useEffect(() => {
    if (!eventSource) return;
    // Native capture can end without the mesh receiving pointer-up.
    const endCapture = (event: PointerEvent) => release(pry, event.pointerId);
    eventSource.addEventListener("lostpointercapture", endCapture);
    return () => eventSource.removeEventListener("lostpointercapture", endCapture);
  }, [eventSource, pry]);
  const origin = useRef({ x: 0, y: 0 });
  const ready = useRef(false);
  const settled = useRef(0);
  const previousHighlight = useRef(-1);
  const { size, camera } = useThree();
  const view = useMemo(() => stageViewport(size), [size.width, size.height]);
  const mark = useMemo(() => {
    const model = scene.clone(true);
    const material = new THREE.MeshPhysicalNodeMaterial({
      roughness: 0.23,
      metalness: 0.28,
      clearcoat: 0.8,
      clearcoatRoughness: 0.2,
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
  const chart = useMemo(
    () => (svg: GpuElement) => {
      const cleanup = drawChart(svg, root);
      svg.setAttribute("viewBox", view.viewBox.join(" "));
      return cleanup;
    },
    [view],
  );
  // D3 runs `draw` once at mount, so a resize must re-derive the chart's viewBox here.
  useLayoutEffect(() => {
    root.current?.setAttribute("viewBox", view.viewBox.join(" "));
  }, [view]);
  useLayoutEffect(() => {
    camera.zoom = view.zoom;
    camera.position.y = view.cameraY;
    camera.updateProjectionMatrix();
  }, [camera, view]);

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
      root.current.setAttribute(
        "opacity",
        String(smooth(0.65, 0.95, next) * (1 - smooth(1, 1.15, next))),
      );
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
      onSettled(next === 2 ? "globe" : next === 1 ? "chart" : "mark");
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
              Math.min(view.width, view.height),
            ((event.pointer.y - origin.current.y) * size.height) /
              2 /
              Math.min(view.width, view.height),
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
      <Globe control={control} />
      {/* Orthographic depth keeps the same ellipse while all arcs stay behind the pried mark. */}
      <group ref={floor} position={[0, -2.25, -10]} rotation={[1.27, 0, 0]}>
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
      <D3 width={size.width} height={size.height} draw={chart} />
    </>
  );
}

function PointerLight({ control }: { control: JourneyControl }) {
  const light = useRef<THREE.DirectionalLight>(null);
  useFrame((_, dt) => {
    if (!light.current) return;
    const blend = 1 - Math.exp(-Math.min(dt, 0.1) * 3);
    light.current.position.x = THREE.MathUtils.lerp(
      light.current.position.x,
      -3 + control.pointer.x * 3,
      blend,
    );
    light.current.position.y = THREE.MathUtils.lerp(
      light.current.position.y,
      4 + control.pointer.y * 2,
      blend,
    );
  });
  return (
    <directionalLight
      ref={light}
      position={[-3, 4, 7]}
      intensity={2.6}
      color="#d7f5ff"
    />
  );
}

function StageBloom() {
  const { gl, scene, camera } = useThree();
  const pipeline = useRef<THREE.RenderPipeline | null>(null);
  useLayoutEffect(() => {
    const render = new THREE.RenderPipeline(
      gl as unknown as THREE.WebGPURenderer,
    );
    const scenePass = pass(scene, camera);
    const color = scenePass.getTextureNode();
    const glow = bloom(color, 0.36, 0.32, 0.7);
    // Bloom's blur has opaque alpha. Derive coverage from its light instead,
    // so the atmosphere remains visible through the stage's empty pixels.
    const coverage = max(glow.r, max(glow.g, glow.b)).clamp(0, 1);
    render.outputNode = vec4(
      color.rgb.add(glow.rgb),
      color.a.add(coverage).clamp(0, 1),
    );
    pipeline.current = render;
    return () => {
      pipeline.current = null;
      glow.dispose();
      scenePass.dispose();
      render.dispose();
    };
  }, [gl, scene, camera]);
  useFrame(() => pipeline.current?.render(), 1);
  return null;
}

export default function ExperienceScene({
  visit,
  control,
  active,
  onReady,
  onSettled,
  onFailed,
}: Props) {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const [started, setStarted] = useState(false);
  const [visible, setVisible] = useState(true);
  const ready = useCallback(() => {
    setStarted(true);
    onReady();
  }, [onReady]);
  useEffect(() => {
    if (!started || !control.eventSource) return;
    // Finish the initial frame before pausing, even when the page opens below
    // the stage. The margin includes the mark's fully pried overhang.
    const observer = new IntersectionObserver(
      ([entry]) => setVisible(entry.isIntersecting),
      {
        root: control.eventSource.closest("#threegpu-site-scroll"),
        rootMargin: `${STAGE_PADDING.bottom}px 0px ${STAGE_PADDING.top}px`,
      },
    );
    observer.observe(control.eventSource);
    return () => observer.disconnect();
  }, [started, control.eventSource]);
  // This page owns the device; it is not a library-wide device manager.
  const gl = useMemo(() => {
    let device: Promise<GPUDevice>;
    const sharedDevice = () =>
      (device ??= (async () => {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error("WebGPU adapter unavailable");
        return adapter.requestDevice({
          requiredFeatures: [...adapter.features] as GPUFeatureName[],
        });
      })());
    return async (
      props: ConstructorParameters<typeof THREE.WebGPURenderer>[0],
    ) => {
      try {
        const ownedDevice = await sharedDevice();
        void ownedDevice.lost.then((info) => {
          if (alive.current && info.reason !== "destroyed") onFailed();
        });
        const renderer = new THREE.WebGPURenderer({
          ...props,
          antialias: true,
          device: ownedDevice,
        });
        await renderer.init();
        return renderer;
      } catch (error) {
        if (alive.current) onFailed();
        throw error;
      }
    };
  }, [onFailed]);
  const webEvents: Pick<WebCanvasProps, "eventSource"> = {
    eventSource: control.eventSource,
  };
  return (
    <>
      <div className="tg-canvas">
        <Canvas
          style={{ pointerEvents: "none" }}
          gl={gl}
          camera={{ position: [145, 105, 160], fov: 48, near: 0.1, far: 2400 }}
          dpr={[1, 1.25]}
          frameloop={active ? "always" : "never"}
          onCreated={({ gl }) => {
            gl.toneMapping = THREE.NeutralToneMapping;
          }}
        >
          <color attach="background" args={["#06080e"]} />
          <WorldScene control={control} visit={visit} />
          <Effects strength={0.36} radius={0.32} threshold={0.7} />
        </Canvas>
      </div>
      <div
        className="tg-stage-canvas"
        style={{
          "--tg-stage-top": `${STAGE_PADDING.top}px`,
          "--tg-stage-bottom": `${STAGE_PADDING.bottom}px`,
          "--tg-stage-side": `${STAGE_PADDING.side * 100}%`,
        } as CSSProperties}
      >
        <Canvas
          {...webEvents}
          gl={gl}
          orthographic
          camera={{ position: [0, 0, 15], near: 0.1, far: 60 }}
          dpr={[1, 1.25]}
          frameloop={active && visible ? "always" : "never"}
          style={{ backgroundColor: "transparent" }}
          onCreated={({ gl, setEvents }) => {
            gl.toneMapping = THREE.NeutralToneMapping;
            setEvents({
              compute: (event, state) => {
                const box = state.gl.domElement.getBoundingClientRect();
                state.pointer.set(
                  ((event.clientX - box.left) / box.width) * 2 - 1,
                  1 - ((event.clientY - box.top) / box.height) * 2,
                );
                state.raycaster.setFromCamera(state.pointer, state.camera);
              },
            });
          }}
        >
          <ambientLight intensity={0.75} />
          <PointerLight control={control} />
          <directionalLight
            position={[4, -2, 4]}
            intensity={1.4}
            color="#c38aff"
          />
          <Suspense fallback={null}>
            <Journey
              control={control}
              onReady={ready}
              onSettled={onSettled}
            />
          </Suspense>
          <StageBloom />
        </Canvas>
      </div>
    </>
  );
}
