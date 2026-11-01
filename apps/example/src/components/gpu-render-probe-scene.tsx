import * as React from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { extend, useFrame, useThree } from "@react-three/fiber";
import { Canvas } from "@threegpu/fiber";
import * as T from "three/webgpu";
import { positionLocal, select, uint, vec2, vec4, vertexIndex } from "three/tsl";

type Mode = "plain" | "raf" | "loop" | "clear" | "attribute" | "index" | "cube" | "offscreen" | "raw" | "root-camera" | "root-scene" | "root";
interface Control { run: ((mode: Mode) => void) | null }
const ProbeMaterial = extend(T.MeshBasicNodeMaterial);

function Probe({ control, report }: { control: Control; report(value: string): void }) {
  const renderer = useThree((s) => s.gl) as unknown as T.WebGPURenderer;
  const size = useThree((s) => s.size);
  const rootScene = useThree((s) => s.scene) as T.Scene;
  const rootCamera = useThree((s) => s.camera) as T.Camera;
  const rootCube = React.useRef<T.Mesh>(null);
  const get = useThree((s) => s.get);
  const ticks = React.useRef(0);
  useFrame(() => { ticks.current++; }, -100);
  React.useEffect(() => {
    let active = true, busy = false, released = false;
    const errors: string[] = [];
    const diagnostic = renderer as unknown as { onError(error: { message?: string }): void };
    const original = diagnostic.onError;
    const onError = (error: { message?: string }) => { errors.push(String(error.message)); original.call(renderer, error); };
    diagnostic.onError = onError;
    const scene = new T.Scene(); scene.background = new T.Color("#220044");
    const previousBackground = rootScene.background; rootScene.background = scene.background;
    const camera = new T.PerspectiveCamera(45, size.width / size.height, 0.1, 100);
    camera.position.z = 4; camera.updateMatrixWorld(true); camera.updateProjectionMatrix();
    const geometry = new T.BufferGeometry();
    geometry.setAttribute("position", new T.BufferAttribute(new Float32Array([-0.75, -0.75, 0, 0.75, -0.75, 0, 0, 0.75, 0]), 3));
    const clipMaterial = (generated: boolean) => {
      const m = new T.NodeMaterial(); m.depthTest = false; m.depthWrite = false; m.side = T.DoubleSide; m.toneMapped = false;
      const xy = generated ? select(vertexIndex.equal(uint(0)), vec2(-0.75, -0.75),
        select(vertexIndex.equal(uint(1)), vec2(0.75, -0.75), vec2(0, 0.75))) : positionLocal.xy;
      m.vertexNode = vec4(xy, 0, 1); m.fragmentNode = vec4(0, 1, 0, 1);
      return m;
    };
    const attribute = new T.Mesh(geometry, clipMaterial(false)), generated = new T.Mesh(geometry, clipMaterial(true));
    const cube = new T.Mesh(new T.BoxGeometry(2, 2, 2), new T.MeshBasicNodeMaterial({ color: "#00ff00", toneMapped: false }));
    attribute.frustumCulled = false; generated.frustumCulled = false;
    scene.add(attribute, generated, cube);
    function release() {
      if (released) return; released = true;
      scene.clear(); geometry.dispose(); attribute.material.dispose(); generated.material.dispose(); cube.geometry.dispose(); cube.material.dispose();
      if (rootScene.background === scene.background) rootScene.background = previousBackground;
      if (diagnostic.onError === onError) diagnostic.onError = original;
    }
    async function bounded<A>(operation: () => Promise<A>): Promise<A> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([operation(), new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Probe operation exceeded 12 seconds")), 12000);
        })]);
      } finally { if (timer) clearTimeout(timer); }
    }
    function valid() { if (!active) throw new Error("Probe scene is no longer active"); }
    control.run = (mode) => {
      if (busy || !active) return;
      busy = true; errors.length = 0; report("Running " + mode);
      void (async () => {
        const origin = { source: process.env.EXPO_PUBLIC_FORCE_SOURCE ?? "worktree", dev: __DEV__, platform: Platform.OS, backend: "webgpu" };
        const previousTarget = renderer.getRenderTarget(), previousReset = renderer.info.autoReset;
        const previousLoop = get().frameloop;
        const previousRender = renderer.render;
        const untouched = mode === "plain" || mode === "raf" || mode === "loop";
        let raf: number | undefined;
        let calls = 0, lastDraw: object | null = null;
        const firstTick = ticks.current;
        const observeRender: typeof renderer.render = function (scene, camera) {
          const result = previousRender.call(renderer, scene, camera);
          calls++;
          lastDraw = { calls: renderer.info.render.drawCalls, triangles: renderer.info.render.triangles };
          return result;
        };
        let target: T.RenderTarget | undefined;
        try {
          const useRootScene = untouched || mode === "root-scene" || mode === "root";
          const renderScene = useRootScene ? rootScene : scene;
          const renderCamera = untouched || mode === "root-camera" || mode === "root" ? rootCamera : camera;
          const rootFacts = () => {
            const object = rootCube.current;
            const chain: boolean[] = [];
            for (let parent: T.Object3D | null = object; parent; parent = parent.parent) chain.push(parent.visible);
            const material = object && !Array.isArray(object.material) ? object.material : null;
            return { camera: { type: rootCamera.type, position: rootCamera.position.toArray(), worldZ: rootCamera.matrixWorld.elements[14],
              inverseZ: rootCamera.matrixWorldInverse.elements[14], coordinateSystem: rootCamera.coordinateSystem,
              auto: rootCamera.matrixAutoUpdate, worldAuto: rootCamera.matrixWorldAutoUpdate, parent: rootCamera.parent?.type ?? null,
              finite: [...rootCamera.projectionMatrix.elements, ...rootCamera.matrixWorldInverse.elements].every(Number.isFinite) },
              mesh: object ? { visible: object.visible, chain, materialVisible: material?.visible,
                layers: object.layers.test(rootCamera.layers), positions: object.geometry.getAttribute("position").count,
                indices: object.geometry.index?.count, range: String(object.geometry.drawRange.count) } : null };
          };
          const before = rootFacts();
          attribute.visible = mode === "attribute"; generated.visible = mode === "index" || mode === "offscreen";
          cube.visible = mode === "cube" || mode === "raw" || mode === "root-camera";
          scene.updateMatrixWorld(true); camera.updateMatrixWorld(true);
          const frustum = new T.Frustum().setFromProjectionMatrix(new T.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), T.WebGPUCoordinateSystem);
          if (mode === "offscreen") {
            target = new T.RenderTarget(32, 32, { type: T.HalfFloatType, samples: renderer.samples, depthBuffer: false });
            renderer.setRenderTarget(target);
          } else if (!untouched) renderer.setRenderTarget(null);
          if (mode !== "raw" && !untouched) await bounded(() => renderer.compileAsync(renderScene, renderCamera)); valid();
          if (!untouched) { renderer.info.autoReset = false; renderer.info.reset(); }
          renderer.render = observeRender;
          if (mode === "loop") {
            get().setFrameloop("always");
            await new Promise<void>((resolve) => setTimeout(resolve, 750)); valid();
          } else if (mode === "raf") {
            await bounded(() => new Promise<void>((resolve, reject) => {
              raf = requestAnimationFrame(() => {
                try { valid(); renderer.render(renderScene, renderCamera); resolve(); } catch (error) { reject(error); }
              });
            }));
          } else renderer.render(renderScene, renderCamera);
          const draw = lastDraw;
          let pixels: object | null = null;
          if (target) {
            const data = await bounded(() => renderer.readRenderTargetPixelsAsync(target!, 0, 0, 32, 32)); valid();
            if (data.length !== 32 * 32 * 4) throw new Error("Unexpected readback shape: " + data.length);
            const channel = (n: number) => data instanceof Uint16Array ? T.DataUtils.fromHalfFloat(n) : data instanceof Uint8Array ? n / 255 : n;
            let green = 0;
            for (let i = 0; i < data.length; i += 4) {
              const r = channel(data[i]), g = channel(data[i + 1]), b = channel(data[i + 2]);
              if (![r, g, b, channel(data[i + 3])].every(Number.isFinite)) throw new Error("Nonfinite readback pixel");
              if (g > 0.5 && g > r + 0.2 && g > b + 0.2) green++;
            }
            pixels = { array: data.constructor.name, length: data.length, green, type: target.texture.type, samples: target.samples,
              corner: Array.from(data.slice(0, 4), channel), center: Array.from(data.slice((16 * 32 + 16) * 4, (16 * 32 + 16) * 4 + 4), channel) };
          }
          valid();
          report(JSON.stringify({ mode, ...origin, draw, pixels, errors: [...errors], samples: renderer.samples, opaque: renderer.opaque, transparent: renderer.transparent,
            loop: { ticks: ticks.current - firstTick, calls, priority: get().internal.priority, sameRenderer: get().gl === renderer as unknown, targetWasNull: previousTarget === null, autoReset: previousReset },
            rootBefore: before, rootAfter: rootFacts(),
            cube: { visible: cube.visible, layers: cube.layers.test(camera.layers), inFrustum: frustum.intersectsObject(cube),
              finite: [...camera.projectionMatrix.elements, ...camera.matrixWorldInverse.elements, ...cube.matrixWorld.elements].every(Number.isFinite) }, speedClaim: false }));
        } catch (error) { if (active) report(JSON.stringify({ mode, ...origin, error: String(error), errors: [...errors], speedClaim: false })); }
        finally {
          if (raf !== undefined) cancelAnimationFrame(raf);
          if (renderer.render === observeRender) renderer.render = previousRender;
          if (active) {
            if (mode === "loop") get().setFrameloop(previousLoop);
            if (!untouched) { renderer.setRenderTarget(previousTarget); renderer.info.autoReset = previousReset; }
          }
          target?.dispose(); busy = false; if (!active) release();
        }
      })();
    };
    report("Probe ready");
    return () => { active = false; control.run = null; if (!busy) release(); };
  }, [renderer, size.width, size.height, rootScene, rootCamera, control, report, get]);
  return <mesh ref={rootCube} name="JSX probe cube"><boxGeometry args={[2, 2, 2]} /><ProbeMaterial color="#00ff00" toneMapped={false} /></mesh>;
}

