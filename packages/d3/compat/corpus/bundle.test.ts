import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as d3 from "d3";
import { describe, expect, it } from "vitest";
import { GpuDocument, GpuElement } from "../../src/gpu-document";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { NOTEBOOKS } from "./bundle.generated.mjs";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { renderBundle } from "./bundle.mjs";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { runNotebook } from "./loader.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(readFileSync(join(here, "manifest.json"), "utf8"));

describe("renderBundle", () => {
  const entry = { name: "@d3/a/2", files: [{ name: "x.csv" }] };
  const read = (_: string, file: string) => (file === "x.csv" ? Buffer.from('a,b\n"1",é\n') : Buffer.from(""));
  const module = (text: string) => (name: string) => Buffer.from(name === "@d3/a/2" ? text : "");

  it("records the non-ASCII characters a notebook's code uses, so an app can pick fonts without guessing", () => {
    const text = renderBundle([entry], read, module('const label = "Unemployment rate (%) \u2192"; // \u2191 arrow in a comment\n'));
    expect(text).toContain('glyphs: ["\u2191","\u2192"]');
  });

  it("records an empty list for plain ASCII code", () => {
    expect(renderBundle([entry], read, module("const a = 1;\n"))).toContain("glyphs: []");
  });

  it("statically imports each module and embeds attachment text, escaped", () => {
    const text = renderBundle([entry], read);
    expect(text).toContain('from "./notebooks/d3__a__2/module.js"');
    expect(text).toContain(JSON.stringify('a,b\n"1",é\n'));
    expect(text).toMatch(/GENERATED/);
  });

  it("refuses an attachment that is not valid UTF-8 text rather than corrupting it", () => {
    expect(() => renderBundle([entry], () => Buffer.from([0xff, 0xfe, 0x00]))).toThrow(/UTF-8/);
  });

  it("is deterministic and ordered by name", () => {
    const a = { name: "@d3/b/2", files: [] };
    expect(renderBundle([a, entry], read)).toBe(renderBundle([entry, a], read));
  });
});

describe("the committed bundle", () => {
  it("is exactly what the manifest and vendored files generate (never hand-edited)", () => {
    const folderOf = (name: string) => name.replace(/^@/, "").replace(/\//g, "__");
    const generated = renderBundle(
      manifest.notebooks,
      (name: string, file: string) => readFileSync(join(here, "notebooks", folderOf(name), "files", file)),
      (name: string) => readFileSync(join(here, "notebooks", folderOf(name), "module.js")),
    );
    expect(readFileSync(join(here, "bundle.generated.mjs"), "utf8")).toBe(generated);
  });

  it("has every vendored notebook, with its module and its files", () => {
    expect(Object.keys(NOTEBOOKS).sort()).toEqual(manifest.notebooks.map((n: { name: string }) => n.name.replace(/^@/, "").replace(/\//g, "__")).sort());
    for (const n of manifest.notebooks) {
      const slug = n.name.replace(/^@/, "").replace(/\//g, "__");
      expect(typeof NOTEBOOKS[slug].define, slug).toBe("function");
      expect([...NOTEBOOKS[slug].files.keys()].sort(), slug).toEqual(n.files.map((f: { name: string }) => f.name).sort());
    }
  });

  it("knows which vendored notebooks use the arrow glyph the default font lacks", () => {
    const withArrow = Object.entries(NOTEBOOKS as Record<string, { glyphs: string[] }>).filter(([, b]) => b.glyphs.includes("\u2192")).map(([slug]) => slug).sort();
    expect(withArrow).toEqual(["d3__histogram__2", "d3__scatterplot__2"]);
  });

  it("runs a bundled notebook the same way as the files on disk", async () => {
    const { define, files } = NOTEBOOKS["d3__bar-chart__2"];
    const run = await runNotebook({ define, document: new GpuDocument(), d3, files, observe: ["chart"] });
    expect(run.errors.size).toBe(0);
    expect((run.values.get("chart") as GpuElement).querySelectorAll("rect")).toHaveLength(26);
    run.dispose();
  });
});
