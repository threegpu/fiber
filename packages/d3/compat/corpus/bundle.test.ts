import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as d3 from "d3";
import { describe, expect, it } from "vitest";
import { GpuDocument, GpuElement } from "../../src/gpu-document";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { NOTEBOOKS } from "./bundle.generated.mjs";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { generateBundle, renderBundle as renderVerifiedBundle } from "./bundle.mjs";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { runNotebook } from "./loader.mjs";

const generation = "0123456789abcdef-0123456789abcdef";
const renderBundle = (entries: any[], read: any, module = () => "") => renderVerifiedBundle(entries, read, module, generation);
const here = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(readFileSync(join(here, "manifest.json"), "utf8"));

describe("renderBundle", () => {
  const entry = { name: "@d3/a/2", files: [{ name: "x.csv" }] };
  const read = (_: string, file: string) => (file === "x.csv" ? Buffer.from('a,b\n"1",é\n') : Buffer.from(""));
  const module = (text: string) => (name: string) => Buffer.from(name === "@d3/a/2" ? text : "");

  it("records the non-ASCII characters a notebook's code uses, so an app can pick fonts without guessing", () => {
    const text = renderBundle([entry], read, module('const label = "Unemployment rate (%) \u2192"; // \u2191 arrow in a comment\n'));
    expect(text).toContain('glyphs: ["\u2191","\u2192"]');
  });

  it("records an empty list for plain ASCII code", () => {
    expect(renderBundle([entry], read, module("const a = 1;\n"))).toContain("glyphs: []");
  });

  it("statically imports each module and embeds attachment text, escaped", () => {
    const text = renderBundle([entry], read);
    expect(text).toContain(`from "./verified/${generation}/d3__a__2/module.js"`);
    expect(text).toContain(JSON.stringify('a,b\n"1",é\n'));
    expect(text).toMatch(/GENERATED/);
  });

  it("embeds an attachment that is not UTF-8 text as base64, and keeps text as text", () => {
    const text = renderBundle([entry], (_: string, file: string) => (file === "x.csv" ? Buffer.from([0xff, 0xfe, 0x00]) : Buffer.from("")));
    expect(text).toContain('["x.csv", base64("//4A")],');
    expect(text).not.toContain('["x.csv", bytes(');
  });

  it("gives back exactly the bytes it was given: base64 at every length mod 3; empty, a BOM and text stay text", () => {
    const every = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    const files: Record<string, Buffer> = {
      "all.bin": every,
      "one.bin": Buffer.from([0xff]),
      "two.bin": every.subarray(250, 252),
      "three.bin": every.subarray(0xfd),
      "empty.bin": Buffer.alloc(0),
      "bom.csv": Buffer.from("\ufeffa,b\n"),
      "text.csv": Buffer.from("a,é\n"),
    };
    const dir = mkdtempSync(join(tmpdir(), "corpus-binary-"));
    try {
      mkdirSync(join(dir, "verified", generation, "d3__a__2"), { recursive: true });
      writeFileSync(join(dir, "verified", generation, "d3__a__2", "module.js"), "export default function define() {}\n");
      const e = { name: "@d3/a/2", files: Object.keys(files).map((name) => ({ name })) };
      writeFileSync(join(dir, "bundle.generated.mjs"), renderBundle([e], (_: string, file: string) => files[file]));
      const script = "const { NOTEBOOKS } = await import(process.argv[1]); console.log(JSON.stringify(Object.fromEntries([...NOTEBOOKS.d3__a__2.files].map(([k, v]) => [k, Array.from(v)]))));";
      const r = spawnSync(process.execPath, ["--input-type=module", "-e", script, `file://${join(dir, "bundle.generated.mjs")}`], { encoding: "utf8", timeout: 25_000 });
      expect(r.status, r.stderr).toBe(0);
      expect(JSON.parse(r.stdout)).toEqual(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, [...v]])));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("is deterministic and ordered by name", () => {
    const a = { name: "@d3/b/2", files: [] };
    expect(renderBundle([a, entry], read)).toBe(renderBundle([entry, a], read));
  });
});

const inGit = spawnSync("git", ["-C", here, "rev-parse", "--is-inside-work-tree"], { encoding: "utf8" }).status === 0;

