import * as React from "react";
import * as THREE from "three/webgpu";
import { createRoot, type RootState } from "@react-three/fiber";
import { select } from "d3-selection";
import { D3 } from "../src/D3";
import type { GpuElement } from "../src/gpu-document";
import { ownCanvasOutput } from "../../fiber/src/canvas-output";

const canvas = document.querySelector("canvas")!;
const renderer = new THREE.WebGPURenderer({ canvas, antialias: false });
await renderer.init();
const root = createRoot(canvas);
let presents = 0;
let state: RootState;
await root.configure({
  gl: renderer,
  frameloop: "never",
  size: { width: 160, height: 120, top: 0, left: 0 },
  dpr: 1,
  onCreated: (next) => {
    state = next;
    next.scene.background = new THREE.Color(0);
    ownCanvasOutput(renderer, () => { presents++; });
  },
});
const tick = () => new Promise<void>((done) => setTimeout(done, 20));
root.render(null);
for (let i = 0; i < 8; i++) await tick();
renderer.render(state!.scene, state!.camera);
const baselineTextures = renderer.info.memory.textures;
const sceneCamera = state!.camera;

function draw(svg: GpuElement, depth: number, mutation: string) {
  const top = select(svg as unknown as Element);
  if (mutation !== "root") top.attr("transform", "translate(10 8)");
  let group = top;
  for (let i = 0; i < depth; i++) group = group.append("g").attr("opacity", mutation === "opacity" ? 1 : 0.5);
  group.append("circle").attr("cx", 30).attr("cy", 24).attr("r", 16).attr("fill", "white");
  group.append("ellipse").attr("cx", 57).attr("cy", 28).attr("rx", 24).attr("ry", 10).attr("fill", "red");
  group.append("rect").attr("x", 66).attr("y", 21).attr("width", 38).attr("height", 28).attr("rx", mutation === "corner" ? 0 : 9).attr("fill", "blue").attr("stroke", "red").attr("stroke-width", 6);
  if (mutation === "order") {
    const children = Array.from(group.node()!.children);
    for (const child of children.reverse()) group.node()!.appendChild(child);
  }
  if (mutation === "paint") group.select("rect").attr("stroke", "white");
  return svg;
}

window.d3OverlayProof = {
  async render(depth: number, mutation = "", dpr = 1) {
    let svg: GpuElement | undefined;
    root.render(<React.StrictMode><D3 key={`${depth}:${mutation}`} width={160} height={120} draw={(node) => { svg = draw(node, depth, mutation); }} /></React.StrictMode>);
    for (let i = 0; i < 8; i++) await tick();
    const camera = state!.camera;
    renderer.setPixelRatio(dpr);
    const start = presents;
    renderer.render(state!.scene, camera);
    await renderer.backend.device.queue.onSubmittedWorkDone();
    return { image: canvas.toDataURL(), width: canvas.width, height: canvas.height, presents: presents - start, cameraPreserved: state!.camera === sceneCamera, svgReady: !!svg };
  },
  async update() {
    let circle: GpuElement | undefined;
    root.render(<D3 key="update" width={160} height={120} draw={(svg) => { circle = draw(svg, 3, "").children[0].children[0].children[0].children[0]; }} />);
    for (let i = 0; i < 8; i++) await tick();
    renderer.setPixelRatio(1);
    renderer.render(state!.scene, state!.camera);
    const first = canvas.toDataURL();
    circle!.setAttribute("cy", 68);
    renderer.render(state!.scene, state!.camera);
    return { first, second: canvas.toDataURL() };
  },
  async dispose() {
    const activeTextures = renderer.info.memory.textures;
    root.render(null);
    for (let i = 0; i < 8; i++) await tick();
    renderer.render(state!.scene, state!.camera);
    const textures = renderer.info.memory.textures;
    root.unmount();
    renderer.dispose();
    return { textures, baselineTextures, releasedTextures: activeTextures - textures };
  },
};
window.d3OverlayReady = true;
