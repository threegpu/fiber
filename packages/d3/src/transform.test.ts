import { describe, expect, it } from "vitest";
import { parseTransformList, transformPoint } from "./transform";

const precision = 10;

describe("parseTransformList", () => {
  it("parses every supported SVG transform form", () => {
    expect(parseTransformList("translate(3 4)")).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 3, f: 4 });
    expect(parseTransformList("scale(2, 3)")).toEqual({ a: 2, b: 0, c: 0, d: 3, e: 0, f: 0 });
    expect(parseTransformList("matrix(1 2 3 4 5 6)")).toEqual({ a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 });
    expect(transformPoint(parseTransformList("rotate(90)"), 2, 3)).toEqual([ -3, 2 ]);
    expect(transformPoint(parseTransformList("rotate(90 10 20)"), 10, 21)[0]).toBeCloseTo(9, precision);
    expect(transformPoint(parseTransformList("rotate(90 10 20)"), 10, 21)[1]).toBeCloseTo(20, precision);
    expect(transformPoint(parseTransformList("skewX(45)"), 2, 3)).toEqual([5, 3]);
    expect(transformPoint(parseTransformList("skewY(45)"), 2, 3)).toEqual([2, 5]);
  });

  it("accepts leading and trailing whitespace", () => {
    expect(parseTransformList(" \t\n translate(3 4) scale(2) \n ")).toEqual({ a: 2, b: 0, c: 0, d: 2, e: 3, f: 4 });
  });

  it("composes transforms in SVG list order", () => {
    const transform = parseTransformList("translate(10 5) rotate(90) scale(2)");
    expect(transformPoint(transform, 1, 0)[0]).toBeCloseTo(10, precision);
    expect(transformPoint(transform, 1, 0)[1]).toBeCloseTo(7, precision);
  });

  it("rejects malformed and unsupported transform lists", () => {
    expect(() => parseTransformList("rotate(10 20)")).toThrow(/not implemented/);
    expect(() => parseTransformList("flip(1)")).toThrow(/not implemented/);
    expect(() => parseTransformList("translate(foo)")).toThrow(/not implemented/);
  });
});
