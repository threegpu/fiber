import * as THREE from "three/webgpu";
import { observeExistingRenderer } from "./execution-observation-core";

const frame = () => new Promise<void>((done, fail) => {
  if (document.hidden) { fail(new Error("Observation page became hidden")); return; }
  const timeout = setTimeout(() => fail(new Error("Observation frame timed out")), 5000);
  requestAnimationFrame(() => {
    clearTimeout(timeout);
    if (document.hidden) fail(new Error("Observation page became hidden"));
    else done();
  });
});

async function observe(sizes: number[]) {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) throw new Error("No WebGPU adapter");
  const device = await adapter.requestDevice();
  const renderer = new THREE.WebGPURenderer({ canvas: document.querySelector("canvas")!, device, antialias: false });
  try {
    await renderer.init();
    if ((renderer.backend as any).device !== device) throw new Error("Renderer changed the owning device");
    renderer.setPixelRatio(1.25);
    renderer.setSize(640, 360, false);
    const previousTarget = new THREE.RenderTarget(16, 16);
    renderer.setRenderTarget(previousTarget);
    let disposals = 0, destructions = 0, renders = 0;
    const dispose = renderer.dispose.bind(renderer), destroy = device.destroy.bind(device), render = renderer.render.bind(renderer);
    renderer.dispose = () => { disposals++; dispose(); };
    device.destroy = () => { destructions++; destroy(); };
    renderer.render = (...args) => { renders++; return render(...args); };
    const cancelled = new AbortController();
    let atAbort = 0;
    try {
      await observeExistingRenderer(renderer, [32], { signal: cancelled.signal,
        nextFrame: async () => { atAbort = renders; cancelled.abort(); } });
      throw new Error("Cancellation did not stop capture");
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "Observation cancelled") throw error;
    }
    if (atAbort === 0 || renders !== atAbort) throw new Error("Capture rendered after cancellation");
    const result = await observeExistingRenderer(renderer, sizes, { nextFrame: frame });
    const restored = renderer.getSize(new THREE.Vector2());
    if (disposals !== 0 || destructions !== 0 || renderer.getRenderTarget() !== previousTarget ||
      renderer.getPixelRatio() !== 1.25 || restored.x !== 640 || restored.y !== 360 || !renderer.autoClear)
      throw new Error("Capture changed ownership or failed to restore renderer state");
    previousTarget.dispose();
    const info = adapter.info as any;
    return { ...result, adapter: { vendor: info.vendor, architecture: info.architecture, device: info.device,
      description: info.description, isFallbackAdapter: info.isFallbackAdapter ?? (adapter as any).isFallbackAdapter ?? null } };
  } finally { renderer.dispose(); device.destroy(); }
}

(window as any).executionObservation = observe;
