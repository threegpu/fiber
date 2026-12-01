// Production-bundle observation of the existing hybrid renderer. Unknown GPU
// costs stay null. This output cannot pass the paired CPU/GPU comparison gate.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, preview } from "vite";
import puppeteer from "puppeteer-core";

const root = fileURLToPath(new URL(".", import.meta.url));
const repo = resolve(root, "../../..");
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const artifacts = arg("artifacts") ?? mkdtempSync(resolve(tmpdir(), "threegpu-execution-"));
mkdirSync(artifacts, { recursive: true });
const output = resolve(artifacts, "bundle");
const chrome = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p) => p && existsSync(p));
assert.ok(chrome, "Set CHROME_PATH to a hardware WebGPU Chrome");
const sizes = arg("quick") === "true" ? [32] : [32, 1024, 16384];
const errors = [];
let browser, server;
let captureTimeout;
try {
  await build({
    configFile: false, root, logLevel: "warn",
    resolve: { alias: [
      { find: "three/webgpu", replacement: resolve(repo, "node_modules/three/build/three.webgpu.js") },
      { find: "three/tsl", replacement: resolve(repo, "node_modules/three/build/three.tsl.js") },
    ] },
    build: { outDir: output, emptyOutDir: true, target: "esnext", rollupOptions: { input: resolve(root, "execution-observation.html") } },
  });
  server = await preview({ configFile: false, root, build: { outDir: output }, preview: { host: "127.0.0.1", port: 0 } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: arg("headless") === "true", args: ["--enable-unsafe-webgpu"] });
  const page = await browser.newPage();
  await page.setViewport({ width: 800, height: 600, deviceScaleFactor: 1 });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("console", (m) => { if (m.text().startsWith("Observed ")) console.log(m.text()); });
  await page.goto(`${server.resolvedUrls.local[0]}execution-observation.html`);
  await page.bringToFront();
  await page.waitForFunction(() => window.executionObservation, { timeout: 30_000 });
  const result = await Promise.race([
    page.evaluate(async (sizes) => window.executionObservation(sizes), sizes),
    new Promise((_, fail) => { captureTimeout = setTimeout(() => fail(new Error("Observation exceeded three-minute capture limit")), 180_000); }),
  ]);
  clearTimeout(captureTimeout);
  assert.deepEqual(errors, [], "browser/renderer errors");
  assert.equal(result.kind, "hybrid-execution-observation");
  assert.equal(result.cpuExceptionApproved, false);
  assert.equal(result.owningDevice, true);
  assert.equal(result.backend, "webgpu");
  assert.equal(result.adapter.vendor.toLowerCase(), "apple", "this observation targets the physical M5 Mac");
  assert.equal(result.adapter.isFallbackAdapter, false, "software or unidentified adapters cannot prove hardware execution");
  assert.equal(result.rows.length, sizes.length * 2);
  for (const row of result.rows) {
    assert.ok(row.pixels.drawn > 0, "blank output");
    assert.deepEqual(row.pixels.before, [255, 0], "marker before updates");
    assert.deepEqual(row.pixels.after, row.mode === "changed" ? [0, 255] : [255, 0], "marker after updates");
    assert.equal(row.trials.length, 5);
    for (const trial of row.trials) {
      assert.equal(trial.samples.length, 120);
      for (const s of trial.samples) {
        assert.ok(s.completedWallMs > 0 && Number.isFinite(s.completedWallMs));
        assert.ok(s.cpuMutationMs >= 0 && s.cpuSubmissionMs >= 0);
        assert.ok(s.completedWallMs >= s.cpuMutationMs + s.cpuSubmissionMs);
        assert.ok(s.renderCalls > 0, "render stage absent");
        assert.equal(s.dirtyInstanceSlots, row.mode === "changed" ? row.size : 0, "CPU batch changes must match the case");
      }
    }
  }
  const files = readdirSync(resolve(output, "assets")).map((name) => ({ name, sha256: createHash("sha256").update(readFileSync(resolve(output, "assets", name))).digest("hex") }));
  const report = {
    ...result, capturedAt: new Date().toISOString(), browser: await browser.version(),
    os: execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).trim(),
    sourceSha: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim(),
    worktreeDirty: execFileSync("git", ["status", "--porcelain"], { cwd: repo, encoding: "utf8" }).trim() !== "",
    sourceDirty: execFileSync("git", ["status", "--porcelain", "--", "packages/d3/src", "packages/fiber/src",
      "packages/d3/test/execution-observation-entry.ts", "packages/d3/test/execution-observation.html",
      "packages/d3/test/execution-observation-core.ts",
      "packages/d3/test/execution-observation.browser.mjs"], { cwd: repo, encoding: "utf8" }).trim() !== "",
    productionBundle: files,
  };
  writeFileSync(resolve(artifacts, "observation.json"), JSON.stringify(report));
  console.log(JSON.stringify({ artifacts, adapter: result.adapter, cases: result.rows.map((r) => ({ size: r.size, mode: r.mode, samples: r.trials.reduce((n, t) => n + t.samples.length, 0) })) }));
} finally {
  clearTimeout(captureTimeout);
  await browser?.close();
  await server?.close();
}
