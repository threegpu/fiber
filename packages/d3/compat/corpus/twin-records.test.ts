import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script, not part of the typechecked package
import { foldTwinCapture } from "./twin-records.mjs";

const expected = { fixture: "notebook:d3__bar-chart__2", target: "gpu", layer: "all" };
const line = (record: Record<string, unknown>) => `D3TWIN ${JSON.stringify({ ...expected, ok: true, helperStubs: [], ...record })}`;
const honest = line({});

describe("foldTwinCapture", () => {
  it("fails closed when the capture logged no record", () => {
    expect(foldTwinCapture(["some other log", "D3NOTEBOOK {}"], expected)).toEqual({ failure: "no D3TWIN record", helperStubs: [] });
  });

  it("passes one honest record and ignores other console lines", () => {
    expect(foldTwinCapture(["hello", honest, "  D3TWIN not a record at line start"], expected)).toEqual({ helperStubs: [] });
  });

  it("fails two honest records as competing", () => {
    expect(foldTwinCapture([honest, honest], expected)).toEqual({ failure: "competing records: 2 D3TWIN records", helperStubs: [] });
  });

  it("a failing record among ok ones fails the capture, wherever it is", () => {
    const { failure } = foldTwinCapture([honest, honest, line({ ok: false, error: "helper stub called: md" })], expected);
    expect(failure).toContain("helper stub called: md");
    expect(failure).toContain("competing records: 3 D3TWIN records");
  });

  it("a later ok record cannot erase a recorded failure", () => {
    expect(foldTwinCapture([line({ ok: false, error: "boom" }), honest], expected).failure).toContain("boom");
  });

  it("a record with ok but an error still fails", () => {
    expect(foldTwinCapture([line({ error: "late" })], expected)).toEqual({ failure: "late", helperStubs: [] });
  });

  it("reports the de-duplicated union of helper stubs across records", () => {
    const result = foldTwinCapture([line({ helperStubs: ["md", "html"] }), line({ helperStubs: ["html", "tex"] })], expected);
    expect(result.helperStubs).toEqual(["md", "html", "tex"]);
    expect(result.failure).toContain("helper stub used: md, html, tex");
  });

  it("a stub id list alone fails one record", () => {
    expect(foldTwinCapture([line({ helperStubs: ["md"] })], expected)).toEqual({ failure: "helper stub used: md", helperStubs: ["md"] });
  });

  it("names the first 10 stub ids and counts the rest", () => {
    const ids = Array.from({ length: 25 }, (_, i) => `s${i}`);
    const { failure } = foldTwinCapture([line({ helperStubs: ids })], expected);
    expect(failure).toBe(`helper stub used: ${ids.slice(0, 10).join(", ")} and 15 more`);
  });

  it("fails an oversized record without parsing it", () => {
    const big = line({ error: undefined, pad: "x".repeat(70_000) });
    expect(foldTwinCapture([big], expected)).toEqual({ failure: "oversized D3TWIN record (over 65536 characters)", helperStubs: [] });
  });

  it("fails a malformed record", () => {
    expect(foldTwinCapture(["D3TWIN {not json"], expected)).toEqual({ failure: "malformed D3TWIN record", helperStubs: [] });
  });

  it("fails a record that is not an object", () => {
    expect(foldTwinCapture(["D3TWIN null"], expected).failure).toBe("D3TWIN record is not an object");
    expect(foldTwinCapture(["D3TWIN [1]"], expected).failure).toBe("D3TWIN record is not an object");
  });

  it("fails a record for another target", () => {
    expect(foldTwinCapture([line({ target: "svg" })], expected).failure).toMatch(/^D3TWIN record is for .*"target":"svg".*, expected .*"target":"gpu"/);
  });

  it("fails a record for another layer", () => {
    expect(foldTwinCapture([line({ layer: "text" })], expected).failure).toMatch(/^D3TWIN record is for .*"layer":"text"/);
  });

  it("fails a record for another fixture", () => {
    expect(foldTwinCapture([line({ fixture: "notebook:other" })], expected).failure).toMatch(/^D3TWIN record is for .*"fixture":"notebook:other"/);
  });

  it("is total: hostile values fail the capture instead of throwing", () => {
    const hostile = { toString: null };
    expect(foldTwinCapture([line({ error: hostile })], expected)).toEqual({ failure: "unreadable D3TWIN record", helperStubs: [] });
    expect(foldTwinCapture([line({ helperStubs: [hostile] })], expected)).toEqual({ failure: "unreadable D3TWIN record", helperStubs: [] });
    expect(foldTwinCapture([line({ helperStubs: "md" })], expected)).toEqual({ failure: "helperStubs is not a list", helperStubs: [] });
    expect(foldTwinCapture([line({ fixture: hostile })], expected).failure).toMatch(/^D3TWIN record is for /);
    expect(foldTwinCapture([42, null, honest] as unknown as string[], expected)).toEqual({ helperStubs: [] });
  });

  it("is total on deeply nested record fields: fails the mismatch and still collects stubs", () => {
    const deep = `${'{"a":'.repeat(6000)}1${"}".repeat(6000)}`;
    const ours = { fixture: "notebook:a", target: "svg", layer: "all" };
    const fields = { fixture: '"notebook:a"', target: '"svg"', layer: '"all"' };
    for (const field of ["fixture", "target", "layer"] as const) {
      const record = `{${Object.entries({ ...fields, [field]: deep }).map(([k, v]) => `"${k}":${v}`).join(",")},"ok":true,"helperStubs":["@d3/x"]}`;
      expect(record.length).toBeLessThan(65_536);
      let result: { failure?: string; helperStubs: string[] } | undefined;
      expect(() => { result = foldTwinCapture([`D3TWIN ${record}`], ours); }).not.toThrow();
      expect(result?.failure).toContain(`D3TWIN record is for {`);
      expect(result?.failure).toContain(`"${field}":object`);
      expect(result?.helperStubs).toEqual(["@d3/x"]);
    }
  });

  it("names a mismatched value by its first 80 characters or its type", () => {
    const { failure } = foldTwinCapture([line({ fixture: "f".repeat(200), target: null, layer: [1] })], expected);
    expect(failure).toBe(`D3TWIN record is for {"fixture":"${"f".repeat(80)}","target":null,"layer":array}, expected ${JSON.stringify(expected)}`);
  });

  it("counts a record as ok only when ok is the boolean true", () => {
    expect(foldTwinCapture([line({ ok: "false" })], expected)).toEqual({ failure: "D3TWIN record ok is not true", helperStubs: [] });
    expect(foldTwinCapture([line({ ok: 1 })], expected)).toEqual({ failure: "D3TWIN record ok is not true", helperStubs: [] });
  });

  it("100k duplicate ids stay bounded", () => {
    const ids = Array.from({ length: 14_000 }, () => "a");
    const lines = Array.from({ length: 8 }, () => line({ helperStubs: ids }));
    const result = foldTwinCapture(lines, expected);
    expect(result.helperStubs).toEqual(["a"]);
    expect(result.failure).toBe("helper stub used: a; competing records: 8 D3TWIN records");
  });

  it("stops collecting at 1000 stub ids", () => {
    const ids = (from: number) => Array.from({ length: 600 }, (_, i) => `s${from + i}`);
    const result = foldTwinCapture([line({ helperStubs: ids(0) }), line({ helperStubs: ids(600) })], expected);
    expect(result.helperStubs).toHaveLength(1000);
    expect(result.failure).toContain("too many helper stubs");
  });

  it("bounds the failure text", () => {
    const { failure } = foldTwinCapture([line({ ok: false, error: "e".repeat(5000) })], expected);
    expect(failure.length).toBeLessThanOrEqual(500);
    expect(failure.startsWith("eeee")).toBe(true);
  });
});
