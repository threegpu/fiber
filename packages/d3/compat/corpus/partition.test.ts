import { describe, expect, it } from "vitest";
// @ts-expect-error standalone analysis script
import { analyseNotebook } from "./partition.mjs";
// @ts-expect-error standalone registry
import { RUNNER_PROFILE } from "./runner-profile.mjs";

const svg = 'return d3.create("svg").node();';
const define = (body: string, deps = ["d3"], params = deps, extra = "", prefix = "", modifier = "") => `${prefix}
${modifier}function _chart(${params.join(",")}) { ${body} }
export default function define(runtime, observer) {
  const main = runtime.module();
  main.variable(observer("chart")).define("chart", ${JSON.stringify(deps)}, _chart);
  ${extra}
  return main;
}`;
const scan = (body: string, deps = ["d3"], params = deps, extra = "", prefix = "", modifier = "", profile = RUNNER_PROFILE) => analyseNotebook(define(body, deps, params, extra, prefix, modifier), profile);
const helper = `main.define("module 1", async () => runtime.module((await import("/@d3/color-legend.js?v=4&resolutions=abc@1")).default));
main.define("LocalLegend", ["module 1", "@variable"], (_, v) => v.import("Legend", "LocalLegend", _));`;

describe("partition: scope and dependency closure", () => {
  it("traces an SVG return and excludes documentation", () => {
    const a = scan(svg, ["d3"], ["d3"], 'main.variable(observer()).define(["Plot", "Inputs"], (Plot, Inputs) => Plot.plot(Inputs));');
    expect(a.label).toBe("static-svg-candidate");
    expect(a.flags).toEqual(["svg"]);
    expect(a.closure).toEqual(["chart"]);
    expect(a.returnTraces).toContainEqual(expect.objectContaining({ kind: "svg", cell: "chart", line: 2 }));
    expect(a.graphComplete).toBe(true);
  });
  it("uses dependency arrays even for ignored parameters", () => {
    const a = scan(svg, ["d3", "Inputs"], ["d3"]);
    expect(a.label).toBe("needs-unavailable");
    expect(a.blockers).toContainEqual(expect.objectContaining({ provider: "Inputs" }));
    expect(a.flags).toContain("inputs");
  });
  it("resolves parameters by position, not spelling", () => {
    expect(scan('return Plot.create("svg").node();', ["d3"], ["Plot"]).label).toBe("static-svg-candidate");
    expect(scan('return d3.plot();', ["Plot"], ["d3"]).flags).toContain("plot");
  });
  it("does not match Plot by spelling, strings or comments", () => {
    const a = scan('const Plot = {plot: () => 1}; const Inputs = "Plot Inputs"; /* Plot.plot() */ Plot.plot(); ' + svg);
    expect(a.label).toBe("static-svg-candidate");
    expect(a.flags).toEqual(["svg"]);
    expect(a.blockers).toEqual([]);
  });
  it("resolves shadowed parameters and block scope", () => {
    const a = scan('function f(Plot, Inputs, Generators) { return Plot + Inputs + Generators; } f(1, 2, 3); { const d3 = {zoom: () => 1}; d3.zoom(); } ' + svg);
    expect(a.label).toBe("static-svg-candidate");
    expect(a.flags).not.toContain("interactive");
  });
  it("follows external lexical helper functions and initializers", () => {
    expect(scan('return make(d3);', ["d3"], ["d3"], "", 'const tag = "svg"; function make(lib) { return lib.create(tag).node(); }').label).toBe("static-svg-candidate");
    expect(scan('return make(d3);', ["d3"], ["d3"], "", 'function make(lib) { lib.zoom(); return lib.create("svg").node(); }').label).toBe("interactive");
  });
  it("resolves notebook providers before the runner profile", () => {
    const a = scan('return Plot.create("svg").node();', ["Plot"], ["Plot"], 'main.define("Plot", ["d3"], lib => lib);');
    expect(a.label).toBe("static-svg-candidate");
    expect(a.blockers).toEqual([]);
    expect(a.closure).toEqual(["Plot", "chart"]);
    expect(scan('return DOM.create("svg").node();', ["DOM"], ["DOM"], 'main.builtin("DOM", { create: x => ({ node: () => 42 }) });').label).toBe("unknown");
  });
  it("follows transitive dependencies and records dependency paths", () => {
    const a = scan('return data;', ["data"], ["data"], 'main.define("data", ["d3"], d3 => d3.create("svg").node());');
    expect(a.label).toBe("static-svg-candidate");
    expect(a.closure).toEqual(["chart", "data"]);
    expect(a.evidence).toContainEqual(expect.objectContaining({ flag: "svg", cell: "data", path: ["chart", "data"] }));
  });
  it("unused helper imports do not contaminate the closure", () => {
    expect(scan(svg, ["d3"], ["d3"], helper).label).toBe("static-svg-candidate");
    const a = scan('LocalLegend(); ' + svg, ["d3", "LocalLegend"], ["d3", "LocalLegend"], helper);
    expect(a.label).toBe("needs-helper");
    expect(a.blockers).toContainEqual(expect.objectContaining({ kind: "needs-helper", helper: "@d3/color-legend" }));
    expect(a.imports).toContainEqual(expect.objectContaining({ local: "LocalLegend", imported: "Legend", owner: "main" }));
    expect(JSON.stringify(a.blockers)).not.toContain('"helper":"@variable"');
  });
  it("no-chart requires a complete graph, parse failure is unknown", () => {
    const a = analyseNotebook('export default function define(runtime, observer) { const main = runtime.module(); main.define("data", [], () => 3); return main; }', RUNNER_PROFILE);
    expect(a.label).toBe("no-chart");
    expect(a.graphComplete).toBe(true);
    expect(a.evidence).toContainEqual(expect.objectContaining({ graph: "complete" }));
    expect(analyseNotebook('export default function {', RUNNER_PROFILE)).toMatchObject({ label: "unknown", graphComplete: false, uncertain: ["parse-failure"] });
  });
  it("dynamic registrations, duplicates and relevant cycles are uncertain", () => {
    expect(scan(svg, ["d3"], ["d3"], 'main.define(getName(), [], () => 1);').label).toBe("unknown");
    expect(scan(svg, ["d3"], ["d3"], 'main.define("chart", [], () => 2);').uncertain).toContain("duplicate-definition");
    expect(scan('return a;', ["a"], ["a"], 'main.define("a", ["b"], x => x); main.define("b", ["a"], x => x);').uncertain).toContain("dependency-cycle");
  });
  it("does not confuse a child module chart with the returned module", () => {
    const a = analyseNotebook('export default function define(runtime, observer) { const main = runtime.module(); const child = runtime.module(); child.define("chart", [], () => 1); return main; }', RUNNER_PROFILE);
    expect(a.label).toBe("no-chart");
  });
});

