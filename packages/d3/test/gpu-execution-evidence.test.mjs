import { test } from "node:test";
import assert from "node:assert/strict";
import { validateExecutionEvidence } from "./gpu-execution-evidence.mjs";

// Synthetic test data, never device measurements. The case contract is separate
// from the report so a report cannot choose its own expected output/tolerance.
function fixture() {
  const contract = {
    protocol: "gpu-audit-a2-v1",
    sourceSha: "a".repeat(40),
    phase: "warm",
    workload: { id: "moving-points", size: 4, inputSha256: "b".repeat(64), configurationSha256: "c".repeat(64) },
    gpuStage: "compute",
    expectedOutput: [1, 2, 3, 4],
    absoluteTolerance: 0.001,
    relativeTolerance: 0.0001,
  };
  const trial = (variant) => ({
    variant,
    workload: structuredClone(contract.workload),
    sourceSha: contract.sourceSha,
    warmupIterations: 60,
    timing: { clock: variant === "gpu" ? "gpu-timestamp" : "cpu-wall", completion: variant === "gpu" ? "queue-complete" : "synchronous" },
    observed: { gpuDevices: 1, dispatches: variant === "gpu" ? 120 : 0, draws: 120 },
    output: { values: [1, 2, 3, 4], drawnPixels: 48 },
    samples: Array.from({ length: 120 }, () => ({
      setupMs: 0, uploadMs: 0.1, computeMs: variant === "gpu" ? 0.5 : 1,
      renderMs: 1, totalMs: 3, frameMs: 16,
      cpuBytes: 4096, gpuBytes: 4096, uploadedBytes: 16, readbackBytes: 0, allocations: 0,
    })),
  });
  const report = {
    protocol: contract.protocol,
    device: { model: "synthetic-device", os: "synthetic-os", platform: "web", runtime: "synthetic-browser", backend: "webgpu", adapter: "synthetic-adapter", driver: "synthetic-driver", physical: true, accelerated: true },
    build: { mode: "production", sourceSha: contract.sourceSha },
    trials: Array.from({ length: 5 }, (_, i) => (i % 2 ? ["gpu", "cpu"] : ["cpu", "gpu"]).map(trial)).flat(),
  };
  return { contract, report };
}

test("accepts complete paired trials and recomputes summaries without approving a CPU exception", () => {
  const { contract, report } = fixture();
  report.trials[0].samples[0].totalMs = 99;
  report.summary = { cpuFaster: true, totalMs: 0 };
  const result = validateExecutionEvidence(report, contract);
  assert.equal(result.trials.length, 10);
  assert.deepEqual(result.trials[0].totalMs, { count: 120, p50: 3, p95: 3, max: 99 });
  assert.equal(result.cpuExceptionApproved, false);
});

test("completed wall time stays labelled wall time, not GPU elapsed time", () => {
  const { contract, report } = fixture();
  report.trials[1].timing.clock = "completed-wall";
  assert.equal(validateExecutionEvidence(report, contract).trials[1].clock, "completed-wall");
});

test("supports shader computation and cold trials without pretending they were warm", () => {
  const { contract, report } = fixture();
  contract.gpuStage = "vertex";
  contract.phase = "cold";
  for (const trial of report.trials) { trial.warmupIterations = 0; trial.observed.dispatches = 0; }
  assert.equal(validateExecutionEvidence(report, contract).trials.length, 10);
});

