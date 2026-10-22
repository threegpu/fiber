// Flagged native build only. Worklets 0.10 forwards named/default imports, but
// not namespace imports (plugin isImport). Require three inside each worklet
// explicitly, as Bundle Mode's import-forwarding docs specify. No THREE object
// crosses runtimes. Captured helpers are worklets; defaults stay in the body (#69).
import * as THREE from 'three';
import type * as WebGPUThree from 'three/webgpu';
import { scheduleOnRN } from 'react-native-worklets';
import { clear, createRecorder, recentSummary, recordPresent, report, setStall, type Recorder, type ReportMeta } from './thread-stall';

export const MAIN_THREE_REVISION = THREE.REVISION;

export type LadderLine = { step: number; pass: boolean; value: string };
interface CState {
  rec: Recorder;
  lines: LadderLine[];
  stopped: boolean;
  renderer?: WebGPUThree.WebGPURenderer;
  geometry?: THREE.BoxGeometry;
  material?: WebGPUThree.MeshBasicNodeMaterial;
  initializing?: Promise<WebGPUThree.WebGPURenderer>;
  frame?: number;
  started?: number;
  frames: number;
  max: number;
  /** Intervals of 50 ms or more inside the stall-on window: tells stall-length gaps from jitter. */
  slow: number;
  measured: boolean;
}
function panelCState(): CState {
  'worklet';
  const g = globalThis as unknown as { __threadStallC?: CState };
  if (!g.__threadStallC) g.__threadStallC = { rec: createRecorder(), lines: [], stopped: false, frames: 0, max: 0, slow: 0, measured: false };
  return g.__threadStallC;
}
function panelCLine(step: number, pass: boolean, value: string) {
  'worklet';
  const s = panelCState();
  s.lines = [...s.lines.filter(line => line.step !== step), { step, pass, value }];
}
export function panelCEnvironment() {
  'worklet';
  return {
    bundleMode: (globalThis as unknown as { _WORKLETS_BUNDLE_MODE_ENABLED?: boolean })._WORKLETS_BUNDLE_MODE_ENABLED,
    raf: typeof requestAnimationFrame,
    now: typeof globalThis.performance?.now,
    gpu: typeof globalThis.navigator?.gpu,
    self: typeof (globalThis as unknown as { self?: unknown }).self,
  };
}
export function panelCRevision() {
  'worklet';
  const THREE: typeof import('three') = require('three');
  return THREE.REVISION;
}
/** The WebGPU constant objects are globals only on the main JS runtime. three reads GPUBufferUsage,
 * GPUTextureUsage and GPUMapMode as bare globals on its first render, so a dedicated runtime throws
 * "Property 'GPUTextureUsage' doesn't exist". The values are fixed by the WebGPU spec. */
function installWebGPUConstants(): string[] {
  'worklet';
  const g = globalThis as unknown as Record<string, unknown>;
  const spec: Record<string, Record<string, number>> = {
    GPUBufferUsage: { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 },
    GPUTextureUsage: { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 },
    GPUMapMode: { READ: 1, WRITE: 2 },
    GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
    GPUColorWrite: { RED: 1, GREEN: 2, BLUE: 4, ALPHA: 8, ALL: 15 },
  };
  const added: string[] = [];
  for (const name of Object.keys(spec)) {
    if (typeof g[name] === 'undefined') { g[name] = spec[name]; added.push(name); }
  }
  return added;
}
/** A release build hides the runtime's console. three reports problems through console.warn and
 * console.error, so show the latest of them on screen as line 4.8. */
