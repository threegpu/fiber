import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, symlinkSync, existsSync, statSync, unlinkSync, renameSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { createRequire } from "node:module";
import { Server } from "node:net";
import * as d3 from "d3";
import { GpuDocument } from "../../src/gpu-document";
import { createServer } from "vite";
// @ts-expect-error plain ESM dependency
import { Runtime } from "@observablehq/runtime";
// @ts-expect-error plain ESM scripts
import { resolveHelperImport } from "./helper-resolve.mjs";
// @ts-expect-error plain ESM scripts
import { loadHelperPolicy } from "./helper-map.mjs";
// @ts-expect-error plain ESM scripts
import { gatedHelperStubsPlugin, helperStubsPlugin } from "./vite-helper-stubs.mjs";

// @ts-expect-error plain ESM scripts
import { helperPolicyHash } from "./helper-policy.mjs";

const require = createRequire(import.meta.url);
const { generateBundle } = require("./bundle.mjs");
const { sha256 } = require("./integrity.mjs");
const { withHelperStubs } = require("./metro-helper-stubs.cjs");
const spec = "/@d3/color-legend.js?v=4&resolutions=9d7cc1d26bcca7c7@358";
const injected = "metro-runtime/src/modules/asyncRequire";
// Expo's metro-config sets transformer.asyncRequireModulePath to this name when expo/internal/async-require-module resolves.
const expoInjected = "expo/internal/async-require-module";
const map = Object.freeze({ [spec]: "@d3/color-legend" });
const policy = Object.freeze({ a: map, a__b: map, missing: Object.freeze({}) });
const stub = resolve(__dirname, "helper-stub.mjs");
const roots: string[] = [];
const temp = () => { const root = realpathSync(mkdtempSync(join(tmpdir(), "helper-resolve-"))); roots.push(root); mkdirSync(join(root, "notebooks")); mkdirSync(join(root, "verified")); return root; };
function write(path: string, text: string) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); }
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("shared original-specifier decision", () => {
  it("passes through only the exact Metro-injected dependency", () => {
    const corpusDir = temp();
    const inputs = { importer: join(corpusDir, "notebooks/a/module.js"), policy, corpusDir, allowBundlerInjected: true };
    expect(resolveHelperImport({ ...inputs, specifier: "./unmapped.js" })).toEqual({ error: 'helper import not mapped: "./unmapped.js"' });
    expect(resolveHelperImport({ ...inputs, specifier: injected })).toBeUndefined();
  });

  it.each([injected, expoInjected])("passes %j through from a notebook importer only when the bundler injected it", (name) => {
    const corpusDir = temp();
    const inputs = { specifier: name, importer: join(corpusDir, "notebooks/a/module.js"), policy, corpusDir };
    expect(resolveHelperImport({ ...inputs, allowBundlerInjected: true })).toBeUndefined();
    expect(resolveHelperImport(inputs)).toEqual({ error: `helper import not mapped: ${JSON.stringify(name)}` });
  });

  const lookalikes = (name: string) => [
    name + "/", name + ".js", "./" + name, name.toUpperCase(), name + " ", name + "?x=1",
    name + "/index", name.slice(0, name.lastIndexOf("/")), "expo/internal/babel-preset", "metro-runtime/src/modules/HMRClient",
  ];
  it.each([...lookalikes(injected), ...lookalikes(expoInjected), injected + "2", "metro-runtime/src/modules"])("refuses an injected-dependency lookalike %j, even as bundler-injected", (specifier) => {
    const corpusDir = temp();
    const inputs = { specifier, importer: join(corpusDir, "notebooks/a/module.js"), policy, corpusDir };
    expect(resolveHelperImport(inputs)).toEqual({ error: `helper import not mapped: ${JSON.stringify(specifier)}` });
    expect(resolveHelperImport({ ...inputs, allowBundlerInjected: true })).toEqual({ error: `helper import not mapped: ${JSON.stringify(specifier)}` });
  });

  it("maps only notebook importers and fails closed for their other imports", () => {
    const corpusDir = temp();
    const decide = (specifier: string, importer: string) => resolveHelperImport({ specifier, importer, policy, corpusDir });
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
    expect(resolveHelperImport({ specifier, importer: join(corpusDir, "notebooks/a/module.js"), policy, corpusDir }))
      .toEqual({ error: expect.stringContaining(JSON.stringify(specifier)) });
  });
});

