import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { Script } from "node:vm";

const require = createRequire(import.meta.url);
const Metro = require("metro");
const { getDefaultConfig } = require("metro-config");
const { FileStore } = require("metro-cache");
const { generateBundle } = require("./bundle.mjs");
const { sha256 } = require("./integrity.mjs");
const { withHelperStubs } = require("./metro-helper-stubs.cjs");
const spec = "/@d3/color-legend.js?v=4&resolutions=9d7cc1d26bcca7c7@358";
const map = { [spec]: "@d3/color-legend" };
const conflictMarker = "RN3_B2_CONFLICTING_HELPER_MUST_NOT_SHIP";
const stub = resolve(__dirname, "helper-stub.mjs");
const counter = resolve(__dirname, "helper-stub-count.mjs");

async function bundleNotebook(helpers: Record<string, string>, specifier = spec, moduleText?: string, expectConfigFailure = false, exercise?: (session: any) => Promise<any>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "metro-helper-resolve-")));
  const corpusDir = join(root, "corpus");
  mkdirSync(join(corpusDir, "verified"), { recursive: true });
  const notebook = join(corpusDir, "notebooks/a__b/module.js");
  const entry = join(root, "entry.js");
  const write = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
  try {
    write(join(root, "@d3/color-legend.js"), `throw new Error(${JSON.stringify(conflictMarker)});`);
    write(notebook, moduleText ?? `export default function define(runtime, observer) {
      const main = runtime.module();
      main.define("module 1", async () => runtime.module((await import(${JSON.stringify(specifier)})).default));
      main.define("Legend", ["module 1", "@variable"], (_, v) => v.import("Legend", _));
      main.variable(observer("chart")).define("chart", [], () => "CHART OK");
      return main;
    }`);
    write(join(corpusDir, "notebooks/a__b/document.json"), "{}");
    write(join(corpusDir, "manifest.json"), JSON.stringify({ notebooks: [{
      helpers, name: "@a/b", files: [], documentSha256: sha256("{}"), moduleSha256: sha256(readFileSync(notebook)),
    }] }));
    if (expectConfigFailure) {
      expect(() => generateBundle(corpusDir)).toThrow(/@a\/b line 1: import\(/);
      return { code: "", dependencies: [] };
    }
    generateBundle(corpusDir);
    // The scorer and stub reach the counter independently; the graph must contain one module for both paths.
    write(entry, `export { NOTEBOOKS } from "./corpus/bundle.generated.mjs"; export { stubInvocations } from ${JSON.stringify(counter)};`);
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
    // The fixture lives in tmpdir, so Metro needs the node_modules that holds metro-runtime (for the async-import
    // runtime it injects): the directory this package's own dependency resolves into, hoisted or pnpm-isolated.
    const nodeModules = dirname(dirname(require.resolve("metro-runtime/package.json")));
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
    const base = { ...config, resolver: { ...config.resolver }, transformer: { ...config.transformer } };
    const guarded = withHelperStubs(config, { corpusDir });
    const cacheWrites: Promise<unknown>[] = [];
    const set = store.set.bind(store);
    store.set = (...args: any[]) => { const pending = set(...args); cacheWrites.push(pending); return pending; };
    let cacheHits = 0;
    const get = store.get.bind(store);
    store.get = async (...args: any[]) => { const hit = await get(...args); if (hit) cacheHits++; return hit; };
    const build = async (selected = guarded) => {
      cacheHits = 0;
      const bundle = await Metro.runBuild(selected, { entry, dev: false, minify: false, platform: "ios" });
      await Promise.all(cacheWrites);
      return { code: bundle.code as string, dependencies, cacheHits };
    };
    if (exercise) return await exercise({ root, corpusDir, notebook, entry, base, config: guarded, build, write });
    return await build();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("real Metro helper resolution", () => {
  it("rejects optional imports at the start gate before Metro can swallow the error", async () => {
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

  it("refuses an empty map at the start gate", async () => {
    await expect(bundleNotebook({})).rejects.toThrow("@a/b line 3: import(");
  }, 90_000);

  it("refuses a helper pin differing by one character at the start gate", async () => {
    const changed = spec.replace("@358", "@359");
    await expect(bundleNotebook(map, changed)).rejects.toThrow("@a/b line 3: import(");
  }, 90_000);
});


describe("real Metro verified snapshot lifecycle", () => {
  it("R2: warm builds retain verified bytes after a live optional-import edit; the next gate refuses", async () => {
    await bundleNotebook({}, spec, 'export default "ORIGINAL_VERIFIED_NOTEBOOK";', false, async ({ corpusDir, notebook, config, build, write }: any) => {
      expect(config.transformer.allowOptionalDependencies).toBe(true);
      const first = await build();
      expect(first.code).toContain("ORIGINAL_VERIFIED_NOTEBOOK");
      expect(first.dependencies.some((path: string) => path.includes("/verified/") && path.endsWith("/a__b/module.js"))).toBe(true);
      write(notebook, 'export default async () => { try { await import("./unmapped.js"); } catch {} };');
      const warm = await build();
      expect(warm.cacheHits).toBeGreaterThan(0);
      expect(warm.code).toContain("ORIGINAL_VERIFIED_NOTEBOOK");
      expect(warm.code).not.toContain("unmapped.js");
      expect(warm.dependencies).not.toContain(notebook);
      expect(() => generateBundle(corpusDir)).toThrow(/module.js does not match its sha256/);
      // A refreshed pin still fails the import scan at the next gate.
      const path = join(corpusDir, "manifest.json"); const manifest = JSON.parse(readFileSync(path, "utf8"));
      manifest.notebooks[0].moduleSha256 = sha256(readFileSync(notebook)); write(path, JSON.stringify(manifest));
      expect(() => generateBundle(corpusDir)).toThrow("@a/b line 1: import(");
    });
  }, 90_000);

  it("policy removal refuses a mapped snapshot on the same warm cache", async () => {
    await bundleNotebook(map, spec, `export default async () => { try { await import(${JSON.stringify(spec)}); } catch {} };`, false, async ({ corpusDir, notebook, base, build, write }: any) => {
      const first = await build();
      expect(first.code).toContain("helper not vendored:");
      expect(first.dependencies.some((path: string) => path.includes("/verified/") && path.endsWith("/a__b/module.js"))).toBe(true);
      expect((await build()).cacheHits).toBeGreaterThan(0);
      // The live source is irrelevant. Keep it clean so the old config rescan cannot supply this refusal.
      write(notebook, "export default 1;");
      const path = join(corpusDir, "manifest.json"); const manifest = JSON.parse(readFileSync(path, "utf8"));
      manifest.notebooks[0].helpers = {}; write(path, JSON.stringify(manifest));
      const denied = withHelperStubs(base, { corpusDir });
      await expect(build(denied)).rejects.toThrow("policy changed, restart");
    });
  }, 90_000);
});
