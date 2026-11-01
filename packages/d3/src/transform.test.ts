import { describe, expect, it } from "vitest";
import { affineOf, IDENTITY_MATRIX4, multiplyMatrix4, parseTransform3D, parseTransformList, transformPoint, type AffineTransform } from "./transform";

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

// Recorded from the unchanged parser at base 9c10dae, before Z2 implementation.
const BASE_2D: readonly [string | null, AffineTransform][] = [
  [null, { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }],
  ["", { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }],
  [" \t\n ", { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }],
  ["matrix(1 2 3 4 5 6)", { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 }],
  ["translate(3 4)", { a: 1, b: 0, c: 0, d: 1, e: 3, f: 4 }],
  ["translate(3)", { a: 1, b: 0, c: 0, d: 1, e: 3, f: 0 }],
  ["scale(2, 3)", { a: 2, b: 0, c: 0, d: 3, e: 0, f: 0 }],
  ["scale(2)", { a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 }],
  ["rotate(90)", { a: 6.123233995736766e-17, b: 1, c: -1, d: 6.123233995736766e-17, e: 0, f: 0 }],
  ["rotate(90 10 20)", { a: 6.123233995736766e-17, b: 1, c: -1, d: 6.123233995736766e-17, e: 30, f: 9.999999999999998 }],
  ["skewX(45)", { a: 1, b: 0, c: 0.9999999999999999, d: 1, e: 0, f: 0 }],
  ["skewY(45)", { a: 1, b: 0.9999999999999999, c: 0, d: 1, e: 0, f: 0 }],
  [" \t\n translate(3 4) scale(2) \n ", { a: 2, b: 0, c: 0, d: 2, e: 3, f: 4 }],
  ["translate(10 5) rotate(90) scale(2)", { a: 1.2246467991473532e-16, b: 2, c: -2, d: 1.2246467991473532e-16, e: 10, f: 5 }],
  ["rotate(30, 7, -11)", { a: 0.8660254037844387, b: 0.49999999999999994, c: -0.49999999999999994, d: 0.8660254037844387, e: -4.5621778264910695, f: -4.973720558371173 }],
  ["rotate(-35 2.5 -4) translate(-12,3) skewX(14)", { a: 0.8191520442889918, b: -0.573576436351046, c: 0.777813979578529, d: 0.6761433769356767, e: -5.362669587733057, f: 10.05092263711311 }],
  ["translate(2,3),scale(-2,0.5),rotate(17)", { a: -1.9126095119260709, b: 0.14618585236136838, c: 0.5847434094454735, d: 0.4781523779815177, e: 2, f: 3 }],
  ["matrix(-1 .25 -.5 1e-2 -2.5e1 +4E2)", { a: -1, b: 0.25, c: -0.5, d: 0.01, e: -25, f: 400 }],
  ["translate(-.5,+2e-3) scale(-1.2e2,+.25)", { a: -120, b: 0, c: 0, d: 0.25, e: -0.5, f: 0.002 }],
  ["skewX(-17.5) skewY(23.75)", { a: 0.8612652125158063, b: 0.44001053089183345, c: -0.3152987888789835, d: 1, e: 0, f: 0 }],
  ["rotate(0)", { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }],
  ["rotate(-0)", { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }],
  ["scale(-0, -0)", { a: 0, b: 0, c: 0, d: 0, e: 0, f: 0 }],
  ["matrix(-0 -0 -0 -0 -0 -0)", { a: -0, b: -0, c: -0, d: -0, e: 0, f: 0 }],
  ["matrix(-0 -0 -0 -0 -0 -0) scale(-1)", { a: 0, b: 0, c: 0, d: 0, e: 0, f: 0 }],
  ["translate(-0,-0)", { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }],
  ["rotate(180)", { a: -1, b: 1.2246467991473532e-16, c: -1.2246467991473532e-16, d: -1, e: 0, f: 0 }],
  ["rotate(-360 10 -20)", { a: 1, b: 2.4492935982947064e-16, c: -2.4492935982947064e-16, d: 1, e: -5.329070518200751e-15, f: -3.552713678800501e-15 }],
  ["scale(0) translate(1,2) rotate(22)", { a: 0, b: 0, c: 0, d: 0, e: 0, f: 0 }],
  ["matrix(0 1 -1 0 2 3) matrix(2 0 0 -3 4 5)", { a: 0, b: 2, c: 3, d: 0, e: -3, f: 7 }],
  ["rotate(1e-12) rotate(-1e-12)", { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }],
  ["translate(1e15 -1e15) rotate(89.9 12.3 45.6) scale(.3 -.7)", { a: 0.0005235985097694785, b: 0.2999995430739863, c: 0.6999989338393013, d: -0.001221729856128783, e: 1000000000000057.9, f: -999999999999966.8 }],
];

