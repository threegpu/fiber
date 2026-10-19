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

import { stagePlacement } from "../src/site/viewport";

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

for (const [viewport, region] of [
  [
    { width: 1440, height: 1050 },
    {
      left: 580,
      top: 180,
      width: 760,
      height: (760 * CHART_HEIGHT) / CHART_WIDTH,
    },
  ],
  [
    { width: 390, height: 844 },
    {
      left: 20,
      top: 420,
      width: 350,
      height: (350 * CHART_HEIGHT) / CHART_WIDTH,
    },
  ],
  [
    { width: 1440, height: 1050 },
    {
      left: 580,
      top: -200,
      width: 760,
      height: (760 * CHART_HEIGHT) / CHART_WIDTH,
    },
  ],
]) {
  const anchor = stagePlacement(region, viewport);
  for (const datum of DATA) {
    const [x, y] = chartPosition(datum);
    const pixelX =
      ((anchor.x + x * anchor.scale) * viewport.width) / WORLD_WIDTH +
      viewport.width / 2;
    const pixelY =
      viewport.height / 2 -
      ((anchor.y + y * anchor.scale) * viewport.width) / WORLD_WIDTH;
    assert.ok(
      Math.abs(
        pixelX - (region.left + (xScale(datum.x) * region.width) / CHART_WIDTH),
      ) < 1e-9,
    );
    assert.ok(
      Math.abs(
        pixelY -
          (region.top + (yScale(datum.y) * region.height) / CHART_HEIGHT),
      ) < 1e-9,
    );
  }
}
console.log(
  "fixed viewport: all 768 GPU endpoints align with D3 on desktop, phone and after scroll",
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
