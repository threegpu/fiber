// The live chart and the morph read the same data and scales. Demo data is synthetic.
// @ts-ignore d3-scale ships JavaScript, without declarations in this workspace.
import { scaleLinear } from "d3-scale";
// @ts-ignore d3-selection ships JavaScript, without declarations in this workspace.
import { select } from "d3-selection";
import type { GpuElement } from "@threegpu/d3";

export const CHART_WIDTH = 928;
export const CHART_HEIGHT = 600;
export const WORLD_WIDTH = 8;
export const PALETTE = ["#42d7ff", "#b777ff", "#37e8b5"];
export const xScale = scaleLinear().domain([0, 100]).range([72, 880]);
export const yScale = scaleLinear().domain([0, 100]).range([520, 64]);
export function random(seed = 23) {
  let state = seed;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
const rng = random();
export const DATA = Array.from({ length: 768 }, (_, id) => {
  const group = id % 3;
  const x = 8 + rng() * 84;
  const noise = (rng() + rng() + rng() - 1.5) * 22;
  return {
    id,
    group,
    x,
    y: Math.max(5, Math.min(96, 14 + x * 0.67 + (group - 1) * 17 + noise)),
  };
});
export function chartPosition(point: {
  x: number;
  y: number;
}): [number, number, number] {
  return [
    (xScale(point.x) / CHART_WIDTH - 0.5) * WORLD_WIDTH,
    ((0.5 - yScale(point.y) / CHART_HEIGHT) * WORLD_WIDTH * CHART_HEIGHT) /
      CHART_WIDTH,
    0,
  ];
}

export type ChartRoot = { current: GpuElement | null };
export function drawChart(root: GpuElement, handle: ChartRoot) {
  handle.current = root;
  const svg = select(root as unknown as Element)
    .attr("viewBox", `0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`)
    .attr("opacity", 0)
    .append("g")
    .attr("class", "chart-content");
  const axes = svg.append("g").attr("data-layer", "axes");
  for (const value of [0, 20, 40, 60, 80, 100]) {
    axes
      .append("line")
      .attr("x1", 72)
      .attr("x2", 880)
      .attr("y1", yScale(value))
      .attr("y2", yScale(value))
      .attr("stroke", "#344052")
      .attr("stroke-opacity", 0.5);
    axes
      .append("text")
      .attr("x", 54)
      .attr("y", yScale(value) + 4)
      .attr("text-anchor", "end")
      .attr("font-size", 12)
      .attr("fill", "#8392ab")
      .text(value);
    axes
      .append("text")
      .attr("x", xScale(value))
      .attr("y", 548)
      .attr("text-anchor", "middle")
      .attr("font-size", 12)
      .attr("fill", "#8392ab")
      .text(value);
  }
  axes
    .append("text")
    .attr("x", 72)
    .attr("y", 32)
    .attr("font-size", 12)
    .attr("fill", "#a8b6cc")
    .text("EXPRESSION");
  axes
    .append("text")
    .attr("x", 880)
    .attr("y", 584)
    .attr("text-anchor", "end")
    .attr("font-size", 12)
    .attr("fill", "#a8b6cc")
    .text("POSSIBILITY");
  svg
    .append("g")
    .attr("class", "chart-dots")
    .attr("opacity", 0)
    .selectAll("circle")
    .data(DATA)
    .join("circle")
    .attr("cx", (d: (typeof DATA)[number]) => xScale(d.x))
    .attr("cy", (d: (typeof DATA)[number]) => yScale(d.y))
    .attr("r", 2.5)
    .attr("fill", (d: (typeof DATA)[number]) => PALETTE[d.group]);
  return () => {
    if (handle.current === root) handle.current = null;
  };
}
