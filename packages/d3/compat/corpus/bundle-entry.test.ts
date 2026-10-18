import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error plain ESM generation script
import { generateBundle } from "./bundle.mjs";

const hash = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");
const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks(); syncBuiltinESMExports();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture(large = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "corpus-entry-"))); roots.push(root);
  const folder = join(root, "notebooks", "a__b");
  mkdirSync(join(folder, "files"), { recursive: true });
  const module = 'export default function define() {} // →\n';
  writeFileSync(join(folder, "module.js"), module);
  writeFileSync(join(folder, "document.json"), "{}");
  let bytes = Buffer.from(large ? "a".repeat(131073) : "first");
  const file = { name: "data.txt", bytes: bytes.length, sha256: hash(bytes), committed: !large };
  const manifest = { notebooks: [{ name: "@a/b", moduleSha256: hash(module), documentSha256: hash("{}"), files: [file] }] };
  const save = () => writeFileSync(join(root, "manifest.json"), JSON.stringify(manifest));
  const attachment = () => large ? join(root, ".cache", "files", file.sha256) : join(folder, "files", "data.txt");
  const update = (text: string) => {
    bytes = Buffer.from(text); file.bytes = bytes.length; file.sha256 = hash(bytes);
    mkdirSync(dirname(attachment()), { recursive: true }); writeFileSync(attachment(), bytes); save();
  };
  update(bytes.toString());
  return { root, folder, manifest, attachment, update, save, entry: join(root, "notebooks.generated.mjs") };
}
function published(root: string) {
  const entry = readFileSync(join(root, "notebooks.generated.mjs"), "utf8");
  const target = /import\("(\.\/payloads\/([a-f0-9]{16})\.mjs)"\)/.exec(entry);
  expect(target, "entry must contain a literal payload import").not.toBeNull();
  const path = join(root, target![1]);
  const text = readFileSync(path, "utf8");
  expect(hash(text).slice(0, 16), "payload name hashes all emitted bytes").toBe(target![2]);
  const imports = [...text.matchAll(/from "([^"]+)"/g)];
  expect(imports.length).toBeGreaterThan(0);
  for (const [, module] of imports) expect(existsSync(join(dirname(path), module)), "payload imports a complete verified module").toBe(true);
  return { entry, path, text };
}
async function loadEntry(root: string) {
  return import(/* @vite-ignore */ `${pathToFileURL(join(root, "notebooks.generated.mjs")).href}?v=${Math.random()}`);
}

