import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";
// @ts-expect-error plain ESM scripts
import { helperStubsPlugin } from "./vite-helper-stubs.mjs";
const require = createRequire(import.meta.url);
const spec = "/@d3/color-legend.js?v=4&resolutions=9d7cc1d26bcca7c7@358";
const map = { [spec]: "@d3/color-legend" };
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture(name = "corpus") {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "helper-transform-"))); roots.push(root);
  const corpusDir = join(root, name);
  const notebook = join(corpusDir, "notebooks/a__b/module.js");
  mkdirSync(dirname(notebook), { recursive: true }); writeFileSync(notebook, "export default 1;");
  writeFileSync(join(corpusDir, "manifest.json"), JSON.stringify({ notebooks: [{ name: "@a/b" }], helperStubs: map }));
  const upstream = join(root, "upstream.cjs");
  writeFileSync(upstream, `const {createHash}=require("node:crypto"); const calls=[]; module.exports={ calls, transform(...args) {calls.push(args); return { marker: "upstream" };}, getCacheKey(config) {return createHash("sha256").update(JSON.stringify(config)).digest("hex");} };`);
  return { root, corpusDir, notebook, upstream, config: { sentinel: "upstream config", helperStubs: { corpusDir, map, upstreamTransformerPath: upstream } } };
}
const worker = () => require("./metro-helper-transform.cjs");

