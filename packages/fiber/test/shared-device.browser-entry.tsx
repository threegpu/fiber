// Fixture-only spike. No shared-device API is exported by the library.
import * as React from "react";
import { createRoot } from "react-dom/client";
import { useFrame } from "@react-three/fiber";
import { WebGPUBackend, WebGPURenderer } from "three/webgpu";
import { Canvas } from "../src/Canvas.web";

let device: Promise<GPUDevice>;
function sharedDevice() {
  return device ??= (async () => {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new Error("WebGPU adapter unavailable");
    return adapter.requestDevice({ requiredFeatures: [...adapter.features] as GPUFeatureName[] });
  })();
}

const state = {
  frames: [0, 0], disposed: [0, 0], webgpu: [false, false],
  measuring: false, intervals: [] as number[], last: 0,
};
function Tile({ index, color }: { index: number; color: string }) {
  useFrame(() => {
    state.frames[index]++;
    if (index === 0 && state.measuring) {
      const now = performance.now();
      if (state.last) state.intervals.push(now - state.last);
      state.last = now;
    }
  });
  return <mesh>
    <planeGeometry args={[160, 160]} />
    <meshBasicMaterial color={color} toneMapped={false} />
  </mesh>;
}
function mount(index: number) {
  const host = document.createElement("div");
  host.style.cssText = `position:absolute;left:${20 + index * 220}px;top:20px;width:200px;height:200px`;
  document.body.append(host);
  const root = createRoot(host);
  let renderer: WebGPURenderer;
  const gl = async (props: any) => {
    renderer = new WebGPURenderer({ ...props, antialias: false, device: await sharedDevice() });
    await renderer.init();
    state.webgpu[index] = renderer.backend instanceof WebGPUBackend;
    const dispose = renderer.dispose.bind(renderer);
    renderer.dispose = () => { dispose(); state.disposed[index]++; };
    return renderer;
  };
  const draw = (color: string) => root.render(<Canvas
    gl={gl} flat dpr={1} orthographic camera={{ position: [0, 0, 10], near: 0.1, far: 100 }}
  ><Tile index={index} color={color} /></Canvas>);
  draw(index === 0 ? "#ff0000" : "#00ff00");
  return { draw, dispose: async () => {
    root.unmount();
    // R3F cleans the scene after 500 ms but does not call WebGPURenderer.dispose.
    // Exercise that public method explicitly, after Canvas releases its output.
    await new Promise((r) => setTimeout(r, 600));
    renderer.dispose();
    host.remove();
  } };
}
const first = mount(0);
let second: ReturnType<typeof mount>;
const probe = {
  state,
  mountSecond: () => { second = mount(1); },
  disposeFirst: () => first.dispose(),
  changeSecond: () => second.draw("#0000ff"),
  sample: async () => {
    state.intervals = [];
    state.last = 0;
    state.measuring = true;
    await new Promise((r) => setTimeout(r, 3000));
    state.measuring = false;
    return state.intervals;
  },
};
window.sharedProbe = probe;
declare global { interface Window { sharedProbe: typeof probe } }
