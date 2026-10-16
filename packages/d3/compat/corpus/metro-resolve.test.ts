import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { Script } from "node:vm";

const require = createRequire(import.meta.url);
const Metro = require("metro");
const { getDefaultConfig } = require("metro-config");
const { FileStore } = require("metro-cache");
const { withHelperStubs } = require("./metro-helper-stubs.cjs");
const spec = "/@d3/color-legend.js?v=4&resolutions=9d7cc1d26bcca7c7@358";
const map = { [spec]: "@d3/color-legend" };
const conflictMarker = "RN3_B2_CONFLICTING_HELPER_MUST_NOT_SHIP";
const stub = resolve(__dirname, "helper-stub.mjs");
const counter = resolve(__dirname, "helper-stub-count.mjs");

async function bundleNotebook(helpers: Record<string, string>, specifier = spec, moduleText?: string, expectConfigFailure = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "metro-helper-resolve-")));
  const corpusDir = join(root, "corpus");
  const notebook = join(corpusDir, "notebooks/a__b/module.js");
  const entry = join(root, "entry.js");
  const write = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
  try {
    write(join(corpusDir, "manifest.json"), JSON.stringify({ helperStubs: helpers, notebooks: [{ name: "@a/b" }] }));
    write(join(root, "@d3/color-legend.js"), `throw new Error(${JSON.stringify(conflictMarker)});`);
    write(notebook, moduleText ?? `export default function define(runtime, observer) {
      const main = runtime.module();
      main.define("module 1", async () => runtime.module((await import(${JSON.stringify(specifier)})).default));
      main.define("Legend", ["module 1", "@variable"], (_, v) => v.import("Legend", _));
      main.variable(observer("chart")).define("chart", [], () => "CHART OK");
      return main;
    }`);
    // The scorer and stub reach the counter independently; the graph must contain one module for both paths.
    write(entry, `export { default } from "./corpus/notebooks/a__b/module.js"; export { stubInvocations } from ${JSON.stringify(counter)};`);
    const config = await getDefaultConfig(root);
    config.maxWorkers = 1;
    config.server.port = 0;
    const storeRoot = join(root, ".metro-store");
    const store = new FileStore({ root: storeRoot });
    config.cacheStores = [store];
    config.fileMapCacheDirectory = join(root, ".metro-cache");
    mkdirSync(config.fileMapCacheDirectory);
    config.resolver.useWatchman = false;
    config.resolver.sourceExts.push("mjs");
    const nodeModules = resolve(__dirname, "../../../../node_modules");
    config.resolver.nodeModulesPaths = [nodeModules];
    config.watchFolders = [root, __dirname, nodeModules];
    config.transformer.enableBabelRCLookup = false;
    config.transformer.enableBabelRuntime = false;
    config.transformer.allowOptionalDependencies = true;
    // The bare transformer has no Babel preset; Metro must lower ESM itself.
    config.transformer.getTransformOptions = async () => ({ transform: { experimentalImportSupport: true, inlineRequires: false } });
    config.reporter = { update() {} };
    // A downstream resolver normalizes roots and queries to a real conflicting file, so delegation cannot pass unnoticed.
    config.resolver.resolveRequest = (context: any, source: string, platform: string) => context.resolveRequest(
      context, source.startsWith("/@d3/") ? join(root, source.split("?", 1)[0]) : source, platform,
    );
    let dependencies: string[] = [];
    config.serializer.experimentalSerializerHook = (graph: any) => { dependencies = [...graph.dependencies.keys()]; };
    expect(config.resetCache, "Metro tests must not reset caches").toBeFalsy();
    expect(config.cacheStores, "Metro tests must use one cache store").toHaveLength(1);
    expect(config.cacheStores[0]).toBeInstanceOf(FileStore);
    expect(config.cacheStores[0], "Metro must use the fixture's cache store").toBe(store);
    expect(resolve(storeRoot).startsWith(resolve(root) + sep), "Transform cache must stay inside the fixture").toBe(true);
    expect(resolve(config.fileMapCacheDirectory).startsWith(resolve(root) + sep), "File-map cache must stay inside the fixture").toBe(true);
    if (expectConfigFailure) {
      expect(config.transformer.allowOptionalDependencies).toBe(true);
      expect(() => withHelperStubs(config, { corpusDir })).toThrow(/@a\/b line 1: import\(/);
      return { code: "", dependencies };
    }
    const bundle = await Metro.runBuild(withHelperStubs(config, { corpusDir }), { entry, dev: false, minify: false, platform: "ios" });
    return { code: bundle.code as string, dependencies };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("real Metro helper resolution", () => {
  it("rejects optional imports at config time before Metro can swallow the error", async () => {
    await bundleNotebook({}, "./unmapped.js", 'export default async function probe() { try { await import("./unmapped.js"); } catch {} }', true);
  }, 90_000);

  it("bundles the canonical stub before downstream root and query resolution", async () => {
    const { code, dependencies } = await bundleNotebook(map);
    expect(() => new Script(code)).not.toThrow();
    expect(code.match(new RegExp(conflictMarker, "g")) ?? []).toEqual([]);
    expect(code).toContain("helper not vendored:");
    expect(code).toContain("@d3/color-legend");
    expect(dependencies.filter((path) => basename(path) === "helper-stub.mjs")).toEqual([stub]);
    expect(dependencies.filter((path) => basename(path) === "helper-stub-count.mjs")).toEqual([counter]);
  }, 90_000);

  it("refuses an empty map at config time", async () => {
    await expect(bundleNotebook({})).rejects.toThrow("@a/b line 3: import(");
  }, 90_000);

  it("refuses a helper pin differing by one character at config time", async () => {
    const changed = spec.replace("@358", "@359");
    await expect(bundleNotebook(map, changed)).rejects.toThrow("@a/b line 3: import(");
  }, 90_000);
});
