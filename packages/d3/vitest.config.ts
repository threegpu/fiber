import { defineConfig } from "vitest/config";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadHelperPolicy } from "./compat/corpus/helper-map.mjs";
import { helperStubsPlugin } from "./compat/corpus/vite-helper-stubs.mjs";

const corpusDir = join(__dirname, "compat/corpus");

export default defineConfig({
  plugins: [helperStubsPlugin({ corpusDir, policy: loadHelperPolicy(JSON.parse(readFileSync(join(corpusDir, "manifest.json"), "utf8"))) })],
  test: {
    root: __dirname,
    globalSetup: ["./compat/bundle-setup.mjs"],
    include: ["src/**/*.test.{ts,tsx}", "compat/**/*.test.ts"],
  },
});
