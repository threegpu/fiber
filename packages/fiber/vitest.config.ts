import { defineConfig } from "vitest/config";
import { resolve } from "path";

export default defineConfig({
  resolve: {
    alias: {
      "three/webgpu": resolve(__dirname, "../../node_modules/three/build/three.webgpu.js"),
      "three/tsl": resolve(__dirname, "../../node_modules/three/build/three.tsl.js"),
      "three": resolve(__dirname, "../../node_modules/three/build/three.webgpu.js"),
    },
  },
  test: {
    root: __dirname,
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
});
