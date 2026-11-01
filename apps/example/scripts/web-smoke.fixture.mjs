import { DOCS } from "./site-content.config.mjs";
// Where the web smoke is lenient, and where it is not. A canvas that vanished because the environment's
// WebGPU could not run the scene is a SKIP (printed, never a pass). Everything a layout bug produces fails.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LANDING_TEXT, MAX_SKIPPED, PAGES, landingTextMissing, hydrationProblem, lazyRoutesWithoutGate, missingStaticRoutes, serve, skipBudgetExceeded, verdict } from "./web-smoke.mjs";

const box = (width, height, left = 0, top = 0) => ({ left, top, right: left + width, bottom: top + height, width, height });


const gpuOfSize = (bytes) => [`console: RangeError: Failed to execute 'createBuffer' on 'GPUDevice': createBuffer failed, size (${bytes}) is too large for the implementation when mappedAtCreation == true`];
const gpu = gpuOfSize(288);
const otherGpu = ["console: Error: WebGPURenderer: Invalid blending: 99"];
const teardown = "pageerror: OperationError: Instance dropped in popErrorScope";

const cases = [
  ["sized canvas, nothing else", { route: "/sky", rect: box(1280, 736) }, "ok"],
  ["flex: 0 wrapper 928x0 stays a failure, even with the known error on the page", { route: "/water", rect: box(928, 0), problems: gpu }, "fail"],
  ["canvas never appeared", { route: "/water", error: "no canvas in 40 s" }, "fail"],
  ["canvas never appeared, with the known error", { route: "/water", error: "no canvas in 40 s", problems: gpu }, "fail"],
  ["canvas vanished, page reported nothing", { route: "/water", problems: [] }, "fail"],
  ["canvas vanished, an unrelated page error", { route: "/water", problems: ["pageerror: x is not a function"] }, "fail"],
  ["canvas vanished after a different WebGPU error (a scene bug)", { route: "/water", problems: otherGpu }, "fail"],
  ["canvas vanished after the known error, small buffer, /water: skipped", { route: "/water", problems: gpu }, "skip"],
  ["canvas vanished after the known error, small buffer, /env: skipped too", { route: "/env", problems: gpu }, "skip"],
  ["canvas vanished after the same message with a huge size: a real limit, fails", { route: "/water", problems: gpuOfSize(4294967296) }, "fail"],
  ["a size just over the small-buffer line fails", { route: "/water", problems: gpuOfSize(65537) }, "fail"],
  ["a size on the small-buffer line is skipped", { route: "/water", problems: gpuOfSize(65536) }, "skip"],
  ["HUD over the panel", { route: "/sky", rect: box(1280, 736), hud: box(100, 90, 1140, 72), panel: box(260, 736, 1020, 64) }, "fail"],
  ["HUD clear of the panel", { route: "/sky", rect: box(1280, 736), hud: box(100, 90, 8, 600), panel: box(260, 736, 1020, 64) }, "ok"],
  ["C1 known small buffer plus an unrelated page error fails", { route: "/water", problems: [...gpu, "pageerror: x is not a function"] }, "fail"],
  ["C2 two known small buffers are skipped", { route: "/water", problems: [...gpu, ...gpuOfSize(512)] }, "skip"],
  ["C3 a known small buffer plus a large buffer fails", { route: "/water", problems: [...gpu, ...gpuOfSize(70000)] }, "fail"],
  ["D1 unrelated error and known buffer text in one message fails", { route: "/water", problems: ["console: TypeError: x is not a function; createBuffer failed, size (288) is too large for the implementation when mappedAtCreation == true"] }, "fail"],
  ["D2 the exact real CI buffer message is skipped", { route: "/water", problems: gpu }, "skip"],
  ["D3 known buffer message with trailing unrelated text fails", { route: "/water", problems: [`${gpu[0]} extra unrelated text`] }, "fail"],
  // The three problems the Ubuntu runner printed for /water (CI run 39077736391).
  ["E1 the real CI triple (teardown line, pageerror and console buffer messages) is skipped", { route: "/water", problems: [teardown, "pageerror: Failed to execute 'createBuffer' on 'GPUDevice': createBuffer failed, size (288) is too large for the implementation when mappedAtCreation == true", ...gpu] }, "skip"],
  ["E2 the teardown line alone is not the environment error and fails", { route: "/water", problems: [teardown] }, "fail"],
  ["E3 the teardown line, a known buffer message and an unrelated error fails", { route: "/water", problems: [teardown, ...gpu, "pageerror: x is not a function"] }, "fail"],
  ["E4 the teardown line with extra text fails", { route: "/water", problems: [...gpu, `${teardown}; x is not a function`] }, "fail"],
];

