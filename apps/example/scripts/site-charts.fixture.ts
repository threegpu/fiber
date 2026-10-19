import "./d3-chart-data.fixture";
import assert from "node:assert/strict";
import { GpuDocument } from "../../../packages/d3/src/gpu-document";
const root = () => new GpuDocument().documentElement;
import { drawGuidedChart } from "../src/site/guided-chart-draw";
import { chartData } from "../src/site/guided-chart-data";
for (const kind of ["bar-chart", "line-chart"] as const) {
  const retained = root();
  let previous = "";
  for (const count of kind === "bar-chart" ? [4, 8, 4] : [7, 30, 7]) {
    const settings = { kind, count, variant: "baseline" as const };
    assert.equal(drawGuidedChart(retained, settings, 390), count);
    if (kind === "bar-chart")
      assert.equal(retained.querySelectorAll("rect").length, count);
    else {
      const paths = retained
        .querySelectorAll("path")
        .filter((node) => node.getAttribute("stroke") === "#59d7f5");
      assert.equal(
        paths.length,
        1,
        "updates must replace the line instead of accumulating paths",
      );
      assert.equal(
        paths[0].getAttribute("d")!.split("L").length,
        count,
        "all values reach actual line geometry",
      );
      assert.notEqual(paths[0].getAttribute("d"), previous);
      previous = paths[0].getAttribute("d")!;
    }
  }
  const baseline = chartData({ kind, count: 8, variant: "baseline" });
  const alternate = chartData({ kind, count: 8, variant: "alternate" });
  assert.notDeepEqual(baseline, alternate);
  if (kind === "line-chart") {
    assert.ok(baseline.at(-1)!.close > baseline[0].close);
    assert.ok(alternate.at(-1)!.close < alternate[0].close);
  }
}
console.log(
  "site chart updates: retained document, exact mark counts, alternate data and phone presentation passed",
);
