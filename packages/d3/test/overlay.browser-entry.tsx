import * as React from "react";
import * as THREE from "three/webgpu";
import { createRoot, type RootState } from "@react-three/fiber";
import { select } from "d3-selection";
import { D3 } from "../src/D3";
import type { GpuElement } from "../src/gpu-document";
import { ownCanvasOutput, type CanvasOutput } from "../../fiber/src/canvas-output";
import { createEffectsPipelineGraph } from "../../fiber/src/effects-graph";
import { vec4, texture, screenUV } from "three/tsl";

const canvas = document.querySelector("canvas")!;
const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, alpha: true });
await renderer.init();
let lastComposition: THREE.RenderTarget | undefined;
let scopedTargets: string[] | undefined;
const originalRender = renderer.render;
renderer.render = function (object, camera) {
  if (scopedTargets && renderer.getRenderTarget()) scopedTargets.push(renderer.getRenderTarget()!.texture.uuid);
  if ((object as THREE.QuadMesh).isQuadMesh && (object as THREE.QuadMesh).material.name === "Canvas overlay composition") lastComposition = renderer.getRenderTarget()!;
  return originalRender.call(renderer, object, camera);
};
const root = createRoot(canvas);
let presents = 0;
let state: RootState;
let output: CanvasOutput;
await root.configure({
  gl: renderer,
  frameloop: "never",
  size: { width: 160, height: 120, top: 0, left: 0 },
  dpr: 1,
  onCreated: (next) => {
    state = next;
    next.scene.background = new THREE.Color(0);
    output = ownCanvasOutput(renderer, () => { presents++; });
  },
});
const tick = () => new Promise<void>((done) => setTimeout(done, 20));
async function rawPixels(target: THREE.RenderTarget) {
  const data = await renderer.readRenderTargetPixelsAsync(target, 0, 0, canvas.width, canvas.height);
  // Three's public readback includes WebGPU's 256-byte row padding.
  const stride = Math.ceil(canvas.width * 4 * data.BYTES_PER_ELEMENT / 256) * 256 / data.BYTES_PER_ELEMENT;
  const pixels: number[] = [];
  for (let row = 0; row < canvas.height; row++) for (let column = 0; column < canvas.width * 4; column++) pixels.push(data[row * stride + column]);
  return pixels;
}
root.render(null);
for (let i = 0; i < 8; i++) await tick();
renderer.render(state!.scene, state!.camera);
const baselineTextures = renderer.info.memory.textures;
const sceneCamera = state!.camera;
const backgrounds = new THREE.Scene();
const backgroundCamera = new THREE.OrthographicCamera(-80, 80, 60, -60, 0.1, 100);
backgroundCamera.position.z = 10;
const patches = ["#123456", "#c86432", "#37ad82", "#8b42cc"].map((color, index) => {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(80, 60), new THREE.MeshBasicNodeMaterial({ color, toneMapped: false }));
  mesh.position.set(index % 2 ? 40 : -40, index < 2 ? 30 : -30, 0);
  backgrounds.add(mesh);
  return mesh;
});

function strictDraw(svg: Element | GpuElement, mode: string, mutation = "") {
  const top = select(svg as unknown as Element);
  const opacity = (name: string, value: number) => mutation === name ? 1 : value;
  if (mode.startsWith("controlled:")) {
    let group = top;
    for (let i = 0; i < Number(mode.split(":")[1]); i++) group = group.append("g").attr("opacity", opacity("group", 0.5));
    group.append("rect").attr("x", 16).attr("y", 16).attr("width", 48).attr("height", 36).attr("fill", "black");
    group.append("rect").attr("x", 88).attr("y", 16).attr("width", 48).attr("height", 36).attr("fill", "red");
    return;
  }
  const root = top.append("g").attr("transform", "translate(8 5)");
  if (mode === "group" || mode === "nested") root.attr("opacity", opacity("group", 0.5));
  const group = mode === "nested" ? root.append("g").attr("opacity", opacity("nested", 0.5)) : root;
  group.append("rect").attr("x", 8).attr("y", 10).attr("width", 72).attr("height", 38).attr("fill", "#4682b4")
    .attr("fill-opacity", 0.5).attr("stroke", "#c86432").attr("stroke-opacity", 0.5).attr("stroke-width", 8)
    .attr("opacity", mode === "element" ? opacity("element", 0.5) : 1);
  group.append("rect").attr("x", 55).attr("y", 25).attr("width", 74).attr("height", 53).attr("fill", "#8b42cc")
    .attr("fill-opacity", 0.5).attr("opacity", mode === "element" ? opacity("element", 0.5) : 1);
  group.append("circle").attr("cx", 36).attr("cy", 84).attr("r", 17).attr("fill", "black")
    .attr("opacity", mode === "element" ? opacity("element", 0.5) : 1);
  group.append("ellipse").attr("cx", 111).attr("cy", 93).attr("rx", 23).attr("ry", 9).attr("fill", "white");
}

