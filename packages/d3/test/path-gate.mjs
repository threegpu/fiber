import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const script = fileURLToPath(new URL("path.browser.mjs", import.meta.url));
const artifacts = process.argv.find((arg) => arg.startsWith("--artifacts="))?.slice(12) || "/private/tmp/d3-path-gate";
const baseline = spawnSync(process.execPath, [script, `--artifacts=${artifacts}/baseline`], { encoding: "utf8" });
process.stdout.write(baseline.stdout); process.stderr.write(baseline.stderr);
assert.equal(baseline.status, 0, "Baseline path proof failed");
for (const mutation of ["hole", "cap", "join", "order", "opacity"]) {
  const child = spawnSync(process.execPath, [script, `--mutation=${mutation}`, `--artifacts=${artifacts}/${mutation}`], { encoding: "utf8" });
  assert.notEqual(child.status, 0, `${mutation} survived the proof`);
  const result = JSON.parse(readFileSync(`${artifacts}/${mutation}/result.json`, "utf8"));
  assert.equal(result.mutationApplied, true);
  assert.deepEqual(result.errors, [], `${mutation}: browser failure cannot count`);
  const mismatches = result.results.flatMap((row) => row.probes.filter((probe) => probe.max > 1).map((probe) => ({ fixture: row.fixture, dpr: row.dpr, ...probe })));
  assert.ok(mismatches.length > 0, `${mutation} lacks strict interior pixel evidence`);
  console.log(JSON.stringify({ mutation, mismatches: mismatches.length, example: mismatches[0] }));
}
