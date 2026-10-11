import { select } from "d3-selection";
import { describe, expect, it } from "vitest";
import { CircleBatch } from "./circle-batch";
import { GpuDocument } from "./gpu-document";
import { InstanceBuffer } from "./instance-buffer";

// Mutation audit: making GpuElement.setAttribute stop marking dirty makes the 10,000-circle d3 update upload zero instances.

describe("InstanceBuffer", () => {
  it("merges adjacent dirty slots into upload ranges", () => {
    const buffer = new InstanceBuffer(["x", "y"], 8);
    buffer.write(1, { x: 1, y: 1 });
    buffer.write(2, { x: 2, y: 2 });
    buffer.write(5, { x: 5, y: 5 });
    expect(buffer.takeDirtyRanges()).toEqual([{ start: 1, count: 2 }, { start: 5, count: 1 }]);
    expect(buffer.uploads).toBe(3);
  });
});

describe("CircleBatch", () => {
  it("uploads only the circle changed by real d3-selection", () => {
    const document = new GpuDocument();
    const root = document.documentElement;
    const data = Array.from({ length: 10_000 }, (_, index) => ({
      id: `circle-${index}`,
      cx: index,
      cy: index % 300,
      r: 2,
      fill: "#2563eb",
    }));
    const targetId = "circle-5000";
    const targetCx = 12_345;

    select(root as unknown as Element)
      .selectAll<Element, (typeof data)[number]>("circle")
      .data(data, (datum) => datum.id)
      .join("circle")
      .attr("id", (datum) => datum.id)
      .attr("cx", (datum) => datum.cx)
      .attr("cy", (datum) => datum.cy)
      .attr("r", (datum) => datum.r)
      .attr("fill", (datum) => datum.fill);

    const batch = new CircleBatch(root);
    expect(batch.sync().uploads).toBe(10_000);

    select(root as unknown as Element)
      .selectAll<Element, (typeof data)[number]>("circle")
      .filter((datum) => datum.id === targetId)
      .attr("cx", targetCx);

    const changed = root.children.find((element) => element.getAttribute("id") === targetId)!;
    const second = batch.sync();
    const slot = batch.slotFor(changed)!;
    expect(second.uploads).toBe(1);
    expect(second.ranges).toEqual([{ start: slot, count: 1 }]);
    expect(batch.buffer.channels.cx[slot]).toBe(targetCx);
  });

  it("marks attribute and structural mutations dirty", () => {
    const document = new GpuDocument();
    const root = document.documentElement;
    const circle = document.createElementNS(root.namespaceURI, "circle");
    root.clearChildrenDirty();
    root.appendChild(circle);
    expect(root.childrenDirty).toBe(true);
    root.clearChildrenDirty();
    const sibling = document.createElementNS(root.namespaceURI, "circle");
    root.insertBefore(sibling, circle);
    expect(root.childrenDirty).toBe(true);
    root.clearChildrenDirty();
    root.removeChild(sibling);
    expect(root.childrenDirty).toBe(true);
    circle.clearDirty();
    circle.setAttribute("cx", 1);
    expect(circle.dirty).toBe(true);
    circle.clearDirty();
    circle.removeAttribute("cx");
    expect(circle.dirty).toBe(true);
    circle.clearDirty();
    circle.setAttributeNS("urn:test", "value", 1);
    expect(circle.dirty).toBe(true);
    circle.clearDirty();
    circle.removeAttributeNS("urn:test", "value");
    expect(circle.dirty).toBe(true);
  });
});
