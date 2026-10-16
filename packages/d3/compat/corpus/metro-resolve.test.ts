import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, relative, sep } from "node:path";
import { createRequire } from "node:module";
import { Script } from "node:vm";
import { performance } from "node:perf_hooks";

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

async function bundleNotebook(helpers: Record<string, string>, specifier = spec, moduleText?: string, expectConfigFailure = false, exercise?: (session: any) => Promise<any>) {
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
    config.transformer.unstable_workerThreads = true;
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
    const base = { ...config, transformer: { ...config.transformer }, resolver: { ...config.resolver } };
    const guarded = withHelperStubs(config, { corpusDir });
    const cacheWrites: Promise<unknown>[] = [];
    const set = store.set.bind(store);
    store.set = (...args: any[]) => { const pending = set(...args); cacheWrites.push(pending); return pending; };
    const build = async (selected = guarded) => {
      const start = performance.now();
      const bundle = await Metro.runBuild(selected, { entry, dev: false, minify: false, platform: "ios" });
      await Promise.all(cacheWrites);
      return { code: bundle.code as string, dependencies, ms: performance.now() - start };
    };
    if (exercise) return await exercise({ root, corpusDir, notebook, entry, base, config: guarded, build, write });
    return await build();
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


describe("transform-time Metro enforcement", () => {
  it("T1/T3/T8: rejects a post-config optional import during a dev:false threaded transform", async () => {
    await bundleNotebook({}, spec, "export default 1;", false, async ({ config, notebook, build, write }: any) => {
      config.maxWorkers = 2;
      expect(config.transformer.allowOptionalDependencies).toBe(true);
      expect((await build()).code).toContain("default");
      write(notebook, 'export default async function probe() { try { await import("./unmapped.js"); } catch {} }');
      await expect(build()).rejects.toThrow("notebook scan: @a/b line 1: import(");
    });
  }, 90_000);

  it("T2/T3: unchanged optional import is rescanned when the map permission is removed", async () => {
    await bundleNotebook(map, spec, "export default 1;", false, async ({ corpusDir, notebook, base, build, write }: any) => {
      // Both configs load while the source is clean, so the config scan cannot supply the rejection.
      write(join(corpusDir, "manifest.json"), JSON.stringify({ notebooks: [{ name: "@a/b" }] }));
      const denied = withHelperStubs(base, { corpusDir });
      write(notebook, `export default async function probe() { try { await import(${JSON.stringify(spec)}); } catch {} }`);
      expect((await build()).code).toContain("helper not vendored:");
      await expect(build(denied)).rejects.toThrow("notebook scan: @a/b line 1: import(");
    });
  }, 90_000);

  it("T2: a changed scanner fingerprint misses a warm transform cache", async () => {
    await bundleNotebook({}, spec, "export default 1;", false, async ({ root, config, notebook, build, write }: any) => {
      const log = join(root, "transforms.log");
      const upstream = require.resolve(config.transformer.helperStubs?.upstreamTransformerPath ?? config.transformerPath);
      const spy = join(root, "upstream.cjs");
      write(spy, `const fs = require("node:fs"); const worker = require(${JSON.stringify(upstream)}); module.exports = { ...worker, transform(...args) { fs.appendFileSync(${JSON.stringify(log)}, args[2] + "\\n"); return worker.transform(...args); } };`);
      config.transformer.helperStubs.upstreamTransformerPath = spy;
      const shim = join(root, "fingerprint-worker.cjs");
      write(shim, `const worker = require(${JSON.stringify(require.resolve("./metro-helper-transform.cjs"))}); module.exports = { ...worker, getCacheKey(config, opts) { return worker.getCacheKey(config, opts, () => config.helperStubs.testFingerprint); } };`);
      config.transformerPath = shim;
      config.transformer.helperStubs.testFingerprint = "scanner-one";
      await build();
      write(log, ""); await build();
      expect(readFileSync(log, "utf8")).toBe("");
      config.transformer.helperStubs.testFingerprint = "scanner-two";
      await build();
      expect(readFileSync(log, "utf8").split("\n")).toContain(relative(root, notebook));
    });
  }, 90_000);

  it("T4: preserves the upstream worker in a real thread and times cold/warm builds", async () => {
    const times: Record<string, number> = {};
    for (const wrapped of [false, true]) {
      await bundleNotebook({}, spec, "export default 1;", false, async ({ root, config, base, entry, build, write }: any) => {
        const log = join(root, "upstream.log");
        const upstream = require.resolve(base.transformerPath);
        const spy = join(root, "upstream.cjs");
        write(spy, `const fs = require("node:fs"); const worker = require(${JSON.stringify(upstream)}); const threads = require("node:worker_threads"); module.exports = { ...worker, transform(...args) { fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ filename: args[2], main: threads.isMainThread, policy: !!args[0].helperStubs }) + "\\n"); return worker.transform(...args); } };`);
        config.maxWorkers = 2;
        if (wrapped) config.transformer.helperStubs.upstreamTransformerPath = spy;
        else { config.transformerPath = spy; delete config.transformer.helperStubs; }
        // This forbidden scanner token is ordinary app code and must reach the upstream unchanged.
        write(entry, 'export const ordinary = typeof document; export { default } from "./corpus/notebooks/a__b/module.js";');
        times[wrapped ? "wrappedCold" : "unwrappedCold"] = (await build()).ms;
        const cold = readFileSync(log, "utf8").trim().split("\n").map((line: string) => JSON.parse(line));
        const calls = cold.filter((row: any) => row.filename === relative(root, entry));
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({ main: false, policy: wrapped });
        write(log, "");
        times[wrapped ? "wrappedWarm" : "unwrappedWarm"] = (await build()).ms;
        expect(readFileSync(log, "utf8")).toBe("");
      });
    }
    process.stdout.write("FIX5B_BUILD_TIMES " + JSON.stringify(times) + "\n");
  }, 90_000);

  it("uses metro-transform-worker when the previous worker path is undefined", async () => {
    await bundleNotebook({}, spec, "export default 1;", false, async ({ base, corpusDir, build }: any) => {
      base.transformerPath = undefined;
      const config = withHelperStubs(base, { corpusDir });
      expect(config.transformer.helperStubs.upstreamTransformerPath).toBe(require.resolve("metro-transform-worker"));
      expect((await build(config)).code).toContain("default");
    });
  }, 90_000);
});
