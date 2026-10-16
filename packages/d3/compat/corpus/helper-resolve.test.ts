import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { createServer } from "vite";
// @ts-expect-error plain ESM dependency
import { Runtime } from "@observablehq/runtime";
// @ts-expect-error plain ESM scripts
import { resolveHelperImport } from "./helper-resolve.mjs";
// @ts-expect-error plain ESM scripts
import { loadHelperMap } from "./helper-map.mjs";
// @ts-expect-error plain ESM scripts
import { helperStubsPlugin } from "./vite-helper-stubs.mjs";

const require = createRequire(import.meta.url);
const { withHelperStubs } = require("./metro-helper-stubs.cjs");
const spec = "/@d3/color-legend.js?v=4&resolutions=9d7cc1d26bcca7c7@358";
const injected = "metro-runtime/src/modules/asyncRequire";
const map = Object.freeze({ [spec]: "@d3/color-legend" });
const stub = resolve(__dirname, "helper-stub.mjs");
const roots: string[] = [];
const temp = () => { const root = realpathSync(mkdtempSync(join(tmpdir(), "helper-resolve-"))); roots.push(root); return root; };
function write(path: string, text: string) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); }
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("shared original-specifier decision", () => {
  it("passes through only the exact Metro-injected dependency", () => {
    const corpusDir = temp();
    expect(resolveHelperImport({ specifier: injected, importer: join(corpusDir, "notebooks/a/module.js"), map, corpusDir })).toBeUndefined();
  });

  it.each([
    injected + "/", injected + ".js", "./" + injected, injected.toUpperCase(), injected + " ",
    injected + "?x=1", injected + "2", "metro-runtime/src/modules", "metro-runtime/src/modules/HMRClient",
  ])("refuses an injected-dependency lookalike %j", (specifier) => {
    const corpusDir = temp();
    expect(resolveHelperImport({ specifier, importer: join(corpusDir, "notebooks/a/module.js"), map, corpusDir }))
      .toEqual({ error: `helper import not mapped: ${JSON.stringify(specifier)}` });
  });

  it("maps only notebook importers and fails closed for their other imports", () => {
    const corpusDir = temp();
    const decide = (specifier: string, importer: string) => resolveHelperImport({ specifier, importer, map, corpusDir });
    expect(decide(spec, join(corpusDir, "notebooks/a/module.js"))).toEqual({ stub });
    expect(decide("./unknown.js", join(corpusDir, "notebooks/a/module.js"))).toEqual({ error: expect.stringContaining('"./unknown.js"') });
    for (const importer of [join(corpusDir, "app.js"), join(corpusDir, "notebooks-evil/x.js"), corpusDir + "/notebooks/../x.js"]) {
      expect(decide(spec, importer)).toBeUndefined();
      expect(decide("./unknown.js", importer)).toBeUndefined();
    }
  });

  it.each([
    spec.replace("?v=4&resolutions=", "?resolutions=") + "&v=4",
    spec + " ", spec.replace("@d3", "%40d3"), spec.replace("color-legend", "color%2dlegend"),
  ])("refuses the original variant %j", (specifier) => {
    const corpusDir = temp();
    expect(resolveHelperImport({ specifier, importer: join(corpusDir, "notebooks/a/module.js"), map, corpusDir }))
      .toEqual({ error: expect.stringContaining(JSON.stringify(specifier)) });
  });
});

describe("trusted manifest helper map", () => {
  function load(value: unknown) {
    const path = join(temp(), "manifest.json");
    write(path, JSON.stringify(value));
    return loadHelperMap(path);
  }
  it("returns frozen null-prototype maps for absent and valid entries", () => {
    for (const value of [{}, { helperStubs: map }]) {
      const loaded = load(value);
      expect(Object.getPrototypeOf(loaded)).toBeNull();
      expect(Object.isFrozen(loaded)).toBe(true);
      expect(Object.entries(loaded)).toEqual(Object.entries((value as any).helperStubs ?? {}));
    }
  });
  it.each([
    ["null", null], ["array", []], ["number", 3], ["number value", { [spec]: 1 }],
    ["non-grammar key", { bad: "@d3/color-legend" }], ["mismatch", { [spec]: "@d3/other" }],
    ["off-policy", { [spec.replace("color-legend", "other")]: "@d3/other" }],
    ["prototype key", JSON.parse('{"__proto__":"@d3/color-legend"}')],
  ])("refuses %s before a bundler starts", (_name, helperStubs) => {
    expect(() => load({ helperStubs })).toThrow(/helperStubs/);
  });
});

