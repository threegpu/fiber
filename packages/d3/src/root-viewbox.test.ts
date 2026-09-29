import { describe, expect, it } from "vitest";
import { rootViewBoxTransform } from "./root-viewbox";
import { GpuDocument } from "./gpu-document";
import { ShapeBatch } from "./shape-batch";

describe("SVG root viewport mapping", () => {
  it("centers the whole viewBox with uniform scale by default", () => {
    const transform = rootViewBoxTransform("0,0,928,500", null, 400, 300);
    expect(transform.a).toBeCloseTo(400 / 928);
    expect(transform.d).toBe(transform.a);
    expect(transform.e).toBe(0);
    expect(transform.f).toBeCloseTo((300 - 500 * transform.a) / 2);
  });

  it("applies a nonzero viewBox origin and explicit none/alignment/slice", () => {
    expect(rootViewBoxTransform("10 20 200 100", "none", 400, 300)).toEqual({ a: 2, b: 0, c: 0, d: 3, e: -20, f: -60 });
    expect(rootViewBoxTransform("10 20 200 100", "xMaxYMax meet", 400, 300)).toEqual({ a: 2, b: 0, c: 0, d: 2, e: -20, f: 60 });
    expect(rootViewBoxTransform("10 20 200 100", "xMidYMid slice", 400, 300)).toEqual({ a: 3, b: 0, c: 0, d: 3, e: -130, f: -60 });
  });

  it("composes root and child transforms after viewport mapping and updates on resize/attribute changes", () => {
    const root = new GpuDocument().documentElement;
    root.setAttribute("viewBox", "10 20 200 100");
    root.setAttribute("transform", "translate(3 4)");
    const rect = root.ownerDocument.createElement("rect");
    rect.setAttribute("transform", "translate(5 6)");
    root.appendChild(rect);
    const batch = new ShapeBatch(root);
    batch.sync([200, 150]);
    expect(batch.buffer.channels.a[0]).toBe(2);
    expect(batch.buffer.channels.e[0]).toBe(-7);
    expect(batch.buffer.channels.f[0]).toBe(26);
    batch.sync([100, 150]);
    expect(batch.buffer.channels.a[0]).toBe(1);
    expect(batch.buffer.channels.f[0]).toBe(90);
    root.setAttribute("preserveAspectRatio", "none");
    batch.sync([100, 150]);
    expect(batch.buffer.channels.d[0]).toBe(3);
  });
});
