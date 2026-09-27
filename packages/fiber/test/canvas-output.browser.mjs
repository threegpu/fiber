// Real WebGPU reference: the unchanged renderer path versus Canvas's capture
// and final display, with no overlays. Run: node packages/fiber/test/canvas-output.browser.mjs
import { createServer } from "vite";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import puppeteer from "puppeteer-core";
import sharp from "sharp";

const root = fileURLToPath(new URL(".", import.meta.url));
const repo = resolve(root, "../../..");
const partialOnly = process.argv.includes("--partial-only");
const ownerRevision = process.argv
  .find((arg) => arg.startsWith("--owner-revision="))
  ?.slice(17);
if (ownerRevision && !/^[a-f0-9]{7,40}$/.test(ownerRevision))
  throw new Error("Use a commit hash for --owner-revision");
const priorOwner = ownerRevision
  ? execFileSync(
      "git",
      ["show", `${ownerRevision}:packages/fiber/src/canvas-output.ts`],
      { cwd: repo, encoding: "utf8" },
    )
  : undefined;
const executablePath = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((path) => path && existsSync(path));
if (!executablePath)
  throw new Error("Set CHROME_PATH to a WebGPU Chrome executable");
const artifacts =
  process.argv.find((arg) => arg.startsWith("--artifacts="))?.slice(12) ??
  "/private/tmp/canvas-output-proof";
