// gpu-motion M1a: the thread-stall route's numbers are only as good as the recorder behind them.
// Each interval lands in the mode (stall off / on) that was live for both of its presents, a
// toggle never yields an interval that spans both modes, percentiles are nearest-rank, and the
// busy-loop really holds the thread for the stall it reports.
//
// Mutants, each applied for real before this file was believed:
//   rank(): `Math.ceil(q * n) - 1` -> `Math.floor(q * n)`        -> "nearest rank" goes red
//   setStall(): delete `rec.last = null`                         -> "a toggle never spans modes" goes red
//   busyWait(): `while (now() - start < ms)` -> `if (...)`        -> "busy-wait holds the thread" goes red
//   recordPresent(): delete the cap shift                        -> "samples are bounded" goes red
//   clear(): delete `rec.last = null`                            -> "clear drops warm-up samples" goes red
//   probeRender(): stamp before `owned.apply`                     -> "stamps after the owner's present" goes red
//   probeRender(): drop the `toScreen` check                      -> "an offscreen render is not stamped" goes red
//   probeRender(): restore without the identity check             -> "restore leaves a later wrapper" goes red
//   recentSummary(): drop `.slice(-window)`                       -> "bounded recent window" goes red
// Run: tsx scripts/thread-stall.fixture.ts
import assert from "node:assert/strict";
import { busyWait, clear, createRecorder, percentile, probeRender, recentSummary, recordPresent, report, setStall, stall, summarize } from "../src/components/thread-stall";

function test(name: string, fn: () => void) {
  fn();
  console.log(`ok  ${name}`);
}

test("nearest rank", () => {
  const xs = [5, 1, 4, 2, 3, 10, 9, 8, 7, 6];
  assert.equal(percentile(xs, 0.5), 5);
  assert.equal(percentile(xs, 0.95), 10);
  assert.equal(percentile(xs, 0.1), 1);
  assert.equal(percentile([], 0.5), null);
  assert.deepEqual(summarize(xs), { n: 10, p50: 5, p95: 10, max: 10 });
  assert.deepEqual(summarize([]), { n: 0, p50: null, p95: null, max: null });
});

test("intervals land in the live mode", () => {
  const rec = createRecorder();
  for (const t of [0, 16, 33, 50]) recordPresent(rec, t);
  assert.deepEqual(rec.intervals.off, [16, 17, 17]);
  assert.deepEqual(rec.intervals.on, []);
});

test("a toggle never spans modes", () => {
  const rec = createRecorder();
  recordPresent(rec, 0);
  recordPresent(rec, 16);
  setStall(rec, true);
  // 300 ms after the last off-mode present: that gap belongs to neither mode.
  recordPresent(rec, 316);
  recordPresent(rec, 332);
  recordPresent(rec, 540);
  assert.deepEqual(rec.intervals.off, [16]);
  assert.deepEqual(rec.intervals.on, [16, 208]);
  setStall(rec, false);
  recordPresent(rec, 900);
  assert.deepEqual(rec.intervals.off, [16]);
});

test("busy-wait holds the thread", () => {
  let clock = 0;
  const now = () => (clock += 7);
  const held = busyWait(200, now);
  assert.ok(held >= 200, `held ${held} ms, expected at least 200`);
  assert.ok(held < 207 + 7, `held ${held} ms, overshot by more than one clock step`);
});

test("stalls are recorded as windows", () => {
  const rec = createRecorder();
  let clock = 1000;
  const now = () => (clock += 50);
  stall(rec, 200, now);
  assert.equal(rec.stalls.length, 1);
  const [w] = rec.stalls;
  assert.ok(w.end - w.start >= 200);
});

test("samples are bounded", () => {
  const rec = createRecorder(4);
  for (let t = 0; t <= 16 * 10; t += 16) recordPresent(rec, t);
  assert.equal(rec.intervals.off.length, 4);
  for (let i = 0; i < 10; i++) stall(rec, 0, () => i);
  assert.equal(rec.stalls.length, 4);
});

test("clear drops warm-up samples and the pending present", () => {
  const rec = createRecorder();
  // Toggle first, so only clear() can drop the pending present at 416.
  setStall(rec, true);
  for (const t of [0, 400, 416]) recordPresent(rec, t);
  stall(rec, 0, () => 1);
  clear(rec);
  assert.deepEqual(rec.intervals, { off: [], on: [] });
  assert.deepEqual(rec.stalls, []);
  assert.equal(rec.mode, "on");
  recordPresent(rec, 900);
  assert.deepEqual(rec.intervals.on, []);
});

// Shaped like Canvas's output owner: render() draws, then presents only a screen frame.
function ownedRenderer(log: string[]) {
  let target: object | null = null;
  return {
    getRenderTarget: () => target,
    setTarget(t: object | null) { target = t; },
    render(this: unknown, scene: string) {
      log.push(`draw ${scene}`);
      if (target === null) log.push("present");
      return scene;
    },
  };
}

test("the probe stamps after the owner's present, never before", () => {
  const log: string[] = [];
  const gl = ownedRenderer(log);
  const owned = gl.render;
  const restore = probeRender(gl, () => log.push("stamp"));
  assert.equal(gl.render("a"), "a");
  assert.deepEqual(log, ["draw a", "present", "stamp"]);
  restore();
  assert.equal(gl.render, owned);
});

test("an offscreen render is not stamped", () => {
  const log: string[] = [];
  const gl = ownedRenderer(log);
  probeRender(gl, () => log.push("stamp"));
  gl.setTarget({});
  gl.render("pass");
  assert.deepEqual(log, ["draw pass"]);
});

test("restore leaves a later wrapper in place", () => {
  const gl = ownedRenderer([]);
  const restore = probeRender(gl, () => {});
  const later = function (this: unknown, scene: string) { return scene; };
  gl.render = later;
  restore();
  assert.equal(gl.render, later);
});

test("the readout summarises a bounded recent window", () => {
  const rec = createRecorder();
  for (let t = 0; t <= 16 * 2000; t += 16) recordPresent(rec, t);
  // One old 300 ms gap, outside the window, must not reach the readout.
  rec.intervals.off[0] = 300;
  const s = recentSummary(rec, "off", 1200);
  assert.equal(s.n, 1200);
  assert.equal(s.max, 16);
  assert.equal(summarize(rec.intervals.off).max, 300);
});

test("report carries raw samples and summaries", () => {
  const rec = createRecorder();
  for (const t of [0, 16, 33]) recordPresent(rec, t);
  setStall(rec, true);
  for (const t of [100, 116, 330]) recordPresent(rec, t);
  const r = report(rec, { platform: "ios", version: "26.0", dev: false, backend: "WebGPU" });
  assert.deepEqual(r.raw.off, [16, 17]);
  assert.deepEqual(r.raw.on, [16, 214]);
  assert.deepEqual(r.summary.on, { n: 2, p50: 16, p95: 214, max: 214 });
  assert.equal(r.meta.dev, false);
  assert.equal(r.meta.backend, "WebGPU");
  assert.equal(r.timedAt, "after present()");
});
