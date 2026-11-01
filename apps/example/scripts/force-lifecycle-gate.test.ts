import { test } from "node:test";
import assert from "node:assert/strict";
import { captureForceLifecycle, type ForceCaptureHost, type ForceMemory, type ForceProbe } from "../src/lib/force-lifecycle-capture";

function host(options: { move?: boolean; nan?: boolean; leak?: boolean; pending?: boolean } = {}) {
  let current: ForceProbe | null = null, calls = 0;
  const releases: ForceMemory[] = [];
  const result: ForceCaptureHost = {
    current: () => current, releases: () => releases,
    frame: () => options.pending ? new Promise(() => {}) : Promise.resolve(),
    reset(count) {
      releases.push({ storage: options.leak ? 9 : 0, bytes: options.leak ? 100 : 0, subscribers: 0 });
      const seed = Array.from({ length: count * 4 }, (_, i) => i % 4 < 2 ? i : 0), gpu = [...seed];
      let paused = true;
      const probe: ForceProbe = { count, pause: (value) => { paused = value; },
        step() { if (!paused) { calls++; if (options.move !== false) gpu[0]++; if (options.nan) gpu[0] = NaN; } },
        read: async () => [...gpu], seed: () => seed, version: () => 0, calls: () => calls,
        memory: () => ({ storage: 9, bytes: 100, subscribers: 1 }), valid: () => current === probe,
      }; current = probe;
    },
  };
  return result;
}
test("captures ten real-sized nonempty phases without changing the CPU seed", async () => {
  const result = await captureForceLifecycle(host(), { signal: new AbortController().signal });
  assert.equal(result.status, "complete"); assert.equal(result.rounds.length, 10);
  for (const row of result.rounds) {
    assert.equal(row.before.length, row.count * 4); assert.equal(row.after[0], row.before[0] + 1);
    assert.equal(row.pausedCalls, 0); assert.equal(row.cpuSeedUnchanged, true); assert.equal(row.released.storage, 0);
  }
  assert.equal(result.gpuElapsedMs, null); assert.equal(result.speedClaim, false);
});
test("rejects a skipped GPU update rather than accepting a nonempty buffer", async () => {
  const result = await captureForceLifecycle(host({ move: false }), { signal: new AbortController().signal });
  assert.equal(result.status, "failed"); assert.match(result.error!, /move/);
});
test("rejects NaN snapshots before comparisons can pass vacuously", async () => {
  const result = await captureForceLifecycle(host({ nan: true }), { signal: new AbortController().signal });
  assert.equal(result.status, "failed"); assert.match(result.error!, /finite/);
});
test("rejects retained resources", async () => {
  const result = await captureForceLifecycle(host({ leak: true }), { signal: new AbortController().signal });
  assert.equal(result.status, "failed"); assert.match(result.error!, /release/);
});
test("cancels while a frame is suspended", async () => {
  const controller = new AbortController();
  const pending = captureForceLifecycle(host({ pending: true }), { signal: controller.signal });
  controller.abort(); const result = await pending;
  assert.equal(result.status, "cancelled"); assert.equal(result.rounds.length, 0);
});
test("a stalled frame hits the bounded watchdog", async () => {
  const result = await captureForceLifecycle(host({ pending: true }), { signal: new AbortController().signal, watchdogMs: 10 });
  assert.equal(result.status, "failed"); assert.match(result.error!, /watchdog/);
});
test("a cancelled queued operation cannot request another frame", async () => {
  const source = host(), controller = new AbortController(); let frames = 0;
  source.frame = async () => { frames++; };
  const pending = captureForceLifecycle(source, { signal: controller.signal });
  controller.abort(); assert.equal((await pending).status, "cancelled");
  assert.equal(frames, 0);
});
test("a replacement during the first frame cannot substitute another generation", async () => {
  const source = host(); let replaced = false;
  source.frame = async () => { if (!replaced) { replaced = true; source.reset(64); } };
  const result = await captureForceLifecycle(source, { signal: new AbortController().signal });
  assert.equal(result.status, "failed"); assert.match(result.error!, /generation/);
});
