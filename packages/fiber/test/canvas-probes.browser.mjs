// Red-team probes of Canvas output + overlays in real Chrome WebGPU:
// A resize/DPR, B multi-canvas, C offscreen + demand loop, F transparent
// Canvas over the page, G D3 overlay before its atlas. Separate from canvas-output.browser.mjs so a probe
// finding never fails that gate. Exits 1 when any probe FAILs.
// Run: timeout 590 node packages/fiber/test/canvas-probes.browser.mjs
import { createServer } from "vite";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";
import sharp from "sharp";

const root = fileURLToPath(new URL(".", import.meta.url));
const repo = resolve(root, "../../..");
const executablePath = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((path) => path && existsSync(path));
if (!executablePath) throw new Error("Set CHROME_PATH to a WebGPU Chrome executable");
const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
// Probe G only, optionally against D3 sources from a commit (the mutant run:
// --d3-revision=<V8 commit> registers the overlay only after the atlas loads).
const d3Only = process.argv.includes("--d3-only");
const d3Revision = option("d3-revision");
if (d3Revision && !/^[a-f0-9]{7,40}$/.test(d3Revision)) throw new Error("Use a commit hash for --d3-revision");
const d3Sources = Object.fromEntries(
  (d3Revision ? ["D3.tsx", "shape-renderer.ts"] : []).map((file) => [
    resolve(repo, "packages/d3/src", file),
    execFileSync("git", ["show", `${d3Revision}:packages/d3/src/${file}`], { cwd: repo, encoding: "utf8" }),
  ]),
);
const artifacts = option("artifacts") ?? "/private/tmp/canvas-probes";
mkdirSync(artifacts, { recursive: true });
// Probe G: the server holds each run's atlas response until the page releases it.
const atlasFile = resolve(repo, "packages/d3/src/fonts/Roboto-msdf.png");
const heldAtlas = new Map(), releasedAtlas = new Set();
const server = await createServer({
  configFile: false,
  root,
  // Probe G imports D3 at runtime; scan it here so its deps never trigger a reload.
  optimizeDeps: { entries: ["canvas-probes.html", "../../d3/src/D3.tsx"], exclude: ["expo-asset"] },
  server: { host: "127.0.0.1", port: 0 },
  plugins: [
    {
      name: "d3-held-atlas",
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          const url = new URL(request.url, "http://probe");
          const run = url.searchParams.get("run");
          if (url.pathname === "/__d3-atlas.png") {
            const send = () => {
              response.setHeader("Content-Type", "image/png");
              response.end(readFileSync(atlasFile));
            };
            if (releasedAtlas.has(run)) send();
            else heldAtlas.set(run, [...(heldAtlas.get(run) ?? []), send]);
          } else if (url.pathname === "/__d3-atlas-release") {
            releasedAtlas.add(run);
            for (const send of heldAtlas.get(run) ?? []) send();
            heldAtlas.delete(run);
            response.end("released");
          } else next();
        });
      },
    },
    {
      name: "d3-revision",
      enforce: "pre",
      load(id) {
        return d3Sources[id];
      },
    },
  ],
  resolve: {
    alias: [
      { find: "three/webgpu", replacement: resolve(repo, "node_modules/three/build/three.webgpu.js") },
      { find: "three/tsl", replacement: resolve(repo, "node_modules/three/build/three.tsl.js") },
      // Probe G mounts the real D3 component with fiber's real hooks, without native Canvas deps.
      { find: /^react-native$/, replacement: resolve(repo, "node_modules/react-native-web/dist/index.js") },
      { find: /^@react-native-three\/fiber$/, replacement: resolve(repo, "packages/d3/test/text-fiber.ts") },
    ],
  },
});
await server.listen();

