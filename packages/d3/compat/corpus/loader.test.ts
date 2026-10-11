import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as d3 from "d3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GpuDocument, GpuElement, SVG_NAMESPACE } from "../../src/gpu-document";
// @ts-expect-error plain ESM script, not part of the typechecked package
import { REQUIRE_ALLOWLIST, runNotebook } from "./loader.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/** The vendored notebook folder: its compiled module (a real import) and its attached files. */
async function vendored(slug: string) {
  const folder = join(here, "notebooks", slug);
  const define = (await import(/* @vite-ignore */ join(folder, "module.js"))).default;
  const files = new Map<string, Buffer>();
  for (const name of readdirSync(join(folder, "files"))) files.set(name, readFileSync(join(folder, "files", name)));
  return { define, files };
}

const count = (root: GpuElement, tag: string) => root.querySelectorAll(tag).length;

let fetchCalls = 0;
const realFetch = globalThis.fetch;
beforeEach(() => {
  fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error("the loader must not use the network");
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("runNotebook: @d3/bar-chart/2, unmodified", () => {
  it("the chart cell yields a GPU svg with one bar per row of alphabet.csv, and its axis text", async () => {
    const { define, files } = await vendored("d3__bar-chart__2");
    const document = new GpuDocument();
    const run = await runNotebook({ define, document, d3, files, observe: ["chart", "data"] });
    expect(run.errors.size).toBe(0);
    const data = run.values.get("data") as Array<{ letter: string; frequency: number }>;
    expect(data).toHaveLength(26);
    expect(data[0]).toEqual({ letter: "A", frequency: 0.08167 });
    const chart = run.values.get("chart") as GpuElement;
    expect(chart).toBeInstanceOf(GpuElement);
    expect(chart.ownerDocument).toBe(document);
    expect(chart.tagName).toBe("svg");
    expect(chart.getAttribute("width")).toBe("928");
    expect(count(chart, "rect")).toBe(26);
    const text = chart.querySelectorAll("text").map((t: GpuElement) => t.textContent);
    expect(text).toContain("↑ Frequency (%)");
    expect(text).toContain("A");
    expect(text).toContain("Z");
    run.dispose();
  });

  it("only computes what was asked for: documentation cells that need md or Plot never run", async () => {
    const { define, files } = await vendored("d3__bar-chart__2");
    const run = await runNotebook({ define, document: new GpuDocument(), d3, files, observe: ["chart"] });
    expect(run.errors.size).toBe(0);
    expect(run.values.has("chart")).toBe(true);
    expect(run.values.has("data")).toBe(false); // computed as an input, never observed
    run.dispose();
  });

  it("makes no network call and leaves the global document alone", async () => {
    const before = (globalThis as { document?: unknown }).document;
    const { define, files } = await vendored("d3__bar-chart__2");
    const run = await runNotebook({ define, document: new GpuDocument(), d3, files, observe: ["chart"] });
    expect(fetchCalls).toBe(0);
    expect((globalThis as { document?: unknown }).document).toBe(before);
    run.dispose();
  });

  it("builds into the document it was given, not a shared one", async () => {
    const { define, files } = await vendored("d3__bar-chart__2");
    const a = new GpuDocument();
    const b = new GpuDocument();
    const runA = await runNotebook({ define, document: a, d3, files, observe: ["chart"] });
    const runB = await runNotebook({ define, document: b, d3, files, observe: ["chart"] });
    expect((runA.values.get("chart") as GpuElement).ownerDocument).toBe(a);
    expect((runB.values.get("chart") as GpuElement).ownerDocument).toBe(b);
    runA.dispose();
    runB.dispose();
  });
});

describe("runNotebook with a root element (how <D3> hosts a notebook)", () => {
  it("the first d3.create('svg') is the root itself, so the chart draws straight into <D3>'s tree", async () => {
    const { define, files } = await vendored("d3__bar-chart__2");
    const document = new GpuDocument();
    const root = document.createElementNS(SVG_NAMESPACE, "svg");
    const run = await runNotebook({ define, document, d3, files, root, observe: ["chart"] });
    expect(run.errors.size).toBe(0);
    expect(run.values.get("chart")).toBe(root);
    expect(count(root, "rect")).toBe(26);
    expect(root.getAttribute("viewBox")).toBe("0,0,928,500");
    run.dispose();
  });

  it("only the first svg is the root; later ones are ordinary new elements", async () => {
    const twoSvgs = (runtime: any, observer: any) => {
      const main = runtime.module();
      main.variable(observer("a")).define("a", ["d3"], (d3: any) => d3.create("svg").node());
      main.variable(observer("b")).define("b", ["d3", "a"], (d3: any) => d3.create("svg").node());
      return main;
    };
    const document = new GpuDocument();
    const root = document.createElementNS(SVG_NAMESPACE, "svg");
    const run = await runNotebook({ define: twoSvgs, document, d3, files: new Map(), root, observe: ["a", "b"] });
    expect(run.values.get("a")).toBe(root);
    expect(run.values.get("b")).not.toBe(root);
    expect(run.values.get("b")).toBeInstanceOf(GpuElement);
    run.dispose();
  });

  it("without a root nothing is reused", async () => {
    const { define, files } = await vendored("d3__bar-chart__2");
    const document = new GpuDocument();
    const root = document.createElementNS(SVG_NAMESPACE, "svg");
    const run = await runNotebook({ define, document, d3, files, observe: ["chart"] });
    expect(run.values.get("chart")).not.toBe(root);
    run.dispose();
  });
});

describe("runNotebook: the other four vendored notebooks run unmodified", () => {
  const cases: Array<[string, string, (chart: GpuElement) => void]> = [
    ["d3__line-chart__2", "line chart", (c) => expect(count(c, "path")).toBeGreaterThanOrEqual(1)],
    ["d3__scatterplot__2", "scatterplot", (c) => expect(count(c, "circle")).toBe(32)],
    ["d3__histogram__2", "histogram", (c) => expect(count(c, "rect")).toBeGreaterThan(5)],
    ["d3__donut-chart__2", "donut chart", (c) => expect(count(c, "path")).toBeGreaterThanOrEqual(6)],
  ];
  it.each(cases)("%s (%s)", async (slug, _label, check) => {
    const { define, files } = await vendored(slug);
    const run = await runNotebook({ define, document: new GpuDocument(), d3, files, width: 640, observe: ["chart"] });
    expect([...run.errors.entries()].map(([k, e]) => `${k}: ${(e as Error).message}`)).toEqual([]);
    const chart = run.values.get("chart") as GpuElement;
    expect(chart).toBeInstanceOf(GpuElement);
    check(chart);
    run.dispose();
  });

  it("the donut chart uses the width builtin it is given", async () => {
    const { define, files } = await vendored("d3__donut-chart__2");
    const run = await runNotebook({ define, document: new GpuDocument(), d3, files, width: 300, observe: ["chart"] });
    expect((run.values.get("chart") as GpuElement).getAttribute("width")).toBe("300");
    run.dispose();
  });
});

describe("require allowlist and failure reporting", () => {
  /** A one-cell notebook that calls require(name). */
  const requiring = (name: string) => (runtime: any, observer: any) => {
    const main = runtime.module();
    main.variable(observer("x")).define("x", ["require"], (require: (n: string) => Promise<unknown>) => require(name));
    return main;
  };

  it.each(["left-pad", "https://cdn.jsdelivr.net/npm/evil/index.js", "../../etc/passwd", "d3-evil@1"])("refuses require(%j)", async (name) => {
    const run = await runNotebook({ define: requiring(name), document: new GpuDocument(), d3, files: new Map(), observe: ["x"] });
    expect(run.values.size).toBe(0);
    expect((run.errors.get("x") as Error).message).toMatch(/allowlist/);
    expect(fetchCalls).toBe(0);
    run.dispose();
  });

  it.each(REQUIRE_ALLOWLIST)("allows require(%j) and returns the injected d3", async (name: string) => {
    const run = await runNotebook({ define: requiring(name), document: new GpuDocument(), d3, files: new Map(), observe: ["x"] });
    expect(run.errors.size).toBe(0);
    expect((run.values.get("x") as { scaleLinear: unknown }).scaleLinear).toBe(d3.scaleLinear);
    run.dispose();
  });

  it("a missing attachment is a reported error naming the file, not a hang", async () => {
    const { define } = await vendored("d3__bar-chart__2");
    const run = await runNotebook({ define, document: new GpuDocument(), d3, files: new Map(), observe: ["chart"] });
    expect(run.values.size).toBe(0);
    expect((run.errors.get("chart") as Error).message).toMatch(/alphabet\.csv/);
    run.dispose();
  });

  it("a cell that never settles is cut off by the timeout", async () => {
    const hang = (runtime: any, observer: any) => {
      const main = runtime.module();
      main.variable(observer("x")).define("x", [], () => new Promise(() => {}));
      return main;
    };
    await expect(runNotebook({ define: hang, document: new GpuDocument(), d3, files: new Map(), observe: ["x"], timeoutMs: 150 })).rejects.toThrow(/timed out/);
  });
});

describe("attachments", () => {
  const sample = (runtime: any, observer: any) => {
    const main = runtime.module();
    main.builtin("FileAttachment", runtime.fileAttachments((name: string) => ({ url: `https://example.test/${name}`, mimeType: "text/csv" })));
    main.variable(observer("text")).define("text", ["FileAttachment"], (F: any) => F("t.csv").text());
    main.variable(observer("typed")).define("typed", ["FileAttachment"], (F: any) => F("t.csv").csv({ typed: true }));
    main.variable(observer("raw")).define("raw", ["FileAttachment"], (F: any) => F("t.csv").csv());
    main.variable(observer("json")).define("json", ["FileAttachment"], (F: any) => F("j.json").json());
    main.variable(observer("tsv")).define("tsv", ["FileAttachment"], (F: any) => F("t.tsv").tsv({ typed: "auto" }));
    return main;
  };
  const files = new Map<string, Buffer>([
    ["t.csv", Buffer.from("a,b\n1,x\n2,y\n")],
    ["j.json", Buffer.from('{"k":[1,2]}')],
    ["t.tsv", Buffer.from("a\tb\n3\tz\n")],
  ]);

  it("reads text, csv (typed or not), tsv and json from the vendored bytes", async () => {
    const run = await runNotebook({ define: sample, document: new GpuDocument(), d3, files, observe: ["text", "typed", "raw", "json", "tsv"] });
    expect(run.errors.size).toBe(0);
    expect(run.values.get("text")).toBe("a,b\n1,x\n2,y\n");
    // d3's parsed arrays also carry .columns, so compare the rows themselves
    const rows = (name: string) => [...(run.values.get(name) as object[])].map((r) => ({ ...r }));
    expect(rows("typed")).toEqual([{ a: 1, b: "x" }, { a: 2, b: "y" }]);
    expect(rows("raw")).toEqual([{ a: "1", b: "x" }, { a: "2", b: "y" }]);
    expect((run.values.get("typed") as { columns: string[] }).columns).toEqual(["a", "b"]);
    expect(run.values.get("json")).toEqual({ k: [1, 2] });
    expect(rows("tsv")).toEqual([{ a: 3, b: "z" }]);
    expect(fetchCalls).toBe(0);
    run.dispose();
  });

  it("ignores the URL the notebook names: the bytes come only from the vendored files", async () => {
    const run = await runNotebook({ define: sample, document: new GpuDocument(), d3, files: new Map([["t.csv", Buffer.from("a\n9\n")], ["j.json", Buffer.from("{}")], ["t.tsv", Buffer.from("a\n1\n")]]), observe: ["typed"] });
    expect([...(run.values.get("typed") as object[])].map((r) => ({ ...r }))).toEqual([{ a: 9 }]);
    run.dispose();
  });
});

describe("module hygiene", () => {
  it("does not reference fetch, XMLHttpRequest, eval or the global document", () => {
    const text = readFileSync(join(here, "loader.mjs"), "utf8").replace(/\/\/.*$/gm, "");
    expect(text).not.toMatch(/\bXMLHttpRequest\b|\beval\s*\(|\bnew Function\b|\bimport\s*\(|\bdocument\.(?!documentElement)/);
    expect(text).not.toMatch(/(?<![.\w])fetch\s*\(/);
  });
});

vi.setConfig({ testTimeout: 15000 });
