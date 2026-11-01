import { drawDemoScatterplot } from "../src/site/scatter-chart";
import assert from "node:assert/strict";
import {
  scatterData,
  DEFAULT_SCATTER_SETTINGS,
} from "../src/site/scatter-data";
import { GpuDocument } from "../../../packages/d3/src/gpu-document";
import { drawScatterplot } from "../src/lib/d3-examples/scatterplot";

const baseline = new GpuDocument();
drawScatterplot(baseline.documentElement);
assert.equal(
  baseline.documentElement.querySelectorAll("circle").length,
  4,
  "the canonical fixture stays at four points",
);
const controlled = new GpuDocument();
const points = Array.from({ length: 9 }, (_, index) => ({
  mpg: 10 + index * 2,
  hp: 180 - index * 8,
  name: `Sample ${index + 1}`,
}));
drawScatterplot(controlled.documentElement, points);
assert.equal(
  controlled.documentElement.querySelectorAll("circle").length,
  points.length,
  "the real chart must draw the controlled dataset",
);
assert.ok(
  controlled.documentElement
    .querySelectorAll("text")
    .some((node) => node.textContent === "Sample 9"),
);
console.log(
  "site scatterplot: canonical four-point fixture and controlled D3 join passed",
);

for (const count of [24, 96, 256, 768]) {
  const root = new GpuDocument().documentElement;
  drawScatterplot(
    root,
    scatterData({ ...DEFAULT_SCATTER_SETTINGS, count, labels: true }),
  );
  assert.equal(root.querySelectorAll("circle").length, count);
  assert.ok(
    root
      .querySelectorAll("text")
      .some((node) => node.textContent === `Car ${count}`),
  );
}
const inverse = scatterData(DEFAULT_SCATTER_SETTINGS);
const direct = scatterData({
  ...DEFAULT_SCATTER_SETTINGS,
  relationship: "direct",
});
assert.deepEqual(
  inverse.map((point) => point.mpg),
  direct.map((point) => point.mpg),
);
const covariance = (points: typeof inverse) => {
  const x = points.reduce((sum, point) => sum + point.mpg, 0) / points.length;
  const y = points.reduce((sum, point) => sum + point.hp, 0) / points.length;
  return points.reduce(
    (sum, point) => sum + (point.mpg - x) * (point.hp - y),
    0,
  );
};
assert.ok(covariance(inverse) < 0);
assert.ok(covariance(direct) > 0);
assert.ok(
  scatterData(DEFAULT_SCATTER_SETTINGS).every((point) => point.name === ""),
);
console.log(
  "site controls: all four point counts reach the real chart; labels and opposite trends passed",
);

const retained = new GpuDocument().documentElement;
drawDemoScatterplot(retained, { ...DEFAULT_SCATTER_SETTINGS, count: 24 });
assert.equal(retained.querySelectorAll("circle").length, 24);
drawDemoScatterplot(retained, {
  ...DEFAULT_SCATTER_SETTINGS,
  count: 768,
  labels: true,
});
assert.equal(
  retained.querySelectorAll("circle").length,
  768,
  "changing controls replaces the retained marks without accumulating the prior draw",
);
assert.ok(
  retained
    .querySelectorAll("text")
    .some((node) => node.textContent === "Car 768"),
);
console.log(
  "site retained update: actual public draw replaces marks and updates labels",
);