describe("partition: capabilities and positive/negative construct pairs", () => {
  it.each([
    ['const f = d3.drag; f();', true], ['const {zoom: f} = d3; f();', true], ['d3["zoom"]();', true],
    ['const f = () => 3; f();', false], ['const {zoom: f} = {zoom: () => 3}; f();', false],
    ['const k = width; d3[k]();', null],
  ])("aliases/destructuring/computed access: %s", (body, interactive) => {
    const a = scan(body + svg, ["d3", "width"]);
    if (interactive === null) expect(a.uncertain).toContain("unresolved-access");
    else expect(a.flags.includes("interactive")).toBe(interactive);
  });
  it.each([
    ['s.on("click");', false], ['s.on("click", null);', false], ['s.on("click", () => {});', true],
    ['const handler = () => {}; s.on("click", handler);', true], ['s.transition().duration(0);', true],
    ['d3.timer(() => {});', true], ['setTimeout(() => {}, 0);', true], ['setInterval(() => {}, 10);', true],
    ['requestAnimationFrame(() => {});', true], ['const setTimeout = () => {}; setTimeout();', false],
    ['const s = {on: () => {}}; s.on("click", () => {});', false],
  ])("events and scheduling: %s", (body, interactive) => {
    const a = scan(`{const s = d3.create("svg"); {${body}}} ${svg}`);
    expect(a.flags.includes("interactive")).toBe(interactive);
  });
  it("generators are interactive, async alone is not", () => {
    expect(analyseNotebook(define('yield d3.create("svg").node();').replace('function _chart', 'function* _chart'), RUNNER_PROFILE).flags).toContain("interactive");
    expect(analyseNotebook(define('yield d3.create("svg").node();').replace('function _chart', 'async function* _chart'), RUNNER_PROFILE).flags).toContain("interactive");
    expect(scan('await Promise.resolve(1); ' + svg, ["d3"], ["d3"], "", "", "async ").label).toBe("static-svg-candidate");
    expect(scan('Generators.observe(() => {}); ' + svg, ["d3", "Generators"]).flags).toContain("interactive");
    expect(scan('const Generators = {observe: () => {}}; Generators.observe(); ' + svg).flags).not.toContain("interactive");
    expect(scan('function* unused() { yield 1; } ' + svg).flags).not.toContain("interactive");
  });
  it.each(["invalidation", "visibility"])("runtime builtin %s is available and interactive", (name) => {
    const a = scan(svg, ["d3", name]);
    expect(a.label).toBe("interactive");
    expect(a.blockers).toEqual([]);
  });
  it("width only controls layout", () => expect(scan('return d3.create("svg").attr("width", width).node();', ["d3", "width"]).label).toBe("static-svg-candidate"));
  it.each(["csv", "tsv", "json", "text", "url", "arrayBuffer", "image", "blob", "stream", "xml", "html", "zip"])("attachment operation %s", (method) => {
    const a = scan(`await FileAttachment("a.csv").${method}(); ${svg}`, ["d3", "FileAttachment"], ["d3", "FileAttachment"], "", "", "async ");
    expect(a.flags).toContain("resources");
    expect(a.flags).not.toContain("interactive");
    expect(a.label).toBe(RUNNER_PROFILE.fileAttachmentMethods.includes(method) ? "static-svg-candidate" : "needs-unavailable");
  });
  it("aliases attachment methods, without treating unrelated csv methods as resources", () => {
    expect(scan('const f = FileAttachment("x"); const {image} = f; image(); ' + svg, ["d3", "FileAttachment"]).label).toBe("needs-unavailable");
    expect(scan('const f = {csv: () => []}; f.csv(); ' + svg).flags).not.toContain("resources");
  });
  it.each(["d3", "d3@7", "d3@7.9.0", "topojson-client"])("require operation %s", (name) => {
    const a = scan(`const lib = await require("${name}"); return lib.create("svg").node();`, ["require"], ["require"], "", "", "async ");
    expect(a.label).toBe(name === "topojson-client" ? "needs-unavailable" : "static-svg-candidate");
    expect(a.flags).toContain("resources");
  });
  it("unresolved resources are uncertainty", () => {
    expect(scan('require(width); ' + svg, ["d3", "width", "require"]).uncertain).toContain("unresolved-resource");
    expect(scan('FileAttachment(width).csv(); ' + svg, ["d3", "width", "FileAttachment"]).uncertain).toContain("unresolved-resource");
  });
  it("captures all flags even when providers are unavailable", () => {
    const a = scan('Plot.plot(); Inputs.range(); html`<div>`; DOM.context2d(10,10); Generators.observe(() => {}); ' + svg, ["d3", "Plot", "Inputs", "html", "DOM", "Generators"]);
    expect(a.flags).toEqual(expect.arrayContaining(["plot", "inputs", "html", "canvas", "interactive", "svg"]));
    expect(a.label).toBe("needs-unavailable");
  });
  it("unavailable precedes interactive", () => expect(scan('d3.zoom(); ' + svg, ["d3", "Inputs"]).label).toBe("needs-unavailable"));
  it("plot category with an available profile", () => {
    const a = scan('return Plot.plot();', ["Plot"], ["Plot"], "", "", "", { ...RUNNER_PROFILE, providedNames: [...RUNNER_PROFILE.providedNames, "Plot"] });
    expect(a.label).toBe("plot");
  });
});

