import { arc, area, curveNatural, line } from "d3-shape";
import { describe, expect, it, vi } from "vitest";
import { GpuDocument } from "./gpu-document";
import { createPathGeometry, parseSvgPath } from "./path-geometry";
import { readPathMark } from "./path-mark";
import { ShapeBatch } from "./shape-batch";
import { IDENTITY_TRANSFORM } from "./transform";

function mark(data: string, attributes: Record<string, string | number> = {}) {
  const root = new GpuDocument().documentElement;
  const node = root.ownerDocument.createElementNS(root.namespaceURI, "path");
  root.appendChild(node);
  node.setAttribute("d", data);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return readPathMark(node, IDENTITY_TRANSFORM);
}
function areaOf(geometry: ReturnType<typeof createPathGeometry>["fill"][number]) {
  const positions = geometry.getAttribute("position"), indices = geometry.index!;
  let area = 0;
  for (let index = 0; index < indices.count; index += 3) {
    const a = indices.getX(index), b = indices.getX(index + 1), c = indices.getX(index + 2);
    area += Math.abs((positions.getX(b) - positions.getX(a)) * (positions.getY(c) - positions.getY(a)) - (positions.getY(b) - positions.getY(a)) * (positions.getX(c) - positions.getX(a))) / 2;
  }
  return area;
}
const dispose = (geometry: ReturnType<typeof createPathGeometry>) => [...geometry.fill, ...geometry.stroke].forEach((item) => item.dispose());

