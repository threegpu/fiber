// gpu-motion M1b: panel B of the thread-stall route. A raw react-native-webgpu
// triangle drawn and presented from the worklets UI runtime, which has its own
// display link, so the JS stall cannot block it. Every function here is a
// worklet: the JS thread calls them through scheduleOnUI / runOnUISync, and
// scripts/thread-stall-ui.fixture.ts calls them directly.
//
// The GPU objects are made on the JS thread (react-native-webgpu registers them
// for worklet serialization) and handed over once. Only the frame runs here.
import { clear, createRecorder, recentSummary, recordPresent, report, setStall, type Mode, type Recorder, type ReportMeta, type Summary } from "./thread-stall";

export interface UiTriangle {
  device: GPUDevice;
  context: GPUCanvasContext;
  pipeline: GPURenderPipeline;
  bindGroup: GPUBindGroup;
  /** 16 bytes; the first f32 is the triangle's angle in radians. */
  uniform: GPUBuffer;
}

interface UiState {
  rec: Recorder;
  running: boolean;
  /** Bumped on every start, so a loop from an earlier mount stops itself. */
  generation: number;
  /** Highest ticket a stop has used. A start with a ticket at or below it was overtaken. */
  stoppedUpTo: number;
  issued: number;
}

function uiState(): UiState {
  "worklet";
  const g = globalThis as unknown as { __threadStallB?: UiState };
  if (!g.__threadStallB) g.__threadStallB = { rec: createRecorder(), running: false, generation: 0, stoppedUpTo: 0, issued: 0 };
  return g.__threadStallB;
}

/** One ticket per mount, in increasing order. The UI runtime owns the counter so it survives
 * a refresh of the JS module. */
export function takeUiTicket(): number {
  "worklet";
  const s = uiState();
  return ++s.issued;
}

/** scheduleOnUI queues the start while runOnUISync stops at once, so a stop can overtake its
 * own start; the ticket lets the late start see that and do nothing. */
export function startUiTriangle(gpu: UiTriangle, ticket: number) {
  "worklet";
  const s = uiState();
  if (ticket <= s.stoppedUpTo) return;
  s.rec = createRecorder();
  s.running = true;
  const generation = ++s.generation;
  const angle = new Float32Array(1);
  const t0 = performance.now();
  const frame = () => {
    if (!s.running || s.generation !== generation) return;
    angle[0] = ((performance.now() - t0) / 1000) * 1.5;
    gpu.device.queue.writeBuffer(gpu.uniform, 0, angle);
    const encoder = gpu.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: gpu.context.getCurrentTexture().createView(),
          clearValue: [0.06, 0.08, 0.1, 1],
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    pass.setPipeline(gpu.pipeline);
    pass.setBindGroup(0, gpu.bindGroup);
    pass.draw(3);
    pass.end();
    gpu.device.queue.submit([encoder.finish()]);
    // React Native only: present() runs on the calling thread, here the UI thread.
    (gpu.context as GPUCanvasContext & { present(): void }).present();
    recordPresent(s.rec, performance.now());
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

export function stopUiTriangle(ticket: number) {
  "worklet";
  const s = uiState();
  s.running = false;
  if (ticket > s.stoppedUpTo) s.stoppedUpTo = ticket;
}

export function setUiStall(on: boolean) {
  "worklet";
  setStall(uiState().rec, on);
}

export function clearUi() {
  "worklet";
  clear(uiState().rec);
}

export function uiSummary(mode: Mode, window: number): Summary {
  "worklet";
  return recentSummary(uiState().rec, mode, window);
}

export function uiReport(meta: ReportMeta) {
  "worklet";
  return report(uiState().rec, meta);
}

/** Rotates three vertices by the angle in the uniform; flat green. */
export const TRIANGLE_WGSL = /* wgsl */ `
@group(0) @binding(0) var<uniform> angle: vec4f;

@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(0.0, 0.6), vec2f(-0.52, -0.3), vec2f(0.52, -0.3));
  let c = cos(angle.x);
  let s = sin(angle.x);
  let v = p[i];
  return vec4f(c * v.x - s * v.y, s * v.x + c * v.y, 0.0, 1.0);
}

@fragment fn fs() -> @location(0) vec4f {
  return vec4f(0.3, 0.69, 0.31, 1.0);
}
`;
