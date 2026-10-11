import { defineConfig } from "vitest/config";
import { createRequire } from "node:module";
import { resolve } from "path";

// Resolve three from this package, not a hoisted root copy: a clean CI install has no
// root node_modules/three (a hard-coded ../../node_modules path only worked on machines
// that happened to have one).
const requireFromPackage = createRequire(resolve(__dirname, "package.json"));

export default defineConfig({
  resolve: {
    alias: {
      "three/webgpu": requireFromPackage.resolve("three/webgpu"),
      "three/tsl": requireFromPackage.resolve("three/tsl"),
      "three": requireFromPackage.resolve("three/webgpu"),
    },
  },
  test: {
    root: __dirname,
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
});
