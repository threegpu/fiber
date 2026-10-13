// ONE check for the library's example app: green when the example still builds
// against the library's current surface, red when a library change breaks it.
//
// This app is coverage, not a product. Its job is to be the thing that fails
// when `voxels`, `water`, `terrain`, the MSDF `<Text>`, the native decoders or
// the HDR env path stop working — none of which a pure test can prove, because
// they only exist once a real Canvas draws on a real device or browser.
//
// Typecheck is scoped to the example's OWN `src/`. The library carries its own
// WebGPU-three type story (see the repo CLAUDE.md's dedicated fiber tsc command)
// and its cross-package `three/tsl` noise is not this app's to fix — the same
// scoping the player app's check uses, for the same reason.
//
// The web export is the honest half: it resolves every import, runs the metro
// one-liner (`withThreeFiber`) that every consumer relies on, and bundles all
// twelve routes. Then web-smoke.mjs opens each route in headless Chrome (CHROME_PATH, or a
// standard install) and asserts its canvas wrapper has a size. Neither proves pixels. Pixels
// need a device, and on a physical iPhone that means a human looking — see the plan's B5b check.
//
// Run: npm run check

import { execSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function bin(cmd) {
  return `npx --no-install ${cmd}`;
}

// --- typecheck (example src only) ---
let ownErrors = [];
try {
  execSync(bin("tsc --noEmit"), { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
} catch (e) {
  const out = `${e.stdout ?? ""}${e.stderr ?? ""}`;
  ownErrors = out.split("\n").filter((l) => /^src\/.*error TS/.test(l));
  const foreign = out.split("\n").filter((l) => /error TS/.test(l) && !/^src\//.test(l)).length;
  if (foreign) console.log(`typecheck: ${foreign} error line(s) in library source, not scoped here`);
}
if (ownErrors.length) {
  console.error(`TYPE ERRORS in example src (${ownErrors.length}):\n${ownErrors.join("\n")}`);
  process.exit(1);
}
console.log("typecheck: example src clean");

// --- pure GPU-grass layout contract ---
console.log("\n# gpu grass layout");
try {
  execSync(bin("tsx ../../packages/fiber/test/gpu-grass-layout.fixture.ts"), { stdio: "inherit" });
} catch {
  console.error("\ncheck: FAILED — GPU grass square-grid contract is broken");
  process.exit(1);
}

// --- web export: every route resolves and bundles through withThreeFiber ---
console.log("\n# web export");
const out = mkdtempSync(join(tmpdir(), "fiber-example-export-"));
try {
  execSync(bin(`expo export -p web --output-dir ${out} --clear`), { stdio: "inherit" });
} catch {
  console.error("\ncheck: FAILED — the example app does not bundle for web");
  process.exit(1);
}

// --- web smoke: every route's canvas wrapper has a non-zero size ---
console.log("\n# web smoke");
try {
  execSync(`node scripts/web-smoke.mjs ${out}`, { stdio: "inherit" });
} catch {
  console.error("\ncheck: FAILED — a web route draws no sized canvas");
  process.exit(1);
}

console.log("\ncheck: OK — example src types + web bundle + a sized canvas on every capability route");
