import { axisBottom } from "d3-axis";
import { select } from "d3-selection";
import { scaleLinear } from "d3-scale";
import { describe, expect, it } from "vitest";
import { GpuDocument } from "./gpu-document";

// Mutation audit: breaking class-selector matching makes the axis tick selector return no ticks and this test fail.

describe("GpuDocument selectors", () => {
  it("runs stock d3-axis against a GPU group", () => {
    const document = new GpuDocument();
    const root = document.documentElement;
    const group = document.createElementNS(root.namespaceURI, "g");
    root.appendChild(group);
    const scale = scaleLinear().domain([0, 1]).range([0, 100]);

    select(group as unknown as SVGGElement).call(axisBottom(scale).ticks(2));

    const ticks = group.querySelectorAll(".tick");
    expect(ticks).toHaveLength(3);
    expect(group.querySelector(".domain")).not.toBeNull();
    for (const tick of ticks) {
      expect(tick.querySelector("line")).not.toBeNull();
      expect(tick.querySelector("text")).not.toBeNull();
    }
  });

  it("supports every selector form and keeps class APIs in agreement", () => {
    const document = new GpuDocument();
    const root = document.documentElement;
    const group = document.createElementNS(root.namespaceURI, "g");
    const circle = document.createElementNS(root.namespaceURI, "circle");
    root.appendChild(group);
    group.appendChild(circle);
    circle.setAttribute("id", "needle");
    circle.classList.add("hot");

    expect(root.querySelectorAll("g")).toEqual([group]);
    expect(root.querySelectorAll(".hot")).toEqual([circle]);
    expect(root.querySelectorAll("circle.hot")).toEqual([circle]);
    expect(root.querySelectorAll("#needle")).toEqual([circle]);
    expect(root.querySelectorAll("g circle")).toEqual([circle]);
    expect(root.querySelector("g .hot")).toBe(circle);
    expect(select(root as unknown as Element).selectAll("circle").filter(".hot").size()).toBe(1);
    expect(circle.getAttribute("class")).toBe("hot");
    expect(select(circle as unknown as Element).classed("hot")).toBe(true);
    circle.setAttribute("class", "cold");
    expect(circle.classList.contains("cold")).toBe(true);
    expect(circle.classList.toggle("hot")).toBe(true);
    expect(circle.classList.toggle("hot", false)).toBe(false);
    expect(circle.classList.contains("hot")).toBe(false);
    expect(() => root.querySelectorAll("circle:hover")).toThrow(/not implemented in @react-native-three\/d3/);
  });
});