let verdictFailures = 0;
for (const [name, row, want] of cases) {
  try {
    assert.equal(verdict(row), want, name);
    console.log(`PASS  ${name}`);
  } catch (error) {
    verdictFailures++;
    console.error(`FAIL  ${name}`, error);
  }
}
assert.equal(verdictFailures, 0, "all web smoke verdict cases must pass");

const skipRow = (route) => ({ route, problems: gpu });
assert.equal(skipBudgetExceeded(Array.from({ length: MAX_SKIPPED }, (_, i) => skipRow(`/r${i}`))), false, "skips up to the budget are allowed");
console.log("PASS  skips up to the budget are allowed");
assert.equal(skipBudgetExceeded(Array.from({ length: MAX_SKIPPED + 1 }, (_, i) => skipRow(`/r${i}`))), true, "one skip over the budget fails the run");
console.log("PASS  one skip over the budget fails the run");


const dist = mkdtempSync(join(tmpdir(), "web-smoke-static-"));
try {
  writeFileSync(join(dist, "index.html"), "menu");
  writeFileSync(join(dist, "water.html"), "water");
  mkdirSync(join(dist, "nested"));
  writeFileSync(join(dist, "nested", "index.html"), "nested");
  assert.deepEqual(missingStaticRoutes(dist, ["/water", "/nested"]), [], "flat and directory routes are present");
  console.log("PASS  all static routes present");
  assert.deepEqual(missingStaticRoutes(dist, ["/water", "/sky"]), ["/sky"], "name the missing route");
  console.log("PASS  missing static route is named");
  mkdirSync(join(dist, "directory.html"));
  assert.deepEqual(missingStaticRoutes(dist, ["/directory"]), ["/directory"], "an HTML directory is not a page");
  console.log("PASS  HTML directories are not static pages");
  mkdirSync(join(dist, "safe"));
  assert.deepEqual(missingStaticRoutes(dist, ["/safe/../water", "/../water", "/safe/../../water", "/%2e%2e/water"]),
    ["/safe/../water", "/../water", "/safe/../../water", "/%2e%2e/water"], "path traversal is not a route");
  console.log("PASS  traversal-looking routes are missing");
  rmSync(join(dist, "index.html"));
  assert.deepEqual(missingStaticRoutes(dist, ["/water"]), ["index.html"], "the menu also needs static HTML");
  console.log("PASS  missing menu is named");
} finally {
  rmSync(dist, { recursive: true, force: true });
}


const hydrationCases = [
  ...[418, 419, 422, 423].map((code) => [`Minified React error #${code}; see React docs`, true]),
  ["Hydration failed because the server rendered HTML did not match the client", true],
  ["Warning: Text content did not match. Server: a Client: b", true],
  ["console: unrelated scene error", false],
  ["Minified React error #4180; unrelated code", false],
];
for (const [message, expected] of hydrationCases) {
  assert.equal(hydrationProblem([message]), expected ? message : undefined, message);
  if (expected) {
    assert.equal(verdict({ route: "/water", rect: box(1280, 736), problems: [message] }), "fail", "a sized canvas cannot hide hydration failure");
    assert.equal(verdict({ route: "/water", problems: [...gpu, message] }), "fail", "hydration failure overrides an environment skip");
    assert.equal(verdict({ route: "/", problems: [message] }), "fail", "menu hydration failure also fails");
  }
  console.log(`PASS  hydration classification: ${message}`);
}
assert.equal(hydrationProblem([]), undefined, "empty problems have no hydration error");
assert.equal(verdict({ route: "/", problems: [] }), "ok", "the menu does not need a canvas");
assert.equal(verdict({ route: "/", error: "navigation failed" }), "fail", "menu navigation errors fail");
assert.equal(verdict({ route: "/lab", problems: [] }), "ok", "the lab menu does not need a canvas either");
assert.equal(verdict({ route: "/lab", error: "navigation failed" }), "fail", "lab navigation errors fail");
for (const route of ["/examples", "/examples/scatterplot", "/docs", "/docs/getting-started", "/docs/d3-guide", "/docs/d3-api"]) {
  assert.equal(verdict({ route, problems: [] }), "ok", "a public page can render without WebGPU");
  assert.equal(verdict({ route, error: "page missing" }), "fail", "a missing public page must fail");
}
assert.deepEqual(Object.keys(PAGES), ["/", "/lab", "/examples", "/examples/scatterplot", "/examples/first-scene", "/examples/bar-chart", "/examples/line-chart", "/docs", ...DOCS.map(({slug}) => `/docs/${slug}`)], "the public pages that do not require a canvas to be readable");
console.log("PASS  empty hydration problems and menu verdicts");

