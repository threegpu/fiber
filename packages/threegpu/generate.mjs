// Regenerates this package from packages/fiber/package.json exports: node packages/threegpu/generate.mjs
import { readFileSync, writeFileSync, copyFileSync } from "node:fs";
const root = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const fiber = JSON.parse(readFileSync(`${root}/packages/fiber/package.json`, "utf8"));
const out = `${root}/packages/threegpu`;
const NOT_ALIASED = ["./internal/text", "./three-compat"];
const exports = { ".": "./index.ts" };
const files = ["index.ts"];
writeFileSync(`${out}/index.ts`, `export * from "@threegpu/fiber";\n`);
for (const [entry, target] of Object.entries(fiber.exports)) {
  if (entry === "." || NOT_ALIASED.includes(entry)) continue;
  const name = entry.slice(2);
  const spec = `@threegpu/fiber/${name}`;
  if (entry === "./metro") {
    writeFileSync(`${out}/metro.js`, `module.exports = require("${spec}");\n`);
    exports[entry] = "./metro.js"; files.push("metro.js");
    continue;
  }
  if (typeof target === "string") throw new Error(`unexpected string export ${entry}`);
  writeFileSync(`${out}/${name}.js`, `export * from "${spec}";\n`);
  writeFileSync(`${out}/${name}.d.ts`, `export * from "${spec}";\n`);
  exports[entry] = { types: `./${name}.d.ts`, default: `./${name}.js` };
  files.push(`${name}.js`, `${name}.d.ts`);
}
files.push("README.md", "LICENSE");
const pkg = {
  name: "threegpu",
  version: fiber.version,
  description: "ThreeGPU: three.js on WebGPU for React Native and the web. Alias of @threegpu/fiber.",
  main: "index.ts",
  types: "index.ts",
  "react-native": "index.ts",
  exports,
  files,
  dependencies: { "@threegpu/fiber": "workspace:*" },
  devDependencies: { typescript: fiber.devDependencies.typescript },
  scripts: { test: "node --test alias.test.mjs", check: "tsc --noEmit" },
  keywords: ["threegpu", ...fiber.keywords],
  license: "MIT",
  author: fiber.author,
  contributors: fiber.contributors,
  repository: { ...fiber.repository, directory: "packages/threegpu" },
};
writeFileSync(`${out}/package.json`, JSON.stringify(pkg, null, 2) + "\n");
copyFileSync(`${root}/packages/fiber/LICENSE`, `${out}/LICENSE`);