describe("lazy notebook publication", () => {
  it("publishes a JSON-only index whose slugs and glyphs agree with the payload", async () => {
    const f = fixture(); generateBundle(f.root);
    const p = published(f.root);
    expect(p.entry).toMatch(/^export const NOTEBOOK_INDEX = \{.*\};\nexport const loadNotebooks = \(\) => import\("\.\/payloads\/[a-f0-9]{16}\.mjs"\);\n$/);
    const { NOTEBOOK_INDEX, loadNotebooks } = await loadEntry(f.root);
    const { NOTEBOOKS } = await loadNotebooks();
    expect(Object.keys(NOTEBOOK_INDEX)).toEqual(Object.keys(NOTEBOOKS));
    expect(NOTEBOOK_INDEX.a__b).toEqual({ name: NOTEBOOKS.a__b.name, glyphs: NOTEBOOKS.a__b.glyphs });
    expect(NOTEBOOK_INDEX.a__b.glyphs).toEqual(["→"]);
    expect(Buffer.from(NOTEBOOKS.a__b.files.get("data.txt")).toString()).toBe("first");
    expect(readFileSync(join(f.root, "bundle.generated.mjs"), "utf8").replaceAll('"./verified/', '"../verified/')).toBe(p.text);
  });
  it("changes payload identity when only attachment bytes change, retaining old payloads", () => {
    const f = fixture(); generateBundle(f.root); const first = published(f.root);
    const generations = readdirSync(join(f.root, "verified"));
    f.update("other"); generateBundle(f.root); const second = published(f.root);
    expect(first.path).not.toBe(second.path);
    expect(readFileSync(first.path, "utf8")).toBe(first.text);
    expect(readdirSync(join(f.root, "verified"))).toEqual(generations);
  });
  it("changes payload identity when only large-attachment availability changes", async () => {
    const f = fixture(true); generateBundle(f.root); const first = published(f.root);
    const generations = readdirSync(join(f.root, "verified"));
    rmSync(f.attachment()); generateBundle(f.root); const second = published(f.root);
    expect(first.path).not.toBe(second.path);
    expect(readdirSync(join(f.root, "verified"))).toEqual(generations);
    const entry = await loadEntry(f.root); const { NOTEBOOKS } = await entry.loadNotebooks();
    expect(NOTEBOOKS.a__b.missing).toEqual(["data.txt"]);
    expect(NOTEBOOKS.a__b.files.size).toBe(0);
    expect(readFileSync(first.path, "utf8")).toBe(first.text);
  });
  it("keeps the previous usable entry after a crash before entry rename", async () => {
    const f = fixture(); generateBundle(f.root); const first = published(f.root);
    f.update("second");
    let reached = false; const rename = fs.renameSync;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(to) === f.entry) {
        reached = true;
        const staged = readFileSync(from, "utf8");
        const payload = /import\("([^"]+)"\)/.exec(staged)![1];
        expect(readFileSync(join(f.root, payload), "utf8")).toContain('bytes("second")');
        throw new Error("crash before entry rename");
      }
      return rename(from, to);
    }); syncBuiltinESMExports();
    expect(() => generateBundle(f.root)).toThrow("crash before entry rename");
    expect(reached).toBe(true); expect(published(f.root)).toEqual(first);
    const old = await loadEntry(f.root); const { NOTEBOOKS } = await old.loadNotebooks();
    expect(Buffer.from(NOTEBOOKS.a__b.files.get("data.txt")).toString()).toBe("first");
  });
  it("two interleaved publishers only expose complete immutable payloads", async () => {
    const f = fixture(); generateBundle(f.root); const old = published(f.root);
    f.update("outer"); const rename = fs.renameSync; let interleaved = false; let inner: ReturnType<typeof published> | undefined;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(to) === f.entry && !interleaved) {
        interleaved = true;
        const entry = readFileSync(from, "utf8"); const payload = /import\("([^"]+)"\)/.exec(entry)![1];
        expect(readFileSync(join(f.root, payload), "utf8")).toContain('bytes("outer")');
        expect(published(f.root)).toEqual(old);
        f.update("inner"); generateBundle(f.root); inner = published(f.root);
        expect(inner.text).toContain('bytes("inner")');
      }
      return rename(from, to);
    }); syncBuiltinESMExports();
    generateBundle(f.root);
    expect(interleaved).toBe(true); expect(inner).toBeDefined();
    expect(published(f.root).text).toContain('bytes("outer")');
    expect(readFileSync(inner!.path, "utf8")).toBe(inner!.text);
    const current = await loadEntry(f.root); const { NOTEBOOKS } = await current.loadNotebooks();
    expect(Buffer.from(NOTEBOOKS.a__b.files.get("data.txt")).toString()).toBe("outer");
  });
  it("identical publishers overlapping at payload rename expose only complete bytes", () => {
    const f = fixture(); const rename = fs.renameSync; let overlapped = false;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (!overlapped && dirname(String(to)) === join(f.root, "payloads")) {
        overlapped = true;
        expect(existsSync(f.entry)).toBe(false);
        expect(readFileSync(from, "utf8")).toContain('bytes("first")');
        generateBundle(f.root);
        const inner = published(f.root);
        expect(readFileSync(from, "utf8")).toBe(inner.text);
      }
      return rename(from, to);
    }); syncBuiltinESMExports();
    generateBundle(f.root);
    expect(overlapped).toBe(true); published(f.root);
    expect(readdirSync(f.root).filter((name) => name.startsWith(".bundle-"))).toEqual([]);
  });
  it.each(["module", "attachment"])("corrupt %s bytes leave the last usable entry untouched", (kind) => {
    const f = fixture(); generateBundle(f.root); const before = published(f.root);
    writeFileSync(kind === "module" ? join(f.folder, "module.js") : f.attachment(), "corrupt");
    expect(() => generateBundle(f.root)).toThrow(/sha256/);
    expect(published(f.root)).toEqual(before);
  });
  it("rejects attachment bytes changed after verification before publishing either entry", () => {
    const f = fixture(); generateBundle(f.root); const before = published(f.root);
    const read = fs.readFileSync; const open = fs.openSync; let reads = 0;
    const paths = new Map<number, string>();
    vi.spyOn(fs, "openSync").mockImplementation((path, flags, mode) => {
      const fd = open(path, flags, mode); paths.set(fd, String(path)); return fd;
    });
    vi.spyOn(fs, "readFileSync").mockImplementation(((path: any, ...args: any[]) => {
      if ((typeof path === "number" ? paths.get(path) : String(path)) === f.attachment() && ++reads === 2) return Buffer.from("other");
      return (read as any)(path, ...args);
    }) as typeof fs.readFileSync); syncBuiltinESMExports();
    expect(() => generateBundle(f.root)).toThrow(/sha256/);
    expect(reads).toBeGreaterThanOrEqual(2); expect(published(f.root)).toEqual(before);
  });
});