async function reference(baseline: string | undefined, mode: string, dpr: number, customSvg?: Element) {
  const svg = customSvg ?? document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", "160"); svg.setAttribute("height", "120");
  if (!customSvg) strictDraw(svg, mode);
  const surface = document.createElement("canvas");
  surface.width = 160 * dpr; surface.height = 120 * dpr;
  const context = surface.getContext("2d")!;
  const sources = baseline ? [baseline] : [];
  sources.push(`data:image/svg+xml;base64,${btoa(new XMLSerializer().serializeToString(svg))}`);
  for (const source of sources) {
    const image = new Image(); image.src = source; await image.decode();
    context.drawImage(image, 0, 0, surface.width, surface.height);
  }
  return surface.toDataURL();
}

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
  async rectStroke(radii: string, dpr = 1) {
    root.render(null);
    for (let i = 0; i < 8; i++) await tick();
    renderer.setPixelRatio(dpr);
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.setClearColor(0, 1);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const build = (node: Element | GpuElement) => {
      const rect = select(node as Element).append("rect")
        .attr("x", 40).attr("y", 40).attr("width", 60).attr("height", 40)
        .attr("fill", "none").attr("stroke", "red").attr("stroke-width", radii === "rounded" ? 4 : 20);
      if (radii === "zero") rect.attr("rx", 0).attr("ry", 0);
      if (radii === "zero-rx") rect.attr("rx", 0).attr("ry", 8);
      if (radii === "zero-ry") rect.attr("rx", 12).attr("ry", 0);
      if (radii === "rounded") rect.attr("rx", 16).attr("ry", 8);
    };
    build(svg);
    renderer.render(state!.scene, state!.camera);
    const baseline = canvas.toDataURL();
    root.render(<D3 key={`rect-stroke:${radii}:${dpr}`} width={160} height={120} draw={build} />);
    for (let i = 0; i < 8; i++) await tick();
    renderer.render(state!.scene, state!.camera);
    await renderer.backend.device.queue.onSubmittedWorkDone();
    return { actual: canvas.toDataURL(), expected: await reference(baseline, "", dpr, svg), width: canvas.width, height: canvas.height };
  },
  async clearReuse() {
    root.render(null);
    for (let i = 0; i < 8; i++) await tick();
    renderer.setPixelRatio(1);
    renderer.toneMapping = THREE.NoToneMapping;
    backgrounds.background = new THREE.Color("white");
    for (const patch of patches) patch.visible = false;
    const saved = { auto: renderer.autoClear, color: renderer.autoClearColor, depth: renderer.autoClearDepth, stencil: renderer.autoClearStencil, clear: renderer.getClearColor(new THREE.Color()), alpha: renderer.getClearAlpha() };
    // Canvas retains its completed scene only while an overlay is registered
    // (plain Three keeps nothing across presented frames). So the baseline and
    // the retained scene both come from explicit full-clear frames, never from
    // whatever an earlier, unpresented swapchain texture happened to hold.
    renderer.autoClear = true;
    renderer.autoClearColor = true;
    renderer.autoClearDepth = false;
    renderer.autoClearStencil = false;
    renderer.setClearColor("#37ad82", 0.7);
    const flags = () => JSON.stringify([renderer.autoClear, renderer.autoClearColor, renderer.autoClearDepth, renderer.autoClearStencil, renderer.getClearColor(new THREE.Color()).toArray(), renderer.getClearAlpha()]);
    let before = "";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const build = (node: Element | GpuElement) => {
      const group = select(node as Element).append("g").attr("opacity", 0.5).append("g").attr("opacity", 0.5);
      return [group.append("rect").attr("x", 16).attr("y", 16).attr("width", 48).attr("height", 36).attr("fill", "black").node()!, group.append("rect").attr("x", 88).attr("y", 16).attr("width", 48).attr("height", 36).attr("fill", "red").node()!];
    };
    const dom = build(svg);
    let gpu: Element[];
    const rows = [];
    try {
      renderer.render(backgrounds, backgroundCamera);
      const baseline = canvas.toDataURL();
      root.render(<D3 key="clear-reuse" width={160} height={120} draw={(node) => { gpu = build(node); }} />);
      for (let i = 0; i < 8; i++) await tick();
      // Fill the retained scene with the baseline. From here on the scene
      // loads it instead of clearing color, and overlays must not leak in.
      renderer.render(backgrounds, backgroundCamera);
      renderer.autoClearColor = false;
      before = flags();
      for (const stage of ["initial", "moved", "empty", "empty-again"]) {
        if (stage === "moved") for (const node of [dom[0], gpu![0]]) node.setAttribute("y", "68");
        if (stage === "empty") for (const node of [...dom, ...gpu!]) node.setAttribute("fill-opacity", "0");
        scopedTargets = [];
        renderer.render(backgrounds, backgroundCamera);
        const targets = scopedTargets;
        scopedTargets = undefined;
        await renderer.backend.device.queue.onSubmittedWorkDone();
        if (flags() !== before) throw new Error("Overlay draw changed caller clear settings");
        rows.push({ stage, targets, actual: canvas.toDataURL(), expected: await reference(baseline, "", 1, svg) });
      }
      return rows;
    } finally {
      scopedTargets = undefined;
      renderer.autoClear = saved.auto;
      renderer.autoClearColor = saved.color;
      renderer.autoClearDepth = saved.depth;
      renderer.autoClearStencil = saved.stencil;
      renderer.setClearColor(saved.clear, saved.alpha);
    }
  },
  async strict(mode: string, background: string, dpr = 1, mutation = "", effects = false) {
    root.render(null);
    for (let i = 0; i < 8; i++) await tick();
    renderer.setPixelRatio(dpr);
    renderer.toneMapping = mode.startsWith("controlled:") ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
    backgrounds.background = background === "mixed" || background === "transparent" ? null : new THREE.Color(background);
    for (const patch of patches) patch.visible = background === "mixed";
    renderer.setClearColor(0, background === "transparent" ? 0 : 1);
    if (background === "transparent") backgrounds.background = null;
    const graph = effects ? createEffectsPipelineGraph(renderer, backgrounds, backgroundCamera, undefined, { enabled: true, strength: 0.3, radius: 0.4, threshold: 0.7 }) : undefined;
    const render = () => graph ? graph.pipeline.render() : renderer.render(backgrounds, backgroundCamera);
    render();
    await renderer.backend.device.queue.onSubmittedWorkDone();
    const baseline = canvas.toDataURL();
    root.render(<D3 key={`strict:${mode}:${background}:${mutation}:${dpr}`} width={160} height={120} draw={(svg) => strictDraw(svg, mode, mutation)} />);
    for (let i = 0; i < 8; i++) await tick();
    const start = presents;
    render();
    await renderer.backend.device.queue.onSubmittedWorkDone();
    const actual = canvas.toDataURL();
    const rawActual = await rawPixels(lastComposition!);
    // Canvas keeps a completed image only while an overlay is registered.
    // This frame's image is the overlay's own input: the same scene as the
    // baseline frame, completed before any overlay ran.
    const rawBaseline = await rawPixels(output!.image!);
    const expected = await reference(baseline, mode, dpr);
    graph?.dispose();
    return { actual, expected, baseline, rawActual, rawBaseline, presents: presents - start, width: canvas.width, height: canvas.height };
  },
  async quantization() {
    root.render(null);
    for (let i = 0; i < 8; i++) await tick();
    renderer.setPixelRatio(1);
    const destination = [251, 16, 20, 255];
    const first = [17.5, 32.5, 45, 64];
    const second = [35, 16.5, 51, 64];
    let target: THREE.RenderTarget;
    const stop = output.register({ order: 0, create(context) {
      target = context.createTarget();
      const scene = new THREE.Scene();
      const geometry = context.own(new THREE.PlaneGeometry(160, 120));
      for (const [index, pixel] of [destination, first, second].entries()) {
        const material = context.own(new THREE.NodeMaterial());
        material.fragmentNode = vec4(...pixel.map((value) => value / 255) as [number, number, number, number]);
        material.depthTest = false; material.depthWrite = false;
        material.transparent = index !== 0;
        material.blending = index === 0 ? THREE.NoBlending : THREE.CustomBlending;
        material.blendSrc = THREE.OneFactor; material.blendDst = THREE.OneMinusSrcAlphaFactor;
        material.blendSrcAlpha = THREE.OneFactor; material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
        const mesh = new THREE.Mesh(geometry, material); mesh.renderOrder = index;
        scene.add(mesh);
      }
      return { compose() { context.render(scene, backgroundCamera, target); return texture(target.texture, screenUV); } };
    } });
    renderer.render(backgrounds, backgroundCamera);
    const raw = await rawPixels(target!);
    stop();
    return { destination, first, second, gpu: raw.slice(0, 4) };
  },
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
  async dispose(final = true) {
    const activeTextures = renderer.info.memory.textures;
    root.render(null);
    for (let i = 0; i < 8; i++) await tick();
    renderer.render(state!.scene, state!.camera);
    const textures = renderer.info.memory.textures;
    if (final) { root.unmount(); renderer.dispose(); }
    return { textures, baselineTextures, releasedTextures: activeTextures - textures };
  },
};
window.d3OverlayReady = true;

window.d3PlacementProof = async (kind) => {
  const { placementProof } = await import("./placement-proof.ts");
  return placementProof(renderer, async () => { root.render(null); await new Promise((done) => setTimeout(done, 250)); }, kind);
};
