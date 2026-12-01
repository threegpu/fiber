import { axisBottom, type Axis, type AxisDomain, type AxisScale } from "d3-axis";
import { scaleBand, scaleLinear } from "d3-scale";
import { select } from "d3-selection";
import "d3-transition";
import { describe, expect, it } from "vitest";
import { axisDepth } from "./axis-depth";
import { GpuDocument, type GpuElement } from "./gpu-document";
import { ShapeBatch } from "./shape-batch";

function group() {
  const root = new GpuDocument().documentElement;
  const node = root.ownerDocument.createElement("g"); root.appendChild(node);
  return { root, node, selection: select(node as unknown as SVGGElement) };
}
function snapshot(node: GpuElement, wrapper = false): unknown {
  const attributes = [...(node as unknown as { attributes: Map<string, string> }).attributes]
    .filter(([name]) => !wrapper || !["class", "transform"].includes(name)).sort(([a], [b]) => a.localeCompare(b));
  return { tag: node.tagName, attributes, text: node.textContent, children: node.children.map((child) => snapshot(child)) };
}
function stockParity<Domain extends AxisDomain>(scale: AxisScale<Domain>) {
  const actual = group(), expected = group(), depth = axisDepth(scale).ticks(2);
  actual.node.setAttribute("transform", "translate(47,88)");
  actual.selection.call(depth); expected.selection.call(axisBottom(scale).ticks(2));
  const child = actual.node.querySelector("g.depth-axis")!;
  expect(child).not.toBeNull(); expect(child.getAttribute("transform")).toBe("rotateY(-90)");
  expect(snapshot(child, true)).toEqual(snapshot(expected.node));
  actual.selection.call(depth);
  expect(actual.node.children).toEqual([child]); expect(actual.node.querySelectorAll("g.depth-axis")).toHaveLength(1);
  expect(actual.node.getAttribute("transform")).toBe("translate(47,88)");
}
function tickPositions<Domain extends AxisDomain>(scale: AxisScale<Domain>) {
  const f = group(); f.node.setAttribute("transform", "translate(47,88)");
  f.selection.call(axisDepth(scale).ticks(2).offset(0));
  const batch = new ShapeBatch(f.root); batch.sync();
  const lines = batch.pass.operations.filter((op) => op.kind === "path" && op.mark.element.tagName === "line");
  expect(lines).toHaveLength(3);
  for (const op of lines) {
    if (op.kind !== "path") throw new Error("missing tick path");
    const value = (op.mark.element.parentNode as unknown as { __data__: Domain }).__data__;
    const z = scale(value)! + (scale.bandwidth?.() ?? 0) / 2;
    expect(op.mark.transform3d.m41).toBeCloseTo(47, 12); expect(op.mark.transform3d.m42).toBeCloseTo(88, 12);
    expect(op.mark.transform3d.m43).toBeCloseTo(z, 12);
    expect(op.mark.transform3d.m11).toBeCloseTo(0, 12); expect(op.mark.transform3d.m13).toBe(1);
  }
}
const setters: [keyof Axis<number>, unknown[]][] = [
  ["scale", [scaleLinear([0, 100], [0, 200])]], ["ticks", [3, ".1f"]],
  ["tickArguments", [[4, ".2f"]]], ["tickValues", [[25, 75]]],
  ["tickFormat", [(v: number) => `v${v}`]], ["tickSize", [12]], ["tickSizeInner", [7]],
  ["tickSizeOuter", [5]], ["tickPadding", [8]], ["offset", [0]],
];
describe("axisDepth", () => {
  it("matches every stock axis element and attribute for a linear scale", () => stockParity(scaleLinear([0, 100], [0, 200])));
  it("matches every stock axis element and attribute for a band scale", () => stockParity(scaleBand(["a", "b", "c"], [0, 200]).padding(0.2)));
  it("maps linear ticks into positive z and retains the context translation", () => tickPositions(scaleLinear([0, 100], [0, 200])));
  it("maps band ticks to their band centres", () => tickPositions(scaleBand(["a", "b", "c"], [0, 200]).padding(0.2)));
  it.each(setters)("forwards %s with the stock getter and fluent return", (method, args) => {
    const scale = scaleLinear(), stock = axisBottom(scale), depth = axisDepth(scale);
    expect(Reflect.apply(depth[method], depth, args)).toBe(depth);
    Reflect.apply(stock[method], stock, args);
    for (const getter of Object.keys(stock) as (keyof Axis<number>)[]) if (getter !== "ticks") {
      expect(Reflect.apply(depth[getter], depth, [])).toEqual(Reflect.apply(stock[getter], stock, []));
    }
    expect(Object.keys(depth).sort()).toEqual(Object.keys(stock).sort());
  });
  it("keeps stock null/reset and zero-argument ticks behavior", () => {
    const depth = axisDepth(scaleLinear()).tickValues([1]).tickFormat(String).tickArguments([4]);
    expect(depth.tickValues(null)).toBe(depth); expect(depth.tickValues()).toBeNull();
    expect(depth.tickFormat(null)).toBe(depth); expect(depth.tickFormat()).toBeNull();
    expect(Reflect.apply(depth.ticks, depth, [])).toBe(depth); expect(depth.tickArguments()).toEqual([]);
    depth.tickArguments([3]); const args = depth.tickArguments(); args.push(8); expect(depth.tickArguments()).toEqual([3]);
  });
  it("joins only direct children and leaves other content intact", () => {
    const f = group(), nested = f.selection.append("g"); nested.append("g").attr("class", "depth-axis");
    const unrelated = f.selection.append("rect").node(); f.selection.call(axisDepth(scaleLinear()));
    const direct = f.node.children.filter((child) => child.getAttribute("class") === "depth-axis");
    expect(direct).toHaveLength(1); expect(nested.select("g.depth-axis").selectAll(".tick").size()).toBe(0);
    expect(f.node.children.includes(unrelated as unknown as GpuElement)).toBe(true);
  });
  it("inherits transition timing instead of writing the child axis immediately", async () => {
    const f = group(), scale = scaleLinear([0, 100], [0, 200]), depth = axisDepth(scale).ticks(2).offset(0);
    f.node.setAttribute("transform", "translate(47,88)"); f.selection.call(depth);
    const line = f.node.querySelector(".tick line")!; expect(line.getAttribute("y2")).toBe("6");
    const transition = f.selection.transition().duration(160);
    transition.call(depth.tickSize(14).tickPadding(7).tickFormat((v) => `v${v}`));
    const finished = transition.end();
    expect(line.getAttribute("y2")).toBe("6");
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(Number(line.getAttribute("y2"))).toBeGreaterThan(6); expect(Number(line.getAttribute("y2"))).toBeLessThan(14);
    await finished; await new Promise((resolve) => setTimeout(resolve, 20));
    const expected = group(); expected.selection.call(axisBottom(scale).ticks(2).offset(0).tickSize(14).tickPadding(7).tickFormat((v) => `v${v}`));
    expect(snapshot(f.node.querySelector("g.depth-axis")!, true)).toEqual(snapshot(expected.node));
    expect(f.node.getAttribute("transform")).toBe("translate(47,88)");
  });
});