function fixture() {
  const root = temp();
  const corpusDir = join(root, "corpus");
  const importer = join(corpusDir, "notebooks/a/module.js");
  const conflict = join(root, "@d3/color-legend.js");
  write(conflict, 'throw new Error("REAL HELPER LOADED");');
  write(join(corpusDir, "manifest.json"), JSON.stringify({ helperStubs: map }));
  write(importer, `export default function define(runtime, observer) {
    const main = runtime.module();
    main.define("module 1", async () => runtime.module((await import(${JSON.stringify(spec)})).default));
    main.define("Legend", ["module 1", "@variable"], (_, v) => v.import("Legend", _));
    main.variable(observer("chart")).define("chart", [], () => "CHART OK");
    main.variable(observer("legendUse")).define("legendUse", ["Legend"], Legend => Legend("x"));
    return main;
  }`);
  return { root, corpusDir, importer, conflict };
}

describe("real Vite resolution and lazy Observable evaluation", () => {
  it("wins before Vite's root-absolute query handling and shares the scorer counter", async () => {
    const { root, corpusDir, importer, conflict } = fixture();
    const plugin = helperStubsPlugin({ corpusDir, map });
    const server = await createServer({ root, configFile: false, appType: "custom", server: { middlewareMode: true, watch: null }, plugins: [plugin] });
    const runtimes: any[] = [];
    try {
      expect((await server.pluginContainer.resolveId(spec, importer))?.id).toBe(stub);
      await expect(server.pluginContainer.resolveId(spec + " ", importer)).rejects.toThrow(/helper/);
      await expect(server.pluginContainer.resolveId(injected, importer)).rejects.toThrow(`helper import not mapped: ${JSON.stringify(injected)}`);
      const ordinary = join(root, "app.js");
      expect((await server.pluginContainer.resolveId("/@d3/color-legend.js", ordinary))?.id).toBe(conflict);
      // Load the scorer's normal path in the same Vite graph as the notebook, not through the stub namespace.
      const counter = await server.ssrLoadModule(resolve(__dirname, "helper-stub-count.mjs"));
      counter.resetStubInvocations();
      const notebook = await server.ssrLoadModule(importer);
      for (const name of ["chart", "legendUse"]) {
        const runtime = new Runtime(); runtimes.push(runtime);
        const value = new Promise((fulfilled, rejected) => runtime.module(notebook.default, (cell: string) => cell === name ? { fulfilled, rejected } : undefined));
        if (name === "chart") { expect(await value).toBe("CHART OK"); expect(counter.stubInvocations()).toBe(0); }
        else { await expect(value).rejects.toThrow("helper not vendored: @d3/color-legend"); expect(counter.stubInvocations()).toBe(1); }
      }
    } finally { for (const runtime of runtimes) runtime.dispose(); await server.close(); }
  });

  it("registers before built-in resolution and never strips the query", () => {
    const { corpusDir, importer } = fixture();
    const plugin = helperStubsPlugin({ corpusDir, map });
    expect(plugin.enforce).toBe("pre");
    expect(plugin.resolveId(spec, importer)).toBe(stub);
    expect(() => plugin.resolveId(spec + "&extra=1", importer)).toThrow(/helper/);
    expect(plugin.resolveId(spec, undefined)).toBeUndefined();
  });
});

describe("Metro wrapper before delegate", () => {
  it("delegates only injected notebook dependencies and preserves the app resolver", () => {
    const { corpusDir, importer } = fixture();
    const calls: any[] = [];
    const previous = (...args: any[]) => { calls.push(args); return { type: "sourceFile", filePath: "delegate" }; };
    const config = withHelperStubs({ resolver: { resolveRequest: previous } }, { corpusDir });
    const context = { originModulePath: importer, resolveRequest: () => { throw new Error("wrong delegate"); } };
    expect(config.resolver.resolveRequest(context, spec, "ios")).toEqual({ type: "sourceFile", filePath: stub });
    expect(() => config.resolver.resolveRequest(context, "./unknown.js", "ios")).toThrow(/helper/);
    expect(() => config.resolver.resolveRequest(context, "../../helper-stub-count.mjs", "ios")).toThrow(/helper/);
    expect(calls).toEqual([]);
    expect(config.resolver.resolveRequest(context, injected, "ios")).toEqual({ type: "sourceFile", filePath: "delegate" });
    expect(calls).toEqual([[context, injected, "ios"]]);
    calls.length = 0;
    const appContext = { ...context, originModulePath: join(corpusDir, "app.js") };
    expect(config.resolver.resolveRequest(appContext, spec, "web")).toEqual({ type: "sourceFile", filePath: "delegate" });
    expect(calls).toEqual([[appContext, spec, "web"]]);
  });

  it("uses the context resolver when no previous resolver exists", () => {
    const { corpusDir } = fixture();
    const calls: any[] = [];
    const context = { originModulePath: join(corpusDir, "app.js"), resolveRequest: (...args: any[]) => { calls.push(args); return "context"; } };
    const config = withHelperStubs({}, { corpusDir });
    expect(config.resolver.resolveRequest(context, "react", "android")).toBe("context");
    expect(calls).toEqual([[context, "react", "android"]]);
  });
});
