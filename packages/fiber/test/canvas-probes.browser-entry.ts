// Red-team probes of Canvas output + overlays in real Chrome WebGPU. Each
// probe builds its own canvas and renderer so the probes stay independent.
// Driven by canvas-probes.browser.mjs; see that file for the assertions.
import * as THREE from "three/webgpu";
import { float, screenCoordinate, select, uniform, vec4 } from "three/tsl";
import { createElement, useMemo, useState } from "react";
import { createRoot as createDomRoot } from "react-dom/client";
import { Canvas } from "../src/Canvas.web";
import { useCanvasOverlay, type CanvasOverlay } from "../src/canvas-overlay";
import { canvasOutputFor, ownCanvasOutput } from "../src/canvas-output";
import { createEffectsPipelineGraph } from "../src/effects-graph";

type Rect = [number, number, number, number];
type RGBA = [number, number, number, number];

const tick = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );

/** One canvas + renderer + output owner, instrumented before the owner
 * wraps it: every render() call, the target each overlay composition quad
 * draws into, and every output target the owner captures into. */
async function harness(options: {
  left: number;
  top: number;
  width: number;
  height: number;
  half?: boolean;
}) {
  const canvas = document.createElement("canvas");
  canvas.style.cssText = `position: absolute; left: ${options.left}px; top: ${options.top}px`;
  document.body.appendChild(canvas);
  const renderer = new THREE.WebGPURenderer({
    canvas,
    antialias: false,
    alpha: true,
    outputType: options.half ? THREE.HalfFloatType : undefined,
  });
  await renderer.init();
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setPixelRatio(1);
  renderer.setSize(options.width, options.height);
  const h = {
    canvas,
    renderer,
    presents: 0,
    events: [] as string[],
    compositionSizes: [] as number[][],
    captureSizes: [] as number[][],
    owner: undefined as unknown as ReturnType<typeof ownCanvasOutput>,
  };
  const render = renderer.render;
  renderer.render = function (...args) {
    const object = args[0] as THREE.QuadMesh;
    const target = renderer.getRenderTarget();
    if (object.isQuadMesh && object.material.name === "Canvas overlay composition")
      h.compositionSizes.push([target!.width, target!.height]);
    h.events.push(
      object.isQuadMesh && object.material.name === "Canvas overlay composition"
        ? "compose"
        : target !== null
          ? "offscreen"
          : renderer.getOutputRenderTarget() !== null
            ? "capture"
            : "screen",
    );
    return render.apply(renderer, args);
  };
  const setOutput = renderer.setOutputRenderTarget;
  renderer.setOutputRenderTarget = function (target) {
    if (target) h.captureSizes.push([target.width, target.height]);
    return setOutput.call(renderer, target);
  };
  h.owner = ownCanvasOutput(renderer, () => h.presents++);
  return h;
}

/** Surface bytes in logical RGBA order, read before the browser presents. */
async function readSurface(renderer: THREE.WebGPURenderer) {
  const surface = (renderer.getContext() as GPUCanvasContext).getCurrentTexture();
  const device = (renderer.backend as unknown as { device: GPUDevice }).device;
  if (surface.format === "rgba16float")
    throw new Error("readSurface probes use byte surfaces");
  const rowBytes = surface.width * 4;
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
  const raw: number[] = [];
  const swap = surface.format === "bgra8unorm" ? [2, 1, 0, 3] : [0, 1, 2, 3];
  for (let y = 0; y < surface.height; y++)
    for (let x = 0; x < surface.width; x++)
      for (let c = 0; c < 4; c++)
        raw.push(bytes[y * bytesPerRow + x * 4 + swap[c]]);
  buffer.unmap();
  buffer.destroy();
  return { raw, width: surface.width, height: surface.height };
}

/** Count pixels off the expectation: `inside` within the device-pixel rect
 * (top-left origin), `outside` elsewhere. Tolerance 0. */