describe("partition: returned output", () => {
  it.each([
    ['return d3.create("svg").node();', "static-svg-candidate"],
    ['const s = d3.create("svg"); const alias = s; return alias.node();', "static-svg-candidate"],
    ['return d3.create("div").node();', "static-html-candidate"],
    ['return d3.create("canvas").node();', "canvas"],
    ['if (width) return d3.create("div").node(); return d3.create("svg").node();', "static-html-candidate"],
    ['const s = d3.create("svg"); s.append("foreignObject").append("xhtml:div"); return s.node();', "static-html-candidate"],
    ['d3.create("svg"); return 42;', "unknown"],
    ['return width ? d3.create("svg").node() : 42;', "unknown"],
    ['return width ? d3.create("svg").node() : d3.create("canvas").node();', "unknown"],
    ['if (width) return d3.create("svg").node();', "unknown"],
    ['return d3.create("g").node();', "unknown"],
  ])("%s -> %s", (body, label) => expect(scan(body, ["d3", "width"]).label).toBe(label));
  it("traces returns of local helpers", () => {
    expect(scan('function make() { return d3.create("svg").node(); } return make();').label).toBe("static-svg-candidate");
    expect(scan('function make() { return d3.create("svg").node(); } make(); return null;').label).toBe("unknown");
  });
  it("unknown return cannot qualify merely because svg was constructed", () => {
    const a = scan('const s = d3.create("svg"); return mystery;', ["d3"], ["d3"], "", 'const mystery = JSON.parse("{}");');
    expect(a.flags).toContain("svg");
    expect(a.label).toBe("unknown");
    expect(a.uncertain).toContain("unresolved-output");
  });
  it("deterministic JSON and source text never enters diagnostic messages", () => {
    const source = define('const secret = "NEVER_PRINT_THIS"; return d3.create("svg").node();');
    expect(JSON.stringify(analyseNotebook(source, RUNNER_PROFILE))).toBe(JSON.stringify(analyseNotebook(source, RUNNER_PROFILE)));
    const bad = analyseNotebook('NEVER_PRINT_THIS !!', RUNNER_PROFILE);
    expect(JSON.stringify(bad)).not.toContain("NEVER_PRINT_THIS");
  });
});


