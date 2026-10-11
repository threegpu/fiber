type TypedArrayConstructor = { name: string; from: (source: any, ...rest: any[]) => any };

const TYPED_ARRAYS = [
  Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array,
  Int32Array, Uint32Array, Float32Array, Float64Array,
] as unknown as TypedArrayConstructor[];

/**
 * Hermes: TypedArray.from(x) is empty when x is an iterable that is not an
 * array (a generator, a Set). d3.quantile and d3.median start with
 * Float64Array.from(numbers(values)), so they return undefined. Wrap `from`
 * on each broken constructor so iterables are spread into an array first.
 * An engine that already works is left untouched. Returns the names fixed.
 */
export function fixTypedArrayFrom(constructors: TypedArrayConstructor[] = TYPED_ARRAYS): string[] {
  const fixed: string[] = [];
  for (const ctor of constructors) {
    if (ctor.from(new Set([1, 2])).length === 2) continue;
    const original = ctor.from;
    Object.defineProperty(ctor, "from", {
      configurable: true,
      writable: true,
      // Forward only the arguments given: Hermes throws on an explicit undefined mapFn.
      value: function from(this: unknown, source: any, ...rest: any[]) {
        const items = source != null && !Array.isArray(source) && typeof source[Symbol.iterator] === "function" ? Array.from(source) : source;
        return original.call(this, items, ...rest);
      },
    });
    fixed.push(ctor.name);
  }
  return fixed;
}