const verdicts = [];
const record = (probe, checks, evidence) => {
  const failed = Object.entries(checks)
    .filter(([, ok]) => !ok)
    .map(([name]) => name);
  verdicts.push({ probe, verdict: failed.length ? "FAIL" : "PASS", failed, evidence });
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

let browser;
const errors = [];
const raw = {};
try {
  browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: ["--enable-unsafe-webgpu"],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 800, height: 600, deviceScaleFactor: 1 });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto(`${server.resolvedUrls.local[0]}canvas-probes.html`);
  await page.waitForFunction(() => window.probesReady, { timeout: 30000 });
  const run = async (probe, fn, judge) => {
    if (d3Only) return;
    const errorsBefore = errors.length;
    try {
      const result = await page.evaluate(fn);
      raw[probe] = result;
      judge(result, errors.slice(errorsBefore));
    } catch (error) {
      verdicts.push({ probe, verdict: "FAIL", failed: ["threw"], evidence: String(error.message ?? error) });
    }
  };

  await run("probe-A-resize-dpr", () => window.probes.resizeDpr(), (r, pageErrors) => {
    const steady = r.rows[0].textures;
    record(
      "probe-A-resize-dpr",
      {
        imageMatchesDrawing: r.rows.every((row) => same(row.image, row.drawing)),
        surfaceMatchesDrawing: r.rows.every((row) => same(row.surface, row.drawing)),
        capturesMatchDrawing: r.rows.every(
          (row) => row.captures.length > 0 && row.captures.every((c) => same(c, row.drawing)),
        ),
        compositionsMatchDrawing: r.rows.every(
          (row) => row.compositions.length === 2 && row.compositions.every((c) => same(c, row.drawing)),
        ),
        overlayPixelsExact: r.rows.every((row) => row.pixels.mismatches === 0),
        texturesStable: r.rows.every((row) => row.textures === steady),
        onePresentPerFrame: r.rows.every((row) => row.presents === 1),
        zeroOverlayPlain: r.zero.every(
          (row) =>
            same(row.events, ["screen"]) &&
            !row.image &&
            row.presents === 1 &&
            row.pixels.mismatches === 0,
        ),
        zeroOverlayReleased: r.zero.every((row) => row.textures === r.baselineTextures),
        noPageErrors: pageErrors.length === 0,
      },
      {
        rows: r.rows.map((row) => ({
          step: row.step,
          drawing: row.drawing,
          image: row.image,
          textures: row.textures,
          mismatches: row.pixels.mismatches,
          first: row.pixels.first,
        })),
        baselineTextures: r.baselineTextures,
        zero: r.zero.map((row) => ({ ...row, pixels: row.pixels.mismatches })),
        pageErrors,
      },
    );
  });

  await run("probe-B-multi-canvas", () => window.probes.multiCanvas(), (r, pageErrors) => {
    record(
      "probe-B-multi-canvas",
      {
        ownersPerRenderer: r.owners.distinct && r.owners.resolveOne && r.owners.resolveTwo,
        eachShowsOnlyItsOwn: r.before.one.mismatches === 0 && r.before.two.mismatches === 0,
        onePresentEach: same(r.before.presents, [1, 1]),
        disposedOneUnresolved: !r.afterDispose.oneResolved,
        otherStillOwned: r.afterDispose.twoResolved,
        otherStillRenders: r.afterDispose.two.mismatches === 0 && r.afterDispose.twoPresents === 1,
        otherTexturesStable: r.afterDispose.twoTexturesStable,
        noPageErrors: pageErrors.length === 0,
      },
      { ...r, pageErrors },
    );
  });

  await run("probe-C1-offscreen", () => window.probes.offscreen(), (r, pageErrors) => {
    record(
      "probe-C1-offscreen",
      {
        offscreenNoCompose: r.passes.every((p) => p.composes === 0 && !p.events.includes("compose")),
        offscreenNoCapture: r.passes.every((p) => p.ownerCaptures === 0),
        offscreenNoPresent: r.passes.every((p) => p.presents === 0),
        offscreenNoOverlayPixels: r.passes.every((p) => p.redPixels === 0),
        screenFrame: r.screen.composes === 1 && r.screen.presents === 1 && r.screen.redInsideMismatches === 0,
        effectsOneComposeOnePresent: r.effects.every((f) => f.composes === 1 && f.presents === 1),
        effectsOverlayOnTop: r.effects.every((f) => f.redInsideMismatches === 0),
        noPageErrors: pageErrors.length === 0,
      },
      { ...r, pageErrors },
    );
  });

  await run("probe-C2-demand", () => window.probes.demand(), (r, pageErrors) => {
    record(
      "probe-C2-demand",
      {
        demandLoopQuiet: r.quiet === 0,
        registerRequestsFrame: r.registered.composes > 0 && r.registered.renders > 0,
        unregisterRequestsFrame: r.unregistered.renders > 0 && !r.unregistered.image,
        noPageErrors: pageErrors.length === 0,
      },
      { ...r, pageErrors },
    );
  });

  // G: D3 registers its overlay at mount, before its font atlas loads. The
  // reference mounts the same chart with the atlas already in the loader cache
  // (a warm-up mount first), so its overlay is present from frame 1 under any
  // D3 ordering. The cold run holds the atlas for 30 frames. Registering only
  // after the atlas (mutant: --d3-revision=7c38aab) lets plain Three frames run
  // first, and Three keeps a canvas frame buffer beside the capture target.
  {
    const probe = "probe-G-d3-overlay-before-atlas";
    const errorsBefore = errors.length;
    try {
      const mount = async (run, holdFrames, release) => {
        if (release) await page.evaluate((run) => fetch(`/__d3-atlas-release?run=${run}`), run);
        const held = await page.evaluate((options) => window.probes.d3Atlas(options), {
          run,
          holdFrames,
          d3Module: `/@fs${resolve(repo, "packages/d3/src/D3.tsx")}`,
          fontData: `/@fs${resolve(repo, "packages/d3/src/fonts/Roboto-Regular.json")}`,
        });
        return { held, ...(await page.evaluate(() => window.probes.d3AtlasRelease())) };
      };
      await mount("warm", 1, true);
      const reference = await mount("warm", 30, false);
      const cold = await mount(`cold-${Date.now()}`, 30, false);
      raw[probe] = { reference, cold };
      const keySets = (frames) => [...new Set(frames.map((frame) => frame.keys.join("+")))];
      const pageErrors = errors.slice(errorsBefore);
      record(
        probe,
        {
          // The subject exists: frames ran and the reference drew text from frame 1.
          referenceDrew: reference.frames.length >= 30 && reference.held.textInk > 0 && reference.held.rectRed > 0,
          referenceCaptureOnly: same(keySets(reference.frames), ["capture"]),
          atlasWasHeld: cold.held.frames >= 30 && cold.held.textInk <= 0,
          coldCaptureFromFrame1: same(keySets(cold.frames), keySets(reference.frames)),
          coldNeverCanvasFrameBuffer: cold.frames.every((frame) => !frame.keys.includes("canvas")),
          coldTexturesMatchReference: cold.textures === reference.textures,
          shapesBeforeAtlas: cold.held.rectRed > 0,
          textAfterAtlas: cold.after.textInk > 0,
          noPageErrors: pageErrors.length === 0,
        },
        {
          reference: { held: reference.held, after: reference.after, textures: reference.textures, buffers: reference.buffers, keySets: keySets(reference.frames) },
          cold: { held: cold.held, after: cold.after, textures: cold.textures, buffers: cold.buffers, keySets: keySets(cold.frames), firstFrames: cold.frames.slice(0, 3) },
          pageErrors,
        },
      );
    } catch (error) {
      verdicts.push({ probe, verdict: "FAIL", failed: ["threw"], evidence: String(error.stack ?? error.message ?? error) });
    }
  }

  // F cases. Controls prove the screenshot path sees this canvas: an opaque
  // green plane, first under plain Three (owner disposed), then through the
  // owner with zero overlays, then with a half red overlay.
  // Premultiplied (.5, 0, 0, .5) over green = (127.5, 127.5, 0).
  // Premultiplied (0, .5, 0, .5) over #ff00ff = (127.5, 127.5, 127.5).
  const GREEN = [0, 255, 0],
    MAGENTA = [255, 0, 255];
  const fCases = [];
  for (const half of [false, true]) {
    const tag = half ? "half" : "byte";
    fCases.push(
      { probe: `probe-F-control-plain-${tag}`, options: { half, control: true, owner: false }, outside: GREEN },
      { probe: `probe-F-control-owner-zero-${tag}`, options: { half, control: true }, outside: GREEN },
      {
        probe: `probe-F-control-owner-overlay-${tag}`,
        options: { half, control: true, overlay: true },
        outside: GREEN,
        inside: [127.5, 127.5, 0],
      },
      { probe: `probe-F-transparent-zero-${tag}`, options: { half }, outside: MAGENTA },
      {
        probe: `probe-F-transparent-overlay-${tag}`,
        options: { half, overlay: true },
        outside: MAGENTA,
        inside: [127.5, 127.5, 127.5],
        surfaceInside: [0, 128, 0, 128],
      },
    );
  }
  for (const { probe, options, outside, inside, surfaceInside } of d3Only ? [] : fCases) {
    const errorsBefore = errors.length;
    try {
      const surface = await page.evaluate((options) => window.probes.transparent(options), options);
      // Let the compositor take the presented frame.
      await new Promise((r) => setTimeout(r, 200));
      const png = await page.screenshot({ clip: { x: 0, y: 0, width: 120, height: 90 } });
      writeFileSync(resolve(artifacts, `${probe}.png`), png);
      await page.evaluate(() => window.probes.transparentDispose());
      const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const px = (x, y) => Array.from(data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 3));
      let outsideMismatches = 0,
        insideMismatches = 0,
        firstOutside,
        firstInside;
      for (let y = 0; y < 90; y++)
        for (let x = 0; x < 120; x++) {
          const within = inside && x >= 20 && x < 60 && y >= 10 && y < 40;
          const got = px(x, y);
          if (within) {
            if (got.some((v, c) => Math.abs(v - inside[c]) > 2)) {
              insideMismatches++;
              firstInside ??= { x, y, got };
            }
          } else if (!same(got, outside)) {
            outsideMismatches++;
            firstOutside ??= { x, y, got };
          }
        }
      const pageErrors = errors.slice(errorsBefore);
      const checks = {
        outsideExact: outsideMismatches === 0,
        insideBlend: insideMismatches === 0,
        presentedOnce: surface.presents === (options.owner === false ? 0 : 1),
        noPageErrors: pageErrors.length === 0,
      };
      if (!options.half && surfaceInside)
        checks.surfaceInsidePremultiplied = same(surface.insideSurface, surfaceInside);
      record(probe, checks, {
        format: surface.format,
        screenshotOutside: px(90, 70),
        screenshotInside: inside ? px(30, 20) : undefined,
        surfaceOutside: surface.outsideSurface,
        surfaceInside: surface.insideSurface,
        outsideMismatches,
        insideMismatches,
        firstOutside,
        firstInside,
        pageErrors,
      });
    } catch (error) {
      verdicts.push({ probe, verdict: "FAIL", failed: ["threw"], evidence: String(error.message ?? error) });
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
writeFileSync(resolve(artifacts, "result.json"), JSON.stringify({ verdicts, raw, errors }, null, 2));
for (const v of verdicts)
  console.log(
    `${v.verdict} ${v.probe}${v.failed.length ? ` failed=${v.failed.join(",")}` : ""}\n  ${JSON.stringify(v.evidence)}`,
  );
const failed = verdicts.filter((v) => v.verdict === "FAIL");
console.log(
  failed.length
    ? `Known findings: ${failed.map((v) => v.probe).join(", ")}. Artifacts: ${artifacts}`
    : `All probes passed. Artifacts: ${artifacts}`,
);
process.exit(failed.length ? 1 : 0);
