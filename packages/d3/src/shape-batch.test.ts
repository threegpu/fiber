import { afterEach, describe, expect, it, vi } from "vitest";
import { GpuDocument } from "./gpu-document";
import { ShapeBatch, type ShapePass } from "./shape-batch";
import type { GpuElement } from "./gpu-document";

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
  describe("a <title> child (a tooltip) on a mark", () => {
    const build = (tag: string, childTag: string) => {
      const root = new GpuDocument().documentElement;
      const mark = root.ownerDocument.createElementNS(root.namespaceURI, tag);
      if (tag === "path") mark.setAttribute("d", "M0,0L10,10");
      if (tag === "rect") { mark.setAttribute("width", 4); mark.setAttribute("height", 4); }
      if (tag === "circle") mark.setAttribute("r", 2);
      const child = root.ownerDocument.createElementNS(root.namespaceURI, childTag);
      child.textContent = "tooltip";
      mark.appendChild(child);
      root.appendChild(mark);
      return new ShapeBatch(root);
    };
    it.each(["rect", "circle"])("%s still draws and the title adds no mark", (tag) => {
      const batch = build(tag, "title");
      expect(batch.sync().uploads).toBe(1);
      expect(batch.pass.operations).toEqual([{ kind: "run", start: 0, count: 1 }]);
    });
    it("a <desc> child is ignored the same way", () => {
      expect(build("rect", "desc").sync().uploads).toBe(1);
    });
    it("path still draws", () => {
      const batch = build("path", "title");
      batch.sync();
      expect(batch.pass.operations).toEqual([expect.objectContaining({ kind: "path" })]);
    });
    it.each(["rect", "circle", "path"])("any other child of %s is still refused", (tag) => {
      expect(() => build(tag, "g").sync()).toThrow(`SVG ${tag} children are not supported`);
    });
    it("text keeps refusing children, because a title would be read as label text", () => {
      expect(() => build("text", "title").sync()).toThrow("SVG text children are not supported");
    });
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
    expect(() => new ShapeBatch(root).sync()).toThrow(`SVG ${tag} is not supported in @threegpu/d3. Use circle, ellipse, rect, path, line, or polyline marks inside g groups; see the package README for the supported surface.`);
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
    expect(() => batch.sync()).toThrow("SVG tspan is not supported in @threegpu/d3. Use circle, ellipse, rect, path, line, or polyline marks inside g groups");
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

describe("ShapeBatch display and visibility", () => {
  // Mutant: ignoring display/visibility in collectMarks renders every mark and fails each test below.
  const scene = () => {
    const root = new GpuDocument().documentElement;
    const append = (parent: GpuElement, tag: string, x = 0) => {
      const node = root.ownerDocument.createElementNS(root.namespaceURI, tag);
      if (tag === "path") node.setAttribute("d", `M${x},0L${x + 1},1`);
      else if (tag === "text") node.textContent = "hi";
      else if (tag !== "g") node.setAttribute(tag === "rect" ? "x" : "cx", x);
      parent.appendChild(node);
      return node;
    };
    return { root, append };
  };
  const drawn = (batch: ShapeBatch) => Array.from(batch.buffer.channels.e.slice(0, batch.count));
  const kinds = (pass: ShapePass): string[] => pass.operations.flatMap((operation) => operation.kind === "opacity" ? kinds(operation.pass) : [operation.kind]);

  it("skips marks with display none as an attribute or inline style", () => {
    const { root, append } = scene();
    append(root, "circle", 10);
    append(root, "circle", 20).setAttribute("display", "none");
    append(root, "rect", 30).style.setProperty("display", "none");
    append(root, "path", 40).setAttribute("display", "none");
    append(root, "text", 50).style.setProperty("display", "none");
    const batch = new ShapeBatch(root);
    batch.sync();
    expect(drawn(batch)).toEqual([10]);
    expect(kinds(batch.pass)).toEqual(["run"]);
  });

  it("hides a whole group subtree with display none", () => {
    const { root, append } = scene();
    append(root, "circle", 10);
    const group = append(root, "g");
    append(group, "circle", 20).setAttribute("display", "inline");
    append(append(group, "g"), "path", 30);
    group.setAttribute("display", "none");
    const batch = new ShapeBatch(root);
    batch.sync();
    expect(drawn(batch)).toEqual([10]);
    expect(kinds(batch.pass)).toEqual(["run"]);
  });

  it("hides visibility hidden elements and inherits it unless a descendant is visible", () => {
    const { root, append } = scene();
    append(root, "circle", 10).setAttribute("visibility", "hidden");
    append(root, "rect", 20).style.setProperty("visibility", "collapse");
    const group = append(root, "g");
    group.style.setProperty("visibility", "hidden");
    append(group, "circle", 30);
    append(group, "text", 40);
    append(group, "circle", 50).setAttribute("visibility", "visible");
    append(append(group, "g"), "path", 60).setAttribute("visibility", "inherit");
    append(root, "circle", 70);
    const batch = new ShapeBatch(root);
    batch.sync();
    expect(drawn(batch)).toEqual([50, 70]);
    expect(kinds(batch.pass)).toEqual(["run"]);
  });

  it("reflects display and visibility set and then removed in the retained document", () => {
    const { root, append } = scene();
    const group = append(root, "g");
    append(group, "circle", 10);
    const circle = append(group, "circle", 20);
    const path = append(root, "path", 30);
    const batch = new ShapeBatch(root);
    batch.sync();
    expect(drawn(batch)).toEqual([10, 20]);
    expect(kinds(batch.pass)).toEqual(["run", "path"]);

    group.style.setProperty("display", "none");
    path.setAttribute("visibility", "hidden");
    batch.sync();
    expect(drawn(batch)).toEqual([]);
    expect(kinds(batch.pass)).toEqual([]);

    group.style.removeProperty("display");
    circle.style.setProperty("visibility", "hidden");
    path.removeAttribute("visibility");
    batch.sync();
    expect(drawn(batch)).toEqual([10]);
    expect(kinds(batch.pass)).toEqual(["run", "path"]);

    group.setAttribute("visibility", "hidden");
    circle.style.setProperty("visibility", "visible");
    batch.sync();
    expect(drawn(batch)).toEqual([20]);

    group.removeAttribute("visibility");
    circle.style.removeProperty("visibility");
    batch.sync();
    expect(drawn(batch)).toEqual([10, 20]);
  });
});

describe("ShapeBatch style attribute", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("warns once per document when a rendered element has an unparsed style attribute", () => {
    // Mutant: dropping the warning (or its once-per-document guard) fails the call counts below.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const document = new GpuDocument();
    const root = document.documentElement;
    const hidden = document.createElementNS(root.namespaceURI, "circle");
    hidden.setAttribute("display", "none");
    hidden.setAttribute("style", "fill: red");
    const styled = document.createElementNS(root.namespaceURI, "circle");
    styled.style.setProperty("fill", "red");
    root.appendChild(hidden);
    root.appendChild(styled);
    const batch = new ShapeBatch(root);
    batch.sync();
    expect(warn).not.toHaveBeenCalled();

    const text = document.createElementNS(root.namespaceURI, "text");
    text.setAttribute("style", "font: 10px sans-serif");
    root.appendChild(text);
    const circle = document.createElementNS(root.namespaceURI, "circle");
    circle.setAttribute("style", "fill: blue");
    root.appendChild(circle);
    batch.sync();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/style attribute .* is not parsed/);
    circle.setAttribute("style", "fill: green");
    batch.sync();
    new ShapeBatch(root).sync();
    expect(warn).toHaveBeenCalledTimes(1);

    const other = new GpuDocument();
    other.documentElement.setAttribute("style", "font: 10px sans-serif");
    new ShapeBatch(other.documentElement).sync();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});


describe("ShapeBatch retained 3D transforms", () => {
  function fixture(transform: string) {
    const root = new GpuDocument().documentElement;
    const group = root.ownerDocument.createElement("g");
    root.appendChild(group);
    group.setAttribute("transform", transform);
    const rect = root.ownerDocument.createElement("rect");
    group.appendChild(rect);
    rect.setAttribute("width", 10);
    rect.setAttribute("height", 20);
    rect.setAttribute("fill", "red");
    const batch = new ShapeBatch(root);
    return { root, group, rect, batch };
  }
  const bytes = (batch: ShapeBatch) => Object.fromEntries(Object.entries(batch.buffer.channels)
    .map(([key, data]) => [key, Array.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))]));

  it("retains rotateX in full while uploading the same flat bytes as an affine scale", () => {
    const actual = fixture("rotateX(60)"), flat = fixture("matrix(1,0,0,0.5,0,0)");
    expect(actual.batch.sync()).toEqual(flat.batch.sync());
    expect(actual.batch.count).toBe(1);
    expect(actual.batch.buffer.stride).toBe(29);
    expect(bytes(actual.batch)).toEqual(bytes(flat.batch));
    const matrix = actual.batch.transform3dFor(actual.rect)!;
    expect(matrix).toBeDefined();
    expect(matrix.m23).toBeCloseTo(Math.sqrt(3) / 2, 10);
    expect(matrix.m32).toBeCloseTo(-Math.sqrt(3) / 2, 10);
    expect(matrix.m33).toBeCloseTo(0.5, 10);
  });

  it("composes in 3D before projecting a child translation to the flat plane", () => {
    const { rect, batch } = fixture("rotateY(90)");
    rect.setAttribute("transform", "translateZ(10)");
    batch.sync();
    const matrix = batch.transform3dFor(rect)!;
    expect(matrix.m41).toBeCloseTo(10, 10);
    expect(matrix.m43).toBeCloseTo(0, 10);
    expect(batch.buffer.channels.e[0]).toBeCloseTo(10, 5);
  });

  it("retains changed z translations without any new instance bytes or uploads", () => {
    const { root, group, rect, batch } = fixture("translateZ(3)");
    batch.sync();
    const initialBytes = bytes(batch);
    const revision = root.subtreeRevision;
    group.setAttribute("transform", "translateZ(8)");
    group.clearDirty();
    expect(root.subtreeRevision).toBeGreaterThan(revision);
    expect(batch.sync()).toEqual({ uploads: 0, ranges: [], capacityChanged: false });
    expect(batch.transform3dFor(rect)?.m43).toBe(8);
    expect(bytes(batch)).toEqual(initialBytes);
    group.removeAttribute("transform");
    batch.sync();
    expect(batch.transform3dFor(rect)?.m43).toBe(0);
    group.removeChild(rect);
    batch.sync();
    expect(batch.transform3dFor(rect)).toBeUndefined();
  });

  it("composes the root viewport origin and viewBox in 3D", () => {
    const { root, group, rect, batch } = fixture("translateZ(8)");
    root.setAttribute("transform", "rotateX(60)");
    root.setAttribute("viewBox", "10 20 200 150");
    batch.sync([200, 150]);
    const matrix = batch.transform3dFor(rect)!;
    expect(matrix.m11).toBe(2);
    expect(matrix.m22).toBeCloseTo(1, 10);
    expect(matrix.m41).toBeCloseTo(-20, 10);
    expect(matrix.m42).toBeCloseTo(55 - 4 * Math.sqrt(3), 10);
    expect(matrix.m43).toBeCloseTo(-95 * Math.sqrt(3) + 4, 10);
    group.removeChild(rect);
    root.appendChild(rect);
    batch.sync([200, 150]);
    expect(batch.transform3dFor(rect)?.m43).toBeCloseTo(-95 * Math.sqrt(3), 10);
  });

  it("carries the full transform on retained text and path operations", () => {
    const { root, group, batch } = fixture("rotateX(60)");
    const text = root.ownerDocument.createElement("text");
    const line = root.ownerDocument.createElement("line");
    text.textContent = "Label";
    group.appendChild(text); group.appendChild(line);
    batch.sync();
    const operations = batch.pass.operations.filter((operation) => operation.kind === "text" || operation.kind === "path");
    expect(operations).toHaveLength(2);
    for (const operation of operations) {
      expect(operation.mark.transform3d.m23).toBeCloseTo(Math.sqrt(3) / 2, 10);
      expect(operation.mark.transform.d).toBeCloseTo(0.5, 10);
    }
    group.setAttribute("transform", "rotateX(30)");
    batch.sync();
    const updated = batch.pass.operations.filter((operation) => operation.kind === "text" || operation.kind === "path");
    expect(updated).toHaveLength(2);
    for (const operation of updated) expect(operation.mark.transform3d.m23).toBeCloseTo(0.5, 10);
  });
});
