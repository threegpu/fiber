import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Expo's own Babel transformer, with the example app's real config, as Metro calls it for a native build.
// Babel must add no dependency to a notebook module: the resolver refuses every unmapped import from one, and
// only the bundler's async-import runtime (added later by Metro, not by Babel) is passed through.
const app = resolve(__dirname, "../../../../apps/example");
const appRequire = createRequire(join(app, "package.json"));
const expoRequire = createRequire(appRequire.resolve("expo/package.json"));
const transformer = expoRequire("@expo/metro-config/babel-transformer");
const { parseSync } = expoRequire("@babel/core");
const babelRuntime = appRequire("@babel/runtime/package.json").version;

function transform(filename: string, platform: string) {
  const options = {
    projectRoot: app, platform, dev: false, type: "module", enableBabelRuntime: babelRuntime,
    customTransformOptions: { engine: "hermes", routerRoot: "src/app" },
  };
  return transformer.transform({ filename, src: readFileSync(filename, "utf8"), options, plugins: [] }).ast;
}

const SKIP = new Set(["loc", "start", "end", "leadingComments", "trailingComments", "innerComments", "extra"]);
function specifiers(ast: unknown): string[] {
  const out: string[] = [];
  const literal = (n: any) => (n?.type === "StringLiteral" ? n.value : undefined);
  for (const stack = [ast]; stack.length; ) {
    const n: any = stack.pop();
    if (!n || typeof n !== "object") continue;
    if (Array.isArray(n)) { stack.push(...n); continue; }
    if (/^(Import|ExportNamed|ExportAll)Declaration$/.test(n.type) && n.source) out.push(n.source.value);
    if (n.type === "ImportExpression" && literal(n.source) !== undefined) out.push(n.source.value);
    if (n.type === "CallExpression" && (n.callee?.type === "Import" || (n.callee?.type === "Identifier" && n.callee.name === "require"))) {
      out.push(literal(n.arguments[0]) ?? "<not a string literal>");
    }
    for (const [k, v] of Object.entries(n)) if (!SKIP.has(k)) stack.push(v);
  }
  return out;
}

// The generation the app bundles (globalSetup regenerates bundle.generated.mjs); older ones stay on disk unused.
const verified = join(__dirname, "verified");
const generations = [...new Set([...readFileSync(join(__dirname, "bundle.generated.mjs"), "utf8").matchAll(/\.\/verified\/([a-f0-9]{16}-[a-f0-9]{16})\//g)].map((m) => m[1]))];
const modules = generations.flatMap((generation) =>
  readdirSync(join(verified, generation)).map((folder) => join(verified, generation, folder, "module.js")));

describe("Babel adds no dependency to a notebook module on native", () => {
  // Runs Expo's real transformer (the first call also loads the preset); parallel test load multiplies the time.
  const TIMEOUT = 60_000;
  it("the harness is live: the same transform adds @babel/runtime helpers to app code", () => {
    const appFile = join(app, "src/lib/d3-notebook-fixture.ts");
    expect(specifiers(transform(appFile, "ios")).some((s) => s.startsWith("@babel/runtime/helpers/"))).toBe(true);
  }, TIMEOUT);

  it.each(["ios", "android"])("every verified notebook module on %s", (platform) => {
    expect(generations).toHaveLength(1);
    expect(modules.length).toBeGreaterThanOrEqual(100);
    const injected: Record<string, string[]> = {};
    for (const file of modules) {
      const source = new Set(specifiers(parseSync(readFileSync(file, "utf8"), { sourceType: "module", babelrc: false, configFile: false })));
      const added = specifiers(transform(file, platform)).filter((s) => !source.has(s));
      if (added.length) injected[file.slice(verified.length + 1)] = [...new Set(added)];
    }
    expect(injected).toEqual({});
  }, TIMEOUT);
});