describe("notebook containment through filesystem aliases", () => {
  function paths() {
    const root = temp();
    const corpusDir = join(root, "real/corpus");
    mkdirSync(join(corpusDir, "verified"), { recursive: true });
    const importer = join(corpusDir, "notebooks/a/module.js");
    write(importer, "export default 1;");
    write(join(corpusDir, "notebooks-evil/a/module.js"), "export default 2;");
    symlinkSync(join(root, "real"), join(root, "link"), "dir");
    return { corpusDir, importer, linkedCorpus: join(root, "link/corpus"), linkedImporter: join(root, "link/corpus/notebooks/a/module.js") };
  }
  const error = { error: 'helper import not mapped: "./unmapped.js"' };
  it("refuses an unmapped import with a symlinked corpus and real importer", () => {
    const { corpusDir, importer, linkedCorpus } = paths();
    expect(realpathSync.native(linkedCorpus)).toBe(corpusDir);
    expect(resolveHelperImport({ specifier: "./unmapped.js", importer, policy, corpusDir: linkedCorpus })).toEqual(error);
  });
  it("refuses an unmapped import with a real corpus and symlinked importer", () => {
    const { corpusDir, linkedImporter } = paths();
    expect(resolveHelperImport({ specifier: "./unmapped.js", importer: linkedImporter, policy, corpusDir })).toEqual(error);
  });
  it("maps a helper through the symlink to the canonical stub", () => {
    const { corpusDir, linkedImporter } = paths();
    expect(resolveHelperImport({ specifier: spec, importer: linkedImporter, policy, corpusDir })).toEqual({ stub });
  });
  it("leaves a notebooks-evil sibling outside even through a symlink", () => {
    const { corpusDir, linkedImporter } = paths();
    expect(resolveHelperImport({ specifier: "./unmapped.js", importer: linkedImporter.replace("/notebooks/", "/notebooks-evil/"), policy, corpusDir })).toBeUndefined();
  });
  it.each(["?v=1", "#hmr", "?v=1#hmr"])("strips importer suffix %s before canonical containment", (suffix) => {
    const { corpusDir, linkedImporter } = paths();
    expect(resolveHelperImport({ specifier: "./unmapped.js", importer: linkedImporter + suffix, policy, corpusDir })).toEqual(error);
  });
  it("keeps a lexical notebook inside when its file cannot be canonicalized", () => {
    const { corpusDir } = paths();
    const importer = join(corpusDir, "notebooks/missing/module.js");
    expect(existsSync(importer)).toBe(false);
    expect(resolveHelperImport({ specifier: "./unmapped.js", importer, policy, corpusDir })).toEqual(error);
  });
  it("throws naming the notebooks path when the corpus is missing", () => {
    const root = temp();
    const corpusDir = join(root, "missing");
    expect(() => resolveHelperImport({ specifier: spec, importer: join(root, "app.js"), policy, corpusDir })).toThrow(join(corpusDir, "notebooks"));
  });
  it("a Vite virtual id ('\\0...') is not a notebook importer", () => {
    const { corpusDir, importer } = paths();
    // Without the absolute-path check, normalization would erase the virtual prefix and enter the corpus.
    const virtual = "\0/../" + relative(process.cwd(), importer);
    expect(resolve(virtual)).toBe(importer);
    expect(resolveHelperImport({ specifier: "./unmapped.js", importer: virtual, policy, corpusDir })).toBeUndefined();
  });
  it("control: a relative-path importer is not a notebook importer", () => {
    const { corpusDir, importer } = paths();
    const relativeImporter = relative(process.cwd(), importer);
    expect(resolve(relativeImporter)).toBe(importer);
    expect(resolveHelperImport({ specifier: "./unmapped.js", importer: relativeImporter, policy, corpusDir })).toBeUndefined();
  });
  it.each(["", undefined, null, 42])("ignores non-file importer %j", (importer) => {
    const { corpusDir } = paths();
    expect(resolveHelperImport({ specifier: "./unmapped.js", importer, policy, corpusDir })).toBeUndefined();
  });
  it("recognizes a differently cased importer on a case-insensitive filesystem", (context) => {
    const { corpusDir, importer } = paths();
    const differentCase = importer.replace("/real/", "/REAL/");
    if (!existsSync(differentCase)) context.skip("Fixture filesystem is case-sensitive; case alias is not the same file");
    expect(realpathSync.native(differentCase)).toBe(importer);
    expect(resolveHelperImport({ specifier: "./unmapped.js", importer: differentCase, policy, corpusDir })).toEqual(error);
  });
  it("refuses the Metro runtime by default unless the caller opts in", () => {
    const { corpusDir, importer } = paths();
    expect(resolveHelperImport({ specifier: injected, importer, policy, corpusDir })).toEqual({ error: `helper import not mapped: ${JSON.stringify(injected)}` });
  });
});

