import { arc, curveLinear, curveNatural, line } from "d3-shape";
import { describe, expect, it } from "vitest";
import { GpuPathContext } from "./gpu-path-context";

// Mutation audit: CURVE_SEGMENTS = 1 makes the natural and quadratic sampling checks fail.

const data: [number, number][] = [[0, 0], [1, 2], [2, 1], [3, 3]];
const points = data.map(([x, y]) => ({ x, y }));

describe("GpuPathContext with d3-shape", () => {
  it("preserves linear input points and tessellates natural curves", () => {
    const context = new GpuPathContext();
    line().curve(curveLinear).context(context as unknown as CanvasRenderingContext2D)(data);
    expect(context.subpaths()).toEqual([points]);

    context.reset();
    line().curve(curveNatural).context(context as unknown as CanvasRenderingContext2D)(data);
    const paths = context.subpaths();
    expect(paths).toHaveLength(1);
    expect(paths[0].length).toBeGreaterThan(data.length);
    expect(paths[0][0]).toEqual(points[0]);
    expect(paths[0].at(-1)).toEqual(points.at(-1));
    for (const point of points) expect(paths[0]).toContainEqual(point);
  });

  it("tracks subpaths, closes paths, and resets", () => {
    const context = new GpuPathContext();
    context.moveTo(1, 2);
    context.lineTo(3, 4);
    context.closePath();
    context.moveTo(5, 6);
    expect(context.subpaths()).toEqual([[{ x: 1, y: 2 }, { x: 3, y: 4 }, { x: 1, y: 2 }], [{ x: 5, y: 6 }]]);
    context.reset();
    expect(context.subpaths()).toEqual([]);
    context.lineTo(7, 8);
    expect(context.subpaths()).toEqual([[{ x: 7, y: 8 }]]);
  });

  it("samples quadratic and cubic curves at exact endpoints", () => {
    const context = new GpuPathContext();
    context.moveTo(0, 0);
    context.quadraticCurveTo(1, 2, 2, 0);
    expect(context.subpaths()[0]).toHaveLength(21);
    expect(context.subpaths()[0][10]).toEqual({ x: 1, y: 1 });
    expect(context.subpaths()[0].at(-1)).toEqual({ x: 2, y: 0 });
    context.bezierCurveTo(2, 2, 4, 2, 4, 0);
    expect(context.subpaths()[0][30]).toEqual({ x: 3, y: 1.5 });
    expect(context.subpaths()[0].at(-1)).toEqual({ x: 4, y: 0 });
  });

  it("fails loudly for unsupported d3 arcs", () => {
    const context = new GpuPathContext();
    expect(() => arc().context(context as unknown as CanvasRenderingContext2D)({
      innerRadius: 0,
      outerRadius: 1,
      startAngle: 0,
      endAngle: Math.PI,
    })).toThrow(/GpuPathContext\.arc is not implemented in @react-native-three\/d3/);
  });
});
