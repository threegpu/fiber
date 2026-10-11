import * as React from "react";
import * as THREE from "three/webgpu";
import { createRoot, type RootState } from "@react-three/fiber";
import { D3 } from "../src/D3";
import { GpuDocument } from "../src/gpu-document";
import { ownCanvasOutput } from "../../fiber/src/canvas-output";
// JavaScript preserves the published function byte-for-byte.
// @ts-expect-error Test-only JavaScript source fixture.
import { drawCloneLine } from "./clone-line-adapted.js";

const canvas = document.querySelector("canvas")!;
const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, alpha: true });
await renderer.init();
const root = createRoot(canvas); let state: RootState;
await root.configure({ gl: renderer, frameloop: "never", size: { width: 928, height: 500, top: 0, left: 0 }, dpr: 1, onCreated(next) {
  state = next; renderer.toneMapping = THREE.NoToneMapping;
  next.scene.background = new THREE.Color("white"); ownCanvasOutput(renderer, () => {});
} });
const settle = () => new Promise<void>((done) => setTimeout(done, 250));
window.d3CloneProof = {
  drawDocument() {
    const document = new GpuDocument();
    try {
      drawCloneLine(document.documentElement);
      const ticks = document.documentElement.children[1].querySelectorAll(".tick");
      return { ticks: ticks.length, lines: ticks.map((tick) => tick.querySelectorAll("line").map((line) => ({ x2: line.getAttribute("x2"), opacity: line.getAttribute("stroke-opacity") }))) };
    } catch (error) { return { error: String(error) }; }
  },
  async render(dpr: number) {
    root.render(null); await settle(); renderer.setPixelRatio(dpr);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"); drawCloneLine(svg);
    root.render(<React.Suspense fallback={null}><D3 width={928} height={500} draw={drawCloneLine} /></React.Suspense>);
    await settle(); await settle();
    renderer.render(state!.scene, state!.camera); await renderer.backend.device.queue.onSubmittedWorkDone();
    const image = new Image(); image.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(new XMLSerializer().serializeToString(svg))))}`; await image.decode();
    const surface = document.createElement("canvas"); surface.width = 928 * dpr; surface.height = 500 * dpr;
    const context = surface.getContext("2d")!; context.fillStyle = "white"; context.fillRect(0, 0, surface.width, surface.height); context.drawImage(image, 0, 0, surface.width, surface.height);
    return { actual: canvas.toDataURL(), expected: surface.toDataURL(), width: canvas.width, height: canvas.height };
  },
  async dispose() { root.render(null); await settle(); renderer.dispose(); },
};
window.d3CloneReady = true;
declare global { interface Window { d3CloneReady: boolean; d3CloneProof: {
  drawDocument(): { ticks?: number; lines?: { x2: string | null; opacity: string | null }[][]; error?: string };
  render(dpr: number): Promise<{ actual: string; expected: string; width: number; height: number }>;
  dispose(): Promise<void>;
} } }
