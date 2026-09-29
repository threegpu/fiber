// Real WebGPU reference: the unchanged renderer path versus Canvas's owner.
// With no overlay the owner must be plain Three (same bytes, draws, surface
// acquisitions and textures). With a passthrough overlay, the capture and
// final display must reproduce the same bytes.
// Run: node packages/fiber/test/canvas-output.browser.mjs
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
      const empty = await page.evaluate(
        (options) => window.canvasProof.render({ ...options, composed: true }),
        options,
      );
      // No overlay: nothing allocated, drawn, or acquired beyond plain Three.
      assert.equal(empty.targetSize, undefined, `${name} empty allocated`);
      const draws = (events) => events.filter((event) => event !== "present");
      assert.deepEqual(draws(empty.events), reference.events, `${name} empty draws`);
      assert.equal(empty.events.at(-1), "present");
      assert.equal(empty.textures, reference.textures, `${name} empty textures`);
      assert.equal(
        empty.acquisitions,
        reference.acquisitions,
        `${name} empty acquisitions`,
      );
      assert.equal(empty.presents, options.partial ? 2 : 1, `${name} empty presents`);
      const emptyRaw = compareRaw(reference.raw, empty.raw);
      console.log(JSON.stringify({ name: `${name}-no-overlay`, ...emptyRaw }));
      if (emptyRaw.rawMismatches) pixelFailures.push(`${name}-no-overlay`);
      const composed = await page.evaluate(
        (options) =>
          window.canvasProof.render({ ...options, composed: true, identity: true }),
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
        (options) =>
          window.canvasProof.clears({ ...options, composed: true, identity: true }),
        options,
      );
      const empty = await page.evaluate(
        (options) => window.canvasProof.clears({ ...options, composed: true }),
        options,
      );
      for (let index = 0; index < reference.length; index++) {
        const name = `${surface}-clear-no-overlay-${JSON.stringify(options)}-${index}`;
        const result = { name, ...compareRaw(reference[index].raw, empty[index].raw) };
        results.push(result);
        if (result.rawMismatches) pixelFailures.push(name);
      }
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
    // 0 -> 1 -> 0 overlays on one live owner, each frame against plain Three.
    for (const options of [{}, { effect: true }]) {
      const t = await page.evaluate(
        (options) => window.canvasProof.transition(options),
        options,
      );
      const label = `${surface}-transition-${JSON.stringify(options)}`;
      console.log(JSON.stringify({ name: label, ...t }));
      lifecycle.push({ surface, transition: options, result: t });
      for (const key of ["emptyMismatches", "overlaidMismatches", "afterMismatches"])
        if (t[key]) pixelFailures.push(`${label}-${key}`);
      for (const stage of ["empty", "after"]) {
        assert.deepEqual(
          t[stage].events.filter((event) => event !== "present"),
          t.plain.events,
          `${label} ${stage} draws`,
        );
        assert.equal(t[stage].textures, t.plain.textures, `${label} ${stage} textures`);
        assert.equal(
          t[stage].acquisitions,
          t.plain.acquisitions,
          `${label} ${stage} acquisitions`,
        );
        assert.equal(t[stage].image, false, `${label} ${stage} image`);
      }
      assert.ok(t.overlaid.textures > t.plain.textures, `${label} overlay allocates`);
      assert.equal(t.overlaid.image, true);
      for (const stage of ["plain", "empty", "overlaid", "after"])
        assert.equal(t[stage].presents, stage === "plain" ? 0 : 1, `${label} ${stage} presents`);
    }
    // Frames that load prior color (autoClearColor=false) after presented
    // plain frames. Plain Three keeps nothing across presented frames; the
    // no-overlay owner must match that exactly. With an overlay registered
    // mid-session, the first loading frame matches plain Three too (the
    // retained image starts empty), and later ones keep what Canvas retained.
    for (const tone of [false, true]) {
      const run = (options) =>
        page.evaluate((options) => window.canvasProof.retainedLoad(options), {
          ...options,
          tone,
        });
      const plain = await run({ composed: false, overlay: false });
      const empty = await run({ composed: true, overlay: false });
      const over = await run({ composed: true, overlay: true });
      const label = `${surface}-retained-load-tone=${tone}`;
      const at = (raw, x, y, c) => raw[(y * 80 + x) * 4 + c];
      let emptyMismatches = 0,
        seamMismatches = 0,
        retainedMismatches = 0;
      for (let index = 0; index < plain.length; index++)
        emptyMismatches += compareRaw(plain[index].raw, empty[index].raw).rawMismatches;
      for (const name of ["plain-full", "plain-again", "load-left", "load-after"]) {
        const index = plain.findIndex((frame) => frame.name === name);
        seamMismatches += compareRaw(plain[index].raw, over[index].raw).rawMismatches;
      }
      const left = over.findIndex((frame) => frame.name === "load-left");
      const right = over.findIndex((frame) => frame.name === "load-right");
      for (let y = 0; y < 60; y++)
        for (let x = 0; x < 80; x++)
          for (let c = 0; c < 4; c++) {
            const expected =
              x < 40 ? at(over[left].raw, x, y, c) : at(plain[right].raw, x, y, c);
            if (at(over[right].raw, x, y, c) !== expected) retainedMismatches++;
          }
      // The retained half is real content, not zeros that happen to match.
      assert.notEqual(at(over[right].raw, 10, 30, 3), 0, `${label} retained alpha`);
      assert.equal(at(plain[right].raw, 10, 30, 3), 0, `${label} plain keeps nothing`);
      const result = { name: label, emptyMismatches, seamMismatches, retainedMismatches };
      console.log(JSON.stringify(result));
      results.push({ ...result, rawMismatches: emptyMismatches + seamMismatches + retainedMismatches });
      if (emptyMismatches || seamMismatches || retainedMismatches) pixelFailures.push(label);
    }
    // Restore a sized owner for the existing lifecycle proofs.
    await page.evaluate(() =>
      window.canvasProof.render({ composed: true, identity: true }),
    );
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
      // Three overlay targets and three auxiliaries, plus the lazily
      // allocated capture (color + depth) and display image. With output
      // conversion, Three also keeps a frame buffer (color + depth) per
      // output target, so the capture brings its own. Effects render the
      // screen quad without conversion.
      assert.equal(
        overlay.allocatedTextures - overlay.baselineTextures,
        options.effect ? 9 : 11,
      );
      assert.equal(overlay.pendingRelease, true);
      assert.equal(overlay.released, true);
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
    // V3: a factory that wraps render() to present still yields exactly one
    // present per frame, never mid-capture.
    const handWritten = await page.evaluate(() =>
      window.canvasProof.handWrittenFactory(),
    );
    const once = [["after-display"], ["after-display"], ["after-display"]];
    assert.deepEqual(handWritten, { plain: once, overlaid: once }, "hand-written factory presents");
    // V4: the real web Canvas under StrictMode. A re-registered chart keeps
    // its place among equal orders; an Activity hide/show leaves a working
    // owner; every pass created is disposed once.
    const canvasLifecycle = await page.evaluate(() =>
      window.canvasProof.canvasLifecycle(),
    );
    console.log(JSON.stringify({ surface, canvasLifecycle }));
    assert.deepEqual(
      { ...canvasLifecycle, created: undefined },
      {
        mounted: ["A", "B"],
        reregistered: ["A", "B"],
        shown: ["A", "B"],
        failures: [],
        balanced: true,
        created: undefined,
      },
      "Canvas lifecycle",
    );
    lifecycle.push({ surface, reactOverlay, canvasLifecycle });
    // Restore the original size before the C1 resource-count proof.
    await page.evaluate(() =>
      window.canvasProof.render({ composed: true, identity: true }),
    );
    const disposal = await page.evaluate(() => window.canvasProof.dispose());
    console.log(JSON.stringify({ surface, resize, disposal }));
    lifecycle.push({ surface, resize, disposal });
    // Display, snapshot, and the passthrough overlay's composition material.
    // Textures: the capture surface's five (see overlays above) plus the
    // passthrough overlay's target.
    assert.deepEqual(disposal, {
      imageDisposals: 1,
      materialDisposals: 3,
      releasedTextures: 6,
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
