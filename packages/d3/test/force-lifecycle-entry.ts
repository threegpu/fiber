import { WebGPURenderer, Scene, OrthographicCamera, Color } from "three/webgpu";
import { ownCanvasOutput } from "../../fiber/src/canvas-output";
import { createForceSystem, forceLossSubscriberCount } from "../src/force-gpu/system";

// TS's DOM interfaces omit this runtime WebGPU constant namespace.
declare const GPUBufferUsage: { readonly STORAGE: number };

function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
const canvas = document.querySelector("canvas")!;
const renderer = new WebGPURenderer({ canvas, antialias: false });
await renderer.init();
const device = (renderer.backend as unknown as { device: GPUDevice }).device;
const storageBuffers = new Map<GPUBuffer, number>();
const createBuffer = device.createBuffer.bind(device);
device.createBuffer = (descriptor) => {
  const buffer = createBuffer(descriptor);
  if (buffer.usage & GPUBufferUsage.STORAGE) {
    storageBuffers.set(buffer, buffer.size);
    const destroy = buffer.destroy.bind(buffer);
    buffer.destroy = () => { storageBuffers.delete(buffer); destroy(); };
  }
  return buffer;
};
const errors: string[] = [];
device.addEventListener("uncapturederror", (e: GPUUncapturedErrorEvent) => errors.push(e.error.message));
const output = ownCanvasOutput(renderer, () => {});
const scene = new Scene(); scene.background = new Color(0);
const camera = new OrthographicCamera(-150, 150, 150, -150, 0.1, 100); camera.position.z = 10;
const memory = () => {
  const m = renderer.info.memory as unknown as { storageAttributes: number; storageAttributesSize: number; geometries: number };
  return { storage: m.storageAttributes, bytes: m.storageAttributesSize, geometries: m.geometries,
    subscribers: forceLossSubscriberCount(renderer), gpuStorage: storageBuffers.size,
    gpuStorageBytes: [...storageBuffers.values()].reduce((a, b) => a + b, 0) };
};
const graph = (count: number) => ({ nodes: Array.from({ length: count }, (_, i) => ({
  x: i % 8 * 8 - 28, y: Math.floor(i / 8) * 8 - 28,
})), links: Array.from({ length: Math.max(0, count - 1) }, (_, i) => ({ source: Math.floor(i / 2), target: i + 1 })) });
const render = async () => { renderer.render(scene, camera); await device.queue.onSubmittedWorkDone(); return canvas.toDataURL(); };

async function proof() {
  const cycles: { count: number; active: ReturnType<typeof memory>; released?: ReturnType<typeof memory> }[] = [];
  // Canvas/Three lazily allocate a shared background geometry on first draw.
  // Establish that owner's baseline before measuring graph-owned resources.
  await render();
  const baseline = memory();
  let before = "", after = "";
  const info = device.adapterInfo;
  const adapter = { vendor: info.vendor, architecture: info.architecture, isFallbackAdapter: info.isFallbackAdapter };
  try {
    for (let i = 0; i < 30; i++) {
      const count = i % 3 === 2 ? 0 : i % 3 === 0 ? 64 : 65;
      const system = createForceSystem(renderer, graph(count)); scene.add(system.group);
      const seededPositions = [...system.state.buffers.nodes.array];
      try {
        const first = await render(); if (i === 0) before = first;
        system.tick(); await render();
        const computed = renderer.info.compute.calls;
        system.setPaused(true);
        for (let j = 0; j < 10; j++) { system.tick(); await render(); }
        check(renderer.info.compute.calls === computed, "paused graph still dispatched");
        if (count) { system.setPin(0, { fx: 0, fy: 0 }); system.reheat(); }
        system.setPaused(false); system.tick();
        const final = await render(); if (i === 0) after = final;
        check(system.state.buffers.nodes.version === 0, "CPU position upload in complete graph");
        check([...system.state.buffers.nodes.array].every((v, j) => v === seededPositions[j]), "CPU position mirror changed");
        check(memory().subscribers === 1, "wrong active device-loss subscriber count");
        cycles.push({ count, active: memory() });
      } finally { system.dispose(); }
      const released = memory();
      check(released.storage === baseline.storage && released.bytes === baseline.bytes, "storage retained after release");
      check(released.geometries === baseline.geometries, "geometry retained after release");
      check(released.gpuStorage === baseline.gpuStorage && released.gpuStorageBytes === baseline.gpuStorageBytes,
        "storage GPUBuffer.destroy was not called");
      check(released.subscribers === 0, "disposed generation retained a device-loss callback");
      check(scene.children.length === 0, "disposed graph stayed in scene");
      cycles[cycles.length - 1].released = released;
    }
    const observed: string[] = [];
    const final = createForceSystem(renderer, graph(64), (message) => observed.push(message));
    scene.add(final.group); final.tick(); await render();
    const countBeforeLoss = renderer.info.compute.calls;
    device.destroy(); await device.lost; await Promise.resolve();
    check(final.lost && observed.length === 1, "owner destruction did not stop active generation");
    final.setPaused(false); final.tick();
    check(renderer.info.compute.calls === countBeforeLoss, "lost graph submitted more work");
    final.dispose();
    check(memory().subscribers === 0, "lost generation retained its callback");
    check(errors.length === 0, errors.join("; "));
    return { kind: "force-lifecycle-correctness", adapter, cycles, baseline, final: memory(), before, after,
      lossControl: "fixture-owned-device-destroy", lossNotifications: observed.length, errors, speedClaim: false };
  } finally { output.dispose(); renderer.dispose(); }
}
(window as unknown as { forceLifecycleProof: typeof proof }).forceLifecycleProof = proof;
