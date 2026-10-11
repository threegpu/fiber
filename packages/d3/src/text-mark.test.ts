import { axisBottom, axisLeft, axisRight, axisTop } from "d3-axis";
import { scaleLinear } from "d3-scale";
import { select } from "d3-selection";
import { describe, expect, it } from "vitest";
import { GpuDocument } from "./gpu-document";
import { readTextMark } from "./text-mark";
import { IDENTITY_TRANSFORM } from "./transform";
import { ShapeBatch } from "./shape-batch";

describe("retained SVG text", () => {
  it.each([
    [axisBottom, "middle", 9, 7.1], [axisTop, "middle", -9, 0],
    [axisLeft, "end", 0, 3.2], [axisRight, "start", 0, 3.2],
  ] as const)("reads stock d3-axis labels and baseline offsets", (axis, anchor, y, dy) => {
    const root = new GpuDocument().documentElement;
    select(root as unknown as SVGGElement).call(axis(scaleLinear().domain([0, 10]).range([0, 100])).tickValues([0, 10]));
    const ticks = root.querySelectorAll("text");
    expect(ticks.map((tick) => tick.textContent)).toEqual(["0", "10"]);
    const mark = readTextMark(ticks[1], IDENTITY_TRANSFORM);
    expect(mark.fontSize).toBe(10);
    expect(mark.anchor).toBe(anchor);
    expect(mark.y).toBeCloseTo(y + dy);
    expect(mark.fill).toEqual([0, 0, 0, 1]);
  });

  it("resolves inherited sizes, relative offsets, inline anchors, and colors", () => {
    const root = new GpuDocument().documentElement;
    const group = select(root as unknown as SVGSVGElement).append("g").attr("font-size", 20).attr("color", "red");
    const text = group.append("text").attr("font-size", "1.5em").attr("text-anchor", "end")
      .style("text-anchor", "middle").attr("dx", "-0.5em").attr("dy", "0.32em").attr("x", 100).attr("y", 80)
      .attr("fill", "currentColor").text("AB").node()!;
    expect(readTextMark(text as never, IDENTITY_TRANSFORM)).toMatchObject({ text: "AB", fontSize: 30, anchor: "middle", x: 85, y: 89.6, fill: [1, 0, 0, 1] });
    group.attr("font-size", 40);
    expect(readTextMark(text as never, IDENTITY_TRANSFORM)).toMatchObject({ fontSize: 60, x: 70, y: 99.2 });
  });

  it("marks text writes and removals as mutations and clears descendants", () => {
    const root = new GpuDocument().documentElement;
    const text = root.ownerDocument.createElement("text"); root.appendChild(text);
    select(text as unknown as SVGTextElement).text("10");
    const revision = root.subtreeRevision;
    select(text as unknown as SVGTextElement).text("20");
    expect(root.subtreeRevision).toBeGreaterThan(revision);
    const child = root.ownerDocument.createElement("tspan"); text.appendChild(child);
    select(text as unknown as SVGTextElement).text(null);
    expect(text.textContent).toBe(""); expect(text.children).toEqual([]); expect(child.parentNode).toBeNull();
  });

  it("retains text operations between frames and recompiles after content or inherited size changes", () => {
    const root = new GpuDocument().documentElement;
    root.setAttribute("font-size", 20);
    const text = select(root as unknown as SVGSVGElement).append("text").text("10").node()! as unknown as typeof root;
    const batch = new ShapeBatch(root); batch.sync();
    const initial = batch.pass.operations[0]; const revision = batch.passRevision;
    batch.sync(); expect(batch.pass.operations[0]).toBe(initial); expect(batch.passRevision).toBe(revision);
    text.textContent = "20"; batch.sync(); expect(batch.passRevision).toBeGreaterThan(revision);
    root.setAttribute("font-size", 40); batch.sync();
    expect(batch.pass.operations[0]).toMatchObject({ kind: "text", mark: { text: "20", fontSize: 40 } });
  });

  it.each([["dy", "1em 2em"], ["x", "Infinity"], ["text-anchor", "invalid"], ["stroke", "red"], ["font-size", "-2"]])("rejects unsupported %s", (name, value) => {
    const text = new GpuDocument().createElement("text"); text.setAttribute(name, value);
    expect(() => readTextMark(text, IDENTITY_TRANSFORM)).toThrow();
  });
});
