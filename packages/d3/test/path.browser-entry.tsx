import * as React from "react";
import * as THREE from "three/webgpu";
import { createRoot, type RootState } from "@react-three/fiber";
import { D3 } from "../src/D3";
import type { GpuElement } from "../src/gpu-document";
import { drawPathFixture, type PathFixture } from "../../../apps/example/src/lib/d3-path-fixtures";
import { ownCanvasOutput } from "../../fiber/src/canvas-output";

const canvas = document.querySelector("canvas")!;
const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, alpha: true });
await renderer.init();
const root = createRoot(canvas);
let state: RootState;
await root.configure({ gl: renderer, frameloop: "never", size: { width: 400, height: 300, top: 0, left: 0 }, dpr: 1, onCreated(next) {
  state = next;
  renderer.toneMapping = THREE.NoToneMapping;
  next.scene.background = new THREE.Color("white");
  ownCanvasOutput(renderer, () => {});
} });
const wait = () => new Promise<void>((done) => setTimeout(done, 20));
async function settle() { for (let index = 0; index < 8; index++) await wait(); }
root.render(null); await settle(); renderer.render(state!.scene, state!.camera);
const baselineTextures = renderer.info.memory.textures;
async function reference(svg: SVGSVGElement, dpr: number) {
  const image = new Image();
  image.src = `data:image/svg+xml;base64,${btoa(new XMLSerializer().serializeToString(svg))}`;
  await image.decode();
  const surface = document.createElement("canvas"); surface.width = 400 * dpr; surface.height = 300 * dpr;
  const context = surface.getContext("2d")!;
  context.fillStyle = "white"; context.fillRect(0, 0, surface.width, surface.height);
  context.drawImage(image, 0, 0, surface.width, surface.height);
  return surface.toDataURL();
}
window.d3PathProof = {
  async render(name: PathFixture, dpr = 1) {
    root.render(null); await settle();
    renderer.setPixelRatio(dpr);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "400"); svg.setAttribute("height", "300");
    drawPathFixture(name, svg);
    root.render(<D3 key={`${name}:${dpr}`} width={400} height={300} draw={(svg) => drawPathFixture(name, svg)} />);
    await settle(); renderer.render(state!.scene, state!.camera);
    await renderer.backend.device.queue.onSubmittedWorkDone();
    return { actual: canvas.toDataURL(), expected: await reference(svg, dpr), width: canvas.width, height: canvas.height };
  },
  async update() {
    root.render(null); await settle(); renderer.setPixelRatio(1);
    let mark: GpuElement;
    root.render(<D3 key="retained-path" width={400} height={300} draw={(svg) => {
      mark = svg.ownerDocument.createElementNS(svg.namespaceURI, "path"); svg.appendChild(mark);
      mark.setAttribute("d", "M20 20H80V80H20Z"); mark.setAttribute("fill", "black");
    }} />);
    await settle(); renderer.render(state!.scene, state!.camera); await renderer.backend.device.queue.onSubmittedWorkDone();
    const initial = canvas.toDataURL(), textures = renderer.info.memory.textures;
    mark!.setAttribute("d", "M220 220H280V280H220Z");
    renderer.render(state!.scene, state!.camera); await renderer.backend.device.queue.onSubmittedWorkDone();
    const moved = canvas.toDataURL();
    mark!.setAttribute("fill", "none");
    renderer.render(state!.scene, state!.camera); await renderer.backend.device.queue.onSubmittedWorkDone();
    return { initial, moved, empty: canvas.toDataURL(), textures, afterTextures: renderer.info.memory.textures };
  },
  async dispose() {
    root.render(null); await settle(); renderer.render(state!.scene, state!.camera);
    return { textures: renderer.info.memory.textures, baselineTextures };
  },
};
window.d3PathReady = true;

declare global { interface Window { d3PathReady: boolean; d3PathProof: {
  render: (name: PathFixture, dpr?: number) => Promise<{ actual: string; expected: string; width: number; height: number }>;
  update: () => Promise<{ initial: string; moved: string; empty: string; textures: number; afterTextures: number }>;
  dispose: () => Promise<{ textures: number; baselineTextures: number }>;
} } }

window.d3PlacementProof = async (kind) => {
  const { placementProof } = await import("./placement-proof.ts");
  return placementProof(renderer, async () => { root.render(null); await new Promise((done) => setTimeout(done, 250)); }, kind);
};
