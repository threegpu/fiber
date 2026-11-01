import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir, platform, arch, release } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, preview } from "vite";
import puppeteer from "puppeteer-core";
import { execFileSync } from "node:child_process";

const root = fileURLToPath(new URL(".", import.meta.url));
const repo = resolve(root, "../../..");
const artifacts = process.argv.find((a) => a.startsWith("--artifacts="))?.slice(12)
  ?? mkdtempSync(resolve(tmpdir(), "threegpu-force-integrator-"));
mkdirSync(artifacts, { recursive: true });
const chrome = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome"].find((p) => p && existsSync(p));
assert.ok(chrome, "Set CHROME_PATH to WebGPU Chrome");
let server, browser, watchdog, interrupt;
const errors = [];
const linkKernelOnly = process.argv.includes("--link-kernel");
const includeLinks = process.argv.includes("--links") || linkKernelOnly;
const includeStability = process.argv.includes("--link-stability");
const includeCombined = process.argv.includes("--combined-quality");
assert.ok(!includeCombined || !includeLinks && !includeStability, "Combined quality uses its frozen inputs only");
const source = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
const trackedChanges = execFileSync("git", ["diff", "--name-only", "HEAD"], { cwd: repo, encoding: "utf8" }).trim().split("\n").filter(Boolean);
const serialize = (value) => JSON.stringify(value, (_, v) => typeof v === "number" && !Number.isFinite(v) ? String(v) : v, 2);
try {
  await build({ configFile: false, root, logLevel: "warn", resolve: { alias: [
    { find: "three/webgpu", replacement: resolve(repo, "node_modules/three/build/three.webgpu.js") },
    { find: "three/tsl", replacement: resolve(repo, "node_modules/three/build/three.tsl.js") },
  ] }, build: { target: "esnext", outDir: resolve(artifacts, "bundle"), emptyOutDir: true,
    rollupOptions: { input: resolve(root, "force-integrator.html") } } });
  server = await preview({ configFile: false, root, build: { outDir: resolve(artifacts, "bundle") },
    preview: { host: "127.0.0.1", port: 8096, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: false, args: ["--enable-unsafe-webgpu"] });
  const browserVersion = await browser.version();
  const page = await browser.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("console", (m) => { if (m.text().startsWith("LINK_DIAGNOSTICS ")) {
    writeFileSync(resolve(artifacts, "link-diagnostics.json"), m.text().slice(17));
    console.log(m.text());
  } });
  page.on("console", (m) => { if (m.text().startsWith("FORCE_QUALITY_META ")) {
    writeFileSync(resolve(artifacts, "run-provenance.json"), serialize({ source, trackedChanges,
      ...JSON.parse(m.text().slice("FORCE_QUALITY_META ".length)), browser: browserVersion,
      os: { platform: platform(), architecture: arch(), release: release() }, capturedAt: new Date().toISOString(),
      correctnessOnly: true, speedClaim: false, gpuElapsedMs: null }));
  } });
  page.on("console", (m) => { if (m.text().startsWith("FORCE_QUALITY_ROW ")) {
    const row = JSON.parse(m.text().slice("FORCE_QUALITY_ROW ".length));
    assert.ok(["dense32", "chain1024"].includes(row.topology) && Number.isInteger(row.seed) && row.seed >= 0 && row.seed < 20);
    writeFileSync(resolve(artifacts, `combined-${row.topology}-${row.seed}.json`), serialize({ source, ...row }));
    const { snapshots, ...summary } = row; console.log(JSON.stringify(summary));
  } });
  await page.goto(`${server.resolvedUrls.local[0]}force-integrator.html`);
  await page.waitForFunction(() => window.forceIntegratorProof, { timeout: 30000 });
  const result = await Promise.race([
    page.evaluate((links, stability, kernelOnly, combined) => window.forceIntegratorProof(links, stability, kernelOnly, combined), includeLinks, includeStability, linkKernelOnly, includeCombined),
    new Promise((_, reject) => { watchdog = setTimeout(() => reject(new Error("GPU correctness experiment exceeded its time limit")), includeCombined ? 900000 : 120000); }),
    new Promise((_, reject) => { interrupt = () => reject(new Error("GPU correctness experiment cancelled")); process.once("SIGINT", interrupt); }),
  ]);
  writeFileSync(resolve(artifacts, "result.json"), serialize({ ...result, errors, source, trackedChanges,
    browser: await browser.version(), capturedAt: new Date().toISOString(), correctnessOnly: true, gpuElapsedMs: null }));
  assert.deepEqual(errors, []);
  assert.equal(result.results.length, includeCombined ? 0 : 18);
  assert.equal(result.repulsion.length, includeCombined ? 0 : 23);
  assert.deepEqual(result.deep.map((r) => r.name), includeCombined ? [] : ["branch-65", "chain-1024", "pin-z", "centre-only", "pin-z-live"]);
  assert.equal(result.linksRequested, includeLinks);
  assert.equal(result.links.length, includeLinks ? 13 : 0);
  assert.equal(result.linkKernelOnly, linkKernelOnly);
  assert.equal(result.trajectoryAgreementSupported, false);
  if (linkKernelOnly) {
    assert.equal(result.kind, "force-link-kernel-correctness");
    for (const row of result.links) {
      assert.equal(row.localFailures64, 0); assert.equal(row.localFailures32, 0); assert.equal(row.forceFailures, 0);
    }
    assert.ok(result.links.some((r) => r.checkpoints.some((c) => c.failed64 > 0)), "the original trajectory failure must remain visible");
  }
  assert.equal(result.adapter.isFallbackAdapter, false, "hardware execution requires a nonfallback adapter");
  assert.equal(result.speedClaim, false);
  if (includeCombined) {
    assert.equal(result.kind, "force-combined-quality-comparison");
    assert.equal(result.combined.kind, "frozen-combined-force-comparison");
    assert.equal(result.combined.absoluteUsefulnessSupported, false);
    assert.equal(result.combined.complete, true); assert.equal(result.combined.rows.length, 40);
    assert.equal(new Set(result.combined.rows.map((r) => `${r.topology}/${r.seed}`)).size, 40);
    for (const row of result.combined.rows) {
      assert.deepEqual(row.snapshots.map((s) => s.step), [1, 100, 300]);
      for (const snapshot of row.snapshots) for (const key of ["gpu", "cpu", "sensitivity"]) {
        assert.equal(snapshot[key].length, row.count * 4);
        assert.ok(snapshot[key].every(Number.isFinite));
      }
    }
    console.log(JSON.stringify({ artifacts, source, cases: 40, passed: result.combined.rows.filter((r) => r.pass).length, adapter: result.adapter }));
    assert.equal(result.combined.pass, true, "Frozen combined comparison failed; preserve every result and hold quality/speed claims");
  }
  if (includeStability) {
    assert.equal(result.stability.kind, "unapproved-link-stability-diagnostic");
    assert.equal(result.stability.originalGateReplaced, false);
    assert.equal(result.stability.rows.length, 12);
    console.log(JSON.stringify({ stabilityDiagnostic: result.stability.rows.map(({ snapshots, ...r }) => r) }));
  }
  if (!includeCombined) console.log(JSON.stringify({ artifacts, cases: result.results.length, repulsionCases: result.repulsion.length,
    linkCases: result.links.length, adapter: result.adapter,
    maxLinkError: result.links.length ? Math.max(...result.links.flatMap((r) => r.checkpoints.map((c) => c.maxError))) : null,
    maxRepulsionError: Math.max(...result.repulsion.flatMap((r) => r.checkpoints.map((c) => c.maxError))),
    maxError: Math.max(...result.results.flatMap((r) => r.checkpoints.map((c) => c.maxError))) }));
} catch (error) {
  writeFileSync(resolve(artifacts, "failure.json"), JSON.stringify({ errors, error: String(error) }, null, 2));
  throw error;
} finally { clearTimeout(watchdog); if (interrupt) process.off("SIGINT", interrupt); await browser?.close(); await server?.httpServer.close(); }
