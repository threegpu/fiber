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

/** Parses the SVG transform grammar used by groups and shape marks. */
export function parseTransformList(value: string | null): AffineTransform {
  if (value === null || value.trim() === "") return IDENTITY_TRANSFORM;
  value = value.trim();
  const matcher = /([a-zA-Z]+)\s*\(([^)]*)\)\s*(?:,?\s*)/gy;
  let result = IDENTITY_TRANSFORM;
  let position = 0;
  while (position < value.length) {
    matcher.lastIndex = position;
    const match = matcher.exec(value);
    if (!match) throw unsupportedTransform(value);
    const [, name, rawArguments] = match;
    const args = parseNumbers(rawArguments, value);
    result = multiplyTransforms(result, transformFunction(name, args, value));
    position = matcher.lastIndex;
  }
  return result;
}

function parseNumbers(value: string, whole: string): number[] {
  const trimmed = value.trim();
  if (trimmed === "") return [];
  const number = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/gy;
  const values: number[] = [];
  let position = 0;
  while (position < trimmed.length) {
    number.lastIndex = position;
    const match = number.exec(trimmed);
    if (!match) throw unsupportedTransform(whole);
    const parsed = Number(match[0]);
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
  return new Error(`SVG transform ${value} is not implemented in @react-native-three/d3`);
}