describe("raw and suffixed notebook paths", () => {
  const error = { error: 'helper import not mapped: "./unmapped.js"' };
  function enforced(corpusDir: string, importer: string) {
    expect(resolveHelperImport({ specifier: spec, importer, corpusDir, policy })).toEqual({ stub });
    expect(resolveHelperImport({ specifier: "./unmapped.js", importer, corpusDir, policy })).toEqual(error);
  }
  it.each(["a?b", "c#d"])("keeps a literal %s corpus directory inside", (name) => {
    const corpusDir = join(temp(), name);
    mkdirSync(join(corpusDir, "verified"), { recursive: true });
    const importer = join(corpusDir, "notebooks/a/module.js");
    write(importer, "export default 1;");
    enforced(corpusDir, importer);
  });
  it.each(["raw first", "stripped first"])("keeps both existing directory interpretations inside: %s", (order) => {
    const root = temp();
    const corpusDir = join(root, "p?q");
    const stripped = join(root, "p");
    for (const dir of order === "raw first" ? [corpusDir, stripped] : [stripped, corpusDir]) mkdirSync(dir);
    mkdirSync(join(corpusDir, "verified"));
    const importer = join(corpusDir, "notebooks/a/module.js");
    write(importer, "export default 1;");
    expect(realpathSync.native(importer.split("?", 1)[0])).toBe(stripped);
    enforced(corpusDir, importer);
  });
  it.each(["?", "#"])("unions existing raw-inside and stripped-outside files for %s", (suffix) => {
    const corpusDir = temp();
    const notebook = join(corpusDir, "notebooks/a/module.js");
    write(notebook, "export default 1;");
    const outside = join(corpusDir, "outside.js");
    write(outside, "export default 2;");
    const importer = outside + suffix + "raw";
    symlinkSync(notebook, importer);
    expect(realpathSync.native(importer)).toBe(notebook);
    expect(realpathSync.native(outside)).toBe(outside);
    enforced(corpusDir, importer);
  });
  it.each(["?", "#"])("control: unions existing raw-outside and stripped-inside files for %s", (suffix) => {
    const corpusDir = temp();
    const notebook = join(corpusDir, "notebooks/a/module.js");
    write(notebook, "export default 1;");
    const alias = join(corpusDir, "outside.js");
    symlinkSync(notebook, alias);
    const importer = alias + suffix + "raw";
    write(importer, "export default 2;");
    expect(realpathSync.native(alias)).toBe(notebook);
    expect(realpathSync.native(importer)).toBe(importer);
    enforced(corpusDir, importer);
  });
});

