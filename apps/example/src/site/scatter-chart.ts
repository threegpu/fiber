import { select } from "d3-selection";
import type { GpuElement } from "@threegpu/d3";
import { drawScatterplot } from "../lib/d3-examples/scatterplot";
import { scatterData, type ScatterSettings } from "./scatter-data";

/** Update the retained document, while the Canvas and D3 overlay stay mounted. */
export function drawDemoScatterplot(
  root: GpuElement,
  settings: ScatterSettings,
  viewportWidth = 928,
) {
  const data = scatterData(settings);
  const svg = select(root as unknown as Element);
  svg.text("");
  drawScatterplot(root, data);
  svg.attr("color", "#a8bbd3");
  const scale = 928 / Math.max(320, viewportWidth);
  svg.selectAll("text").attr("font-size", Math.max(11, 11 * scale));
  if (viewportWidth < 600) {
    svg.attr("viewBox", "-40 -20 990 690");
    svg
      .select("g")
      .selectAll(".tick")
      .filter((_, index) => index % 2 === 1)
      .remove();
    svg
      .selectAll<SVGTextElement, unknown>("text")
      .filter(function () {
        return this.textContent === "Miles per gallon →";
      })
      .attr("y", 70);
  }
  svg
    .selectAll("circle")
    .attr("fill", "#59d7f5")
    .attr("stroke", "#59d7f5")
    .attr("fill-opacity", 0.62)
    .attr("r", Math.max(4, 2.5 * scale));
  return data.length;
}
