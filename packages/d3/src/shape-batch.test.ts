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
    expect(batch.buffer.channels.fillR[0]).toBeCloseTo(70 / 255);
    expect(batch.buffer.channels.fillG[0]).toBeCloseTo(130 / 255);
    expect(batch.buffer.channels.fillB[0]).toBeCloseTo(180 / 255);
    expect(batch.buffer.channels.fillA[0]).toBeCloseTo(0.5);
  });

  it("clamps CSS paint channels before display-space compositing", () => {
    const root = new GpuDocument().documentElement;
    const mark = root.ownerDocument.createElementNS(root.namespaceURI, "rect");
    mark.setAttribute("fill", "rgb(300, -20, 10)");
    root.appendChild(mark);
    const batch = new ShapeBatch(root);
    batch.sync();
    expect(batch.buffer.channels.fillR[0]).toBe(1);
    expect(batch.buffer.channels.fillG[0]).toBe(0);
    expect(batch.buffer.channels.fillB[0]).toBeCloseTo(10 / 255);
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
    expect(batch.sync()).toMatchObject({ uploads: 3, ranges: [{ start: 1, count: 3 }] });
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

  it.each([{}, { rx: 0, ry: 0 }, { rx: 0, ry: 8 }, { rx: 12, ry: 0 }])("keeps thick square rectangle strokes mitered for %o", (radii) => {
    const root = new GpuDocument().documentElement;
    const rect = root.ownerDocument.createElementNS(root.namespaceURI, "rect");
    for (const [name, value] of Object.entries({ x: 40, y: 40, width: 60, height: 40, "stroke-width": 20, ...radii })) rect.setAttribute(name, value);
    rect.setAttribute("fill", "none");
    rect.setAttribute("stroke", "red");
    root.appendChild(rect);
    const batch = new ShapeBatch(root);
    batch.sync();
    expect(batch.buffer.channels.halfX[0]).toBe(40);
    expect(batch.buffer.channels.halfY[0]).toBe(30);
    for (const channel of ["cornerX", "cornerY", "outerCornerX", "outerCornerY", "fillCornerX", "fillCornerY"] as const) expect(batch.buffer.channels[channel][0]).toBe(0);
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
  it("compiles ordered runs and nested local opacity without inheriting it onto marks", () => {
    const root = new GpuDocument().documentElement;
    const append = (parent: typeof root, tag: string, opacity?: number) => {
      const node = root.ownerDocument.createElementNS(root.namespaceURI, tag);
      if (opacity !== undefined) node.setAttribute("opacity", opacity);
      parent.appendChild(node);
      return node;
    };
    append(root, "circle");
    const outer = append(root, "g", 0.5);
    append(outer, "rect", 0.4);
    const flat = append(outer, "g", 1);
    append(flat, "ellipse");
    const inner = append(outer, "g", 0.25);
    append(inner, "circle");
    append(outer, "circle");
    append(root, "rect");
    const batch = new ShapeBatch(root);
    expect(batch.sync().uploads).toBe(6);
    expect(batch.pass).toEqual({ element: null, opacity: 1, operations: [
      { kind: "run", start: 0, count: 1 },
      { kind: "opacity", pass: { element: outer, opacity: 0.5, operations: [
        { kind: "run", start: 1, count: 2 },
        { kind: "opacity", pass: { element: inner, opacity: 0.25, operations: [{ kind: "run", start: 3, count: 1 }] } },
        { kind: "run", start: 4, count: 1 },
      ] } },
      { kind: "run", start: 5, count: 1 },
    ] });
    expect(Array.from(batch.buffer.channels.opacity.slice(0, 6))).toEqual([1, Math.fround(0.4), 1, 1, 1, 1]);
    expect(Array.from(batch.buffer.channels.fillA.slice(0, 6))).toEqual([1, 1, 1, 1, 1, 1]);
    const revision = batch.passRevision;
    expect(batch.sync().uploads).toBe(0);
    outer.style.setProperty("opacity", "0.6");
    expect(batch.sync().uploads).toBe(0);
    expect(batch.passRevision).toBe(revision);
    outer.setAttribute("opacity", 1);
    outer.style.removeProperty("opacity");
    expect(batch.sync().uploads).toBe(0);
    expect(batch.passRevision).toBe(revision + 1);
  });

  it("keeps transparent CSS colors transparent with finite channels and no repeat uploads", () => {
    const root = new GpuDocument().documentElement;
    for (const fill of ["transparent", "rgba(255, 0, 0, 0)", "hsla(120, 50%, 50%, 0)"]) {
      const node = root.ownerDocument.createElementNS(root.namespaceURI, "circle");
      node.setAttribute("r", 12);
      node.setAttribute("fill", fill);
      node.setAttribute("stroke", "transparent");
      root.appendChild(node);
    }
    const batch = new ShapeBatch(root);
    expect(batch.sync().uploads).toBe(3);
    for (const values of Object.values(batch.buffer.channels)) expect(Array.from(values).every(Number.isFinite)).toBe(true);
    expect(Array.from(batch.buffer.channels.fillA.slice(0, 3))).toEqual([0, 0, 0]);
    expect(Array.from(batch.buffer.channels.strokeA.slice(0, 3))).toEqual([0, 0, 0]);
    expect(batch.sync().uploads).toBe(0);
  });

  it("keeps fill under the inner half of stroke and applies element opacity after paint", () => {
    const root = new GpuDocument().documentElement;
    const node = root.ownerDocument.createElementNS(root.namespaceURI, "circle");
    root.appendChild(node);
    node.setAttribute("r", 20);
    node.setAttribute("fill", "red");
    node.setAttribute("stroke", "rgba(0,0,255,0.5)");
    node.setAttribute("stroke-width", 8);
    node.setAttribute("opacity", 0.25);
    const batch = new ShapeBatch(root);
    batch.sync();
    expect(batch.buffer.channels.fillX[0]).toBeCloseTo(20 / 24);
    expect(batch.buffer.channels.shapeX[0]).toBeCloseTo(16 / 24);
    expect(batch.buffer.channels.fillA[0]).toBe(1);
    expect(batch.buffer.channels.strokeA[0]).toBe(0.5);
    expect(batch.buffer.channels.opacity[0]).toBe(0.25);
  });

  it.each(["polygon", "tspan", "image", "use", "defs", "foreignObject", "svg", "filter", "mask"])("rejects unsupported %s marks with supported alternatives", (tag) => {
    const root = new GpuDocument().documentElement;
    root.appendChild(root.ownerDocument.createElementNS(root.namespaceURI, tag));
    expect(() => new ShapeBatch(root).sync()).toThrow(`SVG ${tag} is not supported in @react-native-three/d3. Use circle, ellipse, rect, path, line, or polyline marks inside g groups; see the package README for the supported surface.`);
  });

  it("rejects unsupported marks added to a retained nested group", () => {
    const root = new GpuDocument().documentElement;
    const group = root.ownerDocument.createElementNS(root.namespaceURI, "g");
    root.appendChild(group);
    group.appendChild(root.ownerDocument.createElementNS(root.namespaceURI, "circle"));
    const batch = new ShapeBatch(root);
    expect(batch.sync().uploads).toBe(1);
    expect(batch.sync().uploads).toBe(0);

    const path = root.ownerDocument.createElementNS(root.namespaceURI, "tspan");
    group.appendChild(path);
    expect(() => batch.sync()).toThrow("SVG tspan is not supported in @react-native-three/d3. Use circle, ellipse, rect, path, line, or polyline marks inside g groups");
    group.removeChild(path);
    expect(batch.sync().uploads).toBe(0);
    expect(batch.count).toBe(1);
  });

  it.each([["filter", "url(#blur)"], ["mask", "url(#mask)"], ["mix-blend-mode", "multiply"], ["blend-mode", "screen"]])("rejects unsupported %s attributes and styles", (name, value) => {
    const root = new GpuDocument().documentElement;
    const group = root.ownerDocument.createElementNS(root.namespaceURI, "g");
    root.appendChild(group);
    group.setAttribute(name, value);
    expect(() => new ShapeBatch(root).sync()).toThrow(`SVG ${name} is not supported`);
    group.removeAttribute(name);
    root.style.setProperty(name, value);
    expect(() => new ShapeBatch(root).sync()).toThrow(`SVG ${name} is not supported`);
  });

  it("rejects geometry outside finite float32 channels", () => {
    const root = new GpuDocument().documentElement;
    const node = root.ownerDocument.createElementNS(root.namespaceURI, "circle");
    node.setAttribute("cx", 1e100);
    root.appendChild(node);
    expect(() => new ShapeBatch(root).sync()).toThrow("channels must be finite");
  });

});