describe("transform worker policy and delegation", () => {
  it.each(["corpus", "corpus?literal", "corpus#literal"])("scans supplied bytes before upstream effects for %s", (name) => {
    const { root, notebook, upstream, config } = fixture(name);
    expect(() => worker().transform(config, root, notebook, Buffer.from('export default () => document;'), {}))
      .toThrow("notebook scan: @a/b line 1: document");
    expect(require(upstream).calls).toHaveLength(0);
    expect(worker().transform(config, root, notebook, Buffer.from(`export default () => import(${JSON.stringify(spec)});`), {}))
      .toEqual({ marker: "upstream" });
    expect(require(upstream).calls).toHaveLength(1);
  });
  it("T4: passes non-notebook bytes and the complete upstream arguments through once", () => {
    const { root, upstream, config } = fixture();
    const data = Buffer.from("document;");
    data.toString = () => { throw new Error("non-notebook bytes were decoded"); };
    const options = { dev: false }; const filename = "app.js";
    const expected = require(upstream).transform(config, root, filename, data, options);
    require(upstream).calls.length = 0;
    expect(worker().transform(config, root, filename, data, options)).toEqual(expected);
    expect(require(upstream).calls).toEqual([[config, root, filename, data, options]]);
  });
  it("loads the actual Expo chain and custom policy in a Node worker thread", async () => {
    const { corpusDir, notebook } = fixture();
    const appRoot = resolve(__dirname, "../../../../apps/example");
    const config = require("expo/metro-config").getDefaultConfig(appRoot);
    const previous = config.transformerPath;
    const guarded = require("./metro-helper-stubs.cjs").withHelperStubs(config, { corpusDir });
    expect(guarded.transformer.helperStubs.upstreamTransformerPath).toBe(previous);
    const { getTransformOptions, transformVariants, unstable_workerThreads, ...transformerConfig } = guarded.transformer;
    const thread = new Worker(`
      const {parentPort, workerData: d, isMainThread} = require("node:worker_threads");
      const worker = require(d.worker);
      (async () => {
        const options = { dev:false, minify:false, platform:"ios", type:"module", experimentalImportSupport:true, inlineRequires:false, inlinePlatform:true, customTransformOptions:{} };
        const key = worker.getCacheKey(d.config, {projectRoot:d.root});
        const output = await worker.transform(d.config, d.root, d.filename, Buffer.from("export default 1;"), options);
        let refusal;
        try { await worker.transform(d.config, d.root, d.filename, Buffer.from('export default () => document;'), options); } catch(error) { refusal = error.message; }
        parentPort.postMessage({main:isMainThread, policy:!!d.config.helperStubs, key, outputs:output.output.length, refusal});
      })().catch(error => { throw error; });
    `, { eval: true, workerData: { worker: guarded.transformerPath, config: transformerConfig, root: appRoot, filename: relative(appRoot, notebook) } });
    try {
      const result = await new Promise<any>((done, reject) => { thread.once("message", done); thread.once("error", reject); });
      expect(result).toMatchObject({ main: false, policy: true, refusal: "notebook scan: @a/b line 1: document" });
      expect(result.key).toMatch(/^[a-f0-9]{64}$/);
      expect(result.outputs).toBeGreaterThan(0);
    } finally { await thread.terminate(); }
  }, 30_000);
  it("never echoes module text, controls, or an invalid notebook folder", () => {
    const { root, corpusDir, config } = fixture();
    const filename = join(corpusDir, "notebooks/evil\u202e\u001b[31m/module.js");
    const source = 'import "./evil\u202e.js";\nrequire("evil\\n\\u001b[31m");';
    expect(() => worker().transform(config, root, filename, Buffer.from(source), {}))
      .toThrow("notebook scan: <notebook> line 1: <module text>\n<notebook> line 2: <module text>");
  });
  it("the scanner fingerprint hashes policy file bytes and the allowlist declaration", () => {
    const files = ["integrity.mjs", "helper-stubs.mjs", "helper-scan.mjs", "helper-resolve.mjs"];
    const hash = createHash("sha256");
    for (const file of files) hash.update(readFileSync(join(__dirname, file)));
    const declaration = readFileSync(join(__dirname, "loader.mjs"), "utf8").match(/^export const REQUIRE_ALLOWLIST = .*;$/m)?.[0];
    expect(declaration).toBeDefined(); hash.update(declaration!);
    expect(worker().scannerFingerprint()).toBe(hash.digest("hex"));
  });
  it("cache contribution is independent of absolute roots and map insertion order", () => {
    const first = fixture(); const second = fixture();
    expect(first.corpusDir).not.toBe(second.corpusDir);
    const fingerprint = () => "policy-one";
    expect(worker().helperCacheKey(first.config.helperStubs, fingerprint)).toBe(worker().helperCacheKey(second.config.helperStubs, fingerprint));
    expect(worker().getCacheKey(first.config, {}, fingerprint)).toBe(worker().getCacheKey(second.config, {}, fingerprint));
    const keys = [spec, spec.replace("@358", "@359")];
    const forward = { ...first.config.helperStubs, map: Object.fromEntries(keys.map((key) => [key, "@d3/color-legend"])) };
    const reverse = { ...forward, map: Object.fromEntries([...Object.entries(forward.map)].reverse()) };
    expect(worker().helperCacheKey(forward, fingerprint)).toBe(worker().helperCacheKey(reverse, fingerprint));
  });
  it("cache contribution changes with map, scanner fingerprint, and upstream key", () => {
    const { config } = fixture();
    const fingerprint = () => "policy-one";
    const key = worker().getCacheKey(config, {}, fingerprint);
    expect(worker().getCacheKey({ ...config, helperStubs: { ...config.helperStubs, map: {} } }, {}, fingerprint)).not.toBe(key);
    expect(worker().getCacheKey(config, {}, () => "policy-two")).not.toBe(key);
    expect(worker().getCacheKey({ ...config, sentinel: "changed" }, {}, fingerprint)).not.toBe(key);
  });
});

describe("Vite transform policy", () => {
  it("T6: scans notebook ids with suffixes and leaves ordinary ids untouched", () => {
    const { corpusDir, notebook, root } = fixture();
    const plugin = helperStubsPlugin({ corpusDir, map });
    for (const suffix of ["", "?v=1", "#hmr"]) {
      expect(() => plugin.transform('export default () => import("./unmapped.js");', notebook + suffix))
        .toThrow("notebook scan: @a/b line 1: import(");
      expect(plugin.transform("export default 1;", notebook + suffix)).toBeNull();
      expect(plugin.transform(`export default () => import(${JSON.stringify(spec)});`, notebook + suffix)).toBeNull();
    }
    expect(plugin.transform("document;", join(root, "app.js"))).toBeNull();
  });
});
