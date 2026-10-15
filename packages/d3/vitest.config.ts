import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    root: __dirname,
    globalSetup: ["./compat/bundle-setup.mjs"],
    include: ["src/**/*.test.{ts,tsx}", "compat/**/*.test.ts"],
  },
});
