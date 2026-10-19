// @ts-nocheck
// Mike Bostock, https://observablehq.com/@d3/bar-chart/2
// ISC: https://observablehq.com/@d3/bar-chart/2/license
// Copyright 2017–2023 Observable, Inc. See packages/d3/THIRD_PARTY_NOTICES.md.
// Published chart cell body retained byte-for-byte. Imports and fixed synthetic
// data replace Observable's injected notebook variables; the wrapper names draw.
import { scaleBand, scaleLinear } from "d3-scale";
import { axisBottom, axisLeft } from "d3-axis";
import { groupSort, max } from "d3-array";
import { create, select } from "d3-selection";
const d3 = { scaleBand, scaleLinear, axisBottom, axisLeft, groupSort, max, create, select };
import type { GpuElement } from "@threegpu/d3";

export type BarDatum = { letter: string; frequency: number };
const DEFAULT_BAR_DATA = [
  { letter: "A", frequency: 0.08 },
  { letter: "B", frequency: 0.04 },
  { letter: "C", frequency: 0.06 },
  { letter: "D", frequency: 0.02 },
];

export function drawBarChart(svgRoot: GpuElement, data: readonly BarDatum[] = DEFAULT_BAR_DATA) {
  // Declare the chart dimensions and margins.
  const width = 928;
  const height = 500;
  const marginTop = 30;
  const marginRight = 0;
  const marginBottom = 30;
  const marginLeft = 40;

  // Declare the x (horizontal position) scale.
  const x = d3.scaleBand()
      .domain(d3.groupSort(data, ([d]) => -d.frequency, (d) => d.letter)) // descending frequency
      .range([marginLeft, width - marginRight])
      .padding(0.1);
  
  // Declare the y (vertical position) scale.
  const y = d3.scaleLinear()
      .domain([0, d3.max(data, (d) => d.frequency)])
      .range([height - marginBottom, marginTop]);

  // Create the SVG container.
  const svg = d3.select(svgRoot)
      .attr("width", width)
      .attr("height", height)
      .attr("viewBox", [0, 0, width, height])
      .attr("style", "max-width: 100%; height: auto;");

  // Add a rect for each bar.
  svg.append("g")
      .attr("fill", "steelblue")
    .selectAll()
    .data(data)
    .join("rect")
      .attr("x", (d) => x(d.letter))
      .attr("y", (d) => y(d.frequency))
      .attr("height", (d) => y(0) - y(d.frequency))
      .attr("width", x.bandwidth());

  // Add the x-axis and label.
  svg.append("g")
      .attr("transform", `translate(0,${height - marginBottom})`)
      .call(d3.axisBottom(x).tickSizeOuter(0));

  // Add the y-axis and label, and remove the domain line.
  svg.append("g")
      .attr("transform", `translate(${marginLeft},0)`)
      .call(d3.axisLeft(y).tickFormat((y) => (y * 100).toFixed()))
      .call(g => g.select(".domain").remove())
      .call(g => g.append("text")
          .attr("x", -marginLeft)
          .attr("y", 10)
          .attr("fill", "currentColor")
          .attr("text-anchor", "start")
          .text("↑ Frequency (%)"));

  // Return the SVG element.
  return svg.node();
}
