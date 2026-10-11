import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("clone.browser.mjs", import.meta.url));
const artifacts = process.argv.find((arg) => arg.startsWith("--artifacts="))?.slice(12) || "/private/tmp/d3-default-font-gate";
const baseline = spawnSync(process.execPath, [script, `--artifacts=${artifacts}/baseline`], { encoding: "utf8" });
process.stdout.write(baseline.stdout); process.stderr.write(baseline.stderr);
assert.equal(baseline.status, 0, "Default font must render the unmodified line chart");
const mutation = spawnSync(process.execPath, [script, "--mutation=missing-up-arrow", `--artifacts=${artifacts}/missing-up-arrow`], { encoding: "utf8" });
assert.notEqual(mutation.status, 0, "Missing up-arrow mutation survived");
const failure = JSON.parse(readFileSync(`${artifacts}/missing-up-arrow/failure.json`, "utf8"));
assert.equal(failure.mutationApplied, true);
assert.ok([failure.error, ...failure.errors].some((error) => error.includes('D3 font lacks glyph "↑" (U+2191)')), "Mutation must fail at the chart's actual up-arrow label");
console.log(JSON.stringify({ mutation: "missing-up-arrow", status: mutation.status, mutationApplied: failure.mutationApplied, error: failure.error, artifacts }));
