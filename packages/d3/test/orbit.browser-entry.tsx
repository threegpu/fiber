import * as React from "react";
import * as THREE from "three/webgpu";
import { createRoot, type RootState } from "@react-three/fiber";
import { select } from "d3-selection";
import "d3-transition";
import { D3 } from "../src/D3";
import { orbit, type OrbitEvent } from "../src/orbit";
import { cameraIdentity } from "../src/camera";
import { ownCanvasOutput } from "../../fiber/src/canvas-output";

const canvas = document.querySelector("canvas")!;
const renderer = new THREE.WebGPURenderer({ canvas, antialias: false });
await renderer.init();
const root = createRoot(canvas);
let state: RootState, frames = 0;
await root.configure({ gl: renderer, frameloop: "always", size: { width: 400, height: 300, top: 0, left: 0 }, dpr: 1,
  onCreated(next) { state = next; state.scene.background = new THREE.Color("white"); ownCanvasOutput(renderer, () => { frames++; }); } });
root.render(<D3 width={400} height={300} draw={(node) => {
  const svg = select(node as unknown as Element), events: { type: string; camera: OrbitEvent["camera"] }[] = [];
  const behavior = orbit().on("start.proof orbit.proof end.proof", (e) => events.push({ type: e.type, camera: e.camera }));
  svg.call(behavior);
  svg.append("rect").attr("x", 100).attr("y", 100).attr("width", 200).attr("height", 100).attr("depth", 20).attr("fill", "steelblue");
  Object.assign(window, { orbitProof: {
    get camera() { return node.__camera ?? cameraIdentity; }, events,
    get bound() { return !!node.ownerDocument.__input; },
    reset(snap = false) { behavior.snap(snap); svg.call(behavior.transform, cameraIdentity); events.length = 0; },
    contextPrevented: false,
    get frames() { return frames; },
    demand() { state.setFrameloop("demand"); },
  } });
}} />);
document.addEventListener("contextmenu", (event) => { (window as any).orbitProof.contextPrevented = event.defaultPrevented; });
