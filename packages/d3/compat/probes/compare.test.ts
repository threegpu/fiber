import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script, not part of the typechecked package
import { CLOSE, compareCase, compareResults, worst } from "./compare.mjs";

describe("compareCase", () => {
  it("equal for identical structures", () => {
    expect(compareCase({ a: [1, "x", null] }, { a: [1, "x", null] })).toEqual({ verdict: "equal" });
  });

  it("close for last-bit drift, with the relative difference", () => {
    const r = compareCase([0.1464466094067262], [0.14644660940672627]);
    expect(r.verdict).toBe("close");
    expect(r.maxRel).toBeGreaterThan(0);
    expect(r.maxRel).toBeLessThanOrEqual(CLOSE);
  });

  it("different when a number is off by more than the tolerance", () => {
    const r = compareCase([1.001], [1]);
    expect(r).toMatchObject({ verdict: "different", at: "[0]" });
  });

  it("different for a wrong type, length or key, naming where", () => {
    expect(compareCase([1, 2], [1])).toMatchObject({ verdict: "different", at: "length" });
    expect(compareCase({ a: 1 }, { b: 1 })).toMatchObject({ verdict: "different" });
    expect(compareCase("1", 1)).toMatchObject({ verdict: "different" });
    expect(compareCase({ a: { b: ["x"] } }, { a: { b: ["y"] } })).toMatchObject({ verdict: "different", at: ".a.b[0]" });
  });

  it("tagged non-finite values must match exactly", () => {
    expect(compareCase(["NaN"], ["NaN"]).verdict).toBe("equal");
    expect(compareCase(["NaN"], [0]).verdict).toBe("different");
    expect(compareCase(["-0"], [0]).verdict).toBe("different");
  });

  it("strings with the same shape compare their numbers with the tolerance", () => {
    expect(compareCase("M10.00000000000001,20L5,5", "M10,20L5,5").verdict).toBe("close");
    expect(compareCase("M10.5,20", "M10,20").verdict).toBe("different");
    expect(compareCase("rgb(1, 2, 3)", "rgb(1, 2, 4)").verdict).toBe("different");
    expect(compareCase("abc", "abd").verdict).toBe("different");
  });

  it("an error object from the device is its own verdict", () => {
    expect(compareCase({ error: "boom" }, [1])).toMatchObject({ verdict: "error", message: "boom" });
  });
});

describe("compareResults", () => {
  const golden = { "d3-a": { one: [1], two: [2] }, "d3-b": { one: "x", two: "y", three: "z" } };

  it("reports per-module status as the worst case and lists only non-equal cases", () => {
    const actual = { "d3-a": { one: [1], two: [2.0000000000000004] }, "d3-b": { one: "x", two: "y", three: "q" } };
    const r = compareResults(actual, golden);
    expect(r["d3-a"].status).toBe("close");
    expect(Object.keys(r["d3-a"].cases)).toEqual(["two"]);
    expect(r["d3-b"].status).toBe("different");
    expect(r["d3-b"].cases.three.verdict).toBe("different");
  });

  it("a missing module or case is reported, never skipped", () => {
    const r = compareResults({ "d3-a": { one: [1] } }, golden);
    expect(r["d3-a"].cases.two).toEqual({ verdict: "missing" });
    expect(r["d3-b"]).toMatchObject({ status: "missing" });
  });

  it("a module the device ran but golden does not know is flagged", () => {
    const r = compareResults({ ...golden, "d3-z": { one: 1 } }, golden);
    expect(r["d3-z"].status).toBe("unexpected");
  });
});

describe("worst", () => {
  it("orders equal < close < different < error < missing", () => {
    expect(worst(["equal", "close"])).toBe("close");
    expect(worst(["close", "different", "equal"])).toBe("different");
    expect(worst(["different", "error"])).toBe("error");
    expect(worst(["error", "missing"])).toBe("missing");
    expect(worst([])).toBe("equal");
  });
});