function captureConsole() {
  'worklet';
  const g = globalThis as unknown as { console?: Record<string, unknown> };
  const c = g.console ?? (g.console = {});
  for (const level of ['warn', 'error']) {
    c[level] = (...args: unknown[]) => {
      let text = '';
      try { text = args.map(a => String(a)).join(' ').slice(0, 160); } catch { text = '(unprintable)'; }
      panelCLine(4.8, false, `console.${level}: ${text}`);
    };
  }
}
function disposePanelCRenderer() {
  'worklet';
  const s = panelCState();
  s.geometry?.dispose();
  s.material?.dispose();
  s.renderer?.dispose();
  s.geometry = undefined;
  s.material = undefined;
  s.renderer = undefined;
}
function makePanelCCube(canvas: HTMLCanvasElement) {
  'worklet';
  const THREE: typeof WebGPUThree = require('three');
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#101418');
  const camera = new THREE.PerspectiveCamera(50, canvas.width / canvas.height, 0.1, 100);
  camera.position.z = 4;
  const geometry = new THREE.BoxGeometry(1.6, 1.6, 1.6);
  const material = new THREE.MeshBasicNodeMaterial({ color: '#42a5f5' });
  const cube = new THREE.Mesh(geometry, material);
  scene.add(cube);
  return { scene, camera, geometry, material, cube };
}
function makePanelCRenderer(device: GPUDevice, context: GPUCanvasContext) {
  'worklet';
  const THREE: typeof WebGPUThree = require('three');
  // outputType fixes the canvas format (bgra8unorm). Without it three calls navigator.gpu.getPreferredCanvasFormat()
  // (WebGPUUtils.js:262), and a worklet runtime has no `navigator`: "Property 'navigator' doesn't exist".
  return new THREE.WebGPURenderer({ canvas: context.canvas as HTMLCanvasElement, context, device, antialias: false, outputType: THREE.UnsignedByteType });
}
function finishPanelCTiming(now: number) {
  'worklet';
  const s = panelCState();
  if (s.started === undefined || s.measured || now - s.started < 30_000) return;
  if (!s.lines.some(line => line.step === 5 && line.pass)) return;
  s.measured = true;
  const pass = s.frames >= 1000 && s.max < 50;
  panelCLine(6, pass, `30 s stall on: ${s.frames} frames; max ${s.max.toFixed(2)} ms; ${s.slow} gaps >= 50 ms (need >=1000 frames and max <50 ms). present() timing only; Ty checks visibility.`);
}
function stampPanelCPresent() {
  'worklet';
  const s = panelCState();
  const now = performance.now();
  const last = s.rec.last;
  recordPresent(s.rec, now);
  if (s.rec.mode === 'on' && s.started !== undefined && !s.measured) {
    // Count only frames inside the fixed window, never its first late frame.
    if (now - s.started <= 30_000) s.frames++;
    if (last !== null) {
      s.max = Math.max(s.max, now - last);
      if (now - last >= 50) s.slow++;
    }
    finishPanelCTiming(now);
  }
}
export async function startPanelCRenderer(device: GPUDevice, context: GPUCanvasContext) {
  'worklet';
  const s = panelCState();
  if (s.stopped) return;
  // Progress markers (4.1 to 4.4): when a step 4 line never appears, the last one says where it stopped.
  panelCLine(4.1, true, 'start entered');
  // three's Animation reads `self` and calls self.requestAnimationFrame inside Renderer.init, outside its
  // try/catch: with no `self` that throws after the backend is ready and init() never settles (silent hang).
  const g = globalThis as unknown as { self?: unknown; HermesInternal?: { enablePromiseRejectionTracker?: (o: object) => void } };
  if (typeof g.self === 'undefined') {
    g.self = globalThis;
    panelCLine(4.15, true, 'self was undefined in this runtime; set to globalThis');
  }
  const added = installWebGPUConstants();
  if (added.length > 0) panelCLine(4.16, true, `WebGPU constants missing in this runtime, set from the spec: ${added.join(', ')}`);
  captureConsole();
  // A promise that rejects with no handler is how init() hung silently: show it on screen.
  try {
    g.HermesInternal?.enablePromiseRejectionTracker?.({
      allRejections: true,
      onUnhandled: (_id: number, error: unknown) => panelCLine(4.9, false, `unhandled rejection: ${String(error)}`),
    });
  } catch { /* the tracker is a diagnostic only */ }
  try {
    const renderer = makePanelCRenderer(device, context);
    s.renderer = renderer;
    panelCLine(4.2, true, 'WebGPURenderer constructed');
    s.initializing = renderer.init();
    await s.initializing;
    panelCLine(4.3, true, 'renderer.init() resolved');
    if (s.stopped) { disposePanelCRenderer(); return; }
    const { scene, camera, geometry, material, cube } = makePanelCCube(context.canvas as HTMLCanvasElement);
    s.geometry = geometry;
    s.material = material;
    panelCLine(4.4, true, 'scene built');
    renderer.render(scene, camera);
    (context as GPUCanvasContext & { present(): void }).present();
    stampPanelCPresent();
    panelCLine(4, true, 'dedicated runtime rendered/presented once');
    if (typeof requestAnimationFrame !== 'function') throw new Error('runtime has no requestAnimationFrame');
    panelCLine(5, true, 'loop started: runtime rAF, timer-driven (Worklets 0.10, 16 ms polling); timing test pending');
    // Worklets 0.10 workletRuntime/requestAnimationFramePolyfill.ts uses a
    // timer internally. We only use the runtime callback; no app timer here.
    const t0 = performance.now();
    const panelCFrame = () => {
      if (s.stopped) return;
      try {
        const now = performance.now();
        cube.rotation.x = (now - t0) * 0.0007;
        cube.rotation.y = (now - t0) * 0.001;
        renderer.render(scene, camera);
        (context as GPUCanvasContext & { present(): void }).present();
        stampPanelCPresent();
        s.frame = requestAnimationFrame(panelCFrame);
      } catch (e) {
        s.stopped = true;
        panelCLine(5, false, String(e));
      }
    };
    s.frame = requestAnimationFrame(panelCFrame);
  } catch (e) {
    panelCLine(s.lines.some(line => line.step === 4 && line.pass) ? 5 : 4, false, String(e));
    disposePanelCRenderer();
  } finally {
    s.initializing = undefined;
  }
}
/** Stateless, one-frame UI diagnostic. Same renderer and scene, no UI frame loop
 * and no global state that could survive a remount or interfere with panel B. */
