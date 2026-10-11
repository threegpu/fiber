import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const script = fileURLToPath(new URL("text.browser.mjs", import.meta.url));
const artifacts = process.argv.find((arg) => arg.startsWith("--artifacts="))?.slice(12) || "/private/tmp/d3-text-gate";
const baseline = spawnSync(process.execPath, [script, `--artifacts=${artifacts}/baseline`], { encoding: "utf8" });
process.stdout.write(baseline.stdout); process.stderr.write(baseline.stderr); assert.equal(baseline.status, 0, "Text baseline failed");
for (const mutation of ["anchor", "dx", "dy", "size"]) {
  const child = spawnSync(process.execPath, [script, `--mutation=${mutation}`, `--artifacts=${artifacts}/${mutation}`], { encoding: "utf8" });
  assert.notEqual(child.status, 0, `${mutation} survived`);
  const result = JSON.parse(readFileSync(`${artifacts}/${mutation}/result.json`, "utf8"));
  assert.equal(result.mutationApplied, true); assert.deepEqual(result.errors, []);
  const failures = result.results.filter((row) => row.actual && row.expected && row.max > result.tolerance);
  assert.ok(failures.length, `${mutation} has no measured box evidence`); console.log(JSON.stringify({ mutation, failures: failures.length, example: failures[0] }));
}
const fallback = spawnSync(process.execPath, [script, "--mutation=fallback", `--artifacts=${artifacts}/fallback`], { encoding: "utf8" });
assert.notEqual(fallback.status, 0, "default-font fallback survived");
const fallbackResult = JSON.parse(readFileSync(`${artifacts}/fallback/result.json`, "utf8"));
assert.equal(fallbackResult.mutationApplied, true);
assert.ok(fallbackResult.errors.some((error) => error.includes("atlas")), "No-font test did not reach the missing font");
console.log(JSON.stringify({ mutation: "fallback", status: fallback.status, errors: fallbackResult.errors.length }));
