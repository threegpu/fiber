import assert from "node:assert/strict";
import { GpuDocument } from "../../../packages/d3/src/gpu-document";
import { drawBarChart } from "../src/lib/d3-examples/bar-chart";
import { drawLineChart } from "../src/lib/d3-examples/line-chart";

const root = () => new GpuDocument().documentElement;
const bar = root();
drawBarChart(bar);
assert.equal(bar.querySelectorAll("rect").length, 4, "canonical bar fixture");
const controlled = root();
const data = Array.from({ length: 8 }, (_, i) => ({
  letter: String.fromCharCode(65 + i),
  frequency: 0.01 * (i + 1),
}));
drawBarChart(controlled, data);
assert.equal(
  controlled.querySelectorAll("rect").length,
  8,
  "controlled data must reach the original bar function",
);
const line = root();
drawLineChart(line);
const before = line
  .querySelectorAll("path")
  .find((node) => node.getAttribute("stroke") === "steelblue")
  ?.getAttribute("d");
assert.ok(before?.length, "canonical line must have actual geometry");
assert.equal(before.split("L").length, 5, "canonical line fixture keeps five values");
const changed = root();
drawLineChart(changed, [
  { date: new Date("2020-01-01"), close: 35 },
  { date: new Date("2020-01-02"), close: 2 },
]);
const after = changed
  .querySelectorAll("path")
  .find((node) => node.getAttribute("stroke") === "steelblue")
  ?.getAttribute("d");
assert.ok(after?.length);
assert.notEqual(after, before, "controlled data must change the line geometry");
console.log(
  "site charts: default lab fixtures and controlled bar/line geometry passed",
);