const refusals = [
  ["unequal data size", ({ report }) => report.trials[1].workload.size++, /workload/],
  ["different input", ({ report }) => report.trials[1].workload.inputSha256 = "d".repeat(64), /workload/],
  ["different configuration", ({ report }) => report.trials[1].workload.configurationSha256 = "d".repeat(64), /workload/],
  ["wrong output", ({ report }) => report.trials[1].output.values[2] = 30, /output/],
  ["empty output", ({ report }) => report.trials[1].output.values = [], /output/],
  ["blank frame", ({ report }) => report.trials[1].output.drawnPixels = 0, /drawnPixels/],
  ["missing compute", ({ report }) => report.trials[1].observed.dispatches = 0, /dispatch/],
  ["missing drawing", ({ report }) => report.trials[1].observed.draws = 0, /draw/],
  ["a second GPU device", ({ report }) => report.trials[1].observed.gpuDevices = 2, /gpuDevices/],
  ["submission-only timing", ({ report }) => report.trials[1].timing.completion = "submission", /completion/],
  ["host timing labelled GPU elapsed", ({ report }) => report.trials[1].timing.clock = "gpu-elapsed", /clock/],
  ["noncompleted wall timing", ({ report }) => report.trials[1].timing = { clock: "completed-wall", completion: "present-returned" }, /completion/],
  ["software adapter", ({ report }) => report.device.accelerated = false, /accelerated/],
  ["WebGL fallback", ({ report }) => report.device.backend = "webgl", /backend/],
  ["simulator", ({ report }) => { report.device.platform = "ios"; report.device.physical = false; }, /physical/],
  ["development build", ({ report }) => report.build.mode = "development", /production/],
  ["missing device metadata", ({ report }) => delete report.device.adapter, /adapter/],
  ["missing driver metadata", ({ report }) => delete report.device.driver, /driver/],
  ["missing source provenance", ({ report }) => delete report.build.sourceSha, /sourceSha/],
  ["different trial source", ({ report }) => report.trials[1].sourceSha = "d".repeat(40), /sourceSha/],
  ["missing memory", ({ report }) => delete report.trials[1].samples[0].gpuBytes, /gpuBytes/],
  ["zero GPU residency during GPU work", ({ report }) => report.trials[1].samples[0].gpuBytes = 0, /gpuBytes/],
  ["missing transfer cost", ({ report }) => delete report.trials[1].samples[0].uploadMs, /uploadMs/],
  ["negative duration", ({ report }) => report.trials[1].samples[0].computeMs = -1, /computeMs/],
  ["nonfinite duration", ({ report }) => report.trials[1].samples[0].totalMs = Infinity, /totalMs/],
  ["no completed time", ({ report }) => report.trials[1].samples[0].totalMs = 0, /totalMs/],
  ["too few samples", ({ report }) => report.trials[1].samples.pop(), /120/],
  ["missing trial", ({ report }) => report.trials.pop(), /trials/],
  ["unpaired trials", ({ report }) => report.trials[1].variant = "cpu", /paired/],
  ["no order reversal", ({ report }) => report.trials.splice(2, 2, ...report.trials.slice(0, 2)), /order/],
  ["insufficient warmup", ({ report }) => report.trials[1].warmupIterations = 59, /warmup/],
  ["unknown protocol", ({ report }) => report.protocol = "unknown", /protocol/],
  ["invalid frozen tolerance", ({ contract }) => contract.absoluteTolerance = NaN, /Tolerance/],
  ["empty frozen reference", ({ contract }) => contract.expectedOutput = [], /expectedOutput/],
  ["blank frozen reference", ({ contract }) => contract.expectedOutput.fill(0), /expectedOutput/],
];
for (const [name, change, error] of refusals) test(`rejects ${name}`, () => {
  const subject = fixture();
  assert.doesNotThrow(() => validateExecutionEvidence(subject.report, subject.contract));
  change(subject);
  assert.throws(() => validateExecutionEvidence(subject.report, subject.contract), error);
});

test("uses the frozen tolerance and accepts values at its boundary", () => {
  const { contract, report } = fixture();
  contract.relativeTolerance = 0;
  contract.absoluteTolerance = 0.125;
  report.trials[1].output.values[0] += 0.125;
  assert.doesNotThrow(() => validateExecutionEvidence(report, contract));
  report.trials[1].output.values[0] += 0.001;
  assert.throws(() => validateExecutionEvidence(report, contract), /output/);
});

test("rejects a component longer than completed total time for every permitted clock", () => {
  for (const [variant, clock] of [["cpu", "cpu-wall"], ["gpu", "completed-wall"], ["gpu", "gpu-timestamp"]]) {
    for (const stage of ["setupMs", "uploadMs", "computeMs", "renderMs"]) {
      const { contract, report } = fixture();
      const trial = report.trials.find((t) => t.variant === variant);
      trial.timing.clock = clock;
      assert.doesNotThrow(() => validateExecutionEvidence(report, contract));
      trial.samples[0][stage] = 1000;
      assert.throws(() => validateExecutionEvidence(report, contract), /exceeds totalMs/, `${clock} ${stage}`);
    }
  }
});

test("overlapping stages need not sum to total completion time", () => {
  const { contract, report } = fixture();
  Object.assign(report.trials[1].samples[0], { setupMs: 2, uploadMs: 2, computeMs: 2, renderMs: 2, totalMs: 3 });
  assert.doesNotThrow(() => validateExecutionEvidence(report, contract));
});
