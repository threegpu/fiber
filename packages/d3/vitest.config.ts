import { defineConfig } from "vitest/config";
import { join } from "node:path";
import { gatedHelperStubsPlugin } from "./compat/corpus/vite-helper-stubs.mjs";

const corpusDir = join(__dirname, "compat/corpus");

export default defineConfig({
  // Runs the start gate now, at config load, as metro.config.js does: vitest loads globalSetup through this
  // plugin, so on a fresh checkout verified/ must exist before then.
  plugins: [gatedHelperStubsPlugin(corpusDir)],
  test: {
    root: __dirname,
    globalSetup: ["./compat/bundle-setup.mjs"],
    include: ["src/**/*.test.{ts,tsx}", "compat/**/*.test.ts"],
  },
});
