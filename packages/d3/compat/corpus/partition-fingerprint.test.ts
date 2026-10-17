import { deepStrictEqual } from "node:assert";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "acorn";
import { describe, expect, it } from "vitest";
// @ts-expect-error standalone script
import * as partition from "./partition.mjs";

const here = dirname(fileURLToPath(import.meta.url));

// Independent of the production input list: a new local import must invalidate this check.
function importedFiles(root: string): string[] {
  const visited = new Set<string>();
  function visit(file: string) {
    if (visited.has(file)) return;
    visited.add(file);
    const ast = parse(readFileSync(file, "utf8"), { ecmaVersion: "latest", sourceType: "module" });
    for (const node of ast.body) {
      const source = "source" in node ? node.source?.value : undefined;
      if (typeof source === "string" && source.startsWith(".")) visit(resolve(dirname(file), source));
    }
  }
  visit(join(root, "partition.mjs"));
  visit(join(root, "runner-profile.mjs"));
  return [...visited].map(file => relative(root, file)).sort();
}

describe("analyser fingerprint local import graph", () => {
  it("fingerprints exactly the transitive local static import graph", () => {
    expect(partition.FINGERPRINT_FILES).toEqual(importedFiles(here));
  });

  it("rejects a new local import in a temporary source copy", () => {
    const root = mkdtempSync("/tmp/p2b-fingerprint-");
    const files = importedFiles(here);
    try {
      for (const file of files) writeFileSync(join(root, file), readFileSync(join(here, file)));
      deepStrictEqual(importedFiles(root), partition.FINGERPRINT_FILES);
      writeFileSync(join(root, "fingerprint-bogus.mjs"), "export const bogus = true;\n");
      writeFileSync(join(root, "partition.mjs"), readFileSync(join(root, "partition.mjs"), "utf8") + '\nimport "./fingerprint-bogus.mjs";\n');
      expect(importedFiles(root)).toContain("fingerprint-bogus.mjs");
      expect(() => deepStrictEqual(importedFiles(root), partition.FINGERPRINT_FILES)).toThrow(/fingerprint-bogus/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("invalidates when helper policy or parser source bytes change", () => {
    const original = readFileSync(join(here, "helper-stubs.mjs"));
    const baseline = partition.fingerprintAnalyser();
    expect(partition.fingerprintAnalyser({ localModuleBytes: { "helper-stubs.mjs": original } })).toBe(baseline);
    expect(partition.fingerprintAnalyser({ localModuleBytes: { "helper-stubs.mjs": Buffer.concat([original, Buffer.from("\n// changed helper source\n")]) } })).not.toBe(baseline);
  });

  it("invalidates independently for every local dependency", () => {
    const baseline = partition.fingerprintAnalyser();
    for (const file of importedFiles(here)) {
      const bytes = Buffer.concat([readFileSync(join(here, file)), Buffer.from("\n// changed source\n")]);
      expect(partition.fingerprintAnalyser({ localModuleBytes: { [file]: bytes } }), file).not.toBe(baseline);
    }
  });
});
