import * as THREE from "three/webgpu";
import { texture, screenUV, vec4 } from "three/tsl";
import {
  Activity,
  Component,
  StrictMode,
  createElement,
  useMemo,
  type ReactNode,
} from "react";
import { createRoot as createDomRoot } from "react-dom/client";
import { createRoot } from "@react-three/fiber";
import { Canvas } from "../src/Canvas.web";
import { useCanvasOverlay } from "../src/canvas-overlay";
import { ownCanvasOutput } from "../src/canvas-output";
import { createCanvasRenderer } from "../src/make-renderer";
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
const overlayTargets: THREE.RenderTarget[] = [];
const originalRender = renderer.render;
// Present must follow a completed top-level screen render. Nested passes
// (an Effects scene pass inside its screen quad) are recorded after it.
let depth = 0;
let lastTopLevel = "";
renderer.render = function (...args) {
  const object = args[0] as THREE.QuadMesh;
  if (
    object.isQuadMesh &&
    object.material.name === "Canvas overlay composition"
  ) {
    overlayTargets.push(renderer.getRenderTarget()!);
  }
  const event =
    renderer.getRenderTarget() !== null
      ? "offscreen"
      : renderer.getOutputRenderTarget() !== null
        ? "capture"
        : "screen";
  events.push(event);
  if (depth === 0) lastTopLevel = event;
  depth++;
  try {
    return originalRender.apply(renderer, args);
  } finally {
    depth--;
  }
};
const instrumentedRender = renderer.render;
// Count swapchain acquisitions: the owner must add none without overlays.
const context = renderer.getContext() as GPUCanvasContext;
const acquireTexture = context.getCurrentTexture.bind(context);
let acquisitions = 0;
context.getCurrentTexture = () => {
  acquisitions++;
  return acquireTexture();
};
// The capture path runs only while an overlay is registered. This one copies
// the completed image through its own target unchanged.
const identity = {
  order: 0,
  create: () => ({ compose: (input: { node: THREE.Node }) => input.node }),
};
/** Surface bytes in logical RGBA order. */
function rgba(raw: number[]) {
  return context.getCurrentTexture().format === "bgra8unorm"
    ? raw.map((_, i) => raw[i - (i % 4) + [2, 1, 0, 3][i % 4]])
    : raw;
}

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
    clearColor: renderer.getClearColor(new THREE.Color()).toArray(),
    clearAlpha: renderer.getClearAlpha(),
    opaque: renderer.opaque,
    transparent: renderer.transparent,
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

