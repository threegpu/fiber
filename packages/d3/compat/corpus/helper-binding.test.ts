import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error plain ESM scripts
import { helperCandidates, scanModule, sha256 } from "./integrity.mjs";
// @ts-expect-error plain ESM scripts
import { ingestNotebook } from "./ingest.mjs";
// @ts-expect-error plain ESM scripts
import { loadHelperPolicy } from "./helper-map.mjs";
// @ts-expect-error plain ESM scripts
import { helperPolicyHash } from "./helper-policy.mjs";
// @ts-expect-error plain ESM scripts
import { resolveHelperImport } from "./helper-resolve.mjs";
// @ts-expect-error plain ESM scripts
import { generateBundle } from "./bundle.mjs";

const spec = "/@d3/color-legend.js?v=4&resolutions=9d7cc1d26bcca7c7@358";
const map = { [spec]: "@d3/color-legend" };
const source = `export default () => import(${JSON.stringify(spec)});`;
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
async function ingest(text: string) {
  const requests: string[] = [];
  const result = await ingestNotebook("@a/b", { get: async (url: string) => {
    requests.push(url);
    return { status: 200, body: Buffer.from(requests.length === 1 ? JSON.stringify({ license: "isc", version: 1, files: [{ name: "data.csv", url: "https://static.observableusercontent.com/files/abc" }] }) : requests.length === 2 ? text : "data") };
  } });
  return { result, requests };
}
function corpus() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "helper-binding-"))); roots.push(root);
  mkdirSync(join(root, "verified"));
  const notebooks = ["@a/b", "@a/c"].map((name) => {
    const folder = name.slice(1).replaceAll("/", "__");
    mkdirSync(join(root, "notebooks", folder), { recursive: true });
    writeFileSync(join(root, "notebooks", folder, "document.json"), "{}");
    writeFileSync(join(root, "notebooks", folder, "module.js"), source);
    return { name, helpers: name === "@a/b" ? map : {}, files: [], documentSha256: sha256("{}"), moduleSha256: sha256(source) };
  });
  const manifest = { notebooks };
  const save = () => writeFileSync(join(root, "manifest.json"), JSON.stringify(manifest)); save();
  return { root, manifest, save };
}

