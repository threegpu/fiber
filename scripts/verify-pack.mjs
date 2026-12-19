// Verifies that all publishable packages build and pack cleanly for npm:
// - no workspace:* specifiers remain in packed package.json
// - no test files are included
// - README.md and LICENSE are present
// - main / module / types / react-native / exports targets resolve to packed files
// - an export map swapped in at pack time (publishConfig.exports) differs from the source one only in its types,
//   and those are declaration files
// - built types import only packages whose types an installer gets: a peer, or a dependency that brings them
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(fileURLToPath(new URL("..", import.meta.url)));
const packages = [
  { name: "@threegpu/fiber", dir: "packages/fiber" },
  { name: "@threegpu/d3", dir: "packages/d3" },
  { name: "@threegpu/decoders", dir: "packages/decoders" },
];

const dest = mkdtempSync(join(tmpdir(), "threegpu-verify-pack-"));
const summary = [];

function normalizeEntry(target) {
  return target.replace(/^\.\//, "");
}

function collectExportTargets(value, out = []) {
  if (typeof value === "string") {
    out.push(value);
  } else if (value && typeof value === "object") {
    for (const v of Object.values(value)) collectExportTargets(v, out);
  }
  return out;
}

function entryExists(files, target, extensions) {
  const clean = normalizeEntry(target);
  if (files.has(`package/${clean}`)) return true;
  for (const ext of extensions) {
    if (files.has(`package/${clean}${ext}`)) return true;
    if (files.has(`package/${clean}/index${ext}`)) return true;
  }
  return false;
}

try {
  const versions = new Set();
  for (const pkg of packages) {
    const pkgDir = join(repo, pkg.dir);
    const tgzLine = execFileSync("pnpm", ["pack", "--pack-destination", dest], {
      cwd: pkgDir,
      encoding: "utf8",
    })
      .trim()
      .split(/\r?\n/)
      .pop();
    assert.ok(tgzLine && tgzLine.endsWith(".tgz"), `pnpm pack did not output a .tgz path for ${pkg.name}: ${tgzLine}`);
    const tgzPath = resolve(pkgDir, tgzLine);
    const bytes = statSync(tgzPath).size;

    const listOutput = execFileSync("tar", ["-tzf", tgzPath], { encoding: "utf8" }).trim();
    const files = new Set(listOutput.split(/\r?\n/));

    const manifestRaw = execFileSync("tar", ["-xOf", tgzPath, "package/package.json"], { encoding: "utf8" });
    const manifest = JSON.parse(manifestRaw);

    assert.equal(manifest.name, pkg.name, `packed name mismatch for ${pkg.dir}`);
    assert.ok(manifest.version && manifest.version !== "0.0.0", `${pkg.name} has invalid release version: ${manifest.version}`);
    versions.add(manifest.version);

    for (const section of ["dependencies", "peerDependencies", "optionalDependencies"]) {
      for (const [dep, spec] of Object.entries(manifest[section] ?? {})) {
        assert.ok(
          typeof spec === "string" && !spec.startsWith("workspace:"),
          `${pkg.name} packed ${section}.${dep} leaked workspace specifier: ${spec}`,
        );
      }
    }

    assert.ok(files.has("package/README.md"), `${pkg.name} tarball is missing README.md`);
    assert.ok(files.has("package/LICENSE"), `${pkg.name} tarball is missing LICENSE`);

    for (const file of files) {
      assert.ok(
        !/\.(test|spec)\.[cm]?[jt]sx?$/.test(file),
        `${pkg.name} tarball includes test file: ${file}`,
      );
    }

    if (manifest.main) {
      assert.ok(entryExists(files, manifest.main, [".js", ".cjs", ".mjs", ".ts", ".tsx"]), `${pkg.name} missing main target: ${manifest.main}`);
    }
    if (manifest.module) {
      assert.ok(entryExists(files, manifest.module, [".js", ".mjs", ".ts", ".tsx"]), `${pkg.name} missing module target: ${manifest.module}`);
    }
    if (manifest.types) {
      assert.ok(entryExists(files, manifest.types, [".d.ts", ".ts", ".tsx"]), `${pkg.name} missing types target: ${manifest.types}`);
    }
    if (manifest["react-native"]) {
      assert.ok(entryExists(files, manifest["react-native"], [".ts", ".tsx", ".js"]), `${pkg.name} missing react-native target: ${manifest["react-native"]}`);
    }
    for (const target of collectExportTargets(manifest.exports)) {
      assert.ok(entryExists(files, target, []), `${pkg.name} missing exports target: ${target}`);
    }

    const source = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
    if (source.publishConfig?.exports) {
      const runtime = (map) => Object.fromEntries(Object.entries(map).map(([key, value]) => {
        if (typeof value === "string") return [key, value];
        const { types: _types, ...rest } = value;
        return [key, Object.keys(rest).length === 1 && rest.default ? rest.default : rest];
      }));
      assert.deepEqual(runtime(source.publishConfig.exports), runtime(source.exports), `${pkg.name} publishConfig.exports does not match exports`);
      for (const [key, value] of Object.entries(manifest.exports)) {
        if (value.types) assert.match(value.types, /\.d\.m?ts$/, `${pkg.name} ${key} publishes TypeScript source as its types: ${value.types}`);
      }
      // Otherwise a strict install (pnpm) cannot find them, and the type silently becomes `any`.
      const declarations = execFileSync("tar", ["-xOf", tgzPath, "package/types"], { encoding: "utf8", maxBuffer: 1 << 26 });
      const imported = new Set([...declarations.matchAll(/(?:from |import\()["']((?:@[\w.-]+\/)?[a-z0-9][\w.-]*)(?:\/[^"'\n]*)?["']/g)].map((match) => match[1]));
      for (const name of imported) {
        // Doc comments show imports of the package itself.
        if (name === pkg.name || manifest.peerDependencies?.[name]) continue;
        assert.ok(manifest.dependencies?.[name], `${pkg.name} types import ${name}, which is not a dependency or a peer`);
        const types = `@types/${name}`;
        assert.ok(!source.devDependencies?.[types] || manifest.dependencies[types], `${pkg.name} types import ${name}, but ${types} is only a devDependency`);
      }
    }

    summary.push({ name: pkg.name, version: manifest.version, files: files.size, bytes });
  }

  assert.equal(versions.size, 1, `all packages must share one version, found: ${[...versions].join(", ")}`);
  console.log(JSON.stringify({ ok: true, packages: summary }, null, 2));
} finally {
  rmSync(dest, { recursive: true, force: true });
}
