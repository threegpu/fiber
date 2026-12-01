import * as THREE from "three/webgpu";
import { vec4 } from "three/tsl";
import { GpuDocument } from "../src/gpu-document";
import { ShapeBatch } from "../src/shape-batch";
import { ShapeRenderer } from "../src/shape-renderer";

const WIDTH = 512, HEIGHT = 256;
function cancellable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((done, fail) => {
    const stop = () => { signal.removeEventListener("abort", stop); fail(new Error("Observation cancelled")); };
    signal.addEventListener("abort", stop, { once: true });
    promise.then((value) => { signal.removeEventListener("abort", stop); done(value); },
      (error) => { signal.removeEventListener("abort", stop); fail(error); });
    if (signal.aborted) stop();
  });
}

type CaptureOptions = {
  nextFrame: () => Promise<void>;
  signal?: AbortSignal;
  isAlive?: () => boolean;
  onCase?: (row: any) => void | Promise<void>;
};

// This intentionally observes the real retained renderer without adding a GPU
// update kernel. It cannot establish GPU computation or a CPU-faster exception.
export async function observeExistingRenderer(renderer: THREE.WebGPURenderer, sizes: number[], options: CaptureOptions) {
  const device = (renderer.backend as any).device;
  if (!(renderer.backend as any).isWebGPUBackend || !device) throw new Error("An initialized Canvas WebGPU renderer is required");
  if (!sizes.length || sizes.some((n) => ![32, 1024, 16384].includes(n))) throw new Error("Unsupported observation size");
  const check = () => { if (options.signal?.aborted || options.isAlive?.() === false) throw new Error("Observation cancelled"); };
  check();
  const previous = { size: renderer.getSize(new THREE.Vector2()), pixelRatio: renderer.getPixelRatio(),
    colorSpace: renderer.outputColorSpace, toneMapping: renderer.toneMapping, autoClear: renderer.autoClear,
    target: renderer.getRenderTarget() };
  renderer.setPixelRatio(1);
  renderer.setSize(WIDTH, HEIGHT, false);
  renderer.outputColorSpace = THREE.NoColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.autoClear = false;
  const rows: any[] = [];
  try {
    for (const size of sizes) for (const mode of ["static", "changed"]) {
      check();
      const document = new GpuDocument();
      const root = document.documentElement;
      const marks = Array.from({ length: size }, (_, i) => {
        const mark = document.createElementNS(root.namespaceURI, "circle");
        mark.setAttribute("cx", i === 0 ? 16 : 64 + (i % 128) * 3.4);
        mark.setAttribute("cy", i === 0 ? 16 : 16 + Math.floor(i / 128) * 1.7);
        mark.setAttribute("r", i === 0 ? 4 : 0.7);
        mark.setAttribute("fill", "#ffffff");
        root.appendChild(mark);
        return mark;
      });
      const batch = new ShapeBatch(root);
      const targets: THREE.RenderTarget[] = [];
      let renderCalls = 0;
      const context = {
        own: <T,>(resource: T) => resource,
        createTarget(options: { samples?: number; depthBuffer?: boolean } = {}) {
          const target = new THREE.RenderTarget(WIDTH, HEIGHT, { type: THREE.UnsignedByteType, samples: options.samples ?? 0, depthBuffer: options.depthBuffer ?? false });
          target.texture.colorSpace = THREE.NoColorSpace;
          targets.push(target);
          return target;
        },
        releaseTarget(target: THREE.RenderTarget) { target.dispose(); targets.splice(targets.indexOf(target), 1); },
        render(scene: THREE.Scene, camera: THREE.Camera, target: THREE.RenderTarget, options = { clear: true }) {
          renderCalls++;
          renderer.setRenderTarget(target);
          if (options.clear !== false) renderer.clear();
          renderer.render(scene, camera);
        },
      };
      const retained = new ShapeRenderer(batch, WIDTH, HEIGHT, context as any);
      const material = new THREE.NodeMaterial();
      material.depthTest = material.depthWrite = false;
      const quad = new THREE.QuadMesh(material);
      const input = { node: vec4(0, 0, 0, 1), width: WIDTH, height: HEIGHT, dpr: 1,
        colorSpace: THREE.NoColorSpace, alpha: "premultiplied" } as const;
      let outputNode: THREE.Node | undefined;
      const draw = async (phase: number) => {
        check();
        const start = performance.now();
        if (mode === "changed") marks.forEach((mark, i) => mark.setAttribute("cx", i === 0 ? 16 + phase * 16 : 64 + (i % 128) * 3.4 + phase));
        const mutated = performance.now();
        renderCalls = 0;
        batch.buffer.uploads = 0;
        const next = retained.compose(input);
        if (next !== outputNode) { material.fragmentNode = next; material.needsUpdate = true; outputNode = next; }
        renderer.setRenderTarget(null);
        renderer.clear();
        quad.render(renderer);
        const submitted = performance.now();
        await cancellable(device.queue.onSubmittedWorkDone(), options.signal);
        check();
        const completed = performance.now();
        return { cpuMutationMs: mutated - start, cpuSubmissionMs: submitted - mutated, completedWallMs: completed - start,
          dirtyInstanceSlots: batch.buffer.uploads, renderCalls,
          gpuExecutionMs: null, uploadedBytes: null, gpuResidentBytes: null };
      };
      const pixels = async () => {
        check();
        const data = await cancellable(renderer.readRenderTargetPixelsAsync(targets[0], 0, 0, WIDTH, HEIGHT), options.signal);
        check();
        const at = (x: number) => Number(data[(16 * WIDTH + x) * 4]);
        let drawn = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i] > 0) drawn++;
        return { marker: [at(16), at(32)], drawn };
      };
      // The pinned native backend cannot remove event listeners. Error scopes
      // catch this case's validation failures without retaining per-run closures.
      device.pushErrorScope("validation");
      let scopeOpen = true;
      try {
        await draw(0);
        const before = await pixels();
        const trials = [];
        for (let trial = 0; trial < 5; trial++) {
          const samples = [];
          for (let index = 0; index < 180; index++) {
            await cancellable(options.nextFrame(), options.signal);
            check();
            const sample = await draw(index % 2);
            if (index >= 60) samples.push(sample);
          }
          trials.push({ warmupIterations: 60, samples });
        }
        const after = await pixels();
        scopeOpen = false;
        const validationError = await cancellable(Promise.resolve(device.popErrorScope()), options.signal);
        if (validationError) throw new Error(String(validationError));
        const row = { size, mode, trials, pixels: { before: before.marker, after: after.marker, drawn: after.drawn } };
        if (before.marker[0] !== 255 || before.marker[1] !== 0 || after.drawn === 0 ||
          after.marker[0] !== (mode === "changed" ? 0 : 255) || after.marker[1] !== (mode === "changed" ? 255 : 0))
          throw new Error("Observation marker pixels failed");
        for (const trial of trials) for (const sample of trial.samples)
          if (sample.dirtyInstanceSlots !== (mode === "changed" ? size : 0) || sample.renderCalls <= 0 ||
            !Number.isFinite(sample.completedWallMs) || sample.completedWallMs <= 0)
            throw new Error("Observation samples failed");
        rows.push(row);
        check();
        await options.onCase?.(row);
        console.info(`Observed ${size} ${mode} circles: ${trials.length * 120} completed samples`);
      } finally {
        if (scopeOpen) await cancellable(Promise.resolve(device.popErrorScope()), options.signal).catch(() => null);
        retained.dispose(); material.dispose();
        for (const target of targets) target.dispose();
      }
    }
    return { kind: "hybrid-execution-observation", cpuExceptionApproved: false, backend: "webgpu", owningDevice: true,
      limitations: ["GPU execution time, upload bytes and total residency are unmeasured", "Completed-wall timing serializes GPU work; it is not normal frame cadence", "Static/changed are hybrid workloads, not CPU/GPU implementations", "Uses the actual ShapeRenderer in an isolated test context, not the full application"], rows };
  } finally {
    // Canvas owns the renderer/device; this probe owns only its draw resources.
    if (options.isAlive?.() !== false) {
      renderer.setRenderTarget(previous.target);
      renderer.setPixelRatio(previous.pixelRatio);
      renderer.setSize(previous.size.x, previous.size.y, false);
      renderer.outputColorSpace = previous.colorSpace;
      renderer.toneMapping = previous.toneMapping;
      renderer.autoClear = previous.autoClear;
    }
  }
}