async function readSurface() {
  // Read the physical WebGPU surface before the browser presents it. PNGs
  // alone cannot prove exact half-float values or transparent RGB/alpha.
  const surface = (
    renderer.getContext() as GPUCanvasContext
  ).getCurrentTexture();
  const device = (renderer.backend as unknown as { device: GPUDevice }).device;
  const half = surface.format === "rgba16float";
  const rowBytes = surface.width * (half ? 8 : 4);
  const bytesPerRow = Math.ceil(rowBytes / 256) * 256;
  const buffer = device.createBuffer({
    size: bytesPerRow * surface.height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToBuffer(
    { texture: surface },
    { buffer, bytesPerRow },
    { width: surface.width, height: surface.height },
  );
  device.queue.submit([encoder.finish()]);
  await buffer.mapAsync(GPUMapMode.READ);
  const bytes = new Uint8Array(buffer.getMappedRange());
  const packed = new Uint8Array(rowBytes * surface.height);
  for (let row = 0; row < surface.height; row++) {
    packed.set(
      bytes.subarray(row * bytesPerRow, row * bytesPerRow + rowBytes),
      row * rowBytes,
    );
  }
  buffer.unmap();
  buffer.destroy();
  return Array.from(half ? new Uint16Array(packed.buffer) : packed);
}

(window as any).canvasProof = {
  async render(options: {
    composed: boolean;
    /** With composed: register a passthrough overlay (the capture path). */
    identity?: boolean;
    effect?: boolean;
    flat?: boolean;
    transparent?: boolean;
    width?: number;
    height?: number;
    dpr?: number;
    partial?: boolean;
    opaque?: boolean;
    linear?: boolean;
  }) {
    owner?.dispose();
    graph?.dispose();
    renderer.setPixelRatio(options.dpr ?? 1);
    renderer.setSize(options.width ?? 160, options.height ?? 120);
    renderer.setViewport(0, 0, options.width ?? 160, options.height ?? 120);
    renderer.setScissor(0, 0, options.width ?? 160, options.height ?? 120);
    renderer.setScissorTest(false);
    renderer.autoClear = true;
    renderer.opaque = options.opaque ?? true;
    renderer.transparent = true;
    renderer.toneMapping = options.flat
      ? THREE.NoToneMapping
      : THREE.AgXToneMapping;
    renderer.outputColorSpace = options.linear
      ? THREE.LinearSRGBColorSpace
      : THREE.SRGBColorSpace;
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
        if (depth !== 0 || lastTopLevel !== "screen")
          throw new Error("present happened before final display");
        events.push("present");
        presents++;
      });
      if (options.identity) owner.register(identity);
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
    const acquired = acquisitions;
    draw();
    const frameAcquisitions = acquisitions - acquired;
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
    const raw = await readSurface();
    await tick();
    return {
      raw,
      image: canvas.toDataURL(),
      drawingSize: renderer.getDrawingBufferSize(new THREE.Vector2()).toArray(),
      targetSize: owner?.image ? [owner.image.width, owner.image.height] : undefined,
      presents: presents - framePresentStart,
      textures: renderer.info.memory.textures,
      acquisitions: frameAcquisitions,
      events: [...events],
    };
  },
  async clears(options: {
    composed: boolean;
    identity?: boolean;
    linear?: boolean;
    alpha?: number;
    partial?: boolean;
  }) {
    await this.render({ ...options, flat: true, transparent: true });
    graph?.dispose();
    graph = undefined;
    renderer.autoClear = false;
    const frames = [];
    // A depth-only clear must retain color. A color-only clear must remove
    // the marks, including their alpha, without clearing the retained depth.
    for (const [color, depth, stencil] of [
      [false, true, false],
      [true, false, false],
      [false, false, true],
      [true, true, true],
    ]) {
      mesh.visible = true;
      translucent.visible = true;
      renderer.autoClear = true;
      renderer.render(scene, camera);
      renderer.autoClear = false;
      mesh.visible = false;
      translucent.visible = false;
      renderer.setClearColor("#386a9c", options.alpha ?? 0);
      const before = state();
      renderer.clear(color, depth, stencil);
      if (state() !== before) throw new Error("clear changed renderer state");
      const clearedRaw = await readSurface();
      frames.push({
        flags: [color, depth, stencil],
        raw: clearedRaw,
        image: canvas.toDataURL(),
        stage: "clear",
      });
      renderer.render(scene, camera);
      if (state() !== before)
        throw new Error("empty redraw changed renderer state");
      const raw = await readSurface();
      await tick();
      frames.push({
        flags: [color, depth, stencil],
        raw,
        image: canvas.toDataURL(),
        stage: "redraw",
      });
      // A second empty frame must not resurrect pixels removed by clear.
      renderer.render(scene, camera);
      if (state() !== before)
        throw new Error("successive redraw changed state");
      const nextRaw = await readSurface();
      await tick();
      frames.push({
        flags: [color, depth, stencil],
        raw: nextRaw,
        image: canvas.toDataURL(),
        stage: "next-frame",
      });
      // Draw behind the old opaque mark. This distinguishes depth retention
      // during color-only clear from the release caused by depth-only clear.
      const previousZ = translucent.position.z;
      translucent.position.z = -2;
      translucent.visible = true;
      renderer.render(scene, camera);
      if (state() !== before) throw new Error("depth probe changed state");
      const depthRaw = await readSurface();
      await tick();
      frames.push({
        flags: [color, depth, stencil],
        raw: depthRaw,
        image: canvas.toDataURL(),
        stage: "depth-probe",
      });
      translucent.position.z = previousZ;
    }
    mesh.visible = true;
    translucent.visible = true;
    renderer.autoClear = true;
    return frames;
  },
  async partialFrames(options: {
    composed: boolean;
    autoClear: boolean;
    linear: boolean;
    transparent: boolean;
    overlay: boolean;
  }) {
    owner?.dispose();
    graph?.dispose();
    graph = undefined;
    renderer.setPixelRatio(1);
    renderer.setSize(80, 60);
    renderer.setViewport(0, 0, 80, 60);
    renderer.setScissor(0, 0, 80, 60);
    renderer.setScissorTest(false);
    renderer.opaque = true;
    renderer.transparent = true;
    renderer.autoClear = options.autoClear;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.outputColorSpace = options.linear
      ? THREE.LinearSRGBColorSpace
      : THREE.SRGBColorSpace;
    renderer.setClearColor(0, 0);
    const surface = (
      renderer.getContext() as GPUCanvasContext
    ).getCurrentTexture();
    // Astra's partial-frame reference: public Three output to a persistent
    // target. A fresh swapchain does not promise previous-frame contents.
    const reference = options.composed
      ? undefined
      : new THREE.RenderTarget(80, 60, {
          type:
            surface.format === "rgba16float"
              ? THREE.HalfFloatType
              : THREE.UnsignedByteType,
          colorSpace: THREE.NoColorSpace,
          minFilter: THREE.NearestFilter,
          magFilter: THREE.NearestFilter,
          samples: renderer.samples,
          depthBuffer: renderer.depth,
          stencilBuffer: renderer.stencil,
        });
    owner = options.composed
      ? ownCanvasOutput(renderer, () => presents++)
      : undefined;
    // The capture path (and its partial-frame retention) needs an overlay.
    const unregister = owner?.register(
      options.overlay
        ? {
            order: 0,
            create: () => ({
              compose: ({ node }) => vec4(node.b, node.r, node.g, node.a),
            }),
          }
        : identity,
    );
    const material = new THREE.NodeMaterial();
    material.depthTest = false;
    material.depthWrite = false;
    const quad = new THREE.QuadMesh(material);
    const frames = [];
    const stages = [
      { name: "initial", viewport: [0, 0, 80, 60], scissor: null },
      { name: "left-region", viewport: [0, 0, 40, 60], scissor: null },
      { name: "right-region", viewport: [40, 0, 40, 60], scissor: null },
      { name: "viewport-only", viewport: [6, 8, 20, 18], scissor: null },
      {
        name: "scissor-only",
        viewport: [0, 0, 80, 60],
        scissor: [12, 27, 34, 19],
      },
      {
        name: "combined",
        viewport: [20, 10, 35, 30],
        scissor: [32, 4, 28, 25],
      },
      {
        name: "changed-output",
        viewport: [43, 32, 22, 18],
        scissor: [49, 30, 24, 24],
        change: true,
      },
      {
        name: "depth-clear",
        viewport: [11, 15, 28, 22],
        scissor: [16, 8, 30, 30],
        clear: [false, true, false],
      },
      {
        name: "color-clear",
        viewport: [9, 13, 31, 24],
        scissor: [19, 21, 25, 22],
        clear: [true, false, false],
      },
      { name: "redraw-after-clear", viewport: [48, 11, 18, 16], scissor: null },
      {
        name: "restore-output",
        viewport: [9, 39, 17, 12],
        scissor: null,
        change: true,
      },
    ];
    for (const [index, stage] of stages.entries()) {
      renderer.setViewport(
        ...(stage.viewport as [number, number, number, number]),
      );
      renderer.setScissor(
        ...((stage.scissor ?? [0, 0, 80, 60]) as [
          number,
          number,
          number,
          number,
        ]),
      );
      renderer.setScissorTest(stage.scissor !== null);
      if (stage.change) {
        renderer.outputColorSpace =
          renderer.outputColorSpace === THREE.SRGBColorSpace
            ? THREE.LinearSRGBColorSpace
            : THREE.SRGBColorSpace;
        renderer.toneMapping =
          renderer.outputColorSpace === THREE.SRGBColorSpace
            ? THREE.AgXToneMapping
            : THREE.NoToneMapping;
      }
      if (reference) {
        reference.viewport.copy(renderer.getViewport(new THREE.Vector4()));
        reference.scissor.copy(renderer.getScissor(new THREE.Vector4()));
        reference.scissorTest = renderer.getScissorTest();
        renderer.setOutputRenderTarget(reference);
      }
      const before = state();
      material.fragmentNode = vec4(
        (index + 1) / 16,
        (12 - index) / 16,
        ((index % 3) + 1) / 4,
        options.transparent ? 0.375 : 1,
      );
      material.needsUpdate = true;
      if (stage.clear) {
        renderer.setClearColor("#386a9c", options.transparent ? 0.25 : 1);
        // clear() writes directly when there is no output conversion.
        if (reference && !renderer.needsFrameBufferTarget)
          renderer.setRenderTarget(reference);
        renderer.clear(...(stage.clear as [boolean, boolean, boolean]));
        renderer.setRenderTarget(null);
      } else renderer.render(quad, quad.camera);
      // Three may leave an output target bound. This is public renderer state,
      // not part of the scene pixel contract being compared here.
      if (reference) renderer.setRenderTarget(null);
      else if (!stage.clear && state() !== before)
        throw new Error(`partial state changed: ${stage.name}`);
      let base: number[];
      if (reference) {
        const pixels = await renderer.readRenderTargetPixelsAsync(
          reference,
          0,
          0,
          80,
          60,
        );
        const bytes = reference.texture.type === THREE.HalfFloatType ? 2 : 1;
        const stride = (Math.ceil((80 * 4 * bytes) / 256) * 256) / bytes;
        base = [];
        for (let row = 0; row < 60; row++)
          base.push(...pixels.subarray(row * stride, row * stride + 80 * 4));
      } else base = await readSurface();
      let raw = base;
      if (!reference && surface.format === "bgra8unorm") {
        raw = base.map((_, i) => base[i - (i % 4) + [2, 1, 0, 3][i % 4]]);
      }
      // The declared overlay permutes completed display channels. Color
      // clears remove overlays, matching Canvas's explicit-clear contract.
      if (reference && options.overlay && !stage.clear?.[0]) {
        raw = base.map((_, i) => base[i - (i % 4) + [2, 0, 1, 3][i % 4]]);
      }
      frames.push({ name: stage.name, raw });
      // Advance the actual browser presentation boundary before the update.
      await tick();
      renderer.setOutputRenderTarget(null);
    }
    unregister?.();
    reference?.dispose();
    material.dispose();
    renderer.setRenderTarget(null);
    renderer.setOutputRenderTarget(null);
    return frames;
  },
  async offscreenClears(options: { composed: boolean; linear?: boolean }) {
    owner?.dispose();
    graph?.dispose();
    graph = undefined;
    owner = options.composed
      ? ownCanvasOutput(renderer, () => presents++)
      : undefined;
    owner?.register(identity);
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.outputColorSpace = options.linear
      ? THREE.LinearSRGBColorSpace
      : THREE.SRGBColorSpace;
    renderer.opaque = true;
    renderer.transparent = true;
    renderer.autoClear = false;
    const start = presents;
    const result = [];
    for (const kind of ["render", "output"]) {
      const target = new THREE.RenderTarget(32, 32, {
        type: THREE.HalfFloatType,
      });
      if (kind === "render") renderer.setRenderTarget(target);
      else renderer.setOutputRenderTarget(target);
      renderer.render(scene, camera);
      for (const flags of [
        [false, true, false],
        [true, false, false],
        [false, false, true],
        [true, true, true],
      ]) {
        renderer.setClearColor("#386a9c", 0.35);
        const before = state();
        renderer.clear(...(flags as [boolean, boolean, boolean]));
        if (state() !== before)
          throw new Error("offscreen clear changed state");
        const pixels = await renderer.readRenderTargetPixelsAsync(
          target,
          0,
          0,
          32,
          32,
        );
        result.push({ kind, flags, raw: Array.from(pixels) });
      }
      renderer.setRenderTarget(null);
      renderer.setOutputRenderTarget(null);
      target.dispose();
    }
    if (presents !== start) throw new Error("offscreen clear presented Canvas");
    return result;
  },
  async overlays() {
    if (!owner) throw new Error("Missing output owner");
    const draw = () =>
      graph ? graph.pipeline.render() : renderer.render(scene, camera);
    renderer.setScissorTest(false);
    renderer.autoClear = true;
    overlayTargets.length = 0;
    const baselineTextures = renderer.info.memory.textures;
    const log: string[] = [];
    let resourcesDisposed = 0;
    let lifecycleDisposed = 0;
    const unregister = [];
    // Registered backwards; the first overlay copies completed scene output
    // through its own offscreen target. The next two permute channels, so
    // swapping their execution order changes the answer.
    for (const [name, order] of [
      ["swap-rg", 5],
      ["identity", -2],
      ["swap-gb", 1],
    ] as const) {
      unregister.push(
        owner.register({
          order,
          create(context) {
            log.push(`create:${name}`);
            const auxiliary = context.createTarget();
            auxiliary.addEventListener("dispose", () => resourcesDisposed++);
            const copyMaterial = context.own(new THREE.NodeMaterial());
            copyMaterial.depthTest = false;
            copyMaterial.depthWrite = false;
            const copy = new THREE.QuadMesh(copyMaterial);
            const sample = texture(auxiliary.texture, screenUV);
            let inputNode: THREE.Node;
            let result: THREE.Node;
            return {
              resize(size) {
                log.push(
                  `resize:${name}:${size.width}:${size.height}:${size.dpr}`,
                );
                if (
                  auxiliary.width !== size.width ||
                  auxiliary.height !== size.height
                )
                  throw new Error(
                    "Auxiliary target not resized before callback",
                  );
              },
              compose(input) {
                log.push(`compose:${name}`);
                if (
                  input.alpha !== "premultiplied" ||
                  input.colorSpace !== THREE.NoColorSpace
                )
                  throw new Error("Image contract mismatch");
                if (inputNode !== input.node) {
                  inputNode = input.node;
                  copyMaterial.fragmentNode = input.node;
                  copyMaterial.needsUpdate = true;
                  result =
                    name === "identity"
                      ? sample
                      : name === "swap-gb"
                        ? vec4(sample.r, sample.b, sample.g, sample.a)
                        : vec4(sample.g, sample.r, sample.b, sample.a);
                }
                context.render(copy, copy.camera, auxiliary);
                return result;
              },
              dispose() {
                lifecycleDisposed++;
              },
            };
          },
        }),
      );
    }
    const before = state();
    const start = presents;
    draw();
    if (state() !== before) throw new Error("Overlay changed renderer state");
    await tick();
    const transformed = canvas.toDataURL();
    // Compare raw GPU RGBA too: PNGs on an opaque canvas cannot prove alpha.
    const rawInput = await renderer.readRenderTargetPixelsAsync(
      owner.image,
      0,
      0,
      owner.image.width,
      owner.image.height,
    );
    const rawOutput = await renderer.readRenderTargetPixelsAsync(
      overlayTargets.at(-1)!,
      0,
      0,
      owner.image.width,
      owner.image.height,
    );
    let rawMismatch = 0;
    for (let index = 0; index < rawInput.length; index += 4) {
      for (const [output, input] of [
        [0, 2],
        [1, 0],
        [2, 1],
        [3, 3],
      ]) {
        if (rawInput[index + input] !== rawOutput[index + output])
          rawMismatch++;
      }
    }
    const allocatedTextures = renderer.info.memory.textures;
    const eventsFirst = [...events];
    // Resize the already-live passes, including fractional DPR.
    renderer.setPixelRatio(1.5);
    renderer.setSize(117, 91);
    camera.aspect = 117 / 91;
    camera.updateProjectionMatrix();
    draw();
    await tick();
    for (const stop of unregister) stop();
    for (const stop of unregister) stop();
    const pendingRelease = owner.image !== undefined;
    // The display surface is released one microtask after the last overlay.
    await Promise.resolve();
    const remainingTextures = renderer.info.memory.textures;
    const released = owner.image === undefined;
    draw();
    await tick();
    return {
      transformed,
      rawMismatch,
      log,
      baselineTextures,
      allocatedTextures,
      resourcesDisposed,
      lifecycleDisposed,
      presents: presents - start,
      eventsFirst,
      remainingTextures,
      pendingRelease,
      released,
    };
  },
  /** 0 -> 1 -> 0 overlays on one owner, each frame against plain Three. */
  async transition(options: { effect?: boolean }) {
    const frame = async () => {
      const events0 = events.length;
      const presents0 = presents;
      const acquired = acquisitions;
      const before = state();
      if (graph) graph.pipeline.render();
      else renderer.render(scene, camera);
      if (state() !== before) throw new Error("transition changed state");
      // Counted before the readback, which acquires the surface itself.
      const result = {
        events: events.slice(events0),
        presents: presents - presents0,
        acquisitions: acquisitions - acquired,
        textures: renderer.info.memory.textures,
        image: owner?.image !== undefined,
      };
      const raw = rgba(await readSurface());
      await tick();
      return { raw, ...result };
    };
    await this.render({ ...options, composed: false });
    const plain = await frame();
    await this.render({ ...options, composed: true });
    const empty = await frame();
    const unregister = owner!.register({
      order: 0,
      create: () => ({
        compose: ({ node }) => vec4(node.b, node.r, node.g, node.a),
      }),
    });
    const overlaid = await frame();
    unregister();
    await Promise.resolve();
    const after = await frame();
    const permuted = (raw: number[]) =>
      raw.map((_, i) => raw[i - (i % 4) + [2, 0, 1, 3][i % 4]]);
    const mismatches = (a: number[], b: number[]) =>
      a.reduce((n, value, i) => n + (value !== b[i] ? 1 : 0), 0);
    const strip = ({ raw, ...rest }: { raw: number[] }) => rest;
    return {
      emptyMismatches: mismatches(plain.raw, empty.raw),
      overlaidMismatches: mismatches(permuted(plain.raw), overlaid.raw),
      afterMismatches: mismatches(plain.raw, after.raw),
      plain: strip(plain),
      empty: strip(empty),
      overlaid: strip(overlaid),
      after: strip(after),
    };
  },
  /** Frames that load prior color (autoClearColor=false) after plain
   * frames. With `overlay`, a passthrough overlay registers between the
   * plain frames and the loading ones. */
  async retainedLoad(options: { composed: boolean; overlay: boolean; tone?: boolean }) {
    owner?.dispose();
    graph?.dispose();
    graph = undefined;
    renderer.setPixelRatio(1);
    renderer.setSize(80, 60);
    renderer.setViewport(0, 0, 80, 60);
    renderer.setScissorTest(false);
    renderer.toneMapping = options.tone ? THREE.AgXToneMapping : THREE.NoToneMapping;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.opaque = true;
    renderer.transparent = true;
    owner = options.composed
      ? ownCanvasOutput(renderer, () => presents++)
      : undefined;
    const material = new THREE.NodeMaterial();
    material.depthTest = false;
    material.depthWrite = false;
    const quad = new THREE.QuadMesh(material);
    const frames = [];
    const frame = async (name: string, color: number[], viewport: number[]) => {
      material.fragmentNode = vec4(...(color as [number, number, number, number]));
      material.needsUpdate = true;
      renderer.setViewport(...(viewport as [number, number, number, number]));
      renderer.render(quad, quad.camera);
      renderer.setViewport(0, 0, 80, 60);
      frames.push({ name, raw: await readSurface() });
      await tick();
    };
    renderer.autoClear = true;
    renderer.autoClearColor = true;
    renderer.setClearColor("#386a9c", 1);
    await frame("plain-full", [0.9, 0.2, 0.1, 1], [0, 0, 80, 60]);
    await frame("plain-again", [0.1, 0.8, 0.3, 1], [0, 0, 80, 60]);
    const unregister = options.overlay ? owner?.register(identity) : undefined;
    // Keep depth/stencil clears on; only color loads the previous frame.
    renderer.autoClearColor = false;
    await frame("load-left", [0.2, 0.3, 0.9, 1], [0, 0, 40, 60]);
    await frame("load-right", [0.7, 0.7, 0.2, 1], [40, 0, 40, 60]);
    unregister?.();
    await Promise.resolve();
    await frame("load-after", [0.5, 0.1, 0.6, 1], [20, 20, 40, 20]);
    renderer.autoClearColor = true;
    material.dispose();
    return frames;
  },
  async reactOverlay() {
    // Exercise actual R3F creation timing: onCreated installs the owner,
    // then the Canvas child registers through the public hook.
    const surface = document.createElement("canvas");
    document.body.appendChild(surface);
    const gl = new THREE.WebGPURenderer({ canvas: surface });
    await gl.init();
    const root = createRoot(surface);
    let composed = 0,
      disposed = 0;
    const overlay = {
      order: 0,
      create: () => ({
        compose: (input: any) => {
          composed++;
          return input.node;
        },
        dispose: () => {
          disposed++;
        },
      }),
    };
    function Overlay() {
      useCanvasOverlay(useMemo(() => overlay, []));
      return null;
    }
    await root.configure({
      gl,
      size: { width: 40, height: 30, top: 0, left: 0 },
      onCreated: () => ownCanvasOutput(gl, () => {}),
    });
    root.render(createElement(Overlay));
    for (let frame = 0; frame < 20 && composed === 0; frame++) await tick();
    if (!composed) throw new Error("React overlay never registered");
    root.render(null);
    for (let frame = 0; frame < 20 && disposed === 0; frame++) await tick();
    if (disposed !== 1) throw new Error("React overlay failed to clean up");
    root.unmount();
    surface.remove();
    gl.dispose();
    return { composed: composed > 0, disposed };
  },
  /** V4: our real web Canvas under StrictMode survives a re-registration and
   * an Activity hide/show. Two equal-order charts keep their paint order when
   * the first one's declaration changes, and every pass is disposed once. */
  async canvasLifecycle() {
    const host = document.createElement("div");
    host.style.cssText = "width: 40px; height: 30px";
    document.body.appendChild(host);
    const paints: string[] = [];
    const created: Record<string, number> = { A: 0, B: 0 };
    const disposed: Record<string, number> = { A: 0, B: 0 };
    const failures: string[] = [];
    class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
      state = { failed: false };
      static getDerivedStateFromError = () => ({ failed: true });
      componentDidCatch(error: unknown) {
        failures.push(String((error as Error)?.message ?? error));
      }
      render() {
        return this.state.failed ? null : this.props.children;
      }
    }
    function Chart({ name, revision }: { name: string; revision: number }) {
      useCanvasOverlay(
        useMemo(
          () => ({
            order: 0,
            create: () => {
              created[name]++;
              return {
                compose: (input: any) => {
                  paints.push(name);
                  return input.node;
                },
                dispose: () => {
                  disposed[name]++;
                },
              };
            },
          }),
          [name, revision],
        ),
      );
      return null;
    }
    const app = (mode: "visible" | "hidden", revision: number) =>
      createElement(
        StrictMode,
        null,
        createElement(
          Boundary,
          null,
          createElement(
            Activity,
            { mode },
            createElement(
              Canvas,
              {
                frameloop: "always",
                onCreated: (next: any) => {
                  root3 = next;
                },
              },
              createElement(Chart, { name: "A", revision }),
              createElement(Chart, { name: "B", revision: 0 }),
            ),
          ),
        ),
      );
    let root3: any;
    // Paint order of the last composed frame, once both charts paint. R3F
    // 9.7 drops a root from its frameloop 500ms after an Activity hide and
    // never re-adds it, so after a show this draws the frame itself.
    const settled = async (draw = false) => {
      for (let frame = 0; frame < 120; frame++) {
        paints.length = 0;
        await tick();
        if (draw) root3.gl.render(root3.scene, root3.camera);
        if (failures.length) return failures.slice();
        if (paints.length >= 2) return paints.slice(-2);
      }
      return ["timeout"];
    };
    const dom = createDomRoot(host);
    dom.render(app("visible", 0));
    const mounted = await settled();
    // A's declaration changes: it unregisters and registers again.
    dom.render(app("visible", 1));
    const reregistered = await settled();
    dom.render(app("hidden", 1));
    // Past R3F's 500ms deferred root teardown.
    await new Promise((resolve) => setTimeout(resolve, 700));
    dom.render(app("visible", 1));
    const shown = await settled(true);
    dom.unmount();
    for (let frame = 0; frame < 5; frame++) await tick();
    host.remove();
    return {
      mounted,
      reregistered,
      shown,
      failures,
      balanced: created.A === disposed.A && created.B === disposed.B,
      created,
    };
  },
  /** V3: a `gl` factory written to the pre-overlay recipe wraps render() to
   * present. Through Canvas's own creation path, exactly one present per
   * frame must reach the surface, after the display pass, with and without
   * an overlay. */
  async handWrittenFactory() {
    const surface = document.createElement("canvas");
    document.body.appendChild(surface);
    let gl!: THREE.WebGPURenderer;
    const presented: string[] = [];
    const context = {
      present() {
        presented.push(gl.getOutputRenderTarget() === null ? "after-display" : "mid-capture");
      },
    };
    const { output } = await createCanvasRenderer(
      context as never,
      {} as never,
      async (ctx) => {
        const r = new THREE.WebGPURenderer({ canvas: surface });
        await r.init();
        const render = r.render.bind(r);
        r.render = ((s: THREE.Object3D, c: THREE.Camera) => {
          const result = render(s, c);
          if (r.getRenderTarget() === null) ctx.present();
          return result;
        }) as typeof r.render;
        return (gl = r);
      },
    );
    gl.setSize(40, 30);
    const frames = async () => {
      const result = [];
      for (let i = 0; i < 3; i++) {
        presented.length = 0;
        gl.render(scene, camera);
        result.push(presented.slice());
        await tick();
      }
      return result;
    };
    const plain = await frames();
    const unregister = output.register(identity);
    const overlaid = await frames();
    unregister();
    gl.dispose();
    surface.remove();
    return { plain, overlaid };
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
    const image = owner!.image!;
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
    const image = owner!.image!;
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
