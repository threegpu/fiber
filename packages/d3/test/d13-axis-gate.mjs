import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("d13-axis.browser.mjs", import.meta.url));
const artifacts = process.argv.find((arg) => arg.startsWith("--artifacts="))?.slice(12) ?? "/private/tmp/d13-axis-gate";
const baseline = spawnSync(process.execPath, [script, "--require-pass", `--artifacts=${artifacts}/baseline`], { encoding: "utf8" });
process.stdout.write(baseline.stdout); process.stderr.write(baseline.stderr);
assert.equal(baseline.status, 0, "Four-sample axis coverage proof failed");
const mutation = spawnSync(process.execPath, [script, "--samples=0", "--require-pass", `--artifacts=${artifacts}/mutation-no-aa`], { encoding: "utf8" });
assert.notEqual(mutation.status, 0, "Removing path antialiasing survived the proof");
const result = JSON.parse(readFileSync(`${artifacts}/mutation-no-aa/result.json`, "utf8"));
assert.equal(result.sampleProbeApplied, true);
assert.deepEqual(result.errors, [], "A browser failure cannot prove the mutation was caught");
const vertical = result.results.find(({ name }) => name === "vertical");
assert.ok(vertical.differingPixels > 32);
assert.ok(vertical.maximumChannelDifference > 128);
console.log(JSON.stringify({ mutation: "single-sample-path-masks", differingPixels: vertical.differingPixels, maximumChannelDifference: vertical.maximumChannelDifference, example: vertical.maximumSample, artifacts }));
