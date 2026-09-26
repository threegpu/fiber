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