export async function diagnosePanelCOnUI(device: GPUDevice, context: GPUCanvasContext, done: (pass: boolean, value: string) => void) {
  'worklet';
  let renderer: WebGPUThree.WebGPURenderer | undefined;
  let made: ReturnType<typeof makePanelCCube> | undefined;
  let error: string | undefined;
  try {
    renderer = makePanelCRenderer(device, context);
    await renderer.init();
    made = makePanelCCube(context.canvas as HTMLCanvasElement);
    renderer.render(made.scene, made.camera);
    (context as GPUCanvasContext & { present(): void }).present();
  } catch (e) { error = String(e); }
  finally {
    try {
      made?.geometry.dispose();
      made?.material.dispose();
      renderer?.dispose();
    } catch (e) { error = `${error ?? ''} cleanup: ${String(e)}`; }
  }
  // Worklets 0.10 runOnUIAsync/runOnRuntimeAsync serialize the immediate return
  // value, including an async function's Promise. Send only plain results instead.
  scheduleOnRN(done, error === undefined, error ?? 'UI rendered/presented once; dedicated runtime still BLOCKED');
}
export function setPanelCStall(on: boolean) {
  'worklet';
  const s = panelCState();
  if (s.rec.mode === (on ? 'on' : 'off')) return;
  setStall(s.rec, on);
  s.started = on ? performance.now() : undefined;
  s.frames = 0;
  s.max = 0;
  s.slow = 0;
  s.measured = false;
  s.lines = s.lines.filter(line => line.step !== 6);
}
export function clearPanelC() {
  'worklet';
  const s = panelCState();
  clear(s.rec);
  s.started = s.rec.mode === 'on' ? performance.now() : undefined;
  s.frames = 0;
  s.max = 0;
  s.slow = 0;
  s.measured = false;
  s.lines = s.lines.filter(line => line.step !== 6);
}
export function panelCSnapshot() {
  'worklet';
  const s = panelCState();
  // A live runtime with a stalled frame loop must also finish with FAIL.
  finishPanelCTiming(performance.now());
  return { lines: [...s.lines], off: recentSummary(s.rec, 'off', 1200), on: recentSummary(s.rec, 'on', 1200) };
}
export function panelCReport(meta: ReportMeta) {
  'worklet';
  return report(panelCState().rec, meta);
}
export async function stopPanelC(done: (error: string | null) => void) {
  'worklet';
  try {
    const s = panelCState();
    s.stopped = true;
    if (s.frame !== undefined) cancelAnimationFrame(s.frame);
    // Let an in-flight init finish before the JS owner destroys its device.
    try { await s.initializing; } catch { /* The ladder records init errors. */ }
    disposePanelCRenderer();
    scheduleOnRN(done, null);
  } catch (e) { scheduleOnRN(done, String(e)); }
}
