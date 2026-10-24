import * as React from "react";
import { createRoot } from "react-dom/client";
import { useFrame, useThree } from "@react-three/fiber";
import { WebGPUBackend, WebGPURenderer, type Mesh } from "three/webgpu";
import { Canvas } from "../src/Canvas.web";

const variant = new URLSearchParams(location.search).get("variant");
const scroll = document.createElement("div");
scroll.id = "anchor-scroll";
scroll.style.cssText = "position:absolute;inset:0;overflow:auto";
scroll.innerHTML = `<div style="height:2200px;position:relative">
  <div id="anchor" style="position:absolute;left:150px;top:450px;width:600px;height:300px">
    <div style="position:absolute;left:50px;top:0;width:180px;height:1px;background:#00ffff;z-index:2"></div>
  </div>
</div>`;
document.body.append(scroll);
const anchor = document.querySelector<HTMLElement>("#anchor")!;
const inflow = variant === "inflow";
let top = 0;
if (!inflow) {
  top = anchor.getBoundingClientRect().top;
  scroll.addEventListener("scroll", () => { top = anchor.getBoundingClientRect().top; }, { passive: true });
}
const host = document.createElement("div");
host.style.cssText = `position:${inflow ? "absolute" : "fixed"};inset:0;pointer-events:none`;
(inflow ? anchor : document.body).append(host);

function Fiducial() {
  const mesh = React.useRef<Mesh>(null!);
  const size = useThree((state) => state.size);
  useFrame(() => {
    if (!inflow) mesh.current.position.y = size.height / 2 - top - 0.5;
    window.anchorFrames = (window.anchorFrames ?? 0) + 1;
  });
  return <mesh ref={mesh} position={[70, size.height / 2 - 0.5, 0]}>
    <planeGeometry args={[200, 1]} />
    <meshBasicMaterial color="#ff00ff" toneMapped={false} />
  </mesh>;
}

createRoot(host).render(<Canvas
  style={{ pointerEvents: "none" }}
  orthographic camera={{ position: [0, 0, 10], near: 0.1, far: 100 }} dpr={1} flat
  gl={async (props) => {
    if (!(props.canvas instanceof HTMLCanvasElement)) throw new Error("Expected a DOM canvas");
    const renderer = new WebGPURenderer({ canvas: props.canvas, antialias: false, alpha: true });
    await renderer.init();
    if (!(renderer.backend instanceof WebGPUBackend)) throw new Error("Expected WebGPU");
    return renderer;
  }}
><Fiducial /></Canvas>);

declare global { interface Window { anchorFrames?: number } }