describe("cached corpus root identity", () => {
  it.each(["old", "new"])("rejects a retargeted corpus before reading its %s real importer", (which) => {
    const root = temp();
    const first = join(root, "real1");
    const second = join(root, "real2");
    for (const dir of [first, second]) mkdirSync(join(dir, "verified"), { recursive: true });
    const oldImporter = join(first, "notebooks/a/module.js");
    const newImporter = join(second, "notebooks/a/module.js");
    write(oldImporter, "export default 1;"); write(newImporter, "export default 2;");
    const corpusDir = join(root, "link");
    symlinkSync(first, corpusDir, "dir");
    const checked: string[] = [];
    const fsOps = { stat: statSync, realpath: (path: string) => { checked.push(path); return realpathSync.native(path); } };
    expect(resolveHelperImport({ specifier: spec, importer: oldImporter, corpusDir, policy }, fsOps)).toEqual({ stub });
    checked.length = 0;
    unlinkSync(corpusDir); symlinkSync(second, corpusDir, "dir");
    expect(() => resolveHelperImport({ specifier: spec, importer: which === "old" ? oldImporter : newImporter, corpusDir, policy }, fsOps))
      .toThrow(`corpus moved, restart: ${JSON.stringify(corpusDir)}`);
    expect(checked, "reject a changed root before following importer paths").toEqual([]);
  });
  it.each(["outside importer", "Metro runtime passthrough"])("rechecks identity after classification before delegating: %s", (kind) => {
    const corpusDir = temp();
    const notebook = join(corpusDir, "notebooks/a/module.js");
    const app = join(corpusDir, "app.js");
    write(notebook, "export default 1;"); write(app, "export default 2;");
    expect(resolveHelperImport({ specifier: spec, importer: notebook, corpusDir, policy })).toEqual({ stub });
    const importer = kind === "outside importer" ? app : notebook;
    let stats = 0;
    const checked: string[] = [];
    const fsOps = {
      stat: (path: string) => { const value = statSync(path); return ++stats <= 2 ? value : { ...value, ino: value.ino + 1 }; },
      realpath: (path: string) => { checked.push(path); return realpathSync.native(path); },
    };
    expect(() => resolveHelperImport({ specifier: injected, importer, corpusDir, policy, allowBundlerInjected: true }, fsOps))
      .toThrow(`corpus moved, restart: ${JSON.stringify(corpusDir)}`);
    expect(checked).toContain(importer);
    expect(stats).toBe(3);
  });
  it("control: two corpus directories keep separate identities in one process", () => {
    for (const corpusDir of [temp(), temp()]) {
      const importer = join(corpusDir, "notebooks/a/module.js");
      write(importer, "export default 1;");
      expect(resolveHelperImport({ specifier: spec, importer, corpusDir, policy })).toEqual({ stub });
      expect(resolveHelperImport({ specifier: "./unmapped.js", importer, corpusDir, policy }))
        .toEqual({ error: 'helper import not mapped: "./unmapped.js"' });
    }
  });
});

describe("trusted manifest helper map", () => {
  function load(value: unknown) {
    const path = join(temp(), "manifest.json");
    write(path, JSON.stringify(value));
    return loadHelperPolicy(JSON.parse(readFileSync(path, "utf8")));
  }
  it("returns frozen null-prototype maps for absent and valid entries", () => {
    for (const helpers of [undefined, map]) {
      const value = { notebooks: [{ name: "@a/b", ...(helpers ? { helpers } : {}) }] };
      const loaded = load(value);
      expect(Object.getPrototypeOf(loaded)).toBeNull();
      expect(Object.isFrozen(loaded)).toBe(true);
      expect(loaded.a__b).toEqual(helpers ?? {});
      expect(Object.isFrozen(loaded.a__b)).toBe(true);
      expect(Object.getPrototypeOf(loaded.a__b)).toBeNull();
    }
  });
  it.each([
    ["null", null], ["array", []], ["number", 3], ["number value", { [spec]: 1 }],
    ["non-grammar key", { bad: "@d3/color-legend" }], ["mismatch", { [spec]: "@d3/other" }],
    ["off-policy", { [spec.replace("color-legend", "other")]: "@d3/other" }],
    ["prototype key", JSON.parse('{"__proto__":"@d3/color-legend"}')],
  ])("refuses %s before a bundler starts", (_name, helpers) => {
    expect(() => load({ notebooks: [{ name: "@a/b", helpers }] })).toThrow(/helpers/);
  });
});

