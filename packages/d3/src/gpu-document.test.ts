import { select } from "d3-selection";
import "d3-transition";
import { describe, expect, it } from "vitest";
import { GpuDocument, type GpuElement } from "./gpu-document";

// Mutation audit: making GpuElement.setAttribute a no-op makes the keyed-join and in-flight transition checks fail.

type CircleDatum = { id: string; x: number; y: number; r: number };

const frame1: CircleDatum[] = [
  { id: "a", x: -3, y: -1, r: 0.3 },
  { id: "b", x: -1, y: 1, r: 0.45 },
  { id: "c", x: 2, y: 0, r: 0.35 },
];
const frame2: CircleDatum[] = [
  { id: "b", x: -2, y: -0.5, r: 0.55 },
  { id: "c", x: 0.5, y: 1.25, r: 0.25 },
  { id: "d", x: 3, y: -1.5, r: 0.4 },
];

function draw(root: GpuElement, data: CircleDatum[]) {
  select(root as unknown as Element)
    .selectAll<Element, CircleDatum>("circle")
    .data(data, (datum) => datum.id)
    .join("circle")
    .attr("id", (datum) => datum.id)
    .attr("cx", (datum) => datum.x)
    .attr("cy", (datum) => datum.y)
    .attr("r", (datum) => datum.r);
}

function byId(root: GpuElement): Map<string | null, GpuElement> {
  return new Map(root.children.map((child) => [child.getAttribute("id"), child]));
}

function readGpuCircleInstances(root: GpuElement): CircleDatum[] {
  return root.children.map((child) => ({
    id: child.getAttribute("id")!,
    x: Number(child.getAttribute("cx")),
    y: Number(child.getAttribute("cy")),
    r: Number(child.getAttribute("r")),
  }));
}

describe("GpuDocument with d3-selection", () => {
  it("creates GPU-facing circles and preserves keyed identity", () => {
    const root = new GpuDocument().documentElement;
    draw(root, frame1);
    expect(root.children).toHaveLength(3);
    expect(readGpuCircleInstances(root)).toEqual(frame1);
    const first = byId(root);
    const b = first.get("b");
    const c = first.get("c");

    draw(root, frame2);
    const second = byId(root);
    expect(root.children).toHaveLength(3);
    expect(second.get("b")).toBe(b);
    expect(second.get("c")).toBe(c);
    expect(second.has("a")).toBe(false);
    expect(second.get("d")).not.toBe(first.get("a"));
    expect(second.get("d")?.parentNode).toBe(root);
    expect(readGpuCircleInstances(root)).toEqual(frame2);

    draw(root, []);
    expect(root.children).toHaveLength(0);
    expect(readGpuCircleInstances(root)).toEqual([]);
  });

  it("fails loudly for unsupported selectors", () => {
    const root = new GpuDocument().documentElement;
    expect(() => root.querySelectorAll("circle:hover")).toThrow(/not implemented in @react-native-three\/d3/);
  });

  it("preserves non-parser selector failures", () => {
    const root = new GpuDocument().documentElement;
    const circle = root.ownerDocument.createElementNS(root.namespaceURI, "circle");
    root.appendChild(circle);
    circle.getAttribute = () => {
      throw new Error("injected attribute failure");
    };

    expect(() => root.querySelectorAll(".hot")).toThrow("injected attribute failure");
    expect(() => root.querySelectorAll(".hot")).not.toThrow(/not implemented in @react-native-three\/d3/);
  });
});

describe("GpuDocument with d3-transition", () => {
  it("patches the real d3-selection prototype", () => {
    const root = new GpuDocument().documentElement;
    expect(typeof select(root as unknown as Element).transition).toBe("function");
  });

  it("interpolates cy through the shared GPU document", async () => {
    const root = new GpuDocument().documentElement;
    const circle = root.ownerDocument.createElementNS(root.namespaceURI, "circle");
    root.appendChild(circle);
    circle.setAttribute("cy", "0");

    const finished = select(circle as unknown as Element).transition().duration(750).attr("cy", "10").end();
    await new Promise((resolve) => setTimeout(resolve, 225));
    const first = Number(circle.getAttribute("cy"));
    await new Promise((resolve) => setTimeout(resolve, 225));
    const second = Number(circle.getAttribute("cy"));

    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(10);
    expect(second).toBeGreaterThan(0);
    expect(second).toBeLessThan(10);
    expect(second).not.toBe(first);

    await finished;
    expect(circle.getAttribute("cy")).toBe("10");
  });
});
