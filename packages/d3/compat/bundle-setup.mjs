// vitest globalSetup: make corpus/bundle.generated.mjs (git-ignored) before any test imports it.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateBundle } from "./corpus/bundle.mjs";

export default function setup() {
  generateBundle(join(dirname(fileURLToPath(import.meta.url)), "corpus"));
}
