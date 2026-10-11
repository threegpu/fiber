import { axisBottom, axisTop, axisLeft, axisRight } from "d3-axis";
import { scaleLinear } from "d3-scale";
import { select } from "d3-selection";
import type { GpuElement } from "../src/gpu-document";

export const textFixtures = ["axis-bottom", "axis-top", "axis-left", "axis-right", "axis-bottom-multi", "anchor-start", "anchor-middle", "anchor-end", "dx", "dy", "inherited-size", "relative-size", "transform", "empty"] as const;
export type TextFixture = typeof textFixtures[number];
export function drawTextFixture(name: TextFixture, svg: SVGSVGElement | GpuElement) {
  const root = select(svg as SVGSVGElement).attr("color", "black").attr("font-family", "D3Proof");
  if (name.startsWith("axis-")) {
    const orientation = name.slice(5).replace("-multi", "");
    const axis = { bottom: axisBottom, top: axisTop, left: axisLeft, right: axisRight }[orientation]!;
    const group = root.append("g").attr("transform", "translate(180,130)");
    const generator = axis(scaleLinear().domain([-200, 200]).range([-100, 100]));
    if (name === "axis-bottom-multi") generator.tickValues([-120, 0, 120]);
    else generator.tickValues([-123.4]).tickFormat(() => "−123.4");
    group.call(generator);
    // Compare each real tick label's ink independently of the axis stroke.
    group.selectAll(".domain").remove(); group.selectAll("line").remove();
    group.attr("font-family", "D3Proof");
    return;
  }
  const group = root.append("g").attr("font-size", name === "inherited-size" ? 32 : 24);
  if (name === "relative-size") group.attr("font-size", 20).append("g").attr("font-size", "1.5em");
  const parent = name === "relative-size" ? group.select("g") : group;
  if (name === "transform") parent.attr("transform", "translate(30,20) rotate(15,180,130)");
  parent.append("text").attr("x", 180).attr("y", 130)
    .attr("text-anchor", name === "anchor-end" ? "end" : name === "anchor-start" ? "start" : "middle")
    .attr("dx", name === "dx" ? "1.5em" : 0).attr("dy", name === "dy" ? "0.8em" : 0)
    .text(name === "empty" ? "" : "AV 123.4");
}

export function drawTextPaint(svg: SVGSVGElement | GpuElement) {
  const root = select(svg as SVGSVGElement).attr("color", "red").attr("font-family", "D3Proof");
  const group = root.append("g").attr("opacity", 0.5);
  group.append("rect").attr("x", 80).attr("y", 80).attr("width", 170).attr("height", 140).attr("fill", "blue");
  group.append("text").attr("x", 100).attr("y", 150).attr("font-size", 64).attr("fill", "currentColor").attr("fill-opacity", 0.5).attr("opacity", 0.5).text("H");
  root.append("rect").attr("x", 106).attr("y", 120).attr("width", 15).attr("height", 15).attr("fill", "green");
}
