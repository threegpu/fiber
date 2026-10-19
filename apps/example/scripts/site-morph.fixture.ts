import assert from "node:assert/strict";
import { GpuDocument } from "../../../packages/d3/src/gpu-document";
import {
  CHART_WIDTH,
  CHART_HEIGHT,
  DATA,
  WORLD_WIDTH,
  chartPosition,
  drawChart,
  xScale,
  yScale,
} from "../src/site/chart";

const document = new GpuDocument();
const handle = { current: null };
const cleanup = drawChart(document.documentElement, handle);
const circles = document.documentElement.querySelectorAll("circle");
assert.equal(circles.length, DATA.length, "a real D3 join drew every datum");
assert.ok(
  circles.length > 500,
  "a nontrivial point cloud reached the draw path",
);
DATA.forEach((datum, index) => {
  const [x, y, z] = chartPosition(datum);
  assert.equal(Number(circles[index].getAttribute("cx")), xScale(datum.x));
  assert.equal(Number(circles[index].getAttribute("cy")), yScale(datum.y));
  assert.ok(
    Math.abs(
      (x / WORLD_WIDTH + 0.5) * CHART_WIDTH -
        Number(circles[index].getAttribute("cx")),
    ) < 1e-9,
  );
  assert.ok(
    Math.abs(
      (0.5 - y / ((WORLD_WIDTH * CHART_HEIGHT) / CHART_WIDTH)) * CHART_HEIGHT -
        Number(circles[index].getAttribute("cy")),
    ) < 1e-9,
  );
  assert.equal(z, 0);
  assert.ok([x, y, z].every(Number.isFinite));
});
assert.equal(handle.current, document.documentElement);
cleanup();
assert.equal(handle.current, null, "the chart releases its update handle");
console.log(
  `site morph: ${DATA.length} real D3 marks match their GPU endpoints; cleanup passed`,
);
