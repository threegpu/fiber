import { Canvas } from "@threegpu/fiber";
import { D3, cameraTransform, orbit, select, type GpuElement } from "@threegpu/d3";
import { Platform, useWindowDimensions } from "react-native";
import { drawBarGrid } from "../lib/d3-bar-grid";
import { fixedSizeCanvas } from "../lib/fixed-size-canvas";

function draw(root: GpuElement) {
  const svg = select(root as unknown as Element);
  const { layout } = drawBarGrid(root, { width: 928, height: 500 });
  let lastOpen = 0, orbitEvents = 0;
  svg.call(orbit().snap(true).on("orbit", (e) => {
    layout(e.camera.open);
    lastOpen = e.camera.open;
    orbitEvents++;
  }));
  if (Platform.OS === "web") {
    Object.defineProperty(window, "__d3BarGrid", { configurable: true, get: () => {
      const { rx, ry, rz } = cameraTransform(root);
      const rects = svg.selectAll<Element, unknown>("rect").nodes();
      return Object.freeze({ camera: Object.freeze({ rx, ry, rz }), lastOpen, orbitEvents,
        rectCount: rects.length, y: Number(rects[12].getAttribute("y")),
        // January in each region, in series order: North, East, South, West.
        rows: [0, 12, 24, 36].map((i) => ({ z: Number(rects[i].getAttribute("z")), depth: Number(rects[i].getAttribute("depth")) })) });
    } });
    return () => { delete (window as { __d3BarGrid?: unknown }).__d3BarGrid; };
  }
}

export default function BarGridScene() {
  const width = Math.min(useWindowDimensions().width, 928);
  return (
    <Canvas flat style={{ ...fixedSizeCanvas, width, height: width * 500 / 928, backgroundColor: "white" }}>
      <color attach="background" args={["white"]} />
      <D3 width={928} height={500} draw={draw} />
    </Canvas>
  );
}