function fixture(moduleText?: string) {
  const root = temp();
  const corpusDir = join(root, "corpus");
  mkdirSync(join(corpusDir, "verified"), { recursive: true });
  const importer = join(corpusDir, "notebooks/a__b/module.js");
  const conflict = join(root, "@d3/color-legend.js");
  write(conflict, 'throw new Error("REAL HELPER LOADED");');
  write(importer, moduleText ?? `export default function define(runtime, observer) {
    const main = runtime.module();
    main.define("module 1", async () => runtime.module((await import(${JSON.stringify(spec)})).default));
    main.define("Legend", ["module 1", "@variable"], (_, v) => v.import("Legend", _));
    main.variable(observer("chart")).define("chart", [], () => "CHART OK");
    main.variable(observer("legendUse")).define("legendUse", ["Legend"], Legend => Legend("x"));
    return main;
  }`);
  write(join(corpusDir, "notebooks/a__b/document.json"), "{}");
  write(join(corpusDir, "manifest.json"), JSON.stringify({ notebooks: [{
    helpers: map, name: "@a/b", files: [], documentSha256: sha256("{}"), moduleSha256: sha256(readFileSync(importer)),
  }] }));
  generateBundle(corpusDir);
  const snapshot = readFileSync(join(corpusDir, "bundle.generated.mjs"), "utf8").match(/from "(\.\/verified\/[^"\n]+\/module\.js)"/)![1];
  return { root, corpusDir, importer: join(corpusDir, snapshot), live: importer, conflict };
}