{
  const dist = mkdtempSync(join(tmpdir(), "web-smoke-landing-"));
  const page = (body) => `<html><body>${body}<script>var x = "${LANDING_TEXT.join(" ")}";</script></body></html>`;
  writeFileSync(join(dist, "index.html"), page('<h1>Three</h1><h2>Render the Impossible.</h2><a>Examples</a><a>GitHub</a>'));
  assert.deepEqual(landingTextMissing(dist), [], "a page with its text passes");
  writeFileSync(join(dist, "index.html"), page('<h1>Render the<br/><span>Impossible.</span></h1><a>Examples</a><a>GitHub</a>'));
  assert.deepEqual(landingTextMissing(dist), [], "a headline can have a real line break");
  // The words sitting only inside a script (the client bundle) do not count: that is the text a visitor
  // without JavaScript, a search engine and a screen reader would miss.
  writeFileSync(join(dist, "index.html"), page("<p>Loading</p>"));
  assert.deepEqual(landingTextMissing(dist), LANDING_TEXT, "text only in a script is missing");
  writeFileSync(join(dist, "index.html"), page('<div>Render the Impossible.</div><a>Examples</a><a>GitHub</a>'));
  assert.deepEqual(landingTextMissing(dist), ["<h1"], "no h1 is missing");
  rmSync(dist, { recursive: true, force: true });
  console.log("PASS  landing text must be in the static HTML, outside scripts");
}

const appDir = mkdtempSync(join(tmpdir(), "web-smoke-lazy-"));
try {
  writeFileSync(join(appDir, "gated.tsx"), 'export default sceneRoute(() => import("scene"));');
  writeFileSync(join(appDir, "bare.tsx"), 'const Scene = React.lazy(() => import("scene"));');
  writeFileSync(join(appDir, "plain.tsx"), 'export default function Plain() { return null; }');
  writeFileSync(join(appDir, "mixed.tsx"), 'export default sceneRoute(() => import("scene")); const Other = React.lazy(() => import("other"));');
  writeFileSync(join(appDir, "renamed.tsx"), 'import { lazy as L } from "react"; const Other = L(() => import("other"));');
  writeFileSync(join(appDir, "comments.tsx"), '// lazy(() => import("scene"))\n/* lazy */ export default function Plain() { return null; }');
  writeFileSync(join(appDir, "template-tail.tsx"), 'const label = `${1}//`; const Scene = React.lazy(() => import("./scene"));');
  assert.ok(lazyRoutesWithoutGate(appDir).includes("template-tail.tsx"), "template tails cannot hide a lazy identifier");
  console.log("PASS  template tails cannot hide a lazy identifier");
  writeFileSync(join(appDir, "string.tsx"), 'const label = "lazy"; export default function Plain() { return null; }');
  assert.deepEqual(lazyRoutesWithoutGate(appDir), ["bare.tsx", "mixed.tsx", "renamed.tsx", "template-tail.tsx"], "only routes mentioning the lazy identifier are listed");
  console.log("PASS  lazy routes must use sceneRoute");
} finally {
  rmSync(appDir, { recursive: true, force: true });
}


const serverRoot = mkdtempSync(join(tmpdir(), "web-smoke-server-"));
const sibling = `${serverRoot}-evil`;
let server;
try {
  writeFileSync(join(serverRoot, "index.html"), "menu");
  writeFileSync(join(serverRoot, "water.html"), "water");
  mkdirSync(join(serverRoot, "nested"));
  writeFileSync(join(serverRoot, "nested", "index.html"), "nested");
  mkdirSync(sibling);
  writeFileSync(join(sibling, "index.html"), "outside");
  server = await serve(serverRoot);
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (const [route, expected] of [["/", "menu"], ["/water", "water"], ["/water.html", "water"], ["/nested", "nested"], ["/nested/", "nested"]]) {
    const response = await fetch(`${origin}${route}`);
    assert.equal(response.headers.get("content-type"), "text/html", route);
    assert.equal(await response.text(), expected, route);
    console.log(`PASS  static server maps ${route}`);
  }
  const response = await fetch(`${origin}/..%2f${basename(sibling)}/index.html`);
  assert.equal(await response.text(), "menu", "a sibling with the same prefix must not escape the root");
  console.log("PASS  static server keeps the root + sep traversal guard");
} finally {
  if (server) await new Promise((done, reject) => server.close((error) => error ? reject(error) : done()));
  rmSync(serverRoot, { recursive: true, force: true });
  rmSync(sibling, { recursive: true, force: true });
}

assert.equal(execFileSync(process.execPath, ["--input-type=module", "-e", "import('./scripts/web-smoke.mjs')"], {
  cwd: fileURLToPath(new URL("../", import.meta.url)),
  encoding: "utf8",
}), "", "importing without a script path exits successfully without running the smoke");
console.log("PASS  node -e imports web smoke without running it");