describe("the generated bundle", () => {
  it("guard: this tested revision tracks no verified snapshots; it cannot prevent a later checkout", () => {
    const tracked = spawnSync("git", ["-C", here, "ls-files", "--", "verified"], { encoding: "utf8" });
    expect(tracked.status, tracked.stderr).toBe(0);
    expect(tracked.stdout).toBe("");
  });

  it.skipIf(!inGit)("is git-ignored and not tracked: it holds large files from the local store, so it differs per machine", () => {
    const tracked = spawnSync("git", ["-C", here, "ls-files", "--", "bundle.generated.mjs"], { encoding: "utf8" });
    expect(tracked.stdout).toBe("");
    const ignored = spawnSync("git", ["-C", here, "check-ignore", "-q", "bundle.generated.mjs"]);
    expect(ignored.status).toBe(0);
  });

  it("has every vendored notebook, with its module and its files", () => {
    expect(Object.keys(NOTEBOOKS).sort()).toEqual(manifest.notebooks.map((n: { name: string }) => n.name.replace(/^@/, "").replace(/\//g, "__")).sort());
    for (const n of manifest.notebooks) {
      const slug = n.name.replace(/^@/, "").replace(/\//g, "__");
      expect(typeof NOTEBOOKS[slug].define, slug).toBe("function");
      // Every listed file is either bundled or reported missing, never silently dropped.
      expect([...NOTEBOOKS[slug].files.keys(), ...NOTEBOOKS[slug].missing].sort(), slug).toEqual(n.files.map((f: { name: string }) => f.name).sort());
    }
  });

  it("knows which vendored notebooks use the arrow glyph the default font lacks", () => {
    const withArrow = Object.entries(NOTEBOOKS as Record<string, { glyphs: string[] }>).filter(([, b]) => b.glyphs.includes("\u2192")).map(([slug]) => slug).sort();
    // The source of truth is the vendored code itself, not the bundle's own record of it.
    const inCode = Object.keys(NOTEBOOKS).filter((slug) => readFileSync(join(here, "notebooks", slug, "module.js"), "utf8").includes("\u2192")).sort();
    expect(withArrow).toEqual(inCode);
    expect(withArrow).toEqual(expect.arrayContaining(["d3__histogram__2", "d3__scatterplot__2"]));
  });

  it("runs a bundled notebook the same way as the files on disk", async () => {
    const { define, files } = NOTEBOOKS["d3__bar-chart__2"];
    const run = await runNotebook({ define, document: new GpuDocument(), d3, files, observe: ["chart"] });
    expect(run.errors.size).toBe(0);
    expect((run.values.get("chart") as GpuElement).querySelectorAll("rect")).toHaveLength(26);
    run.dispose();
  });
});

// Three child node processes plus a bundle run: over 5 s on a loaded machine. spawnSync blocks, so vitest's own
// timeout cannot interrupt a hung child; the per-spawn timeout turns a hang into a failed assertion.
const CHILD_TIMEOUT_MS = 25_000;

describe("bundle generation", () => {
  it("rejects a changed module before overwriting the existing bundle", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "corpus-bundle-")));
    try {
      for (const file of ["bundle.mjs", "ingest.mjs", "integrity.mjs", "helper-stubs.mjs", "helper-map.mjs", "helper-policy.mjs", "loader.mjs", "helper-stub-count.mjs", "verify.mjs", "manifest.json", "notebooks"]) {
        cpSync(join(here, file), join(dir, file), { recursive: true });
      }
      // integrity.mjs parses with acorn; the copy finds the package's acorn the way the original does.
      mkdirSync(join(dir, "node_modules/@observablehq"), { recursive: true });
      const require = createRequire(import.meta.url);
      symlinkSync(dirname(require.resolve("acorn/package.json")), join(dir, "node_modules/acorn"), "dir");
      symlinkSync(dirname(dirname(require.resolve("@observablehq/runtime"))), join(dir, "node_modules/@observablehq/runtime"), "dir");
      const generated = join(dir, "bundle.generated.mjs");
      // The copy has no .cache store, so its bundle differs from the real one: make it here, then regenerate.
      const first = spawnSync(process.execPath, [join(dir, "bundle.mjs")], { encoding: "utf8", timeout: CHILD_TIMEOUT_MS });
      expect(first.status, first.stderr).toBe(0);
      const original = readFileSync(generated);
      const clean = spawnSync(process.execPath, [join(dir, "bundle.mjs")], { encoding: "utf8", timeout: CHILD_TIMEOUT_MS });
      expect(clean.status, clean.stderr).toBe(0);
      expect(clean.stdout).toBe(`bundle.generated.mjs: ${manifest.notebooks.length} notebooks, ${original.toString("utf8").length} bytes\n`);
      expect(readFileSync(generated)).toEqual(original);

      const name = manifest.notebooks[0].name;
      const modulePath = join(dir, "notebooks", name.replace(/^@/, "").replace(/\//g, "__"), "module.js");
      const module = readFileSync(modulePath);
      const space = module.indexOf(0x20);
      expect(space).toBeGreaterThanOrEqual(0);
      module[space] = 0x09; // One space becomes a tab; the module remains valid JavaScript.
      writeFileSync(modulePath, module);
      const existing = Buffer.concat([original, Buffer.from("// existing bundle must survive\n")]);
      writeFileSync(generated, existing);

      const result = spawnSync(process.execPath, [join(dir, "bundle.mjs")], { encoding: "utf8", timeout: CHILD_TIMEOUT_MS });
      expect(result.error).toBeUndefined();
      expect.soft(result.status).toBe(1);
      expect.soft(result.stderr).toContain(`${name}: module.js does not match its sha256`);
      expect.soft(readFileSync(generated).equals(existing)).toBe(true);

      expect(() => generateBundle(dir)).toThrow(`${name}: module.js does not match its sha256`);
      expect(readFileSync(generated)).toEqual(existing);

      const verify = spawnSync(process.execPath, [join(dir, "verify.mjs")], { encoding: "utf8", timeout: CHILD_TIMEOUT_MS });
      expect(verify.status).toBe(1);
      expect(verify.stderr).toContain(`${name}: module.js does not match its sha256`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 90_000);
});
