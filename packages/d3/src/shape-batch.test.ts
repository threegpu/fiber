import { describe, expect, it } from "vitest";
import { GpuDocument } from "./gpu-document";
import { ShapeBatch } from "./shape-batch";

describe("ShapeBatch", () => {
  it("reads inherited styles, d3 CSS colors, and nested group transforms", () => {
    const root = new GpuDocument().documentElement;
    const group = root.ownerDocument.createElementNS(root.namespaceURI, "g");
    group.setAttribute("transform", "translate(10 20) rotate(90)");
    group.setAttribute("fill", "steelblue");
    root.appendChild(group);
    const circle = root.ownerDocument.createElementNS(root.namespaceURI, "circle");
    circle.setAttribute("cx", 3);
    circle.setAttribute("cy", 4);
    circle.setAttribute("r", 5);
    circle.style.setProperty("fill-opacity", "0.5");
    group.appendChild(circle);

    const batch = new ShapeBatch(root, "circle");
    expect(batch.sync()).toMatchObject({ uploads: 1, capacityChanged: false });
    expect(batch.buffer.channels.a[0]).toBeCloseTo(0);
    expect(batch.buffer.channels.b[0]).toBeCloseTo(1);
    expect(batch.buffer.channels.c[0]).toBeCloseTo(-1);
    expect(batch.buffer.channels.d[0]).toBeCloseTo(0);
    expect(batch.buffer.channels.e[0]).toBeCloseTo(6);
    expect(batch.buffer.channels.f[0]).toBeCloseTo(23);
    expect(batch.buffer.channels.fillR[0]).toBeCloseTo(linear(70 / 255));
    expect(batch.buffer.channels.fillG[0]).toBeCloseTo(linear(130 / 255));
    expect(batch.buffer.channels.fillB[0]).toBeCloseTo(linear(180 / 255));
    expect(batch.buffer.channels.fillA[0]).toBeCloseTo(0.5);
  });

  it("keeps mixed marks in document order through groups and reordering", () => {
    const root = new GpuDocument().documentElement;
    const append = (parent: typeof root, tag: string, x: number) => {
      const mark = root.ownerDocument.createElementNS(root.namespaceURI, tag);
      mark.setAttribute(tag === "rect" ? "x" : "cx", x);
      parent.appendChild(mark);
      return mark;
    };
    append(root, "rect", 10);
    const circle = append(root, "circle", 20);
    const group = append(root, "g", 0);
    append(group, "ellipse", 30);
    append(root, "rect", 40);
    const batch = new ShapeBatch(root);
    batch.sync();
    expect(batch.count).toBe(4);
    expect(Array.from(batch.buffer.channels.e.slice(0, 4))).toEqual([10, 20, 30, 40]);
    expect(Array.from(batch.buffer.channels.isRect.slice(0, 4))).toEqual([1, 0, 0, 1]);
    expect(batch.sync().uploads).toBe(0);

    root.appendChild(circle);
    expect(batch.sync()).toMatchObject({ uploads: 4, ranges: [{ start: 0, count: 4 }] });
    expect(Array.from(batch.buffer.channels.e.slice(0, 4))).toEqual([10, 30, 40, 20]);
  });

  it("composes the root transform and updates it on mutation", () => {
    const root = new GpuDocument().documentElement;
    root.setAttribute("transform", "  translate(10 20) scale(2)");
    const circle = root.ownerDocument.createElementNS(root.namespaceURI, "circle");
    circle.setAttribute("cx", 3);
    circle.setAttribute("cy", 4);
    root.appendChild(circle);
    const batch = new ShapeBatch(root, "circle");
    batch.sync();
    expect(batch.buffer.channels.e[0]).toBe(16);
    expect(batch.buffer.channels.f[0]).toBe(28);
    root.setAttribute("transform", "translate(30 40)");
    expect(batch.sync()).toMatchObject({ uploads: 1, ranges: [{ start: 0, count: 1 }] });
    expect(batch.buffer.channels.e[0]).toBe(33);
    expect(batch.buffer.channels.f[0]).toBe(44);
  });

  it("uses the SVG root viewport center when supplied by the renderer", () => {
    const root = new GpuDocument().documentElement;
    root.setAttribute("transform", "scale(2)");
    const circle = root.ownerDocument.createElementNS(root.namespaceURI, "circle");
    circle.setAttribute("cx", 60);
    circle.setAttribute("cy", 40);
    root.appendChild(circle);
    const batch = new ShapeBatch(root);
    batch.sync([50, 50]);
    expect(batch.buffer.channels.e[0]).toBe(70);
    expect(batch.buffer.channels.f[0]).toBe(30);
    // A viewport resize changes the root origin even without a DOM mutation.
    expect(batch.sync([100, 100]).uploads).toBe(1);
    expect(batch.buffer.channels.e[0]).toBe(20);
    expect(batch.buffer.channels.f[0]).toBe(-20);
  });

  it("maps rounded rectangles and only uploads changed instances", () => {
    const root = new GpuDocument().documentElement;
    const rect = root.ownerDocument.createElementNS(root.namespaceURI, "rect");
    rect.setAttribute("x", 10);
    rect.setAttribute("y", 20);
    rect.setAttribute("width", 40);
    rect.setAttribute("height", 20);
    rect.setAttribute("rx", 5);
    rect.setAttribute("fill", "none");
    rect.setAttribute("stroke", "#ff0000");
    rect.setAttribute("stroke-width", 4);
    root.appendChild(rect);

    const batch = new ShapeBatch(root, "rect");
    expect(batch.sync().uploads).toBe(1);
    expect(batch.buffer.channels.halfX[0]).toBe(22);
    expect(batch.buffer.channels.halfY[0]).toBe(12);
    expect(batch.buffer.channels.cornerX[0]).toBeCloseTo(3 / 22);
    expect(batch.buffer.channels.cornerY[0]).toBeCloseTo(3 / 12);
    expect(batch.buffer.channels.outerCornerX[0]).toBeCloseTo(7 / 22);
    expect(batch.buffer.channels.outerCornerY[0]).toBeCloseTo(7 / 12);
    expect(batch.buffer.channels.fillA[0]).toBe(0);
    expect(batch.buffer.channels.strokeA[0]).toBe(1);
    expect(batch.sync()).toMatchObject({ uploads: 0 });
    rect.setAttribute("width", 42);
    expect(batch.sync()).toMatchObject({ uploads: 1, ranges: [{ start: 0, count: 1 }] });
  });
});

function linear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}