describe("partition: conservative boundaries", () => {
  it("a registration hidden in an initializer prevents a no-chart claim", () => {
    const a = analyseNotebook('export default function define(runtime, observer) { const main = runtime.module(); const result = main.define(getName(), [], () => 1); return main; }', RUNNER_PROFILE);
    expect(a.label).toBe("unknown");
    expect(a.graphComplete).toBe(false);
  });
  it("anonymous registrations on the same line are independent", () => {
    const a = scan(svg, ["d3"], ["d3"], 'main.variable(observer()).define([], () => 1); main.variable(observer()).define([], () => 2);');
    expect(a.label).toBe("static-svg-candidate");
  });
  it("an import inside chart is unresolved behaviour, not a module provider", () => {
    const a = scan('await import("/@d3/color-legend.js?v=4&resolutions=abc@1"); ' + svg, ["d3"], ["d3"], "", "", "async ");
    expect(a.uncertain).toContain("unresolved-import");
    expect(a.flags).toContain("svg");
  });
  it("unknown appended content prevents a plain SVG claim", () => {
    const a = scan('const s = d3.create("svg"); s.append(width); return s.node();', ["d3", "width"]);
    expect(a.label).toBe("unknown");
  });
  it("append callbacks propagate known HTML content", () => {
    expect(scan('const s = d3.create("svg"); s.append(() => d3.create("div").node()); return s.node();').label).toBe("static-html-candidate");
  });
  it("HTML property mutation retains its flag and fails closed", () => {
    const a = scan('const s = d3.create("svg"); s.node().innerHTML = "<foreignObject/>"; return s.node();');
    expect(a.flags).toContain("html");
    expect(a.uncertain).toContain("unresolved-mutation");
    expect(a.label).toBe("unknown");
  });
  it("selection getters are values, not SVG returns", () => {
    expect(scan('return d3.create("svg").attr("width");').label).toBe("unknown");
    expect(scan('return d3.create("svg").on("click");').label).toBe("unknown");
  });
  it("scans an invoked generator but not an uncalled generator declaration", () => {
    expect(scan('return (function* () { yield d3.create("svg").node(); })();').flags).toContain("interactive");
  });
  it("function-scoped var shadows names outside its block", () => {
    const a = scan('if (width) { var Plot = {plot: () => 1}; } Plot.plot(); ' + svg, ["d3", "width"]);
    expect(a.blockers).toEqual([]);
    expect(a.flags).not.toContain("plot");
  });
  it("mutable aliases retain every return alternative", () => {
    const a = scan('let s = d3.create("svg"); if (width) s = d3.create("div"); return s.node();', ["d3", "width"]);
    expect(a.label).toBe("static-html-candidate");
  });
});

it("partition resolves immutable aliases of registered cell functions", () => {
  const source = 'const make = lib => lib.create("svg").node(); const chartFn = make; export default function define(runtime, observer) { const main = runtime.module(); main.define("chart", ["d3"], chartFn); return main; }';
  expect(analyseNotebook(source, RUNNER_PROFILE).label).toBe("static-svg-candidate");
});

it("partition records an unresolved relevant operation instead of claiming static output", () => {
  const a = scan('const opaque = JSON.parse("{}"); opaque.run(); ' + svg);
  expect(a.label).toBe("unknown");
  expect(a.uncertain).toContain("unresolved-call");
});

it("partition cannot prove absence when a module escapes into a dynamic registration helper", () => {
  const a = analyseNotebook('export default function define(runtime, observer) { const main = runtime.module(); const result = configure(main); return main; }', RUNNER_PROFILE);
  expect(a.label).toBe("unknown");
  expect(a.graphComplete).toBe(false);
});

it("partition follows selection clone chains and scans their callbacks", () => {
  const a = scan('const s = d3.create("svg"); s.selectAll(".tick line").clone().attr("x2", 100); return s.node();');
  expect(a.label).toBe("static-svg-candidate");
  const b = scan('const s = d3.create("svg"); s.selectAll(".tick").clone().on("click", () => {}); return s.node();');
  expect(b.label).toBe("interactive");
});