describe("SVG path geometry", () => {
  it("renders d3.line, d3.area, and d3.arc without a browser DOM", () => {
    const points: [number, number][] = [[10, 30], [40, 10], [70, 40], [100, 20]];
    const lineGeometry = createPathGeometry(mark(line().curve(curveNatural)(points)!, { fill: "none", stroke: "red", "stroke-width": 8 }));
    expect(lineGeometry.stroke).toHaveLength(1);
    expect(lineGeometry.stroke[0].getAttribute("position").count).toBeGreaterThan(100);
    dispose(lineGeometry);
    const areaGeometry = createPathGeometry(mark(area<[number, number]>().x((d) => d[0]).y0(80).y1((d) => d[1]).curve(curveNatural)(points)!));
    expect(areaGeometry.fill).toHaveLength(1);
    expect(areaOf(areaGeometry.fill[0])).toBeGreaterThan(3_000);
    dispose(areaGeometry);
    const donut = createPathGeometry(mark(arc()({ innerRadius: 20, outerRadius: 40, startAngle: 0, endAngle: Math.PI * 2 })!));
    expect(areaOf(donut.fill[0])).toBeCloseTo(Math.PI * (40 ** 2 - 20 ** 2), -1);
    dispose(donut);
  });

  it("keeps nonzero and evenodd holes, including same-winding nested contours", () => {
    const opposite = "M0 0H100V100H0Z M20 20V80H80V20Z";
    const same = "M0 0H100V100H0Z M20 20H80V80H20Z";
    for (const [data, rule, expected] of [[opposite, "nonzero", 6400], [same, "nonzero", 10000], [same, "evenodd", 6400]] as const) {
      const geometry = createPathGeometry(mark(data, { "fill-rule": rule }));
      expect(areaOf(geometry.fill[0])).toBe(expected);
      dispose(geometry);
    }
    const open = createPathGeometry(mark("M0 0H100V100H0"));
    expect(areaOf(open.fill[0])).toBe(10000);
    dispose(open);
  });

  it("supports relative/repeated commands, smooth controls, arcs, and exact endpoints", () => {
    const path = parseSvgPath("m10 10 20 0 h10 v20 q10 20 20 0 t20 0 c10 0 10 10 20 10 s10 10 20 0 a20 10 30 0110 10 z");
    expect(path.subPaths).toHaveLength(1);
    expect(path.currentPath!.currentPoint.toArray()).toEqual([10, 10]);
    const degenerate = parseSvgPath("M0 0A0 2 0 0 1 10 20A2 2 0 0 1 10 20");
    expect(degenerate.currentPath!.getPoints().at(-1)!.toArray()).toEqual([10, 20]);
    for (const data of ["L1 2", "M0", "M0 0L1", "M0 0X2 3", "M0 0A1 1 0 2 0 4 5", "M0 0LInfinity 2", "M0 0L1e40 2"]) {
      expect(() => parseSvgPath(data)).toThrow(/Invalid SVG path/);
    }
  });

  it("rejects intersecting filled contours but permits self-crossing strokes", () => {
    const bow = "M0 0L100 100L0 100L100 0Z";
    expect(() => createPathGeometry(mark(bow))).toThrow(/intersecting contours/);
    expect(() => createPathGeometry(mark("M0 0H100V100H0Z M50 -20H150V80H50Z"))).toThrow(/intersecting contours/);
    const stroke = createPathGeometry(mark(bow, { fill: "none", stroke: "red" }));
    expect(stroke.stroke).toHaveLength(1);
    dispose(stroke);
  });

  it("uses butt/miter defaults, supports round/square caps, and limits miter joins", () => {
    for (const cap of ["butt", "round", "square"] as const) {
      const geometry = createPathGeometry(mark("M20 20L80 20", { fill: "none", stroke: "black", "stroke-width": 20, "stroke-linecap": cap }));
      geometry.stroke[0].computeBoundingBox();
      expect(geometry.stroke[0].boundingBox!.min.x).toBe(cap === "butt" ? 20 : 10);
      expect(geometry.stroke[0].boundingBox!.max.x).toBe(cap === "butt" ? 80 : 90);
      dispose(geometry);
    }
    const limits = [1, 10].map((limit) => createPathGeometry(mark("M0 100L20 0L40 100", { fill: "none", stroke: "black", "stroke-width": 20, "stroke-miterlimit": limit })));
    limits.forEach((item) => item.stroke[0].computeBoundingBox());
    expect(limits[1].stroke[0].boundingBox!.min.y).toBeLessThan(limits[0].stroke[0].boundingBox!.min.y - 20);
    limits.forEach(dispose);
    const zero = createPathGeometry(mark("M20 20L20 20", { fill: "none", stroke: "red", "stroke-width": 12, "stroke-linecap": "round" }));
    expect(zero.stroke).toHaveLength(1);
    dispose(zero);
  });

  it("retains ordered path operations between shape runs and reads changed paths only", () => {
    const root = new GpuDocument().documentElement;
    const nodes = ["rect", "path", "circle", "line", "polyline"].map((tag) => {
      const node = root.ownerDocument.createElementNS(root.namespaceURI, tag); root.appendChild(node); return node;
    });
    nodes[1].setAttribute("d", "M10 10H90V90H10Z");
    nodes[4].setAttribute("points", "10,10 30 20 40,50");
    const batch = new ShapeBatch(root); batch.sync();
    expect(batch.pass.operations.map((operation) => operation.kind)).toEqual(["run", "path", "run", "path", "path"]);
    const before = batch.pass.operations[1], reads = vi.spyOn(nodes[1], "getAttribute"), revision = batch.passRevision;
    batch.sync(); expect(reads).not.toHaveBeenCalled(); expect(batch.passRevision).toBe(revision);
    nodes[3].setAttribute("x2", 80); batch.sync();
    expect(batch.pass.operations[1]).toBe(before);
    expect(reads).not.toHaveBeenCalled(); expect(batch.passRevision).toBe(revision + 1);
    const polyline = batch.pass.operations[4];
    expect(polyline.kind === "path" && polyline.mark.data).toBe("M10,10L30,20,40,50");
    reads.mockRestore();
  });

  it("rejects invalid paint, cap, join, miter limits, and polyline coordinates", () => {
    const cases: Record<string, string | number>[] = [{ "stroke-linecap": "triangle" }, { "stroke-linejoin": "arcs" }, { "stroke-miterlimit": 0 }, { "stroke-width": "4px" }, { fill: "not-a-color" }];
    for (const attributes of cases) {
      expect(() => mark("M0 0L10 10", attributes)).toThrow();
    }
    const root = new GpuDocument().documentElement;
    const polyline = root.ownerDocument.createElementNS(root.namespaceURI, "polyline"); root.appendChild(polyline);
    for (const points of ["1 2 3", "1,2 NaN,4", "1e40,2 3,4"]) {
      polyline.setAttribute("points", points);
      expect(() => new ShapeBatch(root).sync()).toThrow(/polyline points/);
    }
    const group = root.ownerDocument.createElementNS(root.namespaceURI, "g"); root.appendChild(group);
    group.setAttribute("stroke-dasharray", "4 2");
    expect(() => new ShapeBatch(root).sync()).toThrow(/polyline points/);
    polyline.setAttribute("points", "1 2 3 4");
    expect(() => new ShapeBatch(root).sync()).toThrow(/stroke-dasharray/);
  });
});
