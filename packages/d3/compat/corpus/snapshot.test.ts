import { afterEach, describe, expect, it, vi } from "vitest";
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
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
    return { name, helpers, moduleSha256: hash(text), documentSha256: hash("{}"), files: [] };
  });
  const manifest = { notebooks };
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
    f.manifest.notebooks[0].helpers = { bad: "@d3/color-legend" }; f.save();
    expect(() => generateBundle(f.root)).toThrow(/helpers/);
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
  it("keeps every published generation and reuses identical generations", () => {
    const f = fixture(); generateBundle(f.root); const first = generation(f.root);
    f.update('export default 2;'); generateBundle(f.root); const second = generation(f.root);
    generateBundle(f.root); expect(generation(f.root)).toBe(second);
    expect(readdirSync(join(f.root, "verified")).sort()).toEqual([first, second].sort());
    f.update('export default 3;'); generateBundle(f.root); const third = generation(f.root);
    expect(readdirSync(join(f.root, "verified")).sort()).toEqual([first, second, third].sort());
  });
});


describe("snapshot publication recovery", () => {
  it("keeps published generations even after a bundle rename fails", () => {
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
    const published = readdirSync(join(f.root, "verified")).sort();
    expect(published).toHaveLength(3);
    expect(published).toEqual(expect.arrayContaining([first, second]));
    vi.restoreAllMocks(); syncBuiltinESMExports();
    f.update('export default 2;'); generateBundle(f.root);
    expect(readdirSync(join(f.root, "verified")).sort()).toEqual(published);
  });
});


