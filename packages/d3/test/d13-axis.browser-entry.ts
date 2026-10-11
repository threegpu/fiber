// Dedicated D13-C diagnosis: identical nominal SVG/GPU 400×300 viewports.
import * as THREE from "three/webgpu";
import { ownCanvasOutput } from "../../fiber/src/canvas-output";
import { GpuDocument } from "../src/gpu-document";
import { ShapeBatch } from "../src/shape-batch";
import { ShapeRenderer } from "../src/shape-renderer";

const query = new URLSearchParams(location.search);
const name = query.get("case") ?? "domain";
const target = query.get("target") ?? "svg";
const width = name === "aligned-control" ? 400 : 928;
const height = name === "aligned-control" ? 300 : 696;
const paths: Record<string, string> = {
  domain: "M40.5,470.5H928.5",
  vertical: "M40.5,25.5V470.5",
  ticks: "M40.5,470.5v6M100.5,470.5v6M200.5,470.5v6M400.5,470.5v6M600.5,470.5v6M800.5,470.5v6",
  "aligned-control": "M40.5,70.5H360.5M40.5,70.5V270.5",
};
const host = document.querySelector("#capture")!;
function draw(root: Element) {
  const path = root.ownerDocument.createElementNS(root.namespaceURI, "path");
  path.setAttribute("d", paths[name]); path.setAttribute("fill", "none");
  path.setAttribute("stroke", "black"); path.setAttribute("stroke-width", "1");
  root.appendChild(path);
}
if (target === "svg") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", "400"); svg.setAttribute("height", "300");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  host.appendChild(svg); draw(svg);
} else {
  const canvas = document.createElement("canvas"); host.appendChild(canvas);
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, alpha: true });
  await renderer.init(); renderer.setPixelRatio(1); renderer.setSize(400, 300);
  renderer.toneMapping = THREE.NoToneMapping;
  const output = ownCanvasOutput(renderer, () => {});
  const root = new GpuDocument().documentElement; draw(root as unknown as Element);
  const batch = new ShapeBatch(root);
  output.register({ order: 0, create(context) {
    const shapes = context.own(new ShapeRenderer(batch, width, height, context));
    return { compose: (input) => shapes.compose(input) };
  } });
  const scene = new THREE.Scene(); scene.background = new THREE.Color("white");
  renderer.render(scene, new THREE.PerspectiveCamera());
  await renderer.backend.device.queue.onSubmittedWorkDone();
}
const element = host.querySelector("svg,canvas")!;
const rect = element.getBoundingClientRect();
window.d13AxisDimensions = { width: rect.width, height: rect.height, logicalWidth: width, logicalHeight: height };
window.d13AxisReady = true;
