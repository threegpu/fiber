import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

const PROTOCOL = "gpu-audit-a2-v1";
const TIMES = ["setupMs", "uploadMs", "computeMs", "renderMs", "totalMs", "frameMs"];
const COUNTS = ["cpuBytes", "gpuBytes", "uploadedBytes", "readbackBytes", "allocations"];
const text = (value, name) => assert.ok(typeof value === "string" && value.trim(), name);
const number = (value, name) => assert.ok(typeof value === "number" && Number.isFinite(value) && value >= 0, name);
const count = (value, name) => assert.ok(Number.isSafeInteger(value) && value >= 0, name);
const sha = (value, length, name) => assert.match(value ?? "", new RegExp(`^[a-f0-9]{${length}}$`), name);

function summarize(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (p) => sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)];
  return { count: sorted.length, p50: at(0.5), p95: at(0.95), max: sorted.at(-1) };
}

/**
 * Check a trusted local report against a separately frozen case contract.
 * This checks consistency, not authenticity: reported counters and device
 * metadata still need instrumentation/artifact review. It neither measures
 * hardware nor approves an exception to the GPU-first policy.
 *
 * Contract: protocol, sourceSha, phase (cold/warm), workload (id, positive size,
 * inputSha256, configurationSha256), gpuStage (compute/vertex/fragment),
 * expectedOutput (nonblank numerical reference), absolute/relativeTolerance.
 * Reports name device/build and contain alternating CPU/GPU trial pairs.
 */
export function validateExecutionEvidence(report, contract) {
  assert.equal(contract?.protocol, PROTOCOL, "contract protocol");
  sha(contract.sourceSha, 40, "contract sourceSha");
  assert.ok(["cold", "warm"].includes(contract.phase), "contract phase");
  assert.ok(["compute", "vertex", "fragment"].includes(contract.gpuStage), "contract gpuStage");
  const workload = contract.workload;
  text(workload?.id, "contract workload id");
  count(workload.size, "contract workload size");
  assert.ok(workload.size > 0, "contract workload size");
  sha(workload.inputSha256, 64, "contract inputSha256");
  sha(workload.configurationSha256, 64, "contract configurationSha256");
  const expected = contract.expectedOutput;
  assert.ok(Array.isArray(expected) && expected.length > 0 && expected.every(Number.isFinite) && expected.some((n) => n !== 0), "contract expectedOutput must be nonempty and nonblank");
  number(contract.absoluteTolerance, "contract absoluteTolerance");
  number(contract.relativeTolerance, "contract relativeTolerance");

  assert.equal(report?.protocol, PROTOCOL, "report protocol");
  const device = report.device;
  for (const key of ["model", "os", "runtime", "backend", "adapter", "driver"]) text(device?.[key], `device ${key}`);
  assert.equal(device.backend, "webgpu", "device backend must be WebGPU");
  assert.ok(["web", "ios", "android"].includes(device.platform), "device platform");
  assert.equal(device.physical, true, "device physical hardware required");
  assert.equal(device.accelerated, true, "device accelerated GPU required");
  assert.equal(report.build?.mode, "production", "production build required");
  assert.equal(report.build.sourceSha, contract.sourceSha, "build sourceSha");
  const trials = report.trials;
  assert.ok(Array.isArray(trials) && trials.length >= 10 && trials.length % 2 === 0, "trials require at least five complete pairs");
  for (let i = 0; i < trials.length; i += 2) {
    const variants = [trials[i]?.variant, trials[i + 1]?.variant];
    assert.ok(isDeepStrictEqual(variants.toSorted(), ["cpu", "gpu"]), "trials must be paired CPU/GPU");
    if (i > 0) assert.notEqual(variants[0], trials[i - 2].variant, "reverse trial order between pairs");
  }

  return {
    cpuExceptionApproved: false,
    trials: trials.map((trial, index) => {
      const label = `trial ${index}`;
      const gpu = trial.variant === "gpu";
      assert.equal(trial.sourceSha, contract.sourceSha, `${label} sourceSha`);
      assert.ok(isDeepStrictEqual(trial.workload, workload), `${label} workload differs from frozen case`);
      count(trial.warmupIterations, `${label} warmupIterations`);
      assert.ok(contract.phase === "warm" ? trial.warmupIterations >= 60 : trial.warmupIterations === 0, `${label} warmup must match phase`);
      const timing = trial.timing;
      assert.ok(gpu ? ["gpu-timestamp", "completed-wall"].includes(timing?.clock) : timing?.clock === "cpu-wall", `${label} clock`);
      assert.equal(timing.completion, gpu ? "queue-complete" : "synchronous", `${label} completion`);
      const samples = trial.samples;
      assert.ok(Array.isArray(samples) && samples.length >= 120, `${label} requires at least 120 samples`);
      for (const sample of samples) {
        for (const key of TIMES) number(sample?.[key], `${label} ${key}`);
        for (const key of COUNTS) count(sample?.[key], `${label} ${key}`);
        assert.ok(sample.totalMs > 0, `${label} totalMs must include completed work`);
        assert.ok(sample.frameMs > 0, `${label} frameMs`);
        // Stages may overlap; each duration must still fit inside the completed
        // total interval. Cadence (frameMs) describes a separate interval.
        for (const key of ["setupMs", "uploadMs", "computeMs", "renderMs"])
          assert.ok(sample[key] <= sample.totalMs, `${label} ${key} exceeds totalMs`);
        if (gpu) assert.ok(sample.gpuBytes > 0, `${label} gpuBytes must describe GPU residency`);
      }
      const observed = trial.observed;
      for (const key of ["gpuDevices", "dispatches", "draws"]) count(observed?.[key], `${label} ${key}`);
      assert.ok(observed.draws >= samples.length, `${label} draws must cover measured frames`);
      if (gpu) {
        assert.equal(observed.gpuDevices, 1, `${label} gpuDevices must be the owning device`);
        if (contract.gpuStage === "compute") assert.ok(observed.dispatches >= samples.length, `${label} dispatches must cover measured operations`);
      }
      const output = trial.output;
      count(output?.drawnPixels, `${label} drawnPixels`);
      assert.ok(output.drawnPixels > 0, `${label} drawnPixels must be nonblank`);
      assert.ok(Array.isArray(output.values) && output.values.length === expected.length, `${label} output shape`);
      for (let i = 0; i < expected.length; i++) {
        const actual = output.values[i];
        assert.ok(Number.isFinite(actual) && Math.abs(actual - expected[i]) <= contract.absoluteTolerance + contract.relativeTolerance * Math.abs(expected[i]), `${label} output[${i}] differs from frozen reference`);
      }
      return { variant: trial.variant, clock: timing.clock, totalMs: summarize(samples.map((s) => s.totalMs)), frameMs: summarize(samples.map((s) => s.frameMs)) };
    }),
  };
}
