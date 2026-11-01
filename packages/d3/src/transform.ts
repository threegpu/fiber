export type AffineTransform = {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
};

export const IDENTITY_TRANSFORM: AffineTransform = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/** Multiplies SVG affine matrices: the right transform acts on points first. */
export function multiplyTransforms(left: AffineTransform, right: AffineTransform): AffineTransform {
  return {
    a: left.a * right.a + left.c * right.b,
    b: left.b * right.a + left.d * right.b,
    c: left.a * right.c + left.c * right.d,
    d: left.b * right.c + left.d * right.d,
    e: left.a * right.e + left.c * right.f + left.e,
    f: left.b * right.e + left.d * right.f + left.f,
  };
}

export function transformPoint(transform: AffineTransform, x: number, y: number): [number, number] {
  return [transform.a * x + transform.c * y + transform.e, transform.b * x + transform.d * y + transform.f];
}

/** DOMMatrix convention: column-major, with translation in m41, m42, m43. */
export type Matrix4 = {
  m11: number; m12: number; m13: number; m14: number;
  m21: number; m22: number; m23: number; m24: number;
  m31: number; m32: number; m33: number; m34: number;
  m41: number; m42: number; m43: number; m44: number;
};

export const IDENTITY_MATRIX4: Matrix4 = {
  m11: 1, m12: 0, m13: 0, m14: 0,
  m21: 0, m22: 1, m23: 0, m24: 0,
  m31: 0, m32: 0, m33: 1, m34: 0,
  m41: 0, m42: 0, m43: 0, m44: 1,
};

/** Embed an affine transform without changing any of its six numbers. */
export function matrixOf(transform: AffineTransform): Matrix4 {
  return { ...IDENTITY_MATRIX4, m11: transform.a, m12: transform.b, m21: transform.c,
    m22: transform.d, m41: transform.e, m42: transform.f };
}

/** The transform on the z = 0 plane, before any camera projection. */
export function affineOf(matrix: Matrix4): AffineTransform {
  return { a: matrix.m11, b: matrix.m12, c: matrix.m21, d: matrix.m22, e: matrix.m41, f: matrix.m42 };
}

function isAffine2D(m: Matrix4): boolean {
  return m.m13 === 0 && m.m14 === 0 && m.m23 === 0 && m.m24 === 0 &&
    m.m31 === 0 && m.m32 === 0 && m.m33 === 1 && m.m34 === 0 && m.m43 === 0 && m.m44 === 1;
}

/** Multiply in DOMMatrix order: the right matrix acts on points first. */
export function multiplyMatrix4(left: Matrix4, right: Matrix4): Matrix4 {
  // Keep the original 2D arithmetic, including rounding and signed zeros.
  if (isAffine2D(left) && isAffine2D(right)) return matrixOf(multiplyTransforms(affineOf(left), affineOf(right)));
  return {
    m11: left.m11 * right.m11 + left.m21 * right.m12 + left.m31 * right.m13 + left.m41 * right.m14,
    m12: left.m12 * right.m11 + left.m22 * right.m12 + left.m32 * right.m13 + left.m42 * right.m14,
    m13: left.m13 * right.m11 + left.m23 * right.m12 + left.m33 * right.m13 + left.m43 * right.m14,
    m14: left.m14 * right.m11 + left.m24 * right.m12 + left.m34 * right.m13 + left.m44 * right.m14,
    m21: left.m11 * right.m21 + left.m21 * right.m22 + left.m31 * right.m23 + left.m41 * right.m24,
    m22: left.m12 * right.m21 + left.m22 * right.m22 + left.m32 * right.m23 + left.m42 * right.m24,
    m23: left.m13 * right.m21 + left.m23 * right.m22 + left.m33 * right.m23 + left.m43 * right.m24,
    m24: left.m14 * right.m21 + left.m24 * right.m22 + left.m34 * right.m23 + left.m44 * right.m24,
    m31: left.m11 * right.m31 + left.m21 * right.m32 + left.m31 * right.m33 + left.m41 * right.m34,
    m32: left.m12 * right.m31 + left.m22 * right.m32 + left.m32 * right.m33 + left.m42 * right.m34,
    m33: left.m13 * right.m31 + left.m23 * right.m32 + left.m33 * right.m33 + left.m43 * right.m34,
    m34: left.m14 * right.m31 + left.m24 * right.m32 + left.m34 * right.m33 + left.m44 * right.m34,
    m41: left.m11 * right.m41 + left.m21 * right.m42 + left.m31 * right.m43 + left.m41 * right.m44,
    m42: left.m12 * right.m41 + left.m22 * right.m42 + left.m32 * right.m43 + left.m42 * right.m44,
    m43: left.m13 * right.m41 + left.m23 * right.m42 + left.m33 * right.m43 + left.m43 * right.m44,
    m44: left.m14 * right.m41 + left.m24 * right.m42 + left.m34 * right.m43 + left.m44 * right.m44,
  };
}

/** Parse SVG and CSS 3D functions in list order. */
export function parseTransform3D(value: string | null): Matrix4 {
  if (value === null || value.trim() === "") return IDENTITY_MATRIX4;
  value = value.trim();
  const matcher = /([a-zA-Z][a-zA-Z0-9]*)\s*\(([^)]*)\)\s*(?:,?\s*)/gy;
  let result = IDENTITY_MATRIX4;
  let position = 0;
  while (position < value.length) {
    matcher.lastIndex = position;
    const match = matcher.exec(value);
    if (!match) throw unsupportedTransform(value);
    const [, name, rawArguments] = match;
    result = multiplyMatrix4(result, transform3DFunction(name, parseNumbers(rawArguments, value), value));
    position = matcher.lastIndex;
  }
  return result;
}