mkdirSync(artifacts, { recursive: true });
const server = await createServer({
  configFile: false,
  root,
  plugins: priorOwner
    ? [
        {
          name: "canvas-output-regression-reference",
          enforce: "pre",
          load(id) {
            if (id === resolve(repo, "packages/fiber/src/canvas-output.ts"))
              return priorOwner;
          },
        },
      ]
    : [],
  server: { host: "127.0.0.1", port: 0 },
  resolve: {
    alias: {
      "three/webgpu": resolve(repo, "node_modules/three/build/three.webgpu.js"),
      "three/tsl": resolve(repo, "node_modules/three/build/three.tsl.js"),
    },
  },
});
await server.listen();
let browser;
try {
  browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: ["--enable-unsafe-webgpu"],
  });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  const cases = [
    ["scene", {}],
    ["flat", { flat: true }],
    ["transparent", { transparent: true }],
    ["effects", { effect: true }],
    ["effects-transparent", { effect: true, transparent: true }],
    [
      "transparent-only-linear",
      { opaque: false, flat: true, linear: true, transparent: true },
    ],
    ["resize-dpr", { width: 137, height: 93, dpr: 2 }],
    ["fractional-dpr", { width: 161, height: 121, dpr: 1.5 }],
    ["partial", { partial: true }],
  ];
  const results = [];
  const pixelFailures = [];
  const compareRaw = (reference, composed) => {
    assert.equal(reference.length, composed.length);
    let rawMismatches = 0,
      rawAlphaMismatches = 0;
    for (let index = 0; index < reference.length; index++) {
      if (reference[index] !== composed[index]) {
        rawMismatches++;
        if (index % 4 === 3) rawAlphaMismatches++;
      }
    }
    return { rawMismatches, rawAlphaMismatches };
  };
  const lifecycle = [];
  for (const surface of ["half", "byte"]) {
    await page.goto(
      `${server.resolvedUrls.local[0]}canvas-output.html?format=${surface}`,
    );
    await page.waitForFunction(() => window.canvasReady, { timeout: 30000 });
    for (const [caseName, options] of partialOnly ? [] : cases) {
      const name = `${surface}-${caseName}`;
      const reference = await page.evaluate(
        (options) => window.canvasProof.render({ ...options, composed: false }),
        options,
      );
      const composed = await page.evaluate(
        (options) => window.canvasProof.render({ ...options, composed: true }),
        options,
      );
      const decode = (image) => Buffer.from(image.split(",")[1], "base64");
      const first = decode(reference.image),
        second = decode(composed.image);
      writeFileSync(resolve(artifacts, `${name}-reference.png`), first);
      writeFileSync(resolve(artifacts, `${name}-composed.png`), second);
      const a = await sharp(first).raw().toBuffer(),
        b = await sharp(second).raw().toBuffer();
      assert.equal(a.length, b.length);
      let differingChannels = 0,
        maxDelta = 0;
      for (let i = 0; i < a.length; i++) {
        const delta = Math.abs(a[i] - b[i]);
        if (delta) differingChannels++;
        maxDelta = Math.max(maxDelta, delta);
      }
      assert.deepEqual(
        composed.targetSize,
        composed.drawingSize,
        `${name} size`,
      );
      assert.equal(
        composed.presents,
        options.partial ? 2 : 1,
        `${name} present count`,
      );
      assert.equal(composed.events.at(-1), "present");
      const result = {
        name,
        differingChannels,
        maxDelta,
        ...compareRaw(reference.raw, composed.raw),
        drawingSize: composed.drawingSize,
        events: composed.events,
      };
      console.log(JSON.stringify(result));
      results.push(result);
      if (differingChannels || result.rawMismatches) pixelFailures.push(name);
    }
    const clearCases = partialOnly
      ? []
      : [{}, { alpha: 0.35 }, { linear: true }];
    // Partial frames use a persistent Three target below. A newly acquired
    // swapchain surface has no prior-frame contents to preserve.
    for (const options of clearCases) {
      const reference = await page.evaluate(
        (options) => window.canvasProof.clears({ ...options, composed: false }),
        options,
      );
      const composed = await page.evaluate(
        (options) => window.canvasProof.clears({ ...options, composed: true }),
        options,
      );
      for (let index = 0; index < reference.length; index++) {
        const name = `${surface}-clear-${JSON.stringify(options)}-${index}`;
        const first = Buffer.from(
          reference[index].image.split(",")[1],
          "base64",
        );
        const second = Buffer.from(
          composed[index].image.split(",")[1],
          "base64",
        );
        writeFileSync(resolve(artifacts, `${name}-reference.png`), first);
        writeFileSync(resolve(artifacts, `${name}-composed.png`), second);
        const a = await sharp(first).ensureAlpha().raw().toBuffer();
        const b = await sharp(second).ensureAlpha().raw().toBuffer();
        let differingChannels = 0,
          alphaMismatches = 0,
          maxDelta = 0;
        for (let channel = 0; channel < a.length; channel++) {
          const delta = Math.abs(a[channel] - b[channel]);
          if (delta) {
            differingChannels++;
            if (channel % 4 === 3) alphaMismatches++;
          }
          maxDelta = Math.max(maxDelta, delta);
        }
        const result = {
          name,
          flags: reference[index].flags,
          stage: reference[index].stage,
          differingChannels,
          alphaMismatches,
          maxDelta,
          ...compareRaw(reference[index].raw, composed[index].raw),
        };
        console.log(JSON.stringify(result));
        results.push(result);
        if (differingChannels || result.rawMismatches) pixelFailures.push(name);
      }
    }
    for (const options of partialOnly ? [] : [{}, { linear: true }]) {
      const reference = await page.evaluate(
        (options) =>
          window.canvasProof.offscreenClears({ ...options, composed: false }),
        options,
      );
      const composed = await page.evaluate(
        (options) =>
          window.canvasProof.offscreenClears({ ...options, composed: true }),
        options,
      );
      for (let index = 0; index < reference.length; index++) {
        const name = `${surface}-offscreen-clear-${JSON.stringify(options)}-${index}`;
        const result = {
          name,
          kind: reference[index].kind,
          flags: reference[index].flags,
          ...compareRaw(reference[index].raw, composed[index].raw),
        };
        results.push(result);
        if (result.rawMismatches) pixelFailures.push(name);
      }
    }
    for (const autoClear of [false, true])
      for (const linear of [false, true]) {
        for (const transparent of [false, true])
          for (const overlay of [false, true]) {
            const options = { autoClear, linear, transparent, overlay };
            const reference = await page.evaluate(
              (options) =>
                window.canvasProof.partialFrames({
                  ...options,
                  composed: false,
                }),
              options,
            );
            const composed = await page.evaluate(
              (options) =>
                window.canvasProof.partialFrames({
                  ...options,
                  composed: true,
                }),
              options,
            );
            assert.equal(reference.length, composed.length);
            for (let index = 0; index < reference.length; index++) {
              const name = `${surface}-persistent-${JSON.stringify(options)}-${reference[index].name}`;
              const result = {
                name,
                ...compareRaw(reference[index].raw, composed[index].raw),
              };
              results.push(result);
              if (result.rawMismatches) pixelFailures.push(name);
            }
            console.log(
              JSON.stringify({
                surface,
                partialFrames: options,
                frames: reference.length,
                rawMismatches: results
                  .slice(-reference.length)
                  .reduce((sum, row) => sum + row.rawMismatches, 0),
              }),
            );
          }
      }
    if (partialOnly) {
      await page.evaluate(() => window.canvasProof.dispose());
      continue;
    }
    // Restore a sized owner for the existing lifecycle proofs.
    await page.evaluate(() => window.canvasProof.render({ composed: true }));
    assert.deepEqual(
      await page.evaluate(() => window.canvasProof.offscreen()),
      { preserved: true, presents: 0 },
    );
    const resize = await page.evaluate(() => window.canvasProof.resize());
    for (const row of resize) {
      assert.deepEqual(row.target, row.drawing);
      assert.equal(row.sameImage, true);
      assert.equal(row.presents, 1);
    }
    for (const options of [
      {},
      { effect: true },
      { transparent: true },
      { effect: true, transparent: true },
    ]) {
      const baseline = await page.evaluate(
        (options) => window.canvasProof.render({ composed: true, ...options }),
        options,
      );
      const overlay = await page.evaluate(() => window.canvasProof.overlays());
      const baselinePixels = await sharp(
        Buffer.from(baseline.image.split(",")[1], "base64"),
      )
        .ensureAlpha()
        .raw()
        .toBuffer();
      const transformedPixels = await sharp(
        Buffer.from(overlay.transformed.split(",")[1], "base64"),
      )
        .ensureAlpha()
        .raw()
        .toBuffer();
      let maxOverlayDelta = 0;
      for (let i = 0; i < baselinePixels.length; i += 4) {
        // swap G/B then R/G maps (R,G,B,A) to (B,R,G,A).
        for (const [output, input] of [
          [0, 2],
          [1, 0],
          [2, 1],
          [3, 3],
        ]) {
          maxOverlayDelta = Math.max(
            maxOverlayDelta,
            Math.abs(transformedPixels[i + output] - baselinePixels[i + input]),
          );
        }
      }
      assert.equal(
        maxOverlayDelta,
        0,
        "Ordered overlays changed completed RGBA values",
      );
      assert.deepEqual(
        overlay.log.filter((item) => item.startsWith("compose:")),
        [
          "compose:identity",
          "compose:swap-gb",
          "compose:swap-rg",
          "compose:identity",
          "compose:swap-gb",
          "compose:swap-rg",
        ],
      );
      assert.equal(
        overlay.log.filter((item) => item.startsWith("create:")).length,
        3,
      );
      assert.equal(
        overlay.log.filter((item) => item.startsWith("resize:")).length,
        6,
      );
      assert.equal(overlay.resourcesDisposed, 6); // One resize and final disposal per auxiliary target.
      assert.equal(overlay.lifecycleDisposed, 3);
      assert.equal(overlay.rawMismatch, 0, "Raw GPU RGBA changed");
      assert.equal(overlay.presents, 3);
      assert.equal(overlay.allocatedTextures - overlay.baselineTextures, 6);
      assert.equal(overlay.remainingTextures, overlay.baselineTextures);
      lifecycle.push({
        surface,
        options,
        overlays: { ...overlay, transformed: undefined, maxOverlayDelta },
      });
    }
    const reactOverlay = await page.evaluate(() =>
      window.canvasProof.reactOverlay(),
    );
    assert.deepEqual(reactOverlay, { composed: true, disposed: 1 });
    lifecycle.push({ surface, reactOverlay });
    // Restore the original size before the C1 resource-count proof.
    await page.evaluate(() => window.canvasProof.render({ composed: true }));
    const disposal = await page.evaluate(() => window.canvasProof.dispose());
    console.log(JSON.stringify({ surface, resize, disposal }));
    lifecycle.push({ surface, resize, disposal });
    assert.deepEqual(disposal, {
      imageDisposals: 1,
      materialDisposals: 2,
      releasedTextures: 5,
      restored: true,
    });
  }
  assert.deepEqual(errors, []);
  writeFileSync(
    resolve(artifacts, "result.json"),
    JSON.stringify(
      {
        ownerRevision: ownerRevision ?? "working-tree",
        cases: results,
        lifecycle,
        errors,
        pixelFailures,
      },
      null,
      2,
    ),
  );
  assert.deepEqual(
    pixelFailures,
    [],
    "Original and Canvas pixels/alpha changed",
  );
  console.log(`Canvas output proof passed. Artifacts: ${artifacts}`);
} finally {
  await browser?.close();
  await server.close();
}
