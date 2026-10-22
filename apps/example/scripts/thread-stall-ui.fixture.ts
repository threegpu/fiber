// gpu-motion M1b: panel B's loop runs on the worklets UI runtime, so the JS stall cannot block it.
// These drive the same worklets in Node with a fake GPU, requestAnimationFrame and clock: each
// frame presents before it is stamped, a stop ends the loop, and a restart never leaves two loops.
//
// Mutants, each applied for real before this file was believed:
//   startUiTriangle(): stamp before `context.present()`             -> "stamps after present" goes red
//   startUiTriangle(): ignore the ticket check                      -> "a stop that overtakes its start wins" goes red
//   startUiTriangle(): drop the generation check                    -> "a restart runs one loop" goes red
//   stopUiTriangle(): delete `s.running = false`                    -> "stop ends the loop" goes red
//   setUiStall(): no-op                                             -> "stall mode reaches the UI recorder" goes red
//   startUiTriangle(): remove the recorder reset                    -> "a re-mount starts a fresh recorder" goes red
//   takeUiTicket(): return a constant 1                             -> "a ticket taken after a stop starts the loop" goes red
// Run: tsx scripts/thread-stall-ui.fixture.ts
import assert from "node:assert/strict";
import { clearUi, startUiTriangle, stopUiTriangle, setUiStall, takeUiTicket, uiReport, uiSummary, type UiTriangle } from "../src/components/thread-stall-ui";

function test(name: string, fn: () => void) {
  fn();
  console.log(`ok  ${name}`);
}

const g = globalThis as unknown as {
  requestAnimationFrame: (cb: (t: number) => void) => number;
  __threadStallB?: unknown;
};
let queue: ((t: number) => void)[] = [];
g.requestAnimationFrame = (cb) => queue.push(cb);
let clock = 0;
const realNow = performance.now.bind(performance);
performance.now = () => clock;

function tick(ms: number) {
  clock += ms;
  const run = queue;
  queue = [];
  for (const cb of run) cb(clock);
}

function fakeGpu(log: string[]): UiTriangle {
  const pass = {
    setPipeline() {},
    setBindGroup() {},
    draw() { log.push("draw"); },
    end() {},
  };
  return {
    device: {
      queue: { writeBuffer() {}, submit() { log.push("submit"); } },
      createCommandEncoder: () => ({ beginRenderPass: () => pass, finish: () => ({}) }),
    },
    context: {
      getCurrentTexture: () => ({ createView: () => ({}) }),
      present() { log.push("present"); },
    },
    pipeline: {},
    bindGroup: {},
    uniform: {},
  } as unknown as UiTriangle;
}

let ticket: number;
const start = (gpu: UiTriangle) => startUiTriangle(gpu, ticket = takeUiTicket());
const stop = () => stopUiTriangle(ticket);

function reset() {
  queue = [];
  clock = 0;
  delete g.__threadStallB;
}

test("each frame draws, submits and presents, then is stamped", () => {
  reset();
  const log: string[] = [];
  start(fakeGpu(log));
  tick(16);
  tick(16);
  tick(17);
  assert.deepEqual(log.slice(0, 3), ["draw", "submit", "present"]);
  assert.deepEqual(uiSummary("off", 100), { n: 2, p50: 16, p95: 17, max: 17 });
  stop();
});

test("stamps after present", () => {
  reset();
  const order: string[] = [];
  const gpu = fakeGpu(order);
  const present = gpu.context.present.bind(gpu.context);
  // A present that takes 5 ms: a stamp taken before it would read 5 ms early.
  (gpu.context as { present(): void }).present = () => { clock += 5; present(); };
  start(gpu);
  tick(16);
  tick(11);
  // Frame 1 runs at 16 and presents at 21; frame 2 runs at 21 + 11 = 32 and presents at 37.
  // Equal-cost presents give the same interval either way, so check the stamp itself.
  const s = (g.__threadStallB as { rec: { last: number } }).rec;
  assert.equal(s.last, 37, "stamped before present (32) instead of after (37)");
  stop();
});

test("stop ends the loop", () => {
  reset();
  const log: string[] = [];
  start(fakeGpu(log));
  tick(16);
  stop();
  const before = log.length;
  tick(16);
  tick(16);
  assert.equal(log.length, before);
  assert.equal(queue.length, 0);
});

test("a ticket taken after a stop starts the loop", () => {
  reset();
  const log: string[] = [];
  const first = takeUiTicket();
  startUiTriangle(fakeGpu(log), first);
  tick(16);
  stopUiTriangle(first);

  const next = takeUiTicket();
  startUiTriangle(fakeGpu(log), next);
  log.length = 0;
  tick(16);
  assert.deepEqual(log, ["draw", "submit", "present"]);
  assert.ok(next > first, "a new mount's ticket must exceed the stopped ticket");
  stopUiTriangle(next);
});

test("a restart runs one loop", () => {
  reset();
  const log: string[] = [];
  start(fakeGpu(log));
  tick(16);
  stop();
  start(fakeGpu(log));
  log.length = 0;
  tick(16);
  assert.equal(log.filter((x) => x === "present").length, 1);
  stop();
});

test("a stop that overtakes its start wins", () => {
  reset();
  const log: string[] = [];
  const late = takeUiTicket();
  stopUiTriangle(late);
  startUiTriangle(fakeGpu(log), late);
  tick(16);
  tick(16);
  assert.deepEqual(log, []);
  assert.equal(queue.length, 0);
  start(fakeGpu(log));
  tick(16);
  assert.equal(log.filter((x) => x === "present").length, 1);
  stop();
});

test("stall mode reaches the UI recorder", () => {
  reset();
  start(fakeGpu([]));
  tick(16);
  tick(16);
  setUiStall(true);
  tick(16);
  tick(200);
  assert.deepEqual(uiSummary("off", 100).n, 1);
  assert.deepEqual(uiSummary("on", 100), { n: 1, p50: 200, p95: 200, max: 200 });
  clearUi();
  assert.equal(uiSummary("on", 100).n, 0);
  const r = uiReport({ platform: "ios", version: "26", dev: false, backend: "WebGPU" });
  assert.equal(r.timedAt, "after present()");
  stop();
});

test("a re-mount starts a fresh recorder", () => {
  reset();
  start(fakeGpu([]));
  tick(16);
  tick(16);
  setUiStall(true);
  tick(16);
  tick(200);
  stop();

  tick(5000);
  start(fakeGpu([]));
  tick(16);
  tick(16);
  tick(16);
  assert.equal(uiSummary("on", 100).n, 0);
  assert.deepEqual(uiSummary("off", 100), { n: 2, p50: 16, p95: 16, max: 16 });

  setUiStall(true);
  tick(16);
  tick(200);
  assert.deepEqual(uiSummary("on", 100), { n: 1, p50: 200, p95: 200, max: 200 });
  stop();
});

performance.now = realNow;
