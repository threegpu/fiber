// Shader-program probe for one route of an `expo export -p web` build: open it in headless Chrome, count the
// WGSL shader modules and render pipelines the page creates over a flight, and fail when the number of DISTINCT
// shader sources is large. A route that builds the same material for every chunk should compile a handful of
// programs; /world compiled 3,002 distinct vertex shaders in 30 s (about 100 per second, memory growing 188 to
// 351 MB in 70 s) because each small InstancedMesh took three's uniform-buffer path, which bakes a per-mesh
// `NodeBuffer_<id>` into the source. It counts what the page asks the GPU for, so it does not depend on the HUD.
//
//   npm run world-shaders                                  exports the web build first, then measures /world
//   node scripts/world-shaders.mjs <export-dir> [route=/world] [seconds=30]
//
// Needs Chrome with real WebGPU (CHROME_PATH or a standard install). A GPU-less CI runner's software WebGPU fails
// some heavy routes (see web-smoke.mjs), so this is a local probe, not a CI step.
//
// It also counts the scatter meshes the page creates, by their instance-matrix buffers (capacity 1,025 matrices
// x 64 bytes, see instance-capacity.ts, at the default 64 KiB uniform limit of desktop Chrome). Every tier change
// used to remount a chunk's meshes: 2,280 of those buffers in 30 s of flying. A tier change now updates in place,
// so only a chunk streaming in makes meshes (about 4.6 a chunk): 785 in 30 s. three never frees an instance
// buffer of a removed mesh, so each avoidable mesh is memory that stays.
//
// MAX_DISTINCT_SOURCES is the bound. A good run is about 26 (terrain, water, sky, one program per scatter
// material); the leak was about 3,000 in 30 s. 100 leaves room for new materials and still catches a per-mesh program.

import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { serve } from "./web-smoke.mjs";

export const MAX_DISTINCT_SOURCES = 100;
// Between the 785 of the in-place build and the 2,280 of the remount-every-tier build, for 30 s of /world.
export const INSTANCE_MATRIX_BUFFER_BYTES = (Math.floor(65536 / 64) + 1) * 64;
export const MAX_SCATTER_MESHES_CREATED = 1200;
// A good /world run creates about 20 pipelines. Fewer than this means the scene did not draw, whatever else ran.
export const MIN_PIPELINES = 5;

// Real paths on both sides: import.meta.url is the real path, argv[1] is as typed (a symlink would skip the probe and exit 0).
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let [dist, route = "/world", seconds = "30"] = process.argv.slice(2);
  if (!dist) {
    dist = mkdtempSync(join(tmpdir(), "fiber-example-shaders-"));
    execSync(`npx --no-install expo export -p web --output-dir ${dist} --clear`, { cwd: resolve(dirname(fileURLToPath(import.meta.url)), ".."), stdio: "inherit" });
  }
  assert.ok(existsSync(`${dist}/index.html`), `no index.html in ${dist}: pass an \`expo export -p web\` directory`);
  const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((path) => path && existsSync(path));
  assert.ok(executablePath, "needs Chrome: set CHROME_PATH");

  const server = await serve(dist);
  const browser = await puppeteer.launch({ executablePath, headless: true, args: [...(process.env.CI ? ["--no-sandbox"] : []), "--enable-unsafe-webgpu"] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 412, height: 915 });
    await page.evaluateOnNewDocument((bytes) => {
      const seen = (window.__shaders = { modules: 0, pipelines: 0, buffers: 0, matrixBuffers: 0, sources: new Set() });
      if (typeof GPUDevice === "undefined") return;
      const wrap = (name, count) => {
        const original = GPUDevice.prototype[name];
        GPUDevice.prototype[name] = function (...args) {
          try { count(args[0]); } catch {}
          return original.apply(this, args);
        };
      };
      wrap("createShaderModule", (descriptor) => { seen.modules++; seen.sources.add(descriptor.code); });
      wrap("createRenderPipeline", () => { seen.pipelines++; });
      wrap("createRenderPipelineAsync", () => { seen.pipelines++; });
      wrap("createBuffer", (descriptor) => { seen.buffers++; if (descriptor.size === bytes) seen.matrixBuffers++; });
    }, INSTANCE_MATRIX_BUFFER_BYTES);
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(String(error.message ?? error).split("\n")[0]));
    await page.goto(`http://127.0.0.1:${server.address().port}${route}`, { waitUntil: "load" });
    await new Promise((done) => setTimeout(done, Number(seconds) * 1000));
    const result = await page.evaluate(() => ({ modules: window.__shaders?.modules ?? -1, pipelines: window.__shaders?.pipelines ?? -1, buffers: window.__shaders?.buffers ?? -1, matrixBuffers: window.__shaders?.matrixBuffers ?? -1, distinctSources: window.__shaders?.sources.size ?? -1 }));
    console.log(`${route} after ${seconds} s: ${result.modules} shader modules, ${result.pipelines} render pipelines, ${result.distinctSources} distinct sources (bound ${MAX_DISTINCT_SOURCES}), ${result.buffers} buffers created, ${result.matrixBuffers} scatter mesh matrix buffers (bound ${MAX_SCATTER_MESHES_CREATED})`);
    // 0 modules means the page never reached the GPU (no WebGPU, or the route failed): say so, never pass on it.
    assert.ok(result.modules > 0, `no shader module was created on ${route}: the page did not reach WebGPU, so nothing was measured`);
    assert.ok(result.pipelines >= MIN_PIPELINES, `only ${result.pipelines} render pipelines on ${route} (at least ${MIN_PIPELINES} expected): the scene did not draw, so the count proves nothing`);
    assert.deepEqual(pageErrors, [], `the page threw while ${route} ran: ${pageErrors[0]}`);
    // A floor too: the buffer size is the instance matrix at the DEFAULT 64 KiB uniform limit. If this Chrome or app
    // raises that limit the count would be 0 and the ceiling below would pass on nothing.
    assert.ok(result.matrixBuffers > 0, `no ${INSTANCE_MATRIX_BUFFER_BYTES}-byte instance matrix buffer was created on ${route}: the uniform buffer limit is not the default, so the scatter meshes were not counted`);
    assert.ok(result.matrixBuffers <= MAX_SCATTER_MESHES_CREATED, `${route} created ${result.matrixBuffers} scatter meshes in ${seconds} s (bound ${MAX_SCATTER_MESHES_CREATED}): meshes are being remounted while it runs, not just created as chunks stream in`);
    assert.ok(result.distinctSources <= MAX_DISTINCT_SOURCES, `${route} compiled ${result.distinctSources} distinct shader sources in ${seconds} s (bound ${MAX_DISTINCT_SOURCES}): programs are being created per chunk or per mesh`);
    console.log("world shaders: OK");
  } catch (error) {
    console.error(`world shaders: FAILED, ${error.message}`);
    process.exitCode = 1;
  } finally {
    await browser.close();
    server.close();
  }
}
