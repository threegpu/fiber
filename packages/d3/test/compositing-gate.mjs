// Local closing check: real WebGPU proof plus source mutations. A failed
// browser launch or missing source pattern is never mutation-kill evidence.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

export function assertMutationFailure(status, result, name) {
  assert.ok(Number.isInteger(status) && status !== 0, `${name}: mutation must exit with failure`);
  assert.equal(result.mutation, name, `${name}: evidence must come from the requested mutation`);
  assert.equal(result.mutationApplied, true, `${name}: source mutation must be loaded`);
  assert.deepEqual(result.errors, [], `${name}: browser errors cannot count as a caught mutation`);
  assert.equal(result.failure?.kind, "pixel", `${name}: setup or execution failure cannot count as a caught mutation`);
  assert.ok(result.results?.some((row) =>
    row.interiorMax > (row.controlled ? 0 : 1) ||
    row.rawMathMax > 1 || row.browserPremultipliedMax > 1
  ), `${name}: no strict interior mismatch proves the source mutation was caught`);
}

function runGate() {
  const requested = process.argv.find((arg) => arg.startsWith("--artifacts="))?.slice(12)
    ?? resolve(tmpdir(), "d3-compositing-gate");
  mkdirSync(requested, { recursive: true });
  // A fresh directory prevents an old result from masking a setup failure.
  const artifacts = mkdtempSync(resolve(requested, "run-"));
  const proof = fileURLToPath(new URL("./compositing.browser.mjs", import.meta.url));
  for (const mutation of [null, "encoding", "element", "group", "order", "orientation"]) {
    const destination = resolve(artifacts, mutation ?? "baseline");
    const args = [proof, `--artifacts=${destination}`];
    if (mutation) args.push(`--mutation=${mutation}`);
    const run = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 120_000 });
    if (!mutation) {
      process.stdout.write(run.stdout ?? "");
      process.stderr.write(run.stderr ?? "");
      assert.equal(run.error, undefined, "composition proof could not run");
      assert.equal(run.status, 0, "composition proof failed");
    } else {
      try {
        assert.equal(run.error, undefined, `${mutation}: proof could not run`);
        const result = JSON.parse(readFileSync(resolve(destination, "result.json"), "utf8"));
        assertMutationFailure(run.status, result, mutation);
        console.log(`${mutation}: strict interior check caught source mutation`);
      } catch (error) {
        process.stdout.write(run.stdout ?? "");
        process.stderr.write(run.stderr ?? "");
        throw error;
      }
    }
  }
  console.log(JSON.stringify({ sourceMutations: 5, artifacts }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) runGate();
