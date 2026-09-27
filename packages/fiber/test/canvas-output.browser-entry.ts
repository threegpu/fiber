import * as THREE from "three/webgpu";
import { ownCanvasOutput } from "../src/canvas-output";
import { createEffectsPipelineGraph } from "../src/effects-graph";

const canvas = document.querySelector("canvas")!;
const renderer = new THREE.WebGPURenderer({
  canvas,
  antialias: true,
  outputType:
    new URLSearchParams(location.search).get("format") === "byte"
      ? undefined
      : THREE.HalfFloatType,
});
await renderer.init();
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.AgXToneMapping;
renderer.setSize(160, 120);
const scene = new THREE.Scene();
scene.background = new THREE.Color("#42566b");
const camera = new THREE.PerspectiveCamera(45, 4 / 3, 0.1, 100);
camera.position.z = 5;
scene.add(new THREE.AmbientLight(0xffffff, 0.8));
const light = new THREE.DirectionalLight(0xffffff, 3);
light.position.set(2, 3, 4);
scene.add(light);
const geometry = new THREE.TorusKnotGeometry(0.8, 0.25, 96, 16);
const material = new THREE.MeshStandardNodeMaterial({
  color: "#b536c0",
  roughness: 0.4,
  metalness: 0.3,
});
const mesh = new THREE.Mesh(geometry, material);
mesh.rotation.set(0.3, 0.6, -0.2);
scene.add(mesh);
const translucent = new THREE.Mesh(
  new THREE.PlaneGeometry(0.8, 1.1),
  new THREE.MeshBasicNodeMaterial({
    color: "#ff8020",
    opacity: 0.4,
    transparent: true,
  }),
);
translucent.position.set(-0.8, -0.1, 1.2);
scene.add(translucent);
let owner: ReturnType<typeof ownCanvasOutput> | undefined;
let presents = 0;
let framePresentStart = 0;
let graph: ReturnType<typeof createEffectsPipelineGraph> | undefined;
const events: string[] = [];
const originalRender = renderer.render;
renderer.render = function (...args) {
  events.push(
    renderer.getRenderTarget() !== null
      ? "offscreen"
      : renderer.getOutputRenderTarget() !== null
        ? "capture"
        : "screen",
  );
  return originalRender.apply(renderer, args);
};
const instrumentedRender = renderer.render;

function state() {
  return JSON.stringify({
    target: renderer.getRenderTarget()?.texture.uuid ?? null,
    output: renderer.getOutputRenderTarget()?.texture.uuid ?? null,
    viewport: renderer.getViewport(new THREE.Vector4()).toArray(),
    scissor: renderer.getScissor(new THREE.Vector4()).toArray(),
    scissorTest: renderer.getScissorTest(),
    tone: renderer.toneMapping,
    exposure: renderer.toneMappingExposure,
    color: renderer.outputColorSpace,
    clear: renderer.autoClear,
    xr: renderer.xr.enabled,
    cube: renderer.getActiveCubeFace(),
    mip: renderer.getActiveMipmapLevel(),
    pixelRatio: renderer.getPixelRatio(),
  });
}
const tick = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );

(window as any).canvasProof = {
  async render(options: {
    composed: boolean;
    effect?: boolean;
    flat?: boolean;
    transparent?: boolean;
    width?: number;
    height?: number;
    dpr?: number;
    partial?: boolean;
  }) {
    owner?.dispose();
    graph?.dispose();
    renderer.setPixelRatio(options.dpr ?? 1);
    renderer.setSize(options.width ?? 160, options.height ?? 120);
    renderer.setViewport(0, 0, options.width ?? 160, options.height ?? 120);
    renderer.setScissor(0, 0, options.width ?? 160, options.height ?? 120);
    renderer.setScissorTest(false);
    renderer.autoClear = true;
    renderer.toneMapping = options.flat
      ? THREE.NoToneMapping
      : THREE.AgXToneMapping;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor("#234b70", 0);
    scene.background = options.transparent ? null : new THREE.Color("#42566b");
    camera.aspect = (options.width ?? 160) / (options.height ?? 120);
    camera.updateProjectionMatrix();
    events.length = 0;
    framePresentStart = presents;
    if (options.composed) {
      owner = ownCanvasOutput(renderer, () => {
        if (
          renderer.getRenderTarget() !== null ||
          renderer.getOutputRenderTarget() !== null
        )
          throw new Error("presented offscreen");
        if (events.at(-1) !== "screen")
          throw new Error("present happened before final display");
        events.push("present");
        presents++;
      });
    } else owner = undefined;
    graph = options.effect
      ? createEffectsPipelineGraph(renderer, scene, camera, undefined, {
          enabled: true,
          strength: 0.3,
          radius: 0.4,
          threshold: 0.7,
        })
      : undefined;
    const draw = () =>
      graph ? graph.pipeline.render() : renderer.render(scene, camera);
    const before = state();
    draw();
    if (state() !== before) throw new Error("renderer state changed");
    if (options.partial) {
      renderer.setViewport(12, 7, 100, 75);
      renderer.setScissor(20, 15, 80, 50);
      renderer.setScissorTest(true);
      renderer.autoClear = false;
      mesh.rotation.z += 0.2;
      const partialBefore = state();
      draw();
      mesh.rotation.z -= 0.2;
      if (state() !== partialBefore)
        throw new Error("partial renderer state changed");
    }
    await tick();
    return {
      image: canvas.toDataURL(),
      drawingSize: renderer.getDrawingBufferSize(new THREE.Vector2()).toArray(),
      targetSize: owner ? [owner.image.width, owner.image.height] : undefined,
      presents: presents - framePresentStart,
      events: [...events],
    };
  },
  async offscreen() {
    const target = new THREE.RenderTarget(32, 32);
    renderer.setRenderTarget(target, 0, 0);
    const before = state();
    const count = presents;
    renderer.render(scene, camera);
    const result = {
      preserved: before === state(),
      presents: presents - count,
    };
    renderer.setRenderTarget(null);
    target.dispose();
    return result;
  },
  async resize() {
    const image = owner!.image;
    const result = [];
    for (const [width, height, dpr] of [
      [93, 67, 1],
      [171, 129, 2],
      [137, 99, 1.5],
      [160, 120, 1],
    ]) {
      renderer.setScissorTest(false);
      renderer.autoClear = true;
      renderer.setPixelRatio(dpr);
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      const before = state();
      const start = presents;
      renderer.render(scene, camera);
      if (state() !== before) throw new Error("resize changed renderer state");
      await tick();
      result.push({
        drawing: renderer.getDrawingBufferSize(new THREE.Vector2()).toArray(),
        target: [image.width, image.height],
        sameImage: owner!.image === image,
        presents: presents - start,
      });
    }
    return result;
  },
  dispose() {
    const textureCountBefore = renderer.info.memory.textures;
    let imageDisposals = 0;
    let materialDisposals = 0;
    const originalMaterialDispose = THREE.NodeMaterial.prototype.dispose;
    THREE.NodeMaterial.prototype.dispose = function () {
      materialDisposals++;
      originalMaterialDispose.call(this);
    };
    const image = owner!.image;
    image.addEventListener("dispose", () => imageDisposals++);
    // setSize also dispatches dispose when GPU storage changes.
    owner!.dispose();
    owner!.dispose();
    THREE.NodeMaterial.prototype.dispose = originalMaterialDispose;
    return {
      imageDisposals,
      materialDisposals,
      releasedTextures: textureCountBefore - renderer.info.memory.textures,
      restored:
        renderer.render === instrumentedRender &&
        state().includes('"output":null'),
    };
  },
};
(window as any).canvasReady = true;
