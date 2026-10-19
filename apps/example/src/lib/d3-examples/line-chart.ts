// @ts-nocheck
// Mike Bostock, https://observablehq.com/@d3/line-chart/2
// ISC: https://observablehq.com/@d3/line-chart/2/license
// Copyright 2017–2020 Observable, Inc. See packages/d3/THIRD_PARTY_NOTICES.md.
// Published chart cell body retained byte-for-byte. Imports and fixed synthetic
// data replace Observable's injected notebook variables; the wrapper names draw.
import { scaleUtc, scaleLinear } from "d3-scale";
import { axisBottom, axisLeft } from "d3-axis";
import { extent, max } from "d3-array";
import { line } from "d3-shape";
import { create, select } from "d3-selection";
const d3 = { scaleUtc, scaleLinear, axisBottom, axisLeft, extent, max, line, create, select };
import type { GpuElement } from "@threegpu/d3";

export type LineDatum = { date: Date; close: number };
const DEFAULT_LINE_DATA = [
  { date: new Date("2020-01-01T00:00:00Z"), close: 10 },
  { date: new Date("2020-01-02T00:00:00Z"), close: 18 },
  { date: new Date("2020-01-03T00:00:00Z"), close: 13 },
  { date: new Date("2020-01-04T00:00:00Z"), close: 24 },
  { date: new Date("2020-01-05T00:00:00Z"), close: 20 },
];

export function drawLineChart(svgRoot: GpuElement, aapl: readonly LineDatum[] = DEFAULT_LINE_DATA) {
  // Declare the chart dimensions and margins.
  const width = 928;
  const height = 500;
  const marginTop = 20;
  const marginRight = 30;
  const marginBottom = 30;
  const marginLeft = 40;

  // Declare the x (horizontal position) scale.
  const x = d3.scaleUtc(d3.extent(aapl, d => d.date), [marginLeft, width - marginRight]);

  // Declare the y (vertical position) scale.
  const y = d3.scaleLinear([0, d3.max(aapl, d => d.close)], [height - marginBottom, marginTop]);

  // Declare the line generator.
  const line = d3.line()
      .x(d => x(d.date))
      .y(d => y(d.close));

  // Create the SVG container.
  const svg = d3.select(svgRoot)
      .attr("width", width)
      .attr("height", height)
      .attr("viewBox", [0, 0, width, height])
      .attr("style", "max-width: 100%; height: auto; height: intrinsic;");

  // Add the x-axis.
  svg.append("g")
      .attr("transform", `translate(0,${height - marginBottom})`)
      .call(d3.axisBottom(x).ticks(width / 80).tickSizeOuter(0));

  // Add the y-axis, remove the domain line, add grid lines and a label.
  svg.append("g")
      .attr("transform", `translate(${marginLeft},0)`)
      .call(d3.axisLeft(y).ticks(height / 40))
      .call(g => g.select(".domain").remove())
      .call(g => g.selectAll(".tick line").clone()
          .attr("x2", width - marginLeft - marginRight)
          .attr("stroke-opacity", 0.1))
      .call(g => g.append("text")
          .attr("x", -marginLeft)
          .attr("y", 10)
          .attr("fill", "currentColor")
          .attr("text-anchor", "start")
          .text("↑ Daily close ($)"));

  // Append a path for the line.
  svg.append("path")
      .attr("fill", "none")
      .attr("stroke", "steelblue")
      .attr("stroke-width", 1.5)
      .attr("d", line(aapl));

  return svg.node();
}
