// `threegpu` is a thin alias: `import { Canvas } from "threegpu"` is @threegpu/fiber.
// Every entry is a one-line re-export, so both names share one module instance.
// When fiber gains an entry, run `node packages/threegpu/generate.mjs`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const read = (rel, base = new URL("./", import.meta.url)) => readFileSync(new URL(rel, base), "utf8");
const alias = JSON.parse(read("package.json"));
const fiber = JSON.parse(read("package.json", new URL("../fiber/", import.meta.url)));
// Fiber internals: reached only by @threegpu/d3 and by fiber's own Metro helper.
const NOT_ALIASED = ["./internal/text", "./three-compat"];
const filesOf = target => (typeof target === "string" ? [target] : [target.types, target.default]);

test("exposes every public fiber entry and nothing else", () => {
  const expected = Object.keys(fiber.exports).filter(key => !NOT_ALIASED.includes(key));
  assert.deepEqual(Object.keys(alias.exports).sort(), expected.sort());
});

test("each entry only re-exports the same fiber entry", () => {
  for (const [entry, target] of Object.entries(alias.exports)) {
    const spec = entry === "." ? "@threegpu/fiber" : `@threegpu/fiber/${entry.slice(2)}`;
    for (const file of filesOf(target)) {
      const body = read(file).replace(/^\/\/.*\n/gm, "").trim();
      const expected = file === "./metro.js" ? `module.exports = require("${spec}");` : `export * from "${spec}";`;
      assert.equal(body, expected, file);
    }
  }
});

test("threegpu/metro is fiber's withThreeFiber", () => {
  const require = createRequire(import.meta.url);
  const { withThreeFiber } = require("threegpu/metro");
  assert.equal(typeof withThreeFiber, "function");
  assert.equal(withThreeFiber, require("@threegpu/fiber/metro").withThreeFiber);
});

test("ships every file its exports name, and the license", () => {
  const files = new Set(alias.files);
  for (const target of Object.values(alias.exports)) for (const file of filesOf(target)) assert.ok(files.has(file.slice(2)), file);
  assert.ok(files.has("LICENSE"));
  assert.deepEqual(alias.dependencies, { "@threegpu/fiber": "workspace:*" });
});
