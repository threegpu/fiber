import * as THREE from "three/webgpu";
import { vec4 } from "three/tsl";
import { GpuDocument } from "../src/gpu-document";
import { ShapeBatch } from "../src/shape-batch";
import { ShapeRenderer } from "../src/shape-renderer";

const WIDTH = 512, HEIGHT = 256;
const frame = () => new Promise<void>((done, fail) => {
  if (document.hidden) { fail(new Error("Observation page became hidden")); return; }
  const timeout = setTimeout(() => fail(new Error("Observation frame timed out")), 5000);
  requestAnimationFrame(() => {
    clearTimeout(timeout);
    if (document.hidden) fail(new Error("Observation page became hidden"));
    else done();
  });
});

// This intentionally observes the real retained renderer without adding a GPU
// update kernel. It cannot establish GPU computation or a CPU-faster exception.
async function observe(sizes: number[]) {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) throw new Error("No WebGPU adapter");
  const device = await adapter.requestDevice();
  const renderer = new THREE.WebGPURenderer({ canvas: document.querySelector("canvas")!, device, antialias: false });
  await renderer.init();
  if (!(renderer.backend as any).isWebGPUBackend || (renderer.backend as any).device !== device)
    throw new Error("Renderer must use the requested WebGPU device");
  renderer.setSize(WIDTH, HEIGHT, false);
  renderer.outputColorSpace = THREE.NoColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.autoClear = false;
  const errors: string[] = [];
  device.addEventListener("uncapturederror", (e: any) => errors.push(String(e.error)));
  const rows: any[] = [];
  try {
    for (const size of sizes) for (const mode of ["static", "changed"]) {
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
        createTarget(options: { samples?: number } = {}) {
          const target = new THREE.RenderTarget(WIDTH, HEIGHT, { type: THREE.UnsignedByteType, samples: options.samples ?? 0 });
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
        const start = performance.now();
        if (mode === "changed") marks.forEach((mark, i) => mark.setAttribute("cx", i === 0 ? 16 + phase * 16 : 64 + (i % 128) * 3.4 + phase));
        const mutated = performance.now();
        renderCalls = 0;
        const next = retained.compose(input);
        if (next !== outputNode) { material.fragmentNode = next; material.needsUpdate = true; outputNode = next; }
        renderer.setRenderTarget(null);
        renderer.clear();
        quad.render(renderer);
        const submitted = performance.now();
        await device.queue.onSubmittedWorkDone();
        const completed = performance.now();
        return { cpuMutationMs: mutated - start, cpuSubmissionMs: submitted - mutated, completedWallMs: completed - start,
          dirtyInstanceSlots: batch.buffer.uploads, renderCalls,
          gpuExecutionMs: null, uploadedBytes: null, gpuResidentBytes: null };
      };
      const pixels = async () => {
        const data = await renderer.readRenderTargetPixelsAsync(targets[0], 0, 0, WIDTH, HEIGHT);
        const at = (x: number) => Number(data[(16 * WIDTH + x) * 4]);
        let drawn = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i] > 0) drawn++;
        return { marker: [at(16), at(32)], drawn };
      };
      try {
        await draw(0);
        const before = await pixels();
        const trials = [];
        for (let trial = 0; trial < 5; trial++) {
          const samples = [];
          for (let index = 0; index < 180; index++) {
            await frame();
            const sample = await draw(index % 2);
            if (index >= 60) samples.push(sample);
          }
          trials.push({ warmupIterations: 60, samples });
        }
        const after = await pixels();
        rows.push({ size, mode, trials, pixels: { before: before.marker, after: after.marker, drawn: after.drawn } });
        console.info(`Observed ${size} ${mode} circles: ${trials.length * 120} completed samples`);
      } finally {
        retained.dispose(); material.dispose();
        for (const target of targets) target.dispose();
      }
    }
    if (errors.length) throw new Error(errors.join("\n"));
    const info = adapter.info as any;
    return { kind: "hybrid-execution-observation", cpuExceptionApproved: false, backend: "webgpu", owningDevice: true,
      adapter: { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description,
        isFallbackAdapter: info.isFallbackAdapter ?? (adapter as any).isFallbackAdapter ?? null },
      limitations: ["GPU execution time, upload bytes and total residency are unmeasured", "Completed-wall timing serializes GPU work; it is not normal frame cadence", "Static/changed are hybrid workloads, not CPU/GPU implementations", "Uses the actual ShapeRenderer in an isolated test context, not the full application"], rows };
  } finally { renderer.dispose(); device.destroy(); }
}

(window as any).executionObservation = observe;
