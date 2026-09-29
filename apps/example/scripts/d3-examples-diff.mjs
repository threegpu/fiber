import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

for (const name of ["bar-chart", "line-chart", "scatterplot"]) {
  const original = fileURLToPath(new URL(`../src/lib/d3-examples-original/${name}.ts`, import.meta.url));
  const adapted = fileURLToPath(new URL(`../src/lib/d3-examples/${name}.ts`, import.meta.url));
  const before = readFileSync(original, "utf8");
  const after = readFileSync(adapted, "utf8");
  assert.equal(before.split('const svg = d3.create("svg")').length, 2);
  const expected = before.replace('const svg = d3.create("svg")', 'const svg = d3.select(svgRoot)').replace("  return svg.node();\n", "");
  assert.equal(after, expected, `${name}: changes beyond create/select and optional return removal`);
  const diff = spawnSync("git", ["diff", "--no-index", "--", original, adapted], { encoding: "utf8" });
  assert.equal(diff.status, 1);
  process.stdout.write(diff.stdout);
  // A replacement counts as one changed source line; a deletion counts as one.
  const removed = diff.stdout.split("\n").filter((line) => line.startsWith("-") && !line.startsWith("---")).length;
  const added = diff.stdout.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++")).length;
  const changedLines = Math.max(removed, added);
  assert.ok(changedLines <= 2, `${name}: ${changedLines} changed lines exceeds 2`);
  console.log(`${name}: ${changedLines} changed lines (limit 2)`);
}
