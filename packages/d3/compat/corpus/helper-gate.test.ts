import { afterEach, describe, expect, it, vi } from "vitest";
import fs, { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error plain ESM scripts
import { assertNotebooksScanClean, loadHelperMap } from "./helper-map.mjs";
// @ts-expect-error plain ESM scripts
import { helperStubsPlugin } from "./vite-helper-stubs.mjs";

const spec = "/@d3/color-legend.js?v=4&resolutions=9d7cc1d26bcca7c7@358";
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture(text: string, helperStubs = {}, name: unknown = "@a/b") {
  const corpusDir = realpathSync(mkdtempSync(join(tmpdir(), "helper-gate-")));
  roots.push(corpusDir);
  mkdirSync(join(corpusDir, "notebooks/a__b"), { recursive: true });
  writeFileSync(join(corpusDir, "notebooks/a__b/module.js"), text);
  writeFileSync(join(corpusDir, "manifest.json"), JSON.stringify({ notebooks: [{ name }], helperStubs }));
  return { corpusDir, map: loadHelperMap(join(corpusDir, "manifest.json")) };
}
function refusal(inputs: ReturnType<typeof fixture>) {
  let caught: unknown;
  try { assertNotebooksScanClean(inputs); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(Error);
  return (caught as Error).message;
}

describe("config-time full notebook scan", () => {
  it("accepts clean modules using the loader's require allowlist", () => {
    expect(assertNotebooksScanClean(fixture('export default (require) => require("d3@7.9.0");'))).toBeUndefined();
  });
  it("refuses an unmapped import inside try/catch with notebook name and line", () => {
    const message = refusal(fixture('export default async function probe() {\ntry { await import("./unmapped.js"); } catch {}\n}'));
    expect(message).toBe("@a/b line 2: import(");
    console.log("format (a): " + message);
  });
  it("accepts an exact mapped helper import using the supplied validated map", () => {
    expect(assertNotebooksScanClean(fixture(`export default () => import(${JSON.stringify(spec)});`, { [spec]: "@d3/color-legend" }))).toBeUndefined();
  });
  it("still refuses document even without imports", () => {
    expect(refusal(fixture("export default () => document;"))).toBe("@a/b line 1: document");
  });
  it.each([
    ["parent directory", ".."], ["path traversal", "../outside"],
    ["terminal controls", "@a/b\nforged\u202e\u001b[31m"], ["null", null],
  ])("refuses invalid name: %s without reading any module", (_label, name) => {
    const inputs = fixture("export default 1;", {}, name);
    const read = vi.spyOn(fs, "readFileSync");
    syncBuiltinESMExports();
    try {
      expect(refusal(inputs)).toBe("<invalid notebook name> line 1: <invalid notebook name>");
      expect(read.mock.calls.map(([path]) => path)).toEqual([join(inputs.corpusDir, "manifest.json")]);
    } finally { read.mockRestore(); syncBuiltinESMExports(); }
  });
  it("scans every listed notebook instead of stopping after a clean one", () => {
    const inputs = fixture("export default 1;");
    mkdirSync(join(inputs.corpusDir, "notebooks/a__c"));
    writeFileSync(join(inputs.corpusDir, "notebooks/a__c/module.js"), "export default () => document;");
    writeFileSync(join(inputs.corpusDir, "manifest.json"), JSON.stringify({ notebooks: [{ name: "@a/b" }, { name: "@a/c" }] }));
    expect(refusal(inputs)).toBe("@a/c line 1: document");
  });
  it("hides module text including bidi, newline and ANSI content", () => {
    const message = refusal(fixture('import "./evil\u202etxt.js";\nrequire("evil\\n\u001b[31m");'));
    expect(message).toBe("@a/b line 1: <module text>\n@a/b line 2: <module text>");
    expect(message).not.toMatch(/evil|\u202e|\u001b/);
    console.log("format (b):\n" + message);
  });
  it("caps reports at ten hits and counts the omitted hits", () => {
    const message = refusal(fixture(Array.from({ length: 12 }, () => "document;").join("\n")));
    expect(message.split("\n")).toEqual([...Array.from({ length: 10 }, (_, i) => `@a/b line ${i + 1}: document`), "and 2 more"]);
    console.log("format (d):\n" + message);
  });
  it("rejects an unmapped notebook before the Vite plugin is returned", () => {
    const inputs = fixture('export default async function probe() { try { await import("./unmapped.js"); } catch {} }');
    expect(() => helperStubsPlugin(inputs)).toThrow("@a/b line 1: import(");
  });
});