// Reentrant gates at the actual rename boundary impose a deterministic schedule without clocks or processes.
describe("concurrent snapshot gates", () => {
  function assertPublished(root: string, id: string, entries: ReturnType<typeof fixture>["manifest"]["notebooks"]) {
    const path = join(root, "verified", id);
    expect(readdirSync(path).sort()).toEqual(entries.map((e) => e.name.slice(1).replaceAll("/", "__")).sort());
    for (const entry of entries) {
      const folder = entry.name.slice(1).replaceAll("/", "__");
      expect(readdirSync(join(path, folder))).toEqual(["module.js"]);
      expect(hash(readFileSync(join(path, folder, "module.js")))).toBe(entry.moduleSha256);
    }
  }
  function assertBundle(root: string, manifests: Map<string, ReturnType<typeof fixture>["manifest"]["notebooks"]>) {
    const paths = imports(readFileSync(join(root, "bundle.generated.mjs"), "utf8"));
    expect(paths.length).toBeGreaterThan(0);
    const ids = [...new Set(paths.map((path) => path.split("/")[2]))];
    expect(ids).toHaveLength(1);
    const entries = manifests.get(ids[0]); expect(entries).toBeDefined();
    expect(paths).toHaveLength(entries!.length);
    assertPublished(root, ids[0], entries!);
    for (const path of paths) {
      const entry = entries!.find((e) => e.name.slice(1).replaceAll("/", "__") === path.split("/")[3]);
      expect(entry).toBeDefined();
      expect(hash(readFileSync(join(root, path)))).toBe(entry!.moduleSha256);
    }
  }
  function assertNoTemps(root: string) {
    expect(readdirSync(root).filter((name) => name.startsWith(".bundle-"))).toEqual([]);
    expect(readdirSync(join(root, "verified")).filter((name) => name.startsWith(".generation-"))).toEqual([]);
  }

  it("S1: a paused publisher can finish after a later gate without losing either generation", () => {
    const f = fixture('export default 1;', {}, ["@a/b", "@a/c"]); generateBundle(f.root);
    const manifests = new Map([[generation(f.root), structuredClone(f.manifest.notebooks)]]);
    f.update('export default 2;');
    const secondManifest = structuredClone(f.manifest.notebooks);
    const rename = fs.renameSync;
    let paused = false; let second = ""; let third = "";
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      rename(from, to);
      if (!paused && dirname(String(to)) === join(f.root, "verified")) {
        paused = true; second = basename(String(to)); manifests.set(second, secondManifest);
        assertPublished(f.root, second, secondManifest);
        f.update('export default 3;'); const thirdManifest = structuredClone(f.manifest.notebooks);
        generateBundle(f.root);
        third = generation(f.root); manifests.set(third, thirdManifest);
        assertBundle(f.root, manifests);
      }
    }); syncBuiltinESMExports();
    generateBundle(f.root);
    expect(paused).toBe(true); expect(second).not.toBe(third);
    expect(generation(f.root)).toBe(second);
    assertBundle(f.root, manifests);
    assertPublished(f.root, second, secondManifest);
    assertPublished(f.root, third, manifests.get(third)!);
    assertNoTemps(f.root);
  });

  it.each(["generation", "bundle"])("S2: identical gates overlap at %s publication and leave no temporary files", (boundary) => {
    const f = fixture('export default 1;', {}, ["@a/b", "@a/c"]);
    const rename = fs.renameSync;
    const sources = { generation: [] as string[], bundle: [] as string[] };
    let paused = false; let winnerFinished = false; let collision: string | undefined;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (dirname(String(to)) !== join(f.root, "verified") && String(to) !== f.bundle) return rename(from, to);
      const kind = dirname(String(to)) === join(f.root, "verified") ? "generation" : "bundle";
      sources[kind].push(String(from));
      if (!paused && kind === boundary) {
        paused = true;
        generateBundle(f.root); winnerFinished = true;
        assertPublished(f.root, generation(f.root), f.manifest.notebooks);
      }
      try { return rename(from, to); }
      catch (error) { collision = (error as NodeJS.ErrnoException).code; throw error; }
    }); syncBuiltinESMExports();
    generateBundle(f.root);
    expect(paused).toBe(true); expect(winnerFinished).toBe(true);
    if (boundary === "generation") {
      expect(["EEXIST", "ENOTEMPTY"]).toContain(collision);
      expect(sources.generation).toHaveLength(2);
      expect(new Set(sources.generation).size).toBe(2);
      for (const path of sources.generation) expect(basename(path)).toMatch(new RegExp(`^\\.generation-${process.pid}-[A-Za-z0-9]+$`));
    }
    expect(sources.bundle).toHaveLength(2);
    expect(new Set(sources.bundle).size).toBe(2);
    for (const path of sources.bundle) expect(basename(path)).toMatch(new RegExp(`^\\.bundle-${process.pid}-[A-Za-z0-9]+\\.mjs$`));
    assertBundle(f.root, new Map([[generation(f.root), f.manifest.notebooks]]));
    assertNoTemps(f.root);
  });

  it("S3: a reader's generation stays byte-identical through five changing gates", () => {
    const f = fixture('export default 1;', {}, ["@a/b", "@a/c"]); generateBundle(f.root);
    const first = generation(f.root); const entries = structuredClone(f.manifest.notebooks);
    const paths = imports(readFileSync(f.bundle, "utf8"));
    expect(paths).toHaveLength(2);
    const held = new Map(paths.map((path) => [path, readFileSync(join(f.root, path))]));
    for (let n = 2; n <= 6; n++) { f.update(`export default ${n};`); generateBundle(f.root); }
    assertPublished(f.root, first, entries);
    for (const [path, bytes] of held) {
      expect(readFileSync(join(f.root, path))).toEqual(bytes);
      expect(hash(readFileSync(join(f.root, path)))).toBe(hash(bytes));
    }
    expect(readdirSync(join(f.root, "verified"))).toHaveLength(6);
  });

  it.each(["extra file", "symlink", "missing file", "changed byte"])("S4: a losing gate refuses a winner with %s", (damage) => {
    const f = fixture('export default 1;', {}, ["@a/b", "@a/c"]);
    const rename = fs.renameSync;
    let paused = false; let collision: string | undefined; let winnerBundle: Buffer | undefined;
    let winner = ""; let damaged = ""; let corruption: Buffer | undefined;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (!paused && dirname(String(to)) === join(f.root, "verified")) {
        paused = true;
        generateBundle(f.root);
        winner = String(to); winnerBundle = readFileSync(f.bundle);
        assertPublished(f.root, basename(winner), f.manifest.notebooks);
        const module = join(winner, "a__b/module.js");
        damaged = damage === "extra file" ? join(winner, "extra.js") : module;
        if (damage === "extra file") writeFileSync(damaged, "extra");
        if (damage === "symlink") { rmSync(module); symlinkSync(f.module, module); }
        if (damage === "missing file") rmSync(module);
        if (damage === "changed byte") { corruption = readFileSync(module); corruption[0] ^= 1; writeFileSync(module, corruption); }
      }
      try { return rename(from, to); }
      catch (error) { collision = (error as NodeJS.ErrnoException).code; throw error; }
    }); syncBuiltinESMExports();
    const refusal = damage === "extra file" ? /^verified generation has unexpected files$/
      : damage === "missing file" ? /^verified notebook is not a plain module directory$/
      : /^@a\/b: verified module\.js does not match its sha256$/;
    expect(() => generateBundle(f.root)).toThrow(refusal);
    expect(paused).toBe(true); expect(["EEXIST", "ENOTEMPTY"]).toContain(collision);
    expect(readFileSync(f.bundle)).toEqual(winnerBundle);
    expect(existsSync(winner)).toBe(true);
    if (damage === "extra file") expect(readFileSync(damaged, "utf8")).toBe("extra");
    if (damage === "symlink") expect(fs.lstatSync(damaged).isSymbolicLink()).toBe(true);
    if (damage === "missing file") expect(existsSync(damaged)).toBe(false);
    if (damage === "changed byte") expect(readFileSync(damaged)).toEqual(corruption);
    assertNoTemps(f.root);
  });
});
