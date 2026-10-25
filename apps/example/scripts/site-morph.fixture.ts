import assert from "node:assert/strict";
import {
  GLOBE_RADIUS,
  geographicPosition,
  globePosition,
} from "../src/site/globe-layout";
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

import { stageViewport } from "../src/site/viewport";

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

for (const width of [800, 350]) {
  const height = (width * CHART_HEIGHT) / CHART_WIDTH;
  const canvas = { width: width * 1.1, height: height + 208 };
  const view = stageViewport(canvas);
  assert.equal(view.width, width);
  assert.ok(Math.abs(view.height - height) < 1e-9);
  const [left, top, chartWidth, chartHeight] = view.viewBox;
  for (const datum of DATA) {
    const [x, y] = chartPosition(datum);
    const pixelX = canvas.width / 2 + x * view.zoom;
    const pixelY = canvas.height / 2 - (y - view.cameraY) * view.zoom;
    const chartX = ((xScale(datum.x) - left) * canvas.width) / chartWidth;
    const chartY = ((yScale(datum.y) - top) * canvas.height) / chartHeight;
    assert.ok(Math.abs(pixelX - chartX) < 1e-9);
    assert.ok(Math.abs(pixelY - chartY) < 1e-9);
    assert.ok(
      Math.abs(
        pixelX - (width * 0.05 + (xScale(datum.x) * width) / CHART_WIDTH),
      ) < 1e-9,
    );
    assert.ok(
      Math.abs(pixelY - (64 + (yScale(datum.y) * width) / CHART_WIDTH)) < 1e-9,
    );
  }
}
console.log(
  "padded stage: all 768 GPU endpoints align with D3 on desktop and phone",
);

const globe = DATA.map((_, index) => globePosition(index, DATA.length));
for (const point of globe) {
  assert.ok(point.every(Number.isFinite));
  assert.ok(Math.abs(Math.hypot(...point) - GLOBE_RADIUS) < 1e-12);
}
assert.equal(new Set(globe.map((point) => point.join(","))).size, DATA.length);
assert.deepEqual(geographicPosition(0, 0), [0, 0, GLOBE_RADIUS]);
assert.ok(Math.abs(geographicPosition(90, 0)[0] - GLOBE_RADIUS) < 1e-12);
assert.ok(Math.abs(geographicPosition(0, 90)[1] - GLOBE_RADIUS) < 1e-12);
console.log(
  "globe: 768 distinct endpoints on the sphere; geographic axes checked",
);