describe("exact 2D compatibility", () => {
  it.each(BASE_2D)("preserves every base field for %j", (value, expected) => {
    const actual = parseTransformList(value);
    for (const key of ["a", "b", "c", "d", "e", "f"] as const) {
      expect(Object.is(actual[key], expected[key]), key).toBe(true);
    }
  });
});

describe("3D transform matrices", () => {
  it("reads DOMMatrix column-major fields and the flat affine projection", () => {
    const matrix = parseTransform3D("matrix3d(1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16)");
    expect(Object.values(matrix)).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
    expect(affineOf(matrix)).toEqual({ a: 1, b: 2, c: 5, d: 6, e: 13, f: 14 });
  });

  it("multiplies all four rows and columns, including a non-affine matrix", () => {
    const matrix = parseTransform3D("matrix3d(1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16)");
    expect(Object.values(multiplyMatrix4(matrix, matrix))).toEqual([
      90, 100, 110, 120, 202, 228, 254, 280,
      314, 356, 398, 440, 426, 484, 542, 600,
    ]);
  });

  it("composes mixed lists in the same order as SVG and CSS", () => {
    const matrix = parseTransform3D("translate3d(10,20,30) rotateX(90) scale3d(2,3,4)");
    expect(matrix.m11).toBeCloseTo(2, precision);
    expect(matrix.m23).toBeCloseTo(3, precision);
    expect(matrix.m32).toBeCloseTo(-4, precision);
    expect([matrix.m41, matrix.m42, matrix.m43]).toEqual([10, 20, 30]);
  });

  it("projects a 3D rotation onto the flat plane", () => {
    const affine = parseTransformList("rotateX(60)");
    expect(affine.a).toBe(1);
    expect(affine.d).toBeCloseTo(0.5, precision);
    expect(parseTransform3D("rotateX(60)").m23).toBeCloseTo(Math.sqrt(3) / 2, precision);
  });

  it("aliases rotate to rotateZ and accepts px and deg suffixes", () => {
    expect(parseTransform3D("rotate(30)")).toEqual(parseTransform3D("rotateZ(30deg)"));
    expect(parseTransformList("translate(12px, -3px) rotate(30deg)")).toEqual(parseTransformList("translate(12,-3) rotate(30)"));
    expect(parseTransform3D("translateZ(12px)").m43).toBe(12);
  });

  it("normalizes arbitrary rotation axes and treats a zero axis as identity", () => {
    expect(parseTransform3D("rotate3d(0,0,0,45)")).toEqual(IDENTITY_MATRIX4);
    const actual = parseTransform3D("rotate3d(2,0,0,60)");
    const expected = parseTransform3D("rotateX(60)");
    for (const key of Object.keys(expected) as (keyof typeof expected)[]) expect(actual[key]).toBeCloseTo(expected[key], precision);
    expect(actual.m23).toBeCloseTo(Math.sqrt(3) / 2, precision);
  });

  it.each([
    "perspective(500px)", "flip(1)", "translate3d(1,2)", "rotateX(1,2)", "rotate(1,2)",
    "rotate3d(1,2,3)", "scale3d(1,2)", "matrix3d(1,2,3)", "rotateY(1rad)",
    "translateZ(Infinity)", "translateZ(1e309)", "translateZ(1px) garbage", "translateZ()",
  ])("rejects unsupported or malformed %s", (value) => {
    expect(() => parseTransform3D(value)).toThrow(/not implemented/);
    expect(() => parseTransformList(value)).toThrow(/not implemented/);
  });
});
