import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, preview } from "vite";
import puppeteer from "puppeteer-core";

const root = fileURLToPath(new URL(".", import.meta.url));
const repo = resolve(root, "../../..");
const artifacts = process.argv.find((a) => a.startsWith("--artifacts="))?.slice(12)
  ?? mkdtempSync(resolve(tmpdir(), "threegpu-force-integrator-"));
mkdirSync(artifacts, { recursive: true });
const chrome = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome"].find((p) => p && existsSync(p));
assert.ok(chrome, "Set CHROME_PATH to WebGPU Chrome");
let server, browser, watchdog;
const errors = [];
const linkKernelOnly = process.argv.includes("--link-kernel");
const includeLinks = process.argv.includes("--links") || linkKernelOnly;
const includeStability = process.argv.includes("--link-stability");
try {
  await build({ configFile: false, root, logLevel: "warn", resolve: { alias: [
    { find: "three/webgpu", replacement: resolve(repo, "node_modules/three/build/three.webgpu.js") },
    { find: "three/tsl", replacement: resolve(repo, "node_modules/three/build/three.tsl.js") },
  ] }, build: { target: "esnext", outDir: resolve(artifacts, "bundle"), emptyOutDir: true,
    rollupOptions: { input: resolve(root, "force-integrator.html") } } });
  server = await preview({ configFile: false, root, build: { outDir: resolve(artifacts, "bundle") },
    preview: { host: "127.0.0.1", port: 8096, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: false, args: ["--enable-unsafe-webgpu"] });
  const page = await browser.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("console", (m) => { if (m.text().startsWith("LINK_DIAGNOSTICS ")) {
    writeFileSync(resolve(artifacts, "link-diagnostics.json"), m.text().slice(17));
    console.log(m.text());
  } });
  await page.goto(`${server.resolvedUrls.local[0]}force-integrator.html`);
  await page.waitForFunction(() => window.forceIntegratorProof, { timeout: 30000 });
  const result = await Promise.race([
    page.evaluate((links, stability, kernelOnly) => window.forceIntegratorProof(links, stability, kernelOnly), includeLinks, includeStability, linkKernelOnly),
    new Promise((_, reject) => { watchdog = setTimeout(() => reject(new Error("GPU numerical proof exceeded 120 seconds")), 120000); }),
  ]);
  writeFileSync(resolve(artifacts, "result.json"), JSON.stringify({ ...result, errors,
    browser: await browser.version(), capturedAt: new Date().toISOString() }, null, 2));
  assert.deepEqual(errors, []);
  assert.equal(result.results.length, 18);
  assert.equal(result.repulsion.length, 13);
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
  if (includeStability) {
    assert.equal(result.stability.kind, "unapproved-link-stability-diagnostic");
    assert.equal(result.stability.originalGateReplaced, false);
    assert.equal(result.stability.rows.length, 12);
    console.log(JSON.stringify({ stabilityDiagnostic: result.stability.rows.map(({ snapshots, ...r }) => r) }));
  }
  console.log(JSON.stringify({ artifacts, cases: result.results.length, repulsionCases: result.repulsion.length,
    linkCases: result.links.length, adapter: result.adapter,
    maxLinkError: result.links.length ? Math.max(...result.links.flatMap((r) => r.checkpoints.map((c) => c.maxError))) : null,
    maxRepulsionError: Math.max(...result.repulsion.flatMap((r) => r.checkpoints.map((c) => c.maxError))),
    maxError: Math.max(...result.results.flatMap((r) => r.checkpoints.map((c) => c.maxError))) }));
} catch (error) {
  writeFileSync(resolve(artifacts, "failure.json"), JSON.stringify({ errors, error: String(error) }, null, 2));
  throw error;
} finally { clearTimeout(watchdog); await browser?.close(); await server?.httpServer.close(); }