describe("real Vite resolution and lazy Observable evaluation", () => {
  it("wins before Vite's root-absolute query handling and shares the scorer counter", async () => {
    const { root, corpusDir, importer, conflict } = fixture();
    expect(importer).toMatch(/\/verified\/[a-f0-9]{16}-[a-f0-9]{16}\/a__b\/module\.js$/);
    const plugin = helperStubsPlugin({ corpusDir, policy: loadHelperPolicy(JSON.parse(readFileSync(join(corpusDir, "manifest.json"), "utf8"))) });
    const listeningServers = () => (process as any)._getActiveHandles().filter((handle: unknown) => handle instanceof Server && handle.listening);
    const before = new Set(listeningServers());
    const server = await createServer({ root, configFile: false, appType: "custom", server: { middlewareMode: true, watch: null, hmr: false, ws: false }, plugins: [plugin] });
    const runtimes: any[] = [];
    try {
      await new Promise<void>((done) => setImmediate(done));
      expect(server.config.server.hmr).toBe(false);
      expect(server.config.server.ws).toBe(false);
      expect(listeningServers()).toHaveLength(before.size);
      expect(listeningServers().filter((handle: unknown) => !before.has(handle))).toEqual([]);
      expect((await server.pluginContainer.resolveId(spec, importer))?.id).toBe(stub);
      await expect(server.pluginContainer.resolveId(spec + " ", importer)).rejects.toThrow(/helper/);
      await expect(server.pluginContainer.resolveId(injected, importer)).rejects.toThrow(`helper import not mapped: ${JSON.stringify(injected)}`);
      const ordinary = join(root, "app.js");
      expect((await server.pluginContainer.resolveId("/@d3/color-legend.js", ordinary))?.id).toBe(conflict);
      // Load the scorer's normal path in the same Vite graph as the notebook, not through the stub namespace.
      const counter = await server.ssrLoadModule(resolve(__dirname, "helper-stub-count.mjs"));
      const notebook = await server.ssrLoadModule(importer);
      for (const name of ["chart", "legendUse"]) {
        const runtime = new Runtime(); counter.registerRuntime(runtime); runtimes.push(runtime);
        const value = new Promise((fulfilled, rejected) => runtime.module(notebook.default, (cell: string) => cell === name ? { fulfilled, rejected } : undefined));
        if (name === "chart") { expect(await value).toBe("CHART OK"); expect(counter.stubInvocations(runtime)).toBe(0); }
        else { await expect(value).rejects.toThrow("helper not vendored: @d3/color-legend"); expect(counter.stubInvocations(runtime)).toBe(1); }
        counter.unregisterRuntime(runtime);
      }
    } finally { for (const runtime of runtimes) runtime.dispose(); await server.close(); }
  });

  it.each([
    ["{}", { own: [], spoofed: 1 }], ["Object.freeze({})", { own: [], spoofed: 1 }],
    ["new Proxy(runtime, {})", { own: [], spoofed: 1 }], ["1", { own: [], spoofed: 1 }],
    ["", { own: [], spoofed: 1 }], ["runtime", { own: ["@d3/color-legend"], spoofed: 0 }],
  ])("verified snapshot catches stub(%s), renders, and retains trusted accounting", async (argument, usage) => {
    const { root, corpusDir, importer } = fixture(`export default function define(runtime, observer) {
      const main = runtime.module();
      main.variable(observer("chart")).define("chart", ["d3"], async d3 => {
        const child = (await import(${JSON.stringify(spec)})).default;
        try { child(${argument}); } catch {}
        return d3.create("svg").append("rect").attr("width", 10).attr("height", 10).node().parentNode;
      });
      return main;
    }`);
    expect(importer).toContain("/verified/");
    const plugin = helperStubsPlugin({ corpusDir, policy: loadHelperPolicy(JSON.parse(readFileSync(join(corpusDir, "manifest.json"), "utf8"))) });
    const server = await createServer({ root, configFile: false, appType: "custom", server: { middlewareMode: true, watch: null, hmr: false, ws: false }, plugins: [plugin] });
    try {
      const notebook = await server.ssrLoadModule(importer);
      const { runNotebook } = await server.ssrLoadModule(resolve(__dirname, "loader.mjs"));
      const run = await runNotebook({ define: notebook.default, document: new GpuDocument(), d3, files: new Map(), observe: ["chart"] });
      expect(run.errors.size).toBe(0);
      expect(run.values.get("chart").querySelectorAll("rect")).toHaveLength(1);
      expect(run.stubUse).toEqual(usage);
      expect(run.helperStubs()).toEqual(["@d3/color-legend"]);
      run.dispose();
    } finally { await server.close(); }
  });

  it("registers before built-in resolution and never strips the query", () => {
    const { corpusDir, importer } = fixture();
    const plugin = helperStubsPlugin({ corpusDir, policy: loadHelperPolicy(JSON.parse(readFileSync(join(corpusDir, "manifest.json"), "utf8"))) });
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

describe("verified snapshot importers", () => {
  const policyHash = helperPolicyHash(policy);
  const generation = `${policyHash}-0123456789abcdef`;
  function snapshot(name = "corpus") {
    const root = temp(); const corpusDir = join(root, name);
    mkdirSync(join(corpusDir, "notebooks"), { recursive: true });
    const importer = join(corpusDir, "verified", generation, "a__b/module.js");
    write(importer, "export default 1;");
    const inputs = { corpusDir, policy, policyHash };
    return { root, corpusDir, importer, inputs };
  }
  it("maps snapshot imports, refuses unmapped imports, and checks policy before stub or runtime delegation", () => {
    const { importer, inputs } = snapshot();
    expect(resolveHelperImport({ ...inputs, importer, specifier: spec })).toEqual({ stub });
    expect(resolveHelperImport({ ...inputs, importer, specifier: "./unmapped.js" })).toEqual({ error: 'helper import not mapped: "./unmapped.js"' });
    for (const specifier of [spec, injected, "./unmapped.js"]) {
      expect(() => resolveHelperImport({ ...inputs, importer, specifier, policyHash: "0000000000000000", allowBundlerInjected: true })).toThrow("policy changed, restart");
    }
  });
  it.each(["?v=1", "#hmr", "?v=1#hmr"])("checks snapshot policy through symlinks and suffix %s", (suffix) => {
    const { root, corpusDir, importer, inputs } = snapshot();
    const alias = join(root, "linked"); symlinkSync(corpusDir, alias, "dir");
    const linked = join(alias, "verified", generation, "a__b/module.js");
    for (const options of [{ ...inputs, corpusDir: alias, importer: importer + suffix }, { ...inputs, importer: linked + suffix }]) {
      expect(resolveHelperImport({ ...options, specifier: spec })).toEqual({ stub });
      expect(() => resolveHelperImport({ ...options, specifier: spec, policyHash: "0000000000000000" })).toThrow("policy changed, restart");
    }
  });
  it.each(["corpus?literal", "corpus#literal"])("classifies raw snapshot paths in %s", (name) => {
    const { importer, inputs } = snapshot(name);
    expect(resolveHelperImport({ ...inputs, importer, specifier: spec })).toEqual({ stub });
  });
  it.each(["?", "#"])("unions raw and stripped snapshot identities for %s", (suffix) => {
    for (const rawInside of [true, false]) {
      const { root, importer, inputs } = snapshot();
      const outside = join(root, "app.js"); const raw = outside + suffix + "raw";
      write(rawInside ? outside : raw, "export default 2;");
      symlinkSync(importer, rawInside ? raw : outside);
      expect(resolveHelperImport({ ...inputs, importer: raw, specifier: spec })).toEqual({ stub });
      expect(() => resolveHelperImport({ ...inputs, importer: raw, specifier: spec, policyHash: "0000000000000000" })).toThrow("policy changed, restart");
    }
  });
  it("rejects a replaced verified root before following importer paths", () => {
    const { corpusDir, importer, inputs } = snapshot();
    expect(resolveHelperImport({ ...inputs, importer, specifier: spec })).toEqual({ stub });
    const original = join(corpusDir, "verified"); const moved = join(corpusDir, "old-verified");
    renameSync(original, moved); mkdirSync(original);
    const followed: string[] = [];
    expect(() => resolveHelperImport({ ...inputs, importer, specifier: spec }, {
      stat: statSync, realpath: (path: string) => { followed.push(path); return realpathSync.native(path); },
    })).toThrow("corpus moved, restart");
    expect(followed).toEqual([]);
  });
});

// A fresh checkout has no verified/ (git-ignored) until the start gate runs. vitest loads its globalSetup through
// Vite, so the plugin resolves that import before any globalSetup could run the gate.
describe("fresh checkout: the gate runs before the plugin exists", () => {
  function freshCorpus() {
    const root = temp();
    rmSync(join(root, "verified"), { recursive: true });
    const corpusDir = join(root, "corpus");
    const text = "export default function define(runtime, observer) { return runtime.module(); }\n";
    write(join(corpusDir, "notebooks/a__b/module.js"), text);
    write(join(corpusDir, "notebooks/a__b/document.json"), "{}");
    write(join(corpusDir, "manifest.json"), JSON.stringify({ notebooks: [{ name: "@a/b", files: [], documentSha256: sha256("{}"), moduleSha256: sha256(text) }] }));
    write(join(root, "bundle-setup.mjs"), "export default () => {};\n");
    return { root, corpusDir, setup: join(root, "bundle-setup.mjs") };
  }
  const serve = (root: string, plugin: unknown) =>
    createServer({ root, configFile: false, appType: "custom", server: { middlewareMode: true, watch: null, hmr: false, ws: false }, plugins: [plugin as any] });

  it("the gated plugin makes verified/ first, so resolving a non-notebook import does not throw", async () => {
    const { root, corpusDir, setup } = freshCorpus();
    expect(existsSync(join(corpusDir, "verified"))).toBe(false);
    const server = await serve(root, gatedHelperStubsPlugin(corpusDir));
    try {
      expect(existsSync(join(corpusDir, "verified"))).toBe(true);
      expect((await server.pluginContainer.resolveId("./bundle-setup.mjs", join(root, "vitest.config.ts")))?.id).toBe(setup);
    } finally { await server.close(); }
  });

  it("without the gate, a missing verified root still fails closed (the resolver is unchanged)", async () => {
    const { root, corpusDir } = freshCorpus();
    const policy = loadHelperPolicy(JSON.parse(readFileSync(join(corpusDir, "manifest.json"), "utf8")));
    const server = await serve(root, helperStubsPlugin({ corpusDir, policy }));
    try {
      await expect(server.pluginContainer.resolveId("./bundle-setup.mjs", join(root, "vitest.config.ts"))).rejects.toThrow("cannot canonicalize verified directory");
    } finally { await server.close(); }
  });

  it("a missing notebooks root still throws", () => {
    const { corpusDir } = freshCorpus();
    mkdirSync(join(corpusDir, "verified"));
    rmSync(join(corpusDir, "notebooks"), { recursive: true });
    expect(() => resolveHelperImport({ specifier: "./x.js", importer: join(corpusDir, "../app.js"), policy: {}, corpusDir })).toThrow("cannot canonicalize notebooks directory");
  });
});
