// Isolated diagnoses only; these draws are never product/twin fixtures.
import * as React from "react";
import * as THREE from "three/webgpu";
import { createRoot } from "@react-three/fiber";
import { D3 } from "../src/D3";
import { ownCanvasOutput } from "../../fiber/src/canvas-output";
import { select } from "d3-selection";
import fontUrl from "./fonts/Roboto-Regular.ttf?url";

const query = new URLSearchParams(location.search);
const name = query.get("case") ?? "axis-path";
const target = query.get("target") ?? "svg";
const host = document.querySelector("#capture")!;
const logicalHeight = name === "root-layout" ? 600 : 500;
const cssHeight = 400 * logicalHeight / 928;
function draw(root: Element) {
  const svg = select(root);
  if (name === "axis-path") svg.append("path").attr("d", "M40.5,470.5H928.5").attr("fill", "none").attr("stroke", "black");
  if (name === "line-stroke") svg.append("line").attr("x1", 40.5).attr("x2", 928.5).attr("y1", 470.5).attr("y2", 470.5).attr("stroke", "black");
  if (name === "text-default" || name === "text-roboto") svg.append("text").attr("x", 0).attr("y", 10).attr("font-size", 10).attr("font-family", name === "text-roboto" ? "D13Roboto" : "sans-serif").text("↑ Frequency (%)");
  if (name === "root-layout") svg.append("rect").attr("x", 40).attr("y", 25).attr("width", 20).attr("height", 20).attr("fill", "black");
  if (name === "missing-glyph") svg.append("text").attr("x", 40).attr("y", 100).attr("font-size", 20).text("→");
}
if (target === "svg") {
  if (name === "text-roboto") {
    const font = new FontFace("D13Roboto", `url(${fontUrl})`); await font.load(); document.fonts.add(font);
  }
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", name === "root-layout" ? "400" : "928");
  svg.setAttribute("height", name === "root-layout" ? "300" : "500");
  svg.setAttribute("viewBox", `0 0 928 ${logicalHeight}`);
  svg.style.maxWidth = "100%"; svg.style.height = "auto";
  host.appendChild(svg); draw(svg);
} else {
  const canvas = document.createElement("canvas"); host.appendChild(canvas);
  canvas.style.width = "400px"; canvas.style.height = `${cssHeight}px`;
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, alpha: true }); await renderer.init();
  renderer.toneMapping = THREE.NoToneMapping;
  const root = createRoot(canvas);
  let state;
  await root.configure({ gl: renderer, frameloop: "never", size: { width: 400, height: cssHeight, top: 0, left: 0 }, dpr: 1, onCreated(next) {
    state = next; state.scene.background = new THREE.Color("white"); ownCanvasOutput(renderer, () => {});
  } });
  root.render(<React.Suspense fallback={null}><D3 width={928} height={logicalHeight} draw={draw} /></React.Suspense>);
  for (let i = 0; i < 8; i++) {
    await new Promise((done) => setTimeout(done, 100));
    try { renderer.render(state.scene, state.camera); }
    catch (error) { window.d13ReproError = String(error); break; }
  }
  await renderer.backend.device.queue.onSubmittedWorkDone();
}
window.d13ReproReady = true;
