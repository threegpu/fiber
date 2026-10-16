import { defineConfig } from "vitest/config";
import { join } from "node:path";
import { loadHelperMap } from "./compat/corpus/helper-map.mjs";
import { helperStubsPlugin } from "./compat/corpus/vite-helper-stubs.mjs";

const corpusDir = join(__dirname, "compat/corpus");

export default defineConfig({
  plugins: [helperStubsPlugin({ corpusDir, map: loadHelperMap(join(corpusDir, "manifest.json")) })],
  test: {
    root: __dirname,
    globalSetup: ["./compat/bundle-setup.mjs"],
    include: ["src/**/*.test.{ts,tsx}", "compat/**/*.test.ts"],
  },
});