/** Flat affine view of the full transform. */
export function parseTransformList(value: string | null): AffineTransform {
  return affineOf(parseTransform3D(value));
}

function transform3DFunction(name: string, args: number[], whole: string): Matrix4 {
  switch (name) {
    case "matrix3d":
      if (args.length === 16) return {
        m11: args[0], m12: args[1], m13: args[2], m14: args[3],
        m21: args[4], m22: args[5], m23: args[6], m24: args[7],
        m31: args[8], m32: args[9], m33: args[10], m34: args[11],
        m41: args[12], m42: args[13], m43: args[14], m44: args[15],
      };
      break;
    case "translate3d":
      if (args.length === 3) return { ...IDENTITY_MATRIX4, m41: args[0], m42: args[1], m43: args[2] };
      break;
    case "translateX":
    case "translateY":
    case "translateZ":
      if (args.length === 1) return { ...IDENTITY_MATRIX4, [name === "translateX" ? "m41" : name === "translateY" ? "m42" : "m43"]: args[0] };
      break;
    case "scale3d":
      if (args.length === 3) return { ...IDENTITY_MATRIX4, m11: args[0], m22: args[1], m33: args[2] };
      break;
    case "scaleX":
    case "scaleY":
    case "scaleZ":
      if (args.length === 1) return { ...IDENTITY_MATRIX4, [name === "scaleX" ? "m11" : name === "scaleY" ? "m22" : "m33"]: args[0] };
      break;
    case "rotateZ":
      if (args.length === 1) return matrixOf(transformFunction("rotate", args, whole));
      break;
    case "rotateX":
    case "rotateY": {
      if (args.length !== 1) break;
      const radians = args[0] * Math.PI / 180;
      const c = Math.cos(radians), s = Math.sin(radians);
      return name === "rotateX"
        ? { ...IDENTITY_MATRIX4, m22: c, m23: s, m32: -s, m33: c }
        : { ...IDENTITY_MATRIX4, m11: c, m13: -s, m31: s, m33: c };
    }
    case "rotate3d": {
      if (args.length !== 4) break;
      const max = Math.max(Math.abs(args[0]), Math.abs(args[1]), Math.abs(args[2]));
      if (max === 0) return IDENTITY_MATRIX4;
      // Scale before normalizing so finite, large axes do not overflow.
      const magnitude = Math.hypot(args[0] / max, args[1] / max, args[2] / max);
      const x = args[0] / max / magnitude, y = args[1] / max / magnitude, z = args[2] / max / magnitude;
      const radians = args[3] * Math.PI / 180;
      const c = Math.cos(radians), s = Math.sin(radians), t = 1 - c;
      return { ...IDENTITY_MATRIX4,
        m11: t * x * x + c, m12: t * x * y + s * z, m13: t * x * z - s * y,
        m21: t * x * y - s * z, m22: t * y * y + c, m23: t * y * z + s * x,
        m31: t * x * z + s * y, m32: t * y * z - s * x, m33: t * z * z + c,
      };
    }
    default:
      return matrixOf(transformFunction(name, args, whole));
  }
  throw unsupportedTransform(whole);
}

function parseNumbers(value: string, whole: string): number[] {
  const trimmed = value.trim();
  if (trimmed === "") return [];
  const number = /([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(?:px|deg)?/gy;
  const values: number[] = [];
  let position = 0;
  while (position < trimmed.length) {
    number.lastIndex = position;
    const match = number.exec(trimmed);
    if (!match) throw unsupportedTransform(whole);
    const parsed = Number(match[1]);
    if (!Number.isFinite(parsed)) throw unsupportedTransform(whole);
    values.push(parsed);
    position = number.lastIndex;
    while (position < trimmed.length && /[\s,]/.test(trimmed[position])) position++;
  }
  return values;
}

function transformFunction(name: string, args: number[], whole: string): AffineTransform {
  switch (name) {
    case "matrix":
      if (args.length === 6) return { a: args[0], b: args[1], c: args[2], d: args[3], e: args[4], f: args[5] };
      break;
    case "translate":
      if (args.length === 1 || args.length === 2) return { ...IDENTITY_TRANSFORM, e: args[0], f: args[1] ?? 0 };
      break;
    case "scale":
      if (args.length === 1 || args.length === 2) return { a: args[0], b: 0, c: 0, d: args[1] ?? args[0], e: 0, f: 0 };
      break;
    case "rotate": {
      if (args.length !== 1 && args.length !== 3) break;
      const radians = args[0] * Math.PI / 180;
      const rotation = { a: Math.cos(radians), b: Math.sin(radians), c: -Math.sin(radians), d: Math.cos(radians), e: 0, f: 0 };
      if (args.length === 1) return rotation;
      return multiplyTransforms(
        multiplyTransforms({ ...IDENTITY_TRANSFORM, e: args[1], f: args[2] }, rotation),
        { ...IDENTITY_TRANSFORM, e: -args[1], f: -args[2] },
      );
    }
    case "skewX":
      if (args.length === 1) return { a: 1, b: 0, c: Math.tan(args[0] * Math.PI / 180), d: 1, e: 0, f: 0 };
      break;
    case "skewY":
      if (args.length === 1) return { a: 1, b: Math.tan(args[0] * Math.PI / 180), c: 0, d: 1, e: 0, f: 0 };
      break;
  }
  throw unsupportedTransform(whole);
}

function unsupportedTransform(value: string): Error {
  return new Error(`SVG transform ${value} is not implemented in @threegpu/d3`);
}
