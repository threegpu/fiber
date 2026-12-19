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
import { classifyTsc } from "./tsc-output.mjs";

function bin(cmd) {
  return `npx --no-install ${cmd}`;
}

// Generated documentation must exist before the typecheck, including on a clean checkout.
try { execSync("node scripts/site-content.mjs", { stdio: "inherit" }); }
catch { console.error("check: FAILED — site documentation did not compile"); process.exit(1); }

// --- typecheck (example src only) ---
console.log("# tsc output classifier");
try {
  execSync("node scripts/tsc-output.fixture.mjs", { stdio: "inherit" });
} catch {
  console.error("\ncheck: FAILED — the tsc output classifier is broken");
  process.exit(1);
}

let output = "";
let tscFailed = false;
try {
  execSync(bin("tsc --noEmit"), { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
} catch (e) {
  tscFailed = true;
  output = `${e.stdout ?? ""}${e.stderr ?? ""}`;
}
const tsc = classifyTsc(output);
if (tscFailed && !tsc.ran) {
  console.error(`tsc failed without reporting a TypeScript error, so nothing was typechecked:\n${output.split("\n").slice(0, 8).join("\n")}`);
  process.exit(1);
}
if (tsc.foreign) console.log(`typecheck: ${tsc.foreign} error line(s) in library source, not scoped here`);
if (tsc.own.length || tsc.unlocated.length) {
  console.error(`TYPE ERRORS in example (${tsc.own.length + tsc.unlocated.length}):\n${[...tsc.own, ...tsc.unlocated].join("\n")}`);
  process.exit(1);
}
console.log("typecheck: example src clean");

// --- the library's own fixtures: pure geometry, placement and material contracts, no GPU ---
for (const name of ["gpu-grass-layout", "grass-shading", "planet", "planet-gpu", "planet-gpu-resources", "plant", "sphere-scatter"]) {
  console.log(`\n# fiber fixture: ${name}`);
  try {
    execSync(bin(`tsx ../../packages/fiber/test/${name}.fixture.ts`), { stdio: "inherit" });
  } catch {
    console.error(`\ncheck: FAILED — packages/fiber/test/${name}.fixture.ts`);
    process.exit(1);
  }
}

// --- the hero mark's pry: no turn in depth at rest or on hover, exact landing after a drag ---
console.log("\n# hero pry");
try {
  execSync(bin("tsx scripts/hero-pry.fixture.ts"), { stdio: "inherit" });
} catch {
  console.error("\ncheck: FAILED — the hero mark's pry contract is broken");
  process.exit(1);
}

// --- the landing morph ends at the same positions as the real D3 chart ---
console.log("\n# site morph endpoints");
try {
  execSync("node --import tsx scripts/site-morph.fixture.ts", { stdio: "inherit" });
} catch {
  console.error("\ncheck: FAILED — the landing morph and D3 chart disagree");
  process.exit(1);
}

// --- public documentation, source snapshots and controlled chart examples ---
console.log("\n# site docs and charts");
for (const command of ["node scripts/site-content.fixture.mjs", "node --import tsx scripts/site-scatterplot.fixture.ts", "node --import tsx scripts/site-charts.fixture.ts", "node scripts/d3-examples-diff.mjs"]) {
  try { execSync(command, { stdio: "inherit" }); }
  catch { console.error("check: FAILED — site content or chart controls"); process.exit(1); }
}

// --- thread-stall recorder: per-mode intervals, no cross-toggle gap, a stall that really holds ---
console.log("\n# thread stall");
try {
  execSync(bin("tsx scripts/thread-stall.fixture.ts"), { stdio: "inherit" });
} catch {
  console.error("\ncheck: FAILED — the thread-stall recorder contract is broken");
  process.exit(1);
}
try {
  execSync(bin("tsx scripts/thread-stall-ui.fixture.ts"), { stdio: "inherit" });
} catch {
  console.error("\ncheck: FAILED — the thread-stall UI-thread loop contract is broken");
  process.exit(1);
}
try {
  execSync("node scripts/thread-stall-worklets.fixture.mjs", { stdio: "inherit" });
} catch {
  console.error("\ncheck: FAILED — a thread-stall worklet does not run from its compiled code (catalog #69)");
  process.exit(1);
}

// --- generate the ignored corpus bundle before anything imports the notebook fixture ---
console.log("\n# d3 notebook bundle");
try {
  execSync("pnpm --filter @threegpu/d3 compat:bundle", { stdio: "inherit" });
} catch {
  console.error("\ncheck: FAILED — the d3 notebook bundle could not be generated");
  process.exit(1);
}

// After the bundle step: the fixture exercises the corpus helper guard, which needs corpus/verified/ that
// the bundle step makes. In a fresh checkout it does not exist before.
console.log("\n# Bundle Mode flag");
try {
  execSync("node scripts/bundle-mode-flag.fixture.mjs", { stdio: "inherit" });
} catch {
  console.error("\ncheck: FAILED — Bundle Mode flag configuration is broken");
  process.exit(1);
}

// --- notebook fixture slugs must be own keys of the vendored bundle ---
console.log("\n# d3 notebook fixtures");
try {
  execSync(bin("tsx scripts/d3-notebook-fixture.fixture.ts"), { stdio: "inherit" });
} catch {
  console.error("\ncheck: FAILED — notebook fixture slug checks are broken");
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

// --- initial bundle: the menu must not load the D3 notebook test corpus ---
console.log("\n# bundle budget fixtures");
try {
  execSync("node scripts/bundle-budget.fixture.mjs", { stdio: "inherit" });
} catch {
  console.error("\ncheck: FAILED — the bundle budget rules are broken");
  process.exit(1);
}

console.log("\n# bundle budget");
try {
  execSync(`node scripts/bundle-budget.mjs ${out}`, { stdio: "inherit" });
} catch {
  console.error("\ncheck: FAILED — the menu loads the D3 test corpus");
  process.exit(1);
}

// --- web smoke: every route's canvas wrapper has a non-zero size ---
console.log("\n# web smoke verdicts");
try {
  execSync("node scripts/web-smoke.fixture.mjs", { stdio: "inherit" });
} catch {
  console.error("\ncheck: FAILED — the web smoke verdict rules are broken");
  process.exit(1);
}

console.log("\n# web smoke");
try {
  execSync(`node scripts/web-smoke.mjs ${out}`, { stdio: "inherit" });
} catch {
  console.error("\ncheck: FAILED — a web route draws no sized canvas");
  process.exit(1);
}

console.log("\ncheck: OK — example src types + web bundle + a sized canvas on every capability route");
