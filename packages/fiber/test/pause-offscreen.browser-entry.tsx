// One web Canvas near the top of a tall page, so scrolling moves it out of view.
import * as React from "react";
import { createRoot } from "react-dom/client";
import { useFrame } from "@react-three/fiber";
import { Canvas } from "../src/Canvas.web";

const params = new URLSearchParams(location.search);
const frameloop = (params.get("frameloop") ?? "always") as "always" | "demand" | "never";
const state = { invalidate: null as null | (() => void), frames: 0 };

function Plane({ color }: { color: string }) {
  useFrame(() => { state.frames++; });
  return <mesh>
    <planeGeometry args={[160, 160]} />
    <meshBasicMaterial color={color} toneMapped={false} />
  </mesh>;
}
const host = document.createElement("div");
host.style.cssText = "position:absolute;left:20px;top:20px;width:200px;height:200px";
document.body.append(host);
const root = createRoot(host);
const draw = (color: string) => root.render(<React.StrictMode><Canvas
  pauseOffscreen frameloop={frameloop} flat dpr={1} orthographic
  camera={{ position: [0, 0, 10], near: 0.1, far: 100 }}
  onCreated={(s) => { state.invalidate = s.invalidate; }}
><Plane color={color} /></Canvas></React.StrictMode>);
draw("#ff0000");

const probe = {
  ready: () => state.invalidate !== null,
  frames: () => state.frames,
  // A change made while offscreen: new props, and the invalidate a demand app would call.
  recolor: (color: string) => { draw(color); setTimeout(() => state.invalidate?.(), 50); },
  unmount: () => root.unmount(),
};
window.pauseProbe = probe;
declare global { interface Window { pauseProbe: typeof probe } }