function checkRect(
  surface: { raw: number[]; width: number; height: number },
  rect: Rect | null,
  inside: RGBA,
  outside: RGBA,
) {
  let mismatches = 0;
  let first: unknown;
  for (let y = 0; y < surface.height; y++)
    for (let x = 0; x < surface.width; x++) {
      const within =
        rect !== null && x >= rect[0] && x < rect[2] && y >= rect[1] && y < rect[3];
      const expected = within ? inside : outside;
      const at = (y * surface.width + x) * 4;
      const got = surface.raw.slice(at, at + 4);
      if (got.some((value, c) => value !== expected[c])) {
        mismatches++;
        first ??= { x, y, got, expected };
      }
    }
  return { mismatches, first };
}

const identity: CanvasOverlay = {
  order: 0,
  create: () => ({ compose: (input) => input.node }),
};

/** Paints premultiplied `color` over its input inside a CSS-pixel rect,
 * placed by the dpr Canvas reports through resize(). */
function rectOverlay(color: RGBA, css: Rect, counter?: { composes: number }): CanvasOverlay {
  return {
    order: 1,
    create() {
      const dpr = uniform(1);
      let input: THREE.Node | undefined;
      let result: THREE.Node;
      return {
        resize(size) {
          dpr.value = size.dpr;
        },
        compose(image) {
          if (counter) counter.composes++;
          if (image.node !== input) {
            input = image.node;
            const p = screenCoordinate;
            const inside = p.x
              .greaterThanEqual(float(css[0]).mul(dpr))
              .and(p.x.lessThan(float(css[2]).mul(dpr)))
              .and(p.y.greaterThanEqual(float(css[1]).mul(dpr)))
              .and(p.y.lessThan(float(css[3]).mul(dpr)));
            const paint = vec4(...color);
            const over = paint.add((input as any).mul(float(1).sub(paint.a)));
            result = select(inside, over, input as any);
          }
          return result;
        },
      };
    },
  };
}

const device = (css: Rect, dpr: number) => css.map((v) => v * dpr) as Rect;
const BLUE: RGBA = [0, 0, 255, 255];
const RED: RGBA = [255, 0, 0, 255];
const GREEN: RGBA = [0, 255, 0, 255];
const size = (renderer: THREE.WebGPURenderer) =>
  renderer.getDrawingBufferSize(new THREE.Vector2()).toArray();

function plainScene() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 4 / 3, 0.1, 100);
  camera.position.z = 5;
  return { scene, camera };
}

function destroy(h: Awaited<ReturnType<typeof harness>>) {
  h.renderer.dispose();
  h.canvas.remove();
}

