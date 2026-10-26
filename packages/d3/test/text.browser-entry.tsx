import * as React from "react";
import * as THREE from "three/webgpu";
import { createRoot, type RootState } from "@react-three/fiber";
import { D3 } from "../src/D3";
import { ownCanvasOutput } from "../../fiber/src/canvas-output";
import { drawTextFixture, drawTextPaint, type TextFixture } from "./text-fixtures";
import sourceFont from "./fonts/Roboto-Regular.ttf?url";
import type { GpuElement } from "../src/gpu-document";

const bytes = new Uint8Array(await (await fetch(sourceFont)).arrayBuffer());
const encoded = btoa(Array.from(bytes, (value) => String.fromCharCode(value)).join(""));
const canvas = document.querySelector("canvas")!;
const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, alpha: true }); await renderer.init();
const root = createRoot(canvas); let state: RootState;
await root.configure({ gl: renderer, frameloop: "never", size: { width: 400, height: 300, top: 0, left: 0 }, dpr: 1, onCreated(next) {
  state = next; renderer.toneMapping = THREE.NoToneMapping; next.scene.background = new THREE.Color("white"); ownCanvasOutput(renderer, () => {});
} });
const settle = () => new Promise<void>((done) => setTimeout(done, 200));
async function frame() { renderer.render(state!.scene, state!.camera); await renderer.backend.device.queue.onSubmittedWorkDone(); return canvas.toDataURL(); }
async function reference(draw: (svg: SVGSVGElement) => void, dpr: number) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"); svg.setAttribute("width", "400"); svg.setAttribute("height", "300");
  const style = document.createElementNS(svg.namespaceURI, "style"); style.textContent = `@font-face{font-family:D3Proof;src:url(data:font/ttf;base64,${encoded})}`; svg.appendChild(style);
  draw(svg);
  const image = new Image(); image.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(new XMLSerializer().serializeToString(svg))))}`; await image.decode();
  const surface = document.createElement("canvas"); surface.width = 400 * dpr; surface.height = 300 * dpr;
  const context = surface.getContext("2d")!; context.fillStyle = "white"; context.fillRect(0, 0, surface.width, surface.height); context.drawImage(image, 0, 0, surface.width, surface.height);
  return surface.toDataURL();
}
root.render(null); await settle(); await frame(); const baselineTextures = renderer.info.memory.textures;
window.d3TextProof = {
  async render(name: TextFixture, dpr = 1) {
    root.render(null); await settle(); renderer.setPixelRatio(dpr);
    root.render(<React.Suspense fallback={null}><D3 key={`${name}:${dpr}`} width={400} height={300} draw={(svg) => drawTextFixture(name, svg)} /></React.Suspense>);
    await settle(); await settle(); return { actual: await frame(), expected: await reference((svg) => drawTextFixture(name, svg), dpr), width: canvas.width, height: canvas.height };
  },
  async paint(dpr: number) {
    root.render(null); await settle(); renderer.setPixelRatio(dpr);
    root.render(<React.Suspense fallback={null}><D3 key={`paint:${dpr}`} width={400} height={300} draw={drawTextPaint} /></React.Suspense>);
    await settle(); await settle(); return { actual: await frame(), expected: await reference(drawTextPaint, dpr), width: canvas.width };
  },
  async update() {
    root.render(null); await settle(); renderer.setPixelRatio(1); let mark: GpuElement;
    root.render(<React.Suspense fallback={null}><D3 key="update" width={400} height={300} draw={(svg) => {
      svg.setAttribute("font-size", 24); mark = svg.ownerDocument.createElement("text"); svg.appendChild(mark); mark.setAttribute("x", 100); mark.setAttribute("y", 100); mark.textContent = "123";
    }} /></React.Suspense>); await settle(); await settle();
    const initial = await frame(), textures = renderer.info.memory.textures;
    mark!.setAttribute("x", 240); mark!.textContent = "4567"; const moved = await frame();
    mark!.textContent = ""; const empty = await frame();
    return { initial, moved, empty, textures, afterTextures: renderer.info.memory.textures };
  },
  async dispose() { root.render(null); await settle(); await frame(); return { textures: renderer.info.memory.textures, baselineTextures }; },
};
window.d3TextReady = true;
declare global { interface Window { d3TextReady: boolean; d3TextProof: {
  render(name: TextFixture, dpr?: number): Promise<{ actual: string; expected: string; width: number; height: number }>;
  paint(dpr: number): Promise<{ actual: string; expected: string; width: number }>;
  update(): Promise<{ initial: string; moved: string; empty: string; textures: number; afterTextures: number }>;
  dispose(): Promise<{ textures: number; baselineTextures: number }>;
} } }

window.d3PlacementProof = async (kind) => {
  const { placementProof } = await import("./placement-proof.ts");
  return placementProof(renderer, async () => { root.render(null); await new Promise((done) => setTimeout(done, 250)); }, kind);
};