describe("per-notebook helper binding", () => {
  it("ingests the reviewed literal and binds its exact bytes before fetching attachments", async () => {
    const { result, requests } = await ingest(source);
    expect(result.rejected).toBeUndefined();
    expect(result.entry.helpers).toEqual(map);
    expect(result.entry.moduleSha256).toBe(sha256(source));
    expect(requests).toHaveLength(3);
    const changed = source.replace("@358", "@359");
    expect(scanModule(source, [], result.entry.helpers)).toEqual([]);
    expect(scanModule(changed, [], result.entry.helpers)).toEqual([{ token: "import(", line: 1 }]);
    expect((await ingest(changed)).result.entry.helpers).toEqual({ [spec.replace("@358", "@359")]: "@d3/color-legend" });
  });
  it.each([
    ["document", "document;"], ["unlisted import", 'import("./other.js");'],
    ["static import", 'import x from "./other.js";'],
    ["escaped literal", `import("${spec.replace("color", "co\\u006cor")}");`],
    ["lookalike", `import("${spec.replace("@d3", "@d3x")}");`],
    ["unreviewed helper", `import("${spec.replace("color-legend", "other")}");`],
    ["extra query", `import("${spec}&extra=1");`],
  ])("rescans and refuses a reviewed import mixed with %s", async (_label, bad) => {
    const { result, requests } = await ingest(`${source}\n${bad}`);
    expect(result.rejected).toEqual(expect.stringMatching(/^module\.js:/));
    expect(result.imports).toContain("@d3/color-legend");
    expect(result.entry).toBeUndefined();
    expect(requests).toHaveLength(2);
  });
  it("omits helpers on a clean module", async () => {
    const { result } = await ingest("export default 1;");
    expect(result.entry).toBeDefined(); expect(result.entry).not.toHaveProperty("helpers");
  });
  it("derives only reviewed plain literal candidates", () => {
    expect(helperCandidates(source)).toEqual(map);
    expect(helperCandidates(source.replace("color-legend", "other"))).toEqual({});
    expect(helperCandidates(source.replace("color", "co\\u006cor"))).toEqual({});
    expect(helperCandidates("not JavaScript!")).toEqual({});
  });
  it("validates and freezes each folder map", () => {
    const policy = loadHelperPolicy({ notebooks: [{ name: "@a/b", helpers: map }, { name: "@a/c" }] });
    expect(Object.getPrototypeOf(policy)).toBeNull(); expect(Object.isFrozen(policy)).toBe(true);
    expect(policy.a__b).toEqual(map); expect(policy.a__c).toEqual({});
    for (const value of Object.values(policy)) { expect(Object.getPrototypeOf(value)).toBeNull(); expect(Object.isFrozen(value)).toBe(true); }
  });
  it("refuses the old top-level field, including an empty map", () => {
    expect(() => loadHelperPolicy({ notebooks: [], helperStubs: {} })).toThrow(/helperStubs/);
  });
  it("refuses duplicate folders", () => {
    expect(() => loadHelperPolicy({ notebooks: [{ name: "@a/b" }, { name: "@a/b", helpers: map }] })).toThrow(/duplicate/);
  });
  it.each([null, [], 1, { [spec]: 1 }, { [spec]: "@d3/other" }, Object.create({ [spec]: "@d3/color-legend" })])("refuses malformed helpers %j", (helpers) => {
    expect(() => loadHelperPolicy({ notebooks: [{ name: "@a/b", helpers }] })).toThrow(/helpers/);
  });
  it("refuses invalid notebook names", () => {
    expect(() => loadHelperPolicy({ notebooks: [{ name: "../outside" }] })).toThrow(/notebook name/);
  });
  it("the gate cannot borrow another notebook's helper mapping", () => {
    const f = corpus();
    expect(() => generateBundle(f.root)).toThrow("@a/c line 1: import(");
    f.manifest.notebooks[1].helpers = map; f.save();
    expect(() => generateBundle(f.root)).not.toThrow();
  });
  it.each(["notebooks", "verified"])("resolver cannot borrow another notebook's map in %s, including aliases", (kind) => {
    const f = corpus(); const policy = loadHelperPolicy(f.manifest); const policyHash = helperPolicyHash(policy);
    const parent = kind === "notebooks" ? join(f.root, kind) : join(f.root, kind, `${policyHash}-0123456789abcdef`);
    mkdirSync(join(parent, "a__b"), { recursive: true }); mkdirSync(join(parent, "a__c"), { recursive: true });
    const resolve = (folder: string) => resolveHelperImport({ specifier: spec, importer: join(parent, folder, "module.js"), policy, policyHash, corpusDir: f.root });
    expect(resolve("a__b")).toEqual({ stub: expect.stringMatching(/\/helper-stub\.mjs$/) });
    expect(resolve("a__c")).toHaveProperty("error");
    expect(resolve("unknown")).toHaveProperty("error");
    writeFileSync(join(parent, "a__b/target.js"), "export default 1;");
    symlinkSync(join(parent, "a__b/target.js"), join(parent, "a__c/alias.js"));
    expect(resolveHelperImport({ specifier: spec, importer: join(parent, "a__c/alias.js"), policy, policyHash, corpusDir: f.root })).toHaveProperty("error");
    for (const specifier of [spec, "metro-runtime/src/modules/asyncRequire", "expo/internal/async-require-module"]) {
      for (const importer of [join(parent, "module.js"), join(parent, "unknown/module.js")]) {
        expect(resolveHelperImport({ specifier, importer, policy, policyHash, corpusDir: f.root, allowBundlerInjected: true })).toHaveProperty("error");
      }
    }
  });
  it("policy part changes with one notebook's map but ignores unrelated metadata and ordering", () => {
    const f = corpus(); f.manifest.notebooks[1].helpers = map; f.save(); generateBundle(f.root);
    const generation = () => readFileSync(join(f.root, "bundle.generated.mjs"), "utf8").match(/verified\/([a-f0-9]+)-/)![1];
    const before = generation();
    const hash = helperPolicyHash(loadHelperPolicy(f.manifest)); expect(before).toBe(hash);
    const metadata = { ...f.manifest, title: "unrelated", notebooks: [...f.manifest.notebooks].reverse() };
    expect(helperPolicyHash(loadHelperPolicy(metadata))).toBe(hash);
    f.manifest.notebooks[0].helpers = { ...map, [spec.replace("@358", "@359")]: "@d3/color-legend" }; f.save(); generateBundle(f.root);
    expect(generation()).not.toBe(before);
  });
});