const ProbeCanvas = React.memo(function ProbeCanvas(props: { control: Control; report(value: string): void }) {
  return <Canvas frameloop="never" style={styles.canvas}><Probe {...props} /></Canvas>;
});
export default function NativeRenderProbe() {
  const control = React.useRef<Control>({ run: null }).current;
  const [result, setResult] = React.useState("Preparing probe");
  const report = React.useCallback((value: string) => { setResult(value); console.log("NATIVE_RENDER_PROBE " + value); }, []);
  return <View style={styles.root}><ProbeCanvas control={control} report={report} />
    <View style={styles.panel}><Text style={styles.title}>Native render probe</Text>
      <View style={styles.buttons}>{(["plain", "raf", "loop", "clear", "attribute", "index", "cube", "offscreen", "raw", "root-camera", "root-scene", "root"] as Mode[]).map((mode) =>
        <Pressable key={mode} style={styles.button} onPress={() => control.run?.(mode)}><Text style={styles.text}>{mode}</Text></Pressable>)}</View>
      <Text selectable accessibilityLabel={result} numberOfLines={6} style={styles.text}>{result}</Text>
    </View>
  </View>;
}
const styles = StyleSheet.create({ root: { flex: 1, backgroundColor: "#080016" }, canvas: { flex: 1 },
  panel: { position: "absolute", bottom: 24, left: 12, right: 12, padding: 12, backgroundColor: "#111827", borderRadius: 10 },
  title: { color: "white", fontSize: 18 }, buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginVertical: 10 },
  button: { padding: 10, backgroundColor: "#24455a", borderRadius: 6 }, text: { color: "white", fontSize: 12 } });