(window as any).probes = {
  /** A: resize + DPR with a passthrough and a known-position overlay. */
  async resizeDpr() {
    const h = await harness({ left: 300, top: 0, width: 160, height: 120 });
    const { renderer, owner } = h;
    const { scene, camera } = plainScene();
    renderer.setClearColor(0x0000ff, 1);
    // Baseline: one plain frame so Three's own storage exists.
    renderer.render(scene, camera);
    await tick();
    const baselineTextures = renderer.info.memory.textures;
    const stops = [owner.register(identity), owner.register(rectOverlay([1, 0, 0, 1], [20, 10, 60, 40]))];
    const steps: [number, number, number][] = [
      [160, 120, 1],
      [200, 90, 1], // CSS size change
      [200, 90, 2], // DPR change
      [200, 90, 1.5], // fractional DPR
      [160, 120, 1], // back
    ];
    const rows = [];
    for (const [width, height, dpr] of steps) {
      renderer.setPixelRatio(dpr);
      renderer.setSize(width, height);
      h.compositionSizes.length = 0;
      h.captureSizes.length = 0;
      const presents = h.presents;
      renderer.render(scene, camera);
      const surface = await readSurface(renderer);
      await tick();
      const drawing = size(renderer);
      rows.push({
        step: [width, height, dpr],
        drawing,
        surface: [surface.width, surface.height],
        image: owner.image ? [owner.image.width, owner.image.height] : null,
        captures: h.captureSizes.slice(),
        compositions: h.compositionSizes.slice(),
        textures: renderer.info.memory.textures,
        presents: h.presents - presents,
        pixels: checkRect(surface, device([20, 10, 60, 40], dpr), RED, BLUE),
      });
    }
    for (const stop of stops) stop();
    await Promise.resolve();
    // Zero overlays after a resize: plain passthrough.
    const zero = [];
    for (const [width, height, dpr] of [
      [130, 70, 1.25],
      [160, 120, 1],
    ] as [number, number, number][]) {
      renderer.setPixelRatio(dpr);
      renderer.setSize(width, height);
      h.events.length = 0;
      const presents = h.presents;
      renderer.render(scene, camera);
      const surface = await readSurface(renderer);
      await tick();
      zero.push({
        step: [width, height, dpr],
        events: h.events.slice(),
        image: owner.image !== undefined,
        textures: renderer.info.memory.textures,
        presents: h.presents - presents,
        pixels: checkRect(surface, null, BLUE, BLUE),
      });
    }
    destroy(h);
    return { baselineTextures, rows, zero };
  },

  /** B: two renderers on one page, each with its own overlay. */
  async multiCanvas() {
    const one = await harness({ left: 300, top: 200, width: 100, height: 60 });
    const two = await harness({ left: 420, top: 200, width: 100, height: 60 });
    const { scene, camera } = plainScene();
    for (const h of [one, two]) h.renderer.setClearColor(0x0000ff, 1);
    one.owner.register(rectOverlay([1, 0, 0, 1], [10, 10, 30, 30]));
    two.owner.register(rectOverlay([0, 1, 0, 1], [50, 20, 70, 40]));
    const owners = {
      distinct: one.owner !== two.owner,
      resolveOne: canvasOutputFor(one.renderer) === one.owner,
      resolveTwo: canvasOutputFor(two.renderer) === two.owner,
    };
    // Interleave: two first, then one.
    two.renderer.render(scene, camera);
    const twoSurface = await readSurface(two.renderer);
    one.renderer.render(scene, camera);
    const oneSurface = await readSurface(one.renderer);
    await tick();
    const before = {
      one: checkRect(oneSurface, [10, 10, 30, 30], RED, BLUE),
      two: checkRect(twoSurface, [50, 20, 70, 40], GREEN, BLUE),
      presents: [one.presents, two.presents],
    };
    const twoTextures = two.renderer.info.memory.textures;
    destroy(one);
    const presents = two.presents;
    two.renderer.render(scene, camera);
    const after = checkRect(await readSurface(two.renderer), [50, 20, 70, 40], GREEN, BLUE);
    await tick();
    const result = {
      owners,
      before,
      afterDispose: {
        oneResolved: canvasOutputFor(one.renderer) !== undefined,
        twoResolved: canvasOutputFor(two.renderer) === two.owner,
        two: after,
        twoPresents: two.presents - presents,
        onePresents: one.presents,
        twoTexturesStable: two.renderer.info.memory.textures === twoTextures,
      },
    };
    destroy(two);
    return result;
  },

  /** C1: offscreen renders while overlays are registered. */
  async offscreen() {
    const h = await harness({ left: 300, top: 300, width: 80, height: 60 });
    const { renderer, owner } = h;
    const { scene, camera } = plainScene();
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicNodeMaterial({ color: "#ffffff" }),
    );
    scene.add(mesh);
    renderer.setClearColor(0x0000ff, 1);
    const counter = { composes: 0 };
    owner.register(rectOverlay([1, 0, 0, 1], [5, 5, 25, 25], counter));
    const redIn = async (target: THREE.RenderTarget) => {
      const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 32, 32);
      let red = 0;
      for (let i = 0; i < 32 * 32 * 4; i += 4)
        if (pixels[i] > 200 && pixels[i + 1] < 50 && pixels[i + 2] < 50) red++;
      return red;
    };
    const redInside = (surface: { raw: number[]; width: number }) => {
      let n = 0;
      for (let y = 5; y < 25; y++)
        for (let x = 5; x < 25; x++) {
          const at = (y * surface.width + x) * 4;
          if (RED.some((value, c) => surface.raw[at + c] !== value)) n++;
        }
      return n;
    };
    const passes = [];
    for (const kind of ["setRenderTarget", "setOutputRenderTarget"]) {
      const target = new THREE.RenderTarget(32, 32);
      if (kind === "setRenderTarget") renderer.setRenderTarget(target);
      else renderer.setOutputRenderTarget(target);
      h.events.length = 0;
      h.captureSizes.length = 0;
      const composes = counter.composes;
      const presents = h.presents;
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      renderer.setOutputRenderTarget(null);
      passes.push({
        kind,
        events: h.events.slice(),
        composes: counter.composes - composes,
        presents: h.presents - presents,
        // Our capture target is 80x60; a 32x32 output is the caller's own.
        ownerCaptures: h.captureSizes.filter(([w, hh]) => w !== 32 || hh !== 32).length,
        redPixels: await redIn(target),
      });
      target.dispose();
    }
    // Then the screen frame.
    let composes = counter.composes;
    let presents = h.presents;
    renderer.render(scene, camera);
    const screenSurface = await readSurface(renderer);
    const screen = {
      composes: counter.composes - composes,
      presents: h.presents - presents,
      // The white cube sits outside the rect; only the rect has a known value.
      redInsideMismatches: redInside(screenSurface),
    };
    await tick();
    // Real Effects pipeline: its scene pass renders offscreen through the
    // owner's render(); only the screen quad may compose and present.
    const graph = createEffectsPipelineGraph(renderer, scene, camera, undefined, {
      enabled: true,
      strength: 0.3,
      radius: 0.4,
      threshold: 0.7,
    });
    const effects = [];
    for (let frame = 0; frame < 3; frame++) {
      composes = counter.composes;
      presents = h.presents;
      h.events.length = 0;
      graph.pipeline.render();
      const surface = await readSurface(renderer);
      await tick();
      effects.push({
        composes: counter.composes - composes,
        presents: h.presents - presents,
        // Inside the rect must be pure red; outside is the bloomed scene.
        redInsideMismatches: redInside(surface),
        events: h.events.slice(),
      });
    }
    graph.dispose();
    destroy(h);
    return { passes, screen, effects };
  },

  /** C2: frameloop="demand" through the real web Canvas and hook. */
  async demand() {
    const host = document.createElement("div");
    host.style.cssText = "position: absolute; left: 300px; top: 400px; width: 40px; height: 30px";
    document.body.appendChild(host);
    let gl: THREE.WebGPURenderer | undefined;
    let renders = 0;
    const counter = { composes: 0 };
    const overlay = rectOverlay([1, 0, 0, 1], [0, 0, 10, 10], counter);
    function Overlay() {
      useCanvasOverlay(useMemo(() => overlay, []));
      return null;
    }
    // The overlay mounts from state inside R3F's own root, so the Canvas
    // owner never re-renders (which would reconfigure R3F and invalidate).
    // Only the hook can request the frame.
    let toggle: (on: boolean) => void = () => {};
    function Toggle() {
      const [on, setOn] = useState(false);
      toggle = setOn;
      return on ? createElement(Overlay) : null;
    }
    const app = () =>
      createElement(
        Canvas,
        {
          frameloop: "demand",
          onCreated: (state: any) => {
            gl = state.gl;
            const render = gl!.render;
            gl!.render = function (...args) {
              renders++;
              return render.apply(gl, args);
            };
          },
        },
        createElement(Toggle),
      );
    const dom = createDomRoot(host);
    dom.render(app());
    for (let frame = 0; frame < 60 && !gl; frame++) await tick();
    for (let frame = 0; frame < 10; frame++) await tick();
    const idle = renders;
    // Quiet demand loop: nothing else invalidates.
    for (let frame = 0; frame < 10; frame++) await tick();
    const quiet = renders - idle;
    const beforeRegister = renders;
    toggle(true);
    let framesToCompose = -1;
    for (let frame = 0; frame < 60; frame++) {
      await tick();
      if (counter.composes > 0) {
        framesToCompose = frame + 1;
        break;
      }
    }
    const registered = {
      composes: counter.composes,
      renders: renders - beforeRegister,
      framesToCompose,
    };
    for (let frame = 0; frame < 5; frame++) await tick();
    const beforeUnregister = renders;
    toggle(false);
    for (let frame = 0; frame < 20; frame++) await tick();
    const unregistered = {
      renders: renders - beforeUnregister,
      image: canvasOutputFor(gl!)?.image !== undefined,
    };
    dom.unmount();
    for (let frame = 0; frame < 5; frame++) await tick();
    host.remove();
    return { quiet, registered, unregistered };
  },

  /** G: a cold D3 chart with text whose atlas response the server holds.
   * Records, per Canvas frame, which targets Three keeps a frame buffer for
   * ("canvas": plain Three frames ran; "capture": the overlay owner's) and
   * the live texture count. `run` names the atlas URL; the runner releases it. */
  async d3Atlas(options: { run: string; holdFrames: number; d3Module: string; fontData: string }) {
    // Runtime paths keep D3 (and its react-native imports) out of the dependency
    // scan that the other gates sharing this root run without those aliases.
    const { D3 } = await import(/* @vite-ignore */ options.d3Module);
    const data = await (await fetch(options.fontData)).json();
    const host = document.createElement("div");
    host.style.cssText = "position: absolute; left: 500px; top: 400px; width: 160px; height: 120px";
    document.body.appendChild(host);
    let gl: THREE.WebGPURenderer | undefined;
    let composition: THREE.RenderTarget | undefined;
    const frames: { keys: string[]; textures: number }[] = [];
    const bufferKeys = () => {
      const r = gl as any;
      return [...r._frameBufferTargets.keys()].map((key: any) =>
        key === r._canvasTarget ? "canvas" : key.texture?.name === "Canvas scene output capture" ? "capture" : "other",
      ).sort();
    };
    const font = { data, atlas: `/__d3-atlas.png?run=${options.run}`, negate: false };
    const chart = (svg: any) => {
      // A full-height red rect (shape) left, a text mark right.
      const rect = svg.ownerDocument.createElementNS(svg.namespaceURI, "rect");
      svg.appendChild(rect);
      rect.setAttribute("x", 10); rect.setAttribute("y", 0); rect.setAttribute("width", 60); rect.setAttribute("height", 120); rect.setAttribute("fill", "red");
      const text = svg.ownerDocument.createElementNS(svg.namespaceURI, "text");
      text.setAttribute("x", 120); text.setAttribute("y", 75); text.setAttribute("font-size", 48); text.setAttribute("text-anchor", "middle");
      text.textContent = "88";
      svg.appendChild(text);
    };
    const dom = createDomRoot(host);
    dom.render(
      createElement(
        Canvas,
        {
          flat: true,
          dpr: 1,
          // Canvas's default renderer, instrumented before Canvas installs its
          // owner, so the owner's internal draws pass through this wrapper.
          gl: async (defaults: any) => {
            const renderer = new THREE.WebGPURenderer({ antialias: true, ...defaults });
            await renderer.init();
            const render = renderer.render;
            renderer.render = function (...args) {
              const object = args[0] as THREE.QuadMesh;
              if (object.isQuadMesh && object.material.name === "Canvas overlay composition")
                composition = renderer.getRenderTarget() ?? undefined;
              return render.apply(renderer, args);
            };
            return renderer;
          },
          onCreated: (state: any) => {
            gl = state.gl;
            const render = gl!.render;
            gl!.render = function (...args) {
              const result = render.apply(gl, args);
              frames.push({ keys: bufferKeys(), textures: gl!.info.memory.textures });
              return result;
            };
          },
        },
        createElement("color", { attach: "background", args: ["white"] }),
        createElement(D3, { width: 160, height: 120, font, draw: chart }),
      ),
    );
    /** Red pixels in the rect column and dark pixels in the text box of the
     * last overlay composition (D3 is the only overlay), top-left origin. */
    const pixels = async () => {
      const image = composition;
      if (!image) return { rectRed: -1, textInk: -1 };
      const { width, height } = image;
      const data = await gl!.readRenderTargetPixelsAsync(image, 0, 0, width, height);
      // Byte surfaces read as Uint8Array; half-float ones as raw halfs or Float16Array.
      const value = (v: number) =>
        data instanceof Uint8Array ? v / 255 : data instanceof Uint16Array ? THREE.DataUtils.fromHalfFloat(v) : v;
      const stride = (Math.ceil((width * 4 * data.BYTES_PER_ELEMENT) / 256) * 256) / data.BYTES_PER_ELEMENT;
      let rectRed = 0, textInk = 0;
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const at = y * stride + x * 4;
          const [r, g, b] = [value(data[at]), value(data[at + 1]), value(data[at + 2])];
          if (x >= 15 && x < 65 && r > 0.9 && g < 0.1 && b < 0.1) rectRed++;
          if (x >= 85 && x < 155 && y >= 20 && y < 100 && r < 0.5 && g < 0.5 && b < 0.5) textInk++;
        }
      return { rectRed, textInk };
    };
    for (let frame = 0; frame < 120 && frames.length < options.holdFrames; frame++) await tick();
    const held = { frames: frames.length, ...(await pixels()) };
    const bufferInfo = () =>
      [...(gl as any)._frameBufferTargets.entries()].map(([key, target]: any) => ({
        key: key === (gl as any)._canvasTarget ? "canvas" : "capture",
        width: target.width, height: target.height, samples: target.samples, type: target.texture.type,
      }));
    (window as any).probeG = async () => {
      await fetch(`/__d3-atlas-release?run=${options.run}`);
      let after = await pixels();
      for (let frame = 0; frame < 120 && after.textInk <= 0; frame++) {
        await tick();
        after = await pixels();
      }
      // Settle, then take the steady resource state.
      for (let frame = 0; frame < 5; frame++) await tick();
      const result = { after, frames: frames.slice(), buffers: bufferInfo(), textures: gl!.info.memory.textures };
      dom.unmount();
      for (let frame = 0; frame < 5; frame++) await tick();
      host.remove();
      return result;
    };
    return held;
  },
  d3AtlasRelease() {
    return (window as any).probeG();
  },

  /** F: transparent Canvas over a magenta page background. The runner
   * screenshots the page between prepare and dispose. */
  async transparent(options: { half: boolean; overlay: boolean; control?: boolean; owner?: boolean }) {
    const h = await harness({ left: 0, top: 0, width: 120, height: 90, half: options.half });
    (window as any).probeF = h;
    const { scene, camera } = plainScene();
    h.renderer.setClearColor(0x000000, 0);
    // Control: plain Three (owner disposed) with a solid mesh, so the
    // screenshot path is proven to see this canvas at all.
    if (options.owner === false) h.owner.dispose();
    if (options.control) {
      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(100, 100),
        new THREE.MeshBasicNodeMaterial({ color: "#00ff00" }),
      );
      mesh.position.z = -1;
      scene.add(mesh);
    }
    // Premultiplied green at half coverage.
    if (options.overlay)
      h.owner.register(
        rectOverlay(options.control ? [0.5, 0, 0, 0.5] : [0, 0.5, 0, 0.5], [20, 10, 60, 40]),
      );
    h.renderer.render(scene, camera);
    // Read the format in the render task: getCurrentTexture() after the
    // frame presents (any await) acquires a fresh texture and presents it
    // blank over the frame under test.
    const format = (h.renderer.getContext() as GPUCanvasContext).getCurrentTexture().format;
    const raw = options.half ? undefined : await readSurface(h.renderer);
    await tick();
    const at = (x: number, y: number) =>
      raw ? raw.raw.slice((y * raw.width + x) * 4, (y * raw.width + x) * 4 + 4) : undefined;
    return {
      format,
      insideSurface: at(30, 20),
      outsideSurface: at(90, 70),
      presents: h.presents,
    };
  },
  transparentDispose() {
    destroy((window as any).probeF);
  },
};
(window as any).probesReady = true;
