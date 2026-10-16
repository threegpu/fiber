import { afterEach, describe, expect, it, vi } from "vitest";
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
// @ts-expect-error plain ESM scripts
import { generateBundle } from "./bundle.mjs";

const spec = "/@d3/color-legend.js?v=4&resolutions=9d7cc1d26bcca7c7@358";
const map = { [spec]: "@d3/color-legend" };
const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); syncBuiltinESMExports(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture(text = 'export default "ORIGINAL_VERIFIED_NOTEBOOK";', helpers = {}, names = ["@a/b"]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "corpus-snapshot-"))); roots.push(root);
  const notebooks = names.map((name) => {
    const folder = name.slice(1).replaceAll("/", "__");
    mkdirSync(join(root, "notebooks", folder), { recursive: true });
    writeFileSync(join(root, "notebooks", folder, "module.js"), text);
    writeFileSync(join(root, "notebooks", folder, "document.json"), "{}");
    return { name, moduleSha256: hash(text), documentSha256: hash("{}"), files: [] };
  });
  const manifest = { notebooks, helperStubs: helpers };
  const save = () => writeFileSync(join(root, "manifest.json"), JSON.stringify(manifest)); save();
  const module = join(root, "notebooks/a__b/module.js");
  const bundle = join(root, "bundle.generated.mjs");
  const update = (next: string) => { writeFileSync(module, next); manifest.notebooks[0].moduleSha256 = hash(next); save(); };
  return { root, module, bundle, manifest, save, update };
}
function imports(bundle: string) { return [...bundle.matchAll(/from "(\.\/verified\/[^"\n]+\/module\.js)"/g)].map((m) => m[1]); }
function generation(root: string) {
  const paths = imports(readFileSync(join(root, "bundle.generated.mjs"), "utf8"));
  expect(paths.length).toBeGreaterThan(0);
  return paths[0].split("/")[2];
}

describe("verified snapshot gate", () => {
  it("refuses pinned bad bytes and scans the hashed buffer without a second module read", () => {
    const bad = 'export default async () => { try { await import("./unmapped.js"); } catch {} };';
    const f = fixture(bad);
    let reads = 0;
    const readModule = vi.fn(() => ({ bytes: Buffer.from(++reads === 1 ? bad : 'export default 1;') }));
    expect(() => generateBundle(f.root, { readModule })).toThrow("@a/b line 1: import(");
    expect(readModule).toHaveBeenCalledTimes(1);
    expect(existsSync(f.bundle)).toBe(false);
  });
  it("uses the validated map for the exact helper and refuses a malformed map", () => {
    const f = fixture(`export default () => import(${JSON.stringify(spec)});`, map);
    expect(() => generateBundle(f.root)).not.toThrow();
    expect(imports(readFileSync(f.bundle, "utf8"))).toHaveLength(1);
    f.manifest.helperStubs = { bad: "@d3/color-legend" }; f.save();
    expect(() => generateBundle(f.root)).toThrow(/helperStubs/);
  });
  it("hides module text and controls in scan errors", () => {
    const f = fixture('import "./evil\u202e.js";\nrequire("evil\\n\\u001b[31m");');
    expect(() => generateBundle(f.root)).toThrow("@a/b line 1: <module text>\n@a/b line 2: <module text>");
  });
  it("publishes exact verified bytes; later live edits never change imported bytes", () => {
    const f = fixture(); const original = readFileSync(f.module);
    generateBundle(f.root);
    const bundle = readFileSync(f.bundle, "utf8");
    const paths = imports(bundle); expect(paths).toHaveLength(1);
    expect(bundle).not.toContain('"./notebooks/');
    expect(paths[0]).toMatch(/^\.\/verified\/[a-f0-9]{16}-[a-f0-9]{16}\/a__b\/module\.js$/);
    writeFileSync(f.module, 'export default () => import("./unmapped.js");');
    expect(readFileSync(join(f.root, paths[0]))).toEqual(original);
    expect(() => generateBundle(f.root)).toThrow(/sha256/);
    expect(readFileSync(f.bundle, "utf8")).toBe(bundle);
    expect(readFileSync(join(f.root, paths[0]))).toEqual(original);
  });
  it("a scan failure leaves the previous bundle and generation byte-identical", () => {
    const f = fixture(); generateBundle(f.root);
    const oldBundle = readFileSync(f.bundle); const oldPath = join(f.root, imports(oldBundle.toString())[0]);
    const oldModule = readFileSync(oldPath); const oldGeneration = generation(f.root);
    f.update('export default () => import("./unmapped.js");');
    expect(() => generateBundle(f.root)).toThrow("@a/b line 1: import(");
    expect(readFileSync(f.bundle)).toEqual(oldBundle); expect(readFileSync(oldPath)).toEqual(oldModule);
    expect(readdirSync(join(f.root, "verified"))).toEqual([oldGeneration]);
  });
  it("interrupted generation rename leaves no partial generation and never publishes the bundle first", () => {
    const f = fixture(); generateBundle(f.root); const oldBundle = readFileSync(f.bundle); const oldGeneration = generation(f.root);
    f.update('export default "NEW_VERIFIED_NOTEBOOK";');
    const rename = fs.renameSync;
    const reached: string[] = [];
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (dirname(String(to)) === join(f.root, "verified")) {
        reached.push(String(to));
        expect(readFileSync(join(String(from), "a__b/module.js"), "utf8")).toContain("NEW_VERIFIED_NOTEBOOK");
        expect(readFileSync(f.bundle)).toEqual(oldBundle);
        expect(existsSync(to)).toBe(false);
        throw new Error("interrupted before generation rename");
      }
      return rename(from, to);
    }); syncBuiltinESMExports();
    expect(() => generateBundle(f.root)).toThrow("interrupted before generation rename");
    expect(reached).toHaveLength(1);
    expect(readFileSync(f.bundle)).toEqual(oldBundle);
    expect(readdirSync(join(f.root, "verified"))).toEqual([oldGeneration]);
  });
  it("rehashes an existing generation and fails closed on a changed snapshot", () => {
    const f = fixture(); generateBundle(f.root);
    const oldBundle = readFileSync(f.bundle); const path = join(f.root, imports(oldBundle.toString())[0]);
    writeFileSync(path, 'export default "TAMPERED";');
    expect(() => generateBundle(f.root)).toThrow(/verified.*sha256/);
    expect(readFileSync(f.bundle)).toEqual(oldBundle);
    expect(readFileSync(path, "utf8")).toContain("TAMPERED");
  });
  it("identical bytes preserve notebook identity in paths and content hashes", () => {
    const f = fixture('export default 1;', {}, ["@a/b", "@a/c"]); generateBundle(f.root);
    const paths = imports(readFileSync(f.bundle, "utf8"));
    expect(paths).toHaveLength(2); expect(new Set(paths).size).toBe(2);
    expect(paths.map((p) => p.split("/")[3])).toEqual(["a__b", "a__c"]);
    expect(readFileSync(join(f.root, paths[0]))).toEqual(readFileSync(join(f.root, paths[1])));
    const other = fixture('export default 1;', {}, ["@a/b", "@a/d"]); generateBundle(other.root);
    expect(generation(other.root).split("-")[1]).not.toBe(generation(f.root).split("-")[1]);
  });
  it("keeps current and previous generations and reuses identical generations", () => {
    const f = fixture(); generateBundle(f.root); const first = generation(f.root);
    f.update('export default 2;'); generateBundle(f.root); const second = generation(f.root);
    generateBundle(f.root); expect(generation(f.root)).toBe(second);
    expect(readdirSync(join(f.root, "verified")).sort()).toEqual([first, second].sort());
    f.update('export default 3;'); generateBundle(f.root); const third = generation(f.root);
    expect(readdirSync(join(f.root, "verified")).sort()).toEqual([second, third].sort());
  });
});


describe("snapshot publication recovery", () => {
  it("keeps only current and previous even after a bundle rename fails", () => {
    const f = fixture(); generateBundle(f.root); const first = generation(f.root);
    f.update('export default 2;'); generateBundle(f.root); const second = generation(f.root);
    f.update('export default 3;');
    const rename = fs.renameSync;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(to) === f.bundle) throw new Error("bundle rename interrupted");
      return rename(from, to);
    }); syncBuiltinESMExports();
    expect(() => generateBundle(f.root)).toThrow("bundle rename interrupted");
    expect(generation(f.root)).toBe(second);
    expect(readdirSync(join(f.root, "verified"))).toHaveLength(3);
    vi.restoreAllMocks(); syncBuiltinESMExports();
    f.update('export default 2;'); generateBundle(f.root);
    expect(readdirSync(join(f.root, "verified")).sort()).toEqual([first, second].sort());
  });
});
