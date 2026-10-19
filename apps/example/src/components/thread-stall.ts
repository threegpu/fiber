// gpu-motion M1a: the recorder behind the thread-stall route. Pure, so the fixture
// (scripts/thread-stall.fixture.ts) drives the same code the route runs.
//
// The route stamps each screen frame right after Canvas's present() returns and
// files the gap since the previous present under the stall mode that was live for
// both. A toggle drops the pending present, so no interval spans both modes.

export type Mode = "off" | "on";

export interface Summary {
  n: number;
  p50: number | null;
  p95: number | null;
  max: number | null;
}

export interface Recorder {
  readonly cap: number;
  mode: Mode;
  last: number | null;
  intervals: Record<Mode, number[]>;
  stalls: { start: number; end: number }[];
}

/** Ten minutes of 60 Hz frames per mode, then the oldest go first. */
export const DEFAULT_CAP = 36_000;

// The recorder functions are worklets: panel B keeps its own recorder on the UI
// runtime (thread-stall-ui.ts). On the JS thread they are ordinary functions.

// No default parameters that read outer names in a worklet: they run before the body
// unpacks its closure, so on the UI runtime the name does not exist yet.
export function createRecorder(cap?: number): Recorder {
  "worklet";
  return { cap: cap ?? DEFAULT_CAP, mode: "off", last: null, intervals: { off: [], on: [] }, stalls: [] };
}

function push<T>(xs: T[], x: T, cap: number) {
  "worklet";
  xs.push(x);
  if (xs.length > cap) xs.shift();
}

export function recordPresent(rec: Recorder, now: number) {
  "worklet";
  if (rec.last !== null) push(rec.intervals[rec.mode], now - rec.last, rec.cap);
  rec.last = now;
}

export function setStall(rec: Recorder, on: boolean) {
  "worklet";
  const mode: Mode = on ? "on" : "off";
  if (mode === rec.mode) return;
  rec.mode = mode;
  rec.last = null;
}

/** Drop everything recorded so far (warm-up, shader compiles); keep the mode. */
export function clear(rec: Recorder) {
  "worklet";
  rec.intervals = { off: [], on: [] };
  rec.stalls = [];
  rec.last = null;
}

/** Hold the calling thread for at least `ms`. Returns how long it held. */
export function busyWait(ms: number, now: () => number = () => performance.now()): number {
  const start = now();
  let t = start;
  while (t - start < ms) t = now();
  return t - start;
}

/** One stall on the calling thread, recorded as a window so a report shows it ran. */
export function stall(rec: Recorder, ms: number, now: () => number = () => performance.now()) {
  const start = now();
  busyWait(ms, now);
  push(rec.stalls, { start, end: now() }, rec.cap);
}

function rank(sorted: number[], q: number): number {
  "worklet";
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)];
}

/** Nearest-rank percentile; null for no samples. */
export function percentile(xs: number[], q: number): number | null {
  if (xs.length === 0) return null;
  return rank([...xs].sort((a, b) => a - b), q);
}

export function summarize(xs: number[]): Summary {
  "worklet";
  if (xs.length === 0) return { n: 0, p50: null, p95: null, max: null };
  // Sorted once; no spread into Math.max, which can overflow Hermes's argument limit.
  const sorted = [...xs].sort((a, b) => a - b);
  return { n: xs.length, p50: rank(sorted, 0.5), p95: rank(sorted, 0.95), max: sorted[sorted.length - 1] };
}

/** The readout's summary over the last `window` intervals, so a long run does not
 * sort its whole history on the JS thread it is measuring. Reports use everything. */
export function recentSummary(rec: Recorder, mode: Mode, window: number): Summary {
  "worklet";
  return summarize(rec.intervals[mode].slice(-window));
}

interface Rendering {
  render: (...args: never[]) => unknown;
  getRenderTarget(): unknown;
}

/** Stamp each screen frame right after Canvas's present(). Canvas's output owner
 * replaces renderer.render and presents inside it, so wrapping the owner's render
 * from inside the scene times the present, not the command submission. Returns a
 * restore that leaves a later wrapper in place. A measuring tool, not an API. */
export function probeRender<G extends Rendering>(gl: G, onPresent: () => void): () => void {
  const owned = gl.render;
  const probe = function (this: unknown, ...args: never[]) {
    const toScreen = gl.getRenderTarget() === null;
    const result = owned.apply(gl, args);
    if (toScreen) onPresent();
    return result;
  } as G["render"];
  gl.render = probe;
  return () => {
    if (gl.render === probe) gl.render = owned;
  };
}

export interface ReportMeta {
  platform: string;
  version: string | number;
  /** A dev build's numbers are not evidence; the report says which it was. */
  dev: boolean;
  backend: string;
}

export function report(rec: Recorder, meta: ReportMeta) {
  "worklet";
  return {
    meta,
    timedAt: "after present()" as const,
    stallMs: rec.stalls.map((w) => w.end - w.start),
    summary: { off: summarize(rec.intervals.off), on: summarize(rec.intervals.on) },
    raw: { off: [...rec.intervals.off], on: [...rec.intervals.on] },
  };
}
