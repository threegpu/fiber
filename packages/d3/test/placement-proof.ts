import * as THREE from "three/webgpu";
import { canvasOutputFor } from "../../fiber/src/canvas-output";
import { GpuDocument, type GpuElement } from "../src/gpu-document";
import { ShapeBatch } from "../src/shape-batch";
import { ShapeRenderer } from "../src/shape-renderer";
import data from "./fonts/Roboto-Regular.json";
import atlasUrl from "./fonts/Roboto-msdf.png?url";
import { configureTextAtlas } from "@threegpu/fiber/internal/text";

type Placement = { x: number; y: number; scale: number };
// Reuse each gate's renderer and Canvas output owner, never a second device.
export async function placementProof(renderer: THREE.WebGPURenderer, unmount: () => Promise<void>, kind: string) {
  await unmount();
  const width = 160, height = 120;
  renderer.setSize(width, height); renderer.setPixelRatio(1);
  renderer.toneMapping = THREE.NoToneMapping; renderer.setClearColor(0, 1);
  const scene = new THREE.Scene(); scene.background = new THREE.Color("#234567");
  const camera = new THREE.OrthographicCamera(-80, 80, 60, -60, 0.1, 100); camera.position.z = 10;
  const patch = new THREE.Mesh(new THREE.PlaneGeometry(80, 120), new THREE.MeshBasicNodeMaterial({ color: "#986432", toneMapped: false }));
  patch.position.x = 40; scene.add(patch);
  const atlas = await new THREE.TextureLoader().loadAsync(atlasUrl); configureTextAtlas(atlas);
  const font = { current: { font: { data, atlas: atlasUrl, negate: false }, atlas } };
  function build(baked?: Placement) {
    const root = new GpuDocument().documentElement;
    // A child group makes scale about top-left explicit (SVG root's origin is center).
    let parent = root;
    const add = (tag: string, attrs: Record<string, string | number>, text?: string) => {
      const mark = root.ownerDocument.createElement(tag);
      for (const [name, value] of Object.entries(attrs)) mark.setAttribute(name, value);
      if (text) mark.textContent = text;
      parent.appendChild(mark); return mark;
    };
    if (baked) parent = add("g", { transform: `translate(${baked.x} ${baked.y}) scale(${baked.scale})` });
    if (kind === "opacity") { parent = add("g", { opacity: 0.5 }); parent = add("g", { opacity: 0.5 }); }
    if (kind === "path") {
      add("path", { d: "M24 22L62 22L62 52L24 52Z", fill: "#cf4237", stroke: "#43ba81", "stroke-width": 3 });
      add("path", { d: "M28 70L64 60L74 80", fill: "none", stroke: "white", "stroke-width": 1 });
    } else if (kind === "text") {
      add("text", { x: 24, y: 52, "font-size": 24, fill: "white" }, "Text 123");
    } else {
      add("rect", { x: 24, y: 22, width: 36, height: 24, fill: "#cf4237" });
      add("circle", { cx: 58, cy: 56, r: 12, fill: "#43ba81" });
      add("rect", { x: 26, y: 78, width: 50, height: 1, fill: "white" });
    }
    return root;
  }
  async function capture(root: GpuElement, values: Placement[], placed: boolean, dpr: number) {
    renderer.setPixelRatio(dpr);
    const batch = new ShapeBatch(root), placement = { current: values[0] };
    const errors: unknown[] = [];
    const stop = canvasOutputFor(renderer)!.register({ order: 0, create(context) {
      const resource = context.own(new ShapeRenderer(batch, width, height, context, font, placed ? placement : undefined));
      return { compose: (input) => resource.compose(input) };
    } }, (error) => errors.push(error));
    try {
      const images: string[] = [];
      for (const value of values) {
        placement.current = value;
        renderer.render(scene, camera);
        await renderer.backend.device.queue.onSubmittedWorkDone();
        if (errors.length) throw errors[0];
        images.push(renderer.domElement.toDataURL());
      }
      return images;
    } finally { stop(); }
  }
  const values = [
    { x: 0, y: 0, scale: 1 }, { x: 13, y: 9, scale: 1 },
    { x: -7, y: -5, scale: 1 }, { x: 13.25, y: 9.5, scale: 1 },
    { x: 5, y: 4, scale: 1.25 }, { x: 9, y: 7, scale: 0.75 },
  ];
  const rows = [];
  try {
    for (const dpr of [1, 2]) {
      const actual = await capture(build(), values, true, dpr);
      for (const [index, value] of values.entries()) {
        const [expected] = await capture(build(value), [value], false, dpr);
        rows.push({ value, dpr, actual: actual[index], expected, unplaced: actual[0], width: width * dpr, height: height * dpr });
      }
    }
    return rows;
  } finally { atlas.dispose(); patch.geometry.dispose(); patch.material.dispose(); }
}
