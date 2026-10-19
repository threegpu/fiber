import { select } from "d3-selection";
import { scaleLinear, scaleUtc } from "d3-scale";
import { axisBottom, axisLeft } from "d3-axis";
import type { GpuElement } from "@threegpu/d3";
import { drawBarChart } from "../lib/d3-examples/bar-chart";
import { drawLineChart } from "../lib/d3-examples/line-chart";
import { chartData, type ChartSettings } from "./guided-chart-data";

export function drawGuidedChart(
  root: GpuElement,
  settings: ChartSettings,
  viewportWidth: number,
) {
  const data = chartData(settings);
  const svg = select(root as unknown as Element);
  svg.text("");
  if (settings.kind === "bar-chart") drawBarChart(root, data);
  else drawLineChart(root, data);
  if (viewportWidth < 600) {
    svg.attr("viewBox", "-50 -25 1020 610");
    const line = settings.kind === "line-chart";
    if (line) {
      const x = scaleUtc([data[0].date, data[data.length - 1].date], [40, 898]);
      svg.select<SVGGElement>("g").call(
        axisBottom(x)
          .ticks(3)
          .tickSizeOuter(0)
          .tickFormat((value) => {
            const date = value as Date;
            return `${date.getUTCMonth() + 1}/${date.getUTCDate()}`;
          }),
      );
    }
    const maximum = Math.max(
      ...data.map((d) => (line ? d.close : d.frequency)),
    );
    const y = scaleLinear([0, maximum], [470, line ? 20 : 30]);
    svg
      .selectAll<SVGGElement, unknown>("g")
      .filter(function () {
        return (
          this.parentNode === svg.node() &&
          this.getAttribute("transform") === "translate(40,0)"
        );
      })
      .call(
        axisLeft(y)
          .ticks(5)
          .tickFormat((value) =>
            line ? `${value}` : `${Math.round(Number(value) * 100)}`,
          ),
      )
      .call((group) => group.select(".domain").remove());
    svg
      .selectAll<SVGTextElement, unknown>("text")
      .filter(function () {
        return this.textContent?.startsWith("↑") ?? false;
      })
      .attr("x", 0);
  }
  svg.attr("color", "#a8bbd3");
  svg
    .selectAll("text")
    .attr("font-size", Math.max(12, (12 * 928) / Math.max(320, viewportWidth)));
  svg.selectAll("rect").attr("fill", "#59d7f5").attr("fill-opacity", 0.8);
  svg
    .selectAll<SVGPathElement, unknown>("path")
    .filter(function () {
      return this.getAttribute("stroke") === "steelblue";
    })
    .attr("stroke", "#59d7f5")
    .attr("stroke-width", 3);
  return data.length;
}
