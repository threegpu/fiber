import { describe, expect, it } from "vitest";
import { fixTypedArrayFrom } from "./typed-array-from";

// Hermes: Float64Array.from(x) is empty for any x that is not an array.
// ...and it throws if mapFn is passed as an explicit undefined, which a wrapper must not do.
class Broken extends Float64Array {
  static from(source: any, ...rest: any[]): any {
    if (rest.length > 0 && typeof rest[0] !== "function") throw new TypeError("Second argument to TypedArray.from must be callable");
    return Array.isArray(source) ? Float64Array.from.call(this, source, ...(rest as [any])) : new this(0);
  }
}
const generator = function* () { yield 4; yield 1; yield 9; };

describe("fixTypedArrayFrom", () => {
  it("the stub really is broken before the fix", () => {
    expect(Broken.from(generator()).length).toBe(0);
    expect(Broken.from(new Set([1, 2])).length).toBe(0);
  });

  it("makes from(iterable) work, keeps from(array) and mapFn, and reports what it fixed", () => {
    const fixed = fixTypedArrayFrom([Broken as any]);
    expect(fixed).toEqual(["Broken"]);
    expect(Array.from(Broken.from(generator()))).toEqual([4, 1, 9]);
    expect(Array.from(Broken.from(new Set([1, 2])))).toEqual([1, 2]);
    expect(Array.from(Broken.from([1, 2, 3], (v: number, i: number) => v * 10 + i))).toEqual([10, 21, 32]);
    expect(Array.from(Broken.from(generator(), (v: number) => v + 1))).toEqual([5, 2, 10]);
    expect(Broken.from(generator())).toBeInstanceOf(Broken);
  });

  it("passes only the arguments it was given (Hermes rejects an explicit undefined mapFn)", () => {
    fixTypedArrayFrom([Broken as any]);
    expect(Array.from(Broken.from(generator()))).toEqual([4, 1, 9]);
    expect(Array.from(Broken.from([4, 1]))).toEqual([4, 1]);
  });

  it("does nothing when the engine is correct", () => {
    const before = Float64Array.from;
    expect(fixTypedArrayFrom([Float64Array, Uint8Array])).toEqual([]);
    expect(Float64Array.from).toBe(before);
  });

  it("a second call finds nothing left to fix", () => {
    class Again extends Float64Array {
      static from(source: any): any { return Array.isArray(source) ? Float64Array.from.call(this, source) : new this(0); }
    }
    expect(fixTypedArrayFrom([Again as any])).toEqual(["Again"]);
    expect(fixTypedArrayFrom([Again as any])).toEqual([]);
  });
});
