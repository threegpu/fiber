// Compare production measurements without committing device samples to the repo.
// node apps/example/scripts/site-anchor-report.mjs <before/result.json> <after/result.json>
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const before = JSON.parse(readFileSync(process.argv[2], "utf8"));
const after = JSON.parse(readFileSync(process.argv[3], "utf8"));
const rows = [];
for (const [variant, result] of [["before", before], ["after", after]]) {
  assert.equal(result.devices, 1, `${variant}: expected one shared device`);
  assert.deepEqual(result.errors, [], `${variant}: browser errors`);
  assert.deepEqual(result.gpuErrors, [], `${variant}: GPU errors`);
  assert.deepEqual(result.rows.map((row) => row.speed), [300, 1200, 3000]);
  for (const row of result.rows) {
    assert(Number.isFinite(row.maxOffset) && row.frames >= 10, `${variant}: real frame samples required`);
    rows.push({ variant, ...row });
  }
  for (const key of ["busyMsPerSec", "gpuDoneMedianMs", "medianFrameMs", "p95FrameMs"])
    assert(Number.isFinite(result.cost[key]) && result.cost[key] >= 0, `${variant}: invalid ${key}`);
  assert(result.cost.gpuSamples >= 20 && result.cost.frames >= 60, `${variant}: insufficient cost samples`);
}
console.table(rows);
console.table([
  { variant: "before", canvases: 1, ...before.cost },
  { variant: "after", canvases: 2, ...after.cost },
]);
assert(before.rows[2].maxOffset > 1 && before.rows[2].maxOffset > before.rows[0].maxOffset,
  "Negative control must show speed-correlated overlay lag");
for (const row of after.rows)
  assert(row.maxOffset <= 1, `after/${row.speed}: ${row.maxOffset} px exceeds 1 px`);
const busyDelta = after.cost.busyMsPerSec - before.cost.busyMsPerSec;
const gpuDelta = after.cost.gpuDoneMedianMs - before.cost.gpuDoneMedianMs;
assert(busyDelta <= 30, `T3: main-thread work increased ${busyDelta.toFixed(3)} ms/s (limit 30)`);
assert(gpuDelta <= 1, `T3: GPU completion latency increased ${gpuDelta.toFixed(3)} ms (limit 1)`);
console.log(JSON.stringify({ result: "PASS", busyDelta, gpuDelta, devices: after.devices }));
