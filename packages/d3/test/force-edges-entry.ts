import { WebGPURenderer, Scene, OrthographicCamera, Color, InstancedMesh } from "three/webgpu";
import { ownCanvasOutput } from "../../fiber/src/canvas-output";
import { ShapeBatch } from "../src/shape-batch";
import { createForceState } from "../src/force-gpu/state";
import { createForceIntegrator } from "../src/force-gpu/integrator";
import { createForceNodeMesh } from "../src/force-gpu/node-renderer";
import { createForceEdgeMesh } from "../src/force-gpu/edge-renderer";

function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
let deviceRequests = 0;
const requestAdapter = navigator.gpu.requestAdapter.bind(navigator.gpu);
navigator.gpu.requestAdapter = async (...args) => {
  const adapter = await requestAdapter(...args);
  if (adapter) {
    const requestDevice = adapter.requestDevice.bind(adapter);
    adapter.requestDevice = (...args) => { deviceRequests++; return requestDevice(...args); };
  }
  return adapter;
};
const canvas = document.querySelector("canvas")!;
const renderer = new WebGPURenderer({ canvas, antialias: false });
await renderer.init();
const backend = renderer.backend as unknown as { device: GPUDevice; get(key: object): { buffer: GPUBuffer } };
const device = backend.device;
const errors: string[] = [];
device.addEventListener("uncapturederror", (event: GPUUncapturedErrorEvent) => errors.push(event.error.message));
let presents = 0;
const output = ownCanvasOutput(renderer, () => { presents++; });

async function proof() {
  const scene = new Scene(); scene.background = new Color(0);
  const camera = new OrthographicCamera(0, 256, 0, 256, 0.1, 100); camera.position.z = 10;
  const state = createForceState(renderer, { nodes: [
    { x: 40, y: 50, vx: 6, vy: 2 }, { x: 120, y: 100, fx: 120, fy: 100 },
    { x: 200, y: 30, fx: 200, fy: 30 }, { x: 200, y: 130, fx: 200, fy: 130 },
  ], links: [{ source: 0, target: 1 }, { source: 0, target: 2 }, { source: 2, target: 3 },
    { source: 0, target: 3 }, { source: 1, target: 2 }] });
  const integrator = createForceIntegrator(state, { alphaDecay: 0, retention: 1, strengthX: 0, strengthY: 0 });
  const view = createForceNodeMesh(state, { color: "#ff0000" });
  const edges = createForceEdgeMesh(state); scene.add(view.mesh, edges.mesh);
  const edgeGeometry = edges.mesh.geometry;
  const initial = [...state.buffers.nodes.array];
  const render = async () => { renderer.render(scene, camera); await device.queue.onSubmittedWorkDone(); return canvas.toDataURL(); };
  const readback = renderer.getArrayBufferAsync;
  const encoderFactory = device.createCommandEncoder.bind(device);
  const writeBuffer = device.queue.writeBuffer.bind(device.queue);
  const sync = ShapeBatch.prototype.sync, setMatrix = InstancedMesh.prototype.setMatrixAt;
  const hits = { snapshots: 0, positionCopies: 0, positionWrites: 0, markUpdates: 0, matrices: 0 };
  let guarded = false;
  try {
    const before = await render();
    const gpuBuffer = backend.get(state.buffers.nodes).buffer;
    check(gpuBuffer, "position buffer was not allocated by drawing");
    check(view.positionAttribute === state.buffers.nodes, "draw uses a different attribute");
    renderer.getArrayBufferAsync = () => { hits.snapshots++; throw new Error("steady-frame position snapshot forbidden"); };
    device.createCommandEncoder = (...args) => {
      const encoder = encoderFactory(...args), copy = encoder.copyBufferToBuffer.bind(encoder);
      encoder.copyBufferToBuffer = ((...args: unknown[]) => {
        if (args[0] === gpuBuffer) { hits.positionCopies++; throw new Error("steady-frame position copy forbidden"); }
        return Reflect.apply(copy, encoder, args);
      }) as GPUCommandEncoder["copyBufferToBuffer"];
      return encoder;
    };
    device.queue.writeBuffer = (...args: Parameters<GPUQueue["writeBuffer"]>) => {
      if (args[0] === gpuBuffer) { hits.positionWrites++; throw new Error("steady-frame position upload forbidden"); }
      return writeBuffer(...args);
    };
    ShapeBatch.prototype.sync = () => { hits.markUpdates++; throw new Error("CPU mark update forbidden"); };
    InstancedMesh.prototype.setMatrixAt = () => { hits.matrices++; throw new Error("CPU instance matrix update forbidden"); };
    guarded = true;
    for (let i = 0; i < 4; i++) { integrator.step(); await render(); }
    const after = canvas.toDataURL();
    integrator.setPin(0, { fx: 20, fy: 20 }); integrator.step(); const pinned = await render();
    renderer.setPixelRatio(2);
    renderer.setSize(384, 192, false); camera.right = 384; camera.bottom = 192; camera.updateProjectionMatrix();
    integrator.step(); const resized = await render();
    check(backend.get(state.buffers.nodes).buffer === gpuBuffer, "position buffer changed during the frame path");
    check(state.buffers.nodes.version === 0, "CPU position attribute was dirtied");
    check([...state.buffers.nodes.array].every((value, i) => value === initial[i]), "CPU position mirror changed");
    check(Object.values(hits).every((n) => n === 0), "forbidden CPU/readback path ran");
    check(deviceRequests === 1, "more than one GPU device requested");
    check(presents === 7, "Canvas must present each frame exactly once");
    // Leave the guarded frame section before taking one verification snapshot.
    renderer.getArrayBufferAsync = readback;
    device.createCommandEncoder = encoderFactory;
    device.queue.writeBuffer = writeBuffer;
    const positions = [...new Float32Array(await renderer.getArrayBufferAsync(state.buffers.nodes))];
    check(positions[0] === 20 && positions[1] === 20, "computed motion differs from the pixel oracle");
    check(positions[4] === 120 && positions[5] === 100, "pinned node moved");
    check(errors.length === 0, errors.join("; "));
    check(edges.mesh.geometry === edgeGeometry, "edge geometry replaced during frames");
    check(edges.positionAttribute === state.buffers.nodes && edges.endpointAttribute === state.buffers.endpoints,
      "edge view disconnected from state storage");
    check(state.buffers.endpoints.version === 0, "endpoint indexes were uploaded during frames");
    const info = device.adapterInfo;
    return { kind: "force-edge-draw-correctness", before, after, pinned, resized,
      positions, hits, deviceRequests, presents, guarded, adapter: {
        vendor: info.vendor, architecture: info.architecture, device: info.device,
        description: info.description, isFallbackAdapter: info.isFallbackAdapter,
      }, errors, speedClaim: false };
  } finally {
    renderer.getArrayBufferAsync = readback; device.createCommandEncoder = encoderFactory;
    device.queue.writeBuffer = writeBuffer; ShapeBatch.prototype.sync = sync; InstancedMesh.prototype.setMatrixAt = setMatrix;
    scene.remove(view.mesh, edges.mesh); edges.dispose(); view.dispose(); integrator.dispose(); state.dispose(); output.dispose(); renderer.dispose();
    navigator.gpu.requestAdapter = requestAdapter;
  }
}
(window as unknown as { forceEdgesProof: typeof proof }).forceEdgesProof = proof;
