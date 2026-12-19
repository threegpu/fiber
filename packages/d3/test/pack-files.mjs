import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("..", import.meta.url)), src = join(root, "src");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
assert.equal(manifest.dependencies?.d3, "^7.9.0", "d3 must be a runtime dependency");
assert.equal(manifest.devDependencies?.d3, undefined, "d3 must not be dev-only");
assert.ok(manifest.dependencies?.["@types/d3"], "consumers need the d3 declarations");
// d3 brings selection and transition; a separate peer copy could split from d3's patch.
for (const name of ["d3-selection", "d3-transition"]) assert.equal(manifest.peerDependencies?.[name], undefined, `${name} must come through d3`);
// No prepack: it would print into the JSON. scripts/verify-pack.mjs checks the built types.
const [pack] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: root, encoding: "utf8" }));
const files = new Set(pack.files.map(({ path }) => path));
const reached = new Set();
function visit(file) {
  if (reached.has(file) || !file.startsWith(src + sep)) return;
  assert.ok(!/\.test\.tsx?$/.test(file), `entry reaches a test: ${file}`);
  reached.add(file);
  if (!/\.[cm]?[jt]sx?$/.test(file)) return;
  const source = readFileSync(file, "utf8");
  assert.ok(!/^import (?!type\b)[^;]*from "d3-(selection|transition)"/m.test(source), `${file} must take selection values from d3`);
  for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
    if (!fileName.startsWith(".")) continue;
    const base = resolve(dirname(file), fileName);
    const target = [base, ...[".ts", ".tsx", ".js", ".mjs"].map((ext) => base + ext), ...["index.ts", "index.tsx", "index.js"].map((name) => join(base, name))]
      .find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
    assert.ok(target, `unresolved relative import ${fileName} in ${file}`);
    visit(target);
  }
}
visit(join(src, "index.ts"));
const required = [...reached].map((file) => relative(root, file).split(sep).join("/"));
required.push("src/fonts/Roboto-msdf.png", "src/fonts/Roboto-Regular.json");
for (const file of required) assert.ok(files.has(file), `pack omits ${file}`);
for (const file of files) assert.ok(!/\.test\.tsx?$/.test(file), `pack includes test ${file}`);
console.log(JSON.stringify({ reachable: reached.size, required: new Set(required).size, packed: files.size, tests: 0 }));
