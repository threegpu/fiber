// Browser truth for GPUGrass. Run the fiber example first, then:
//   pnpm --filter fiber-example gpu-grass-gate -- --url=http://localhost:8091/gpu-grass
// Mutants applied for real: routing mid blades into far failed with mid=0;
// offsetting compute roots failed the independent placement oracle; rendering
// every second tick failed the repeated GPU-completion performance assessment;
// bypassing transformed compute failed by 44,050 count-units; bypassing the
// transformed material moved the fixed-time render hash by 11 bits.

import { existsSync } from "node:fs";
import puppeteer from "puppeteer-core";
import sharp from "sharp";

const chromeCandidates = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium-browser",
  "/usr/bin/chromium",
].filter(Boolean);
const executablePath = chromeCandidates.find((candidate) => existsSync(candidate));
if (!executablePath) {
  throw new Error("no Chrome found — set CHROME_PATH for the GPU grass gate");
}

const option = (name) => {
  const prefix = `--${name}=`;
  return process.argv.slice(2).find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
};
const url = option("url") ?? "http://localhost:8081/gpu-grass?orbit=0";
const screenshotPath = option("screenshot");
const edgeScreenshotPath = option("edge-screenshot");
const transformScreenshotPath = option("transform-screenshot");
const targetBlades = 724 * 724;
const transformedShaderHash = "9140c801c940ca1054a9e482c2543510";

function performanceStats(samples) {
  const fps = samples.map((sample) => sample.completedFrames * 1000 / sample.milliseconds);
  const mean = fps.reduce((sum, value) => sum + value, 0) / fps.length;
  const variance = fps.reduce((sum, value) => sum + (value - mean) ** 2, 0) / fps.length;
  return { fps, mean, standardDeviation: Math.sqrt(variance) };
}

function assessPerformance(grassSamples, baselineSamples) {
  const grass = performanceStats(grassSamples);
  const baseline = performanceStats(baselineSamples);
  const allowedRegression = Math.max(
    0.75,
    3 * Math.hypot(grass.standardDeviation, baseline.standardDeviation),
  );
  return {
    grass,
    baseline,
    allowedRegression,
    absoluteFloor: 58,
    pass: baseline.mean >= 58 &&
      grass.mean >= 58 &&
      grass.mean >= baseline.mean - allowedRegression,
  };
}

async function imageRatios(first, second, lowerStartRatio = 0.35) {
  const firstRaw = await sharp(first).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const secondRaw = await sharp(second).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = firstRaw.info;
  const lowerStart = Math.floor(height * lowerStartRatio);
  let greenPixels = 0;
  let changedPixels = 0;
  let sampledPixels = 0;
  for (let y = lowerStart; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * channels;
      const r = firstRaw.data[offset];
      const g = firstRaw.data[offset + 1];
      const b = firstRaw.data[offset + 2];
      if (g > r * 1.05 && g > b * 1.05) greenPixels++;
      const delta = Math.abs(r - secondRaw.data[offset]) +
        Math.abs(g - secondRaw.data[offset + 1]) +
        Math.abs(b - secondRaw.data[offset + 2]);
      if (delta > 12) changedPixels++;
      sampledPixels++;
    }
  }
  return {
    greenRatio: greenPixels / sampledPixels,
    motionRatio: changedPixels / sampledPixels,
  };
}

async function greenPixelRatio(image, topRatio, bottomRatio) {
  const raw = await sharp(image).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = raw.info;
  const top = Math.floor(height * topRatio);
  const bottom = Math.floor(height * bottomRatio);
  let greenPixels = 0;
  let sampledPixels = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * channels;
      const r = raw.data[offset];
      const g = raw.data[offset + 1];
      const b = raw.data[offset + 2];
      if (g > r * 1.05 && g > b * 1.05) greenPixels++;
      sampledPixels++;
    }
  }
  return greenPixels / sampledPixels;
}

async function transformedImageHash(image) {
  const metadata = await sharp(image).metadata();
  // Exclude the route header and live FPS HUD. Only the deterministic canvas
  // band containing the horizon and transformed blades contributes.
  const top = Math.min(160, Math.max(0, (metadata.height ?? 1) - 1));
  const width = metadata.width ?? 1;
  const height = (metadata.height ?? 1) - top;
  const { data } = await sharp(image)
    .extract({ left: 0, top, width, height })
    .resize(17, 8, { fit: "fill" })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let bits = "";
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 16; x++) {
      bits += data[y * 17 + x] > data[y * 17 + x + 1] ? "1" : "0";
    }
  }
  return BigInt(`0b${bits}`).toString(16).padStart(32, "0");
}

function hashDistance(first, second) {
  let difference = BigInt(`0x${first}`) ^ BigInt(`0x${second}`);
  let distance = 0;
  while (difference > 0n) {
    distance += Number(difference & 1n);
    difference >>= 1n;
  }
  return distance;
}

const browser = await puppeteer.launch({
  executablePath,
  headless: true,
  args: ["--enable-unsafe-webgpu"],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
  page.setDefaultTimeout(120_000);
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.stack ?? error.message));

  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120_000 });
  await page.waitForFunction(
    () => document.body.innerText.includes("524,176 GPU blades"),
  );
  // First compilation allocates the 32 MiB blade buffer and three index
  // buffers. Do not price that one-time work as steady-state frame time.
  await new Promise((resolve) => setTimeout(resolve, 10_000));

  const hasWebGPU = await page.evaluate(async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    return adapter !== null && adapter !== undefined;
  });
  await page.waitForFunction(() =>
    window.__gpuGrassTelemetry?.completedFrames > 60 &&
    typeof window.__gpuGrassTelemetry?.readLODCounts === "function" &&
    typeof window.__gpuGrassTelemetry?.readRenderState === "function" &&
    typeof window.__gpuGrassTelemetry?.readRootPositions === "function"
  );
  const sample = await page.evaluate(async () => {
    const telemetry = window.__gpuGrassTelemetry;
    const windows = [];
    for (let index = 0; index < 3; index++) {
      const firstCompleted = telemetry.completedFrames;
      const start = performance.now();
      await new Promise((resolve) => setTimeout(resolve, 6_000));
      windows.push({
        completedFrames: telemetry.completedFrames - firstCompleted,
        milliseconds: performance.now() - start,
      });
    }
    const lodCounts = await telemetry.readLODCounts();
    return {
      windows,
      telemetryError: telemetry.error,
      lodCounts,
      renderState: telemetry.readRenderState(),
    };
  });

  const first = await page.screenshot({ type: "png" });
  await new Promise((resolve) => setTimeout(resolve, 500));
  const second = await page.screenshot({ type: "png", path: screenshotPath });
  const { greenRatio, motionRatio } = await imageRatios(first, second);
  const lodCounts = sample.lodCounts;
  const renderState = sample.renderState;
  const grassStats = performanceStats(sample.windows);
  const lodRoutingValid = lodCounts.near > 100 &&
    lodCounts.mid > 100 &&
    lodCounts.far > 100 &&
    lodCounts.total > targetBlades * 0.05 &&
    lodCounts.total < targetBlades;
  const expectedSegments = [12, 4, 2];
  const expectedIndexCounts = [72, 24, 12];
  const lodDrawsValid = renderState.lods.length === 3 &&
    renderState.lods.every((tier, index) =>
      tier.segments === expectedSegments[index] &&
      tier.indexCount === expectedIndexCounts[index] &&
      tier.indirectLinked === true &&
      tier.renderSubmissions > 0
    );

  if (
    !hasWebGPU ||
    sample.telemetryError ||
    !lodRoutingValid ||
    !lodDrawsValid ||
    greenRatio < 0.2 ||
    motionRatio < 0.01
  ) {
    throw new Error(JSON.stringify({
      hasWebGPU,
      completedFpsWindows: grassStats,
      lodCounts,
      lodRoutingValid,
      renderState,
      lodDrawsValid,
      greenRatio,
      motionRatio,
      telemetryError: sample.telemetryError,
      errors,
    }, null, 2));
  }

  // Camera-follow regression: cross one exact blade-grid boundary, observe the
  // integer grid index and snapped world centre, then return to the fixed
  // camera before lifecycle checks continue.
  const cameraFollow = await page.evaluate(async () => {
    const telemetry = window.__gpuGrassTelemetry;
    const read = telemetry.readRenderState;
    const readRoots = telemetry.readRootPositions;
    const move = telemetry.setCameraOffset;
    if (!read || !readRoots || !move) {
      throw new Error("GPUGrass camera-follow probe unavailable");
    }
    const initial = read();
    const initialRoots = await readRoots();
    const axis = Math.sqrt(initialRoots.length / 3);
    const f32 = Math.fround;
    const hash21 = (x, z) => {
      let px = f32(f32(x) * f32(123.34));
      let pz = f32(f32(z) * f32(456.21));
      px = f32(px - Math.floor(px));
      pz = f32(pz - Math.floor(pz));
      const offset = f32(
        f32(px * f32(px + f32(45.32))) +
        f32(pz * f32(pz + f32(45.32))),
      );
      px = f32(px + offset);
      pz = f32(pz + offset);
      const product = f32(px * pz);
      return f32(product - Math.floor(product));
    };
    const assessRoots = (roots, state) => {
      const area = state.spacing * axis;
      const halfArea = area * 0.5;
      let finite = true;
      let boundsViolations = 0;
      for (let index = 0; index < roots.length; index += 3) {
        const x = roots[index];
        const y = roots[index + 1];
        const z = roots[index + 2];
        finite &&= Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z);
        if (
          x < state.gridCenter[0] - halfArea - 1e-4 ||
          x > state.gridCenter[0] + halfArea + 1e-4 ||
          z < state.gridCenter[1] - halfArea - 1e-4 ||
          z > state.gridCenter[1] + halfArea + 1e-4 ||
          Math.abs(y) > 1e-5
        ) boundsViolations++;
      }
      const samples = [0, 1, axis - 1, axis, Math.floor(roots.length / 6), axis * axis - 1];
      let maxOracleDelta = 0;
      for (const index of samples) {
        const localX = index % axis;
        const localZ = Math.floor(index / axis);
        const globalX = f32(f32(localX) + f32(state.gridIndex[0]));
        const globalZ = f32(f32(localZ) + f32(state.gridIndex[1]));
        const spacing = f32(state.spacing);
        const shaderArea = f32(area);
        const localRootX = f32(
          f32(f32(f32(localX) + f32(0.5)) / f32(axis) - f32(0.5)) * shaderArea,
        );
        const localRootZ = f32(
          f32(f32(f32(localZ) + f32(0.5)) / f32(axis) - f32(0.5)) * shaderArea,
        );
        const jitterX = f32(f32(hash21(globalX, globalZ) - f32(0.5)) * spacing);
        const jitterZ = f32(
          f32(
            hash21(
              f32(globalX + f32(71.3)),
              f32(globalZ + f32(19.7)),
            ) - f32(0.5),
          ) * spacing,
        );
        const expectedX = f32(
          f32(localRootX + f32(state.gridCenter[0])) + jitterX,
        );
        const expectedZ = f32(
          f32(localRootZ + f32(state.gridCenter[1])) + jitterZ,
        );
        maxOracleDelta = Math.max(
          maxOracleDelta,
          Math.abs(roots[index * 3] - expectedX),
          Math.abs(roots[index * 3 + 1]),
          Math.abs(roots[index * 3 + 2] - expectedZ),
        );
      }
      return { finite, boundsViolations, maxOracleDelta, samples };
    };
    const initialOracle = assessRoots(initialRoots, initial);
    const waitFor = async (predicate) => {
      const deadline = performance.now() + 5_000;
      while (!predicate(read())) {
        if (performance.now() > deadline) throw new Error("GPUGrass camera-follow timeout");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return read();
    };
    move(initial.spacing * 1.1, 0);
    const moved = await waitFor((state) =>
      state.gridIndex[0] === initial.gridIndex[0] + 1
    );
    const movedRoots = await readRoots();
    const movedOracle = assessRoots(movedRoots, moved);
    let xMaxDelta = 0;
    let xEdgeViolations = 0;
    const halfArea = initial.spacing * axis * 0.5;
    for (let z = 0; z < axis; z++) {
      for (let x = 0; x < axis - 1; x++) {
        const oldOffset = (z * axis + x + 1) * 3;
        const newOffset = (z * axis + x) * 3;
        for (let component = 0; component < 3; component++) {
          xMaxDelta = Math.max(
            xMaxDelta,
            Math.abs(initialRoots[oldOffset + component] - movedRoots[newOffset + component]),
          );
        }
      }
      const removedX = initialRoots[(z * axis) * 3];
      const addedX = movedRoots[(z * axis + axis - 1) * 3];
      if (removedX > initial.gridCenter[0] - halfArea + initial.spacing) {
        xEdgeViolations++;
      }
      if (addedX < moved.gridCenter[0] + halfArea - initial.spacing) {
        xEdgeViolations++;
      }
    }

    move(
      0,
      initial.gridCenter[1] + initial.spacing * 1.1 - 8,
    );
    const movedZ = await waitFor((state) =>
      state.gridIndex[0] === initial.gridIndex[0] &&
      state.gridIndex[1] === initial.gridIndex[1] + 1
    );
    const movedZRoots = await readRoots();
    const movedZOracle = assessRoots(movedZRoots, movedZ);
    let zMaxDelta = 0;
    let zEdgeViolations = 0;
    for (let z = 0; z < axis - 1; z++) {
      for (let x = 0; x < axis; x++) {
        const oldOffset = ((z + 1) * axis + x) * 3;
        const newOffset = (z * axis + x) * 3;
        for (let component = 0; component < 3; component++) {
          zMaxDelta = Math.max(
            zMaxDelta,
            Math.abs(initialRoots[oldOffset + component] - movedZRoots[newOffset + component]),
          );
        }
      }
    }
    for (let x = 0; x < axis; x++) {
      const removedZ = initialRoots[x * 3 + 2];
      const addedZ = movedZRoots[((axis - 1) * axis + x) * 3 + 2];
      if (removedZ > initial.gridCenter[1] - halfArea + initial.spacing) {
        zEdgeViolations++;
      }
      if (addedZ < movedZ.gridCenter[1] + halfArea - initial.spacing) {
        zEdgeViolations++;
      }
    }

    move(0, 0);
    const restored = await waitFor((state) =>
      state.gridIndex[0] === initial.gridIndex[0] &&
      state.gridIndex[1] === initial.gridIndex[1]
    );
    return {
      initial,
      moved,
      movedZ,
      restored,
      axis,
      xMaxDelta,
      zMaxDelta,
      xEdgeViolations,
      zEdgeViolations,
      xUnchanged: (axis - 1) * axis,
      zUnchanged: (axis - 1) * axis,
      xRemoved: axis,
      xAdded: axis,
      zRemoved: axis,
      zAdded: axis,
      initialOracle,
      movedOracle,
      movedZOracle,
    };
  });
  const cameraFollowValid =
    cameraFollow.axis === 724 &&
    cameraFollow.initial.gridIndex[0] === 0 &&
    cameraFollow.moved.gridIndex[0] === 1 &&
    cameraFollow.moved.gridIndex[1] === cameraFollow.initial.gridIndex[1] &&
    Math.abs(
      cameraFollow.moved.gridCenter[0] -
      (cameraFollow.initial.gridCenter[0] + cameraFollow.initial.spacing)
    ) < 1e-9 &&
    cameraFollow.movedZ.gridIndex[0] === cameraFollow.initial.gridIndex[0] &&
    cameraFollow.movedZ.gridIndex[1] === cameraFollow.initial.gridIndex[1] + 1 &&
    Math.abs(
      cameraFollow.movedZ.gridCenter[1] -
      (cameraFollow.initial.gridCenter[1] + cameraFollow.initial.spacing)
    ) < 1e-9 &&
    cameraFollow.xMaxDelta < 3e-5 &&
    cameraFollow.zMaxDelta < 3e-5 &&
    cameraFollow.initialOracle.finite &&
    cameraFollow.movedOracle.finite &&
    cameraFollow.movedZOracle.finite &&
    cameraFollow.initialOracle.boundsViolations === 0 &&
    cameraFollow.movedOracle.boundsViolations === 0 &&
    cameraFollow.movedZOracle.boundsViolations === 0 &&
    cameraFollow.initialOracle.maxOracleDelta < 1e-4 &&
    cameraFollow.movedOracle.maxOracleDelta < 1e-4 &&
    cameraFollow.movedZOracle.maxOracleDelta < 1e-4 &&
    cameraFollow.xEdgeViolations === 0 &&
    cameraFollow.zEdgeViolations === 0 &&
    cameraFollow.xRemoved === 724 &&
    cameraFollow.xAdded === 724 &&
    cameraFollow.zRemoved === 724 &&
    cameraFollow.zAdded === 724 &&
    cameraFollow.xUnchanged === 723 * 724 &&
    cameraFollow.zUnchanged === 723 * 724 &&
    cameraFollow.restored.gridCenter[0] === cameraFollow.initial.gridCenter[0] &&
    cameraFollow.restored.gridCenter[1] === cameraFollow.initial.gridCenter[1];
  if (!cameraFollowValid) {
    throw new Error(JSON.stringify({ cameraFollow }, null, 2));
  }

  // Lifecycle and performance regression. The same browser run measures three
  // long windows with grass and three without it, then prices the difference
  // against observed variance plus an absolute safety floor. A real render-
  // every-second-tick mutant must fail that exact assessment.
  const lifecycle = await page.evaluate(async () => {
    const telemetry = window.__gpuGrassTelemetry;
    const read = telemetry.readResourceCounts;
    const setMounted = telemetry.setGrassMounted;
    const setRenderDivisor = telemetry.setRenderDivisor;
    if (!read || !setMounted || !setRenderDivisor) {
      throw new Error("GPUGrass lifecycle probe unavailable");
    }
    const sampleWindows = async (count, milliseconds) => {
      const windows = [];
      for (let index = 0; index < count; index++) {
        const firstCompleted = telemetry.completedFrames;
        const start = performance.now();
        await new Promise((resolve) => setTimeout(resolve, milliseconds));
        windows.push({
          completedFrames: telemetry.completedFrames - firstCompleted,
          milliseconds: performance.now() - start,
        });
      }
      return windows;
    };
    const allocated = read();
    const waitFor = async (predicate) => {
      const deadline = performance.now() + 10_000;
      while (!predicate(read())) {
        if (performance.now() > deadline) throw new Error("GPUGrass lifecycle timeout");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return read();
    };
    setMounted(false);
    const released = await waitFor((current) =>
      current.storageAttributes < allocated.storageAttributes &&
      current.indirectStorageAttributes < allocated.indirectStorageAttributes
    );
    const baselineSamples = await sampleWindows(3, 6_000);
    setMounted(true);
    const remounted = await waitFor((current) =>
      current.storageAttributes === allocated.storageAttributes &&
      current.storageAttributesSize === allocated.storageAttributesSize &&
      current.indirectStorageAttributes === allocated.indirectStorageAttributes &&
      current.indirectStorageAttributesSize === allocated.indirectStorageAttributesSize
    );
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    setRenderDivisor(2);
    const regressionSamples = await sampleWindows(2, 4_000);
    setRenderDivisor(1);
    return { allocated, released, remounted, baselineSamples, regressionSamples };
  });
  const performance = assessPerformance(sample.windows, lifecycle.baselineSamples);
  const regressionPerformance = assessPerformance(
    lifecycle.regressionSamples,
    lifecycle.baselineSamples,
  );
  const storageCountReleased = lifecycle.allocated.storageAttributes -
    lifecycle.released.storageAttributes;
  const storageBytesReleased = lifecycle.allocated.storageAttributesSize -
    lifecycle.released.storageAttributesSize;
  const indirectCountReleased = lifecycle.allocated.indirectStorageAttributes -
    lifecycle.released.indirectStorageAttributes;
  const indirectBytesReleased = lifecycle.allocated.indirectStorageAttributesSize -
    lifecycle.released.indirectStorageAttributesSize;
  const expectedStorageBytes = targetBlades * (64 + 3 * 4);
  if (
    storageCountReleased !== 4 ||
    storageBytesReleased !== expectedStorageBytes ||
    indirectCountReleased !== 3 ||
    indirectBytesReleased !== 3 * 5 * 4 ||
    !performance.pass ||
    regressionPerformance.pass
  ) {
    throw new Error(JSON.stringify({
      lifecycle,
      expected: {
        storageCountReleased: 4,
        storageBytesReleased: expectedStorageBytes,
        indirectCountReleased: 3,
        indirectBytesReleased: 60,
      },
      performance,
      regressionPerformance,
    }, null, 2));
  }

  // Parent-transform regression: nested translation, rotation, and nonuniform
  // scale must leave compute roots local while world-space culling and LOD
  // still submit all three tiers. The material's normal matrix covers the same
  // nested transform for both blade-facing and up-biased normals.
  const transformUrl = new URL(url);
  transformUrl.searchParams.set("orbit", "0");
  transformUrl.searchParams.set("transform", "1");
  transformUrl.searchParams.set("windTime", "0");
  await page.goto(transformUrl.toString(), {
    waitUntil: "domcontentloaded",
    timeout: 120_000,
  });
  await page.waitForFunction(() =>
    document.body.innerText.includes("524,176 GPU blades") &&
    window.__gpuGrassTelemetry?.completedFrames > 30 &&
    typeof window.__gpuGrassTelemetry?.readRootPositions === "function"
  );
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  const transformProbe = await page.evaluate(async () => {
    const telemetry = window.__gpuGrassTelemetry;
    const state = telemetry.readRenderState();
    const roots = await telemetry.readRootPositions();
    const counts = await telemetry.readLODCounts();
    const matrix = state.localToWorld;
    const scales = [
      Math.hypot(matrix[0], matrix[1], matrix[2]),
      Math.hypot(matrix[4], matrix[5], matrix[6]),
      Math.hypot(matrix[8], matrix[9], matrix[10]),
    ];
    const halfArea = state.spacing * Math.sqrt(roots.length / 3) * 0.5;
    let localBoundsViolations = 0;
    for (let index = 0; index < roots.length; index += 3) {
      const x = roots[index];
      const y = roots[index + 1];
      const z = roots[index + 2];
      if (
        !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) ||
        x < state.gridCenter[0] - halfArea - 1e-4 ||
        x > state.gridCenter[0] + halfArea + 1e-4 ||
        z < state.gridCenter[1] - halfArea - 1e-4 ||
        z > state.gridCenter[1] + halfArea + 1e-4 ||
        Math.abs(y) > 1e-5
      ) localBoundsViolations++;
    }
    const transformPoint = (matrix, x, y, z) => [
      matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
      matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
      matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
    ];
    const clipPoint = (matrix, x, y, z) => [
      matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
      matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
      matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
      matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15],
    ];
    const oracle = (worldSpace) => {
      const result = { near: 0, mid: 0, far: 0, total: 0 };
      for (let index = 0; index < roots.length; index += 3) {
        const localRoot = [roots[index], roots[index + 1], roots[index + 2]];
        const localCenter = [
          localRoot[0],
          localRoot[1] + state.bladeHalfHeight,
          localRoot[2],
        ];
        const root = worldSpace
          ? transformPoint(state.localToWorld, ...localRoot)
          : localRoot;
        const center = worldSpace
          ? transformPoint(state.localToWorld, ...localCenter)
          : localCenter;
        const clip = clipPoint(state.viewProjection, ...center);
        const margin = state.clipMargin;
        const visible = Math.abs(clip[0]) <= clip[3] + margin &&
          Math.abs(clip[1]) <= clip[3] + margin &&
          clip[2] >= -margin &&
          clip[2] <= clip[3] + margin;
        if (!visible) continue;
        const distance = Math.hypot(
          root[0] - state.cameraPosition[0],
          root[1] - state.cameraPosition[1],
          root[2] - state.cameraPosition[2],
        );
        if (distance < state.lodDistances[0]) result.near++;
        else if (distance < state.lodDistances[1]) result.mid++;
        else result.far++;
        result.total++;
      }
      return result;
    };
    const worldOracle = oracle(true);
    const identityOracle = oracle(false);
    return {
      state,
      counts,
      worldOracle,
      identityOracle,
      scales,
      localBoundsViolations,
      translationLength: Math.hypot(matrix[12], matrix[13], matrix[14]),
    };
  });
  const transformFirst = await page.screenshot({ type: "png" });
  await page.evaluate(() => window.__gpuGrassTelemetry.setWindTime(2.5));
  await new Promise((resolve) => setTimeout(resolve, 500));
  const transformSecond = await page.screenshot({
    type: "png",
    path: transformScreenshotPath,
  });
  const transformImage = await imageRatios(transformFirst, transformSecond);
  const transformHash = await transformedImageHash(transformSecond);
  const transformHashDistance = hashDistance(transformHash, transformedShaderHash);
  const scaleSpan = Math.max(...transformProbe.scales) - Math.min(...transformProbe.scales);
  const worldCountError = ["near", "mid", "far", "total"].reduce(
    (sum, tier) => sum + Math.abs(transformProbe.counts[tier] - transformProbe.worldOracle[tier]),
    0,
  );
  const identityWorldDifference = ["near", "mid", "far", "total"].reduce(
    (sum, tier) => sum + Math.abs(
      transformProbe.identityOracle[tier] - transformProbe.worldOracle[tier]
    ),
    0,
  );
  if (
    transformProbe.translationLength < 0.5 ||
    scaleSpan < 0.2 ||
    transformProbe.localBoundsViolations !== 0 ||
    transformProbe.counts.near < 100 ||
    transformProbe.counts.mid < 100 ||
    transformProbe.counts.far < 100 ||
    worldCountError > 16 ||
    identityWorldDifference < 1_000 ||
    transformHashDistance > 3 ||
    !transformProbe.state.lods.every((tier) => tier.renderSubmissions > 0) ||
    transformImage.greenRatio < 0.1 ||
    transformImage.motionRatio < 0.005
  ) {
    throw new Error(JSON.stringify({
      transformProbe,
      transformImage,
      worldCountError,
      identityWorldDifference,
      transformHash,
      transformHashDistance,
      errors,
    }, null, 2));
  }

  // Edge regression: roots in the forward half of this field sit below the
  // bottom clip plane. Four-metre blades, one-metre widths, and 1.6 m wind are
  // the configured maxima. Green pixels prove the conservative blade sphere,
  // rather than root-only culling, keeps their visible tops.
  const edgeUrl = new URL(url);
  edgeUrl.searchParams.set("orbit", "0");
  edgeUrl.searchParams.set("edge", "1");
  await page.goto(edgeUrl.toString(), {
    waitUntil: "domcontentloaded",
    timeout: 120_000,
  });
  await page.waitForFunction(() =>
    document.body.innerText.includes("65,536 GPU blades") &&
    window.__gpuGrassTelemetry?.completedFrames > 30
  );
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  const edgeImage = await page.screenshot({ type: "png", path: edgeScreenshotPath });
  // This band crosses the expected tall blade tops while excluding the route
  // header and most of the ground. The edge fixture uses a purple ground, so
  // only blade pixels satisfy the green classifier.
  const edgeGrassRatio = await greenPixelRatio(edgeImage, 0.2, 0.75);
  const edgeCounts = await page.evaluate(() =>
    window.__gpuGrassTelemetry.readLODCounts()
  );
  if (edgeGrassRatio < 0.02 || edgeCounts.total === 0) {
    throw new Error(JSON.stringify({ edgeGrassRatio, edgeCounts, errors }, null, 2));
  }

  // Let console/page error events queued by the last readback and screenshot
  // arrive before making the single whole-run assertion.
  await new Promise((resolve) => setTimeout(resolve, 100));
  const edgeTelemetryError = await page.evaluate(() =>
    window.__gpuGrassTelemetry?.error
  );
  if (edgeTelemetryError || errors.length > 0) {
    throw new Error(JSON.stringify({ edgeTelemetryError, errors }, null, 2));
  }

  console.log(
    `gpu grass gate: OK — ${performance.grass.mean.toFixed(2)} GPU-completed fps ` +
      `(baseline ${performance.baseline.mean.toFixed(2)}, ±${performance.allowedRegression.toFixed(2)} allowed), ` +
      `LOD ${lodCounts.near}/${lodCounts.mid}/${lodCounts.far}, ` +
      `3/3 indirect draws at 12/4/2 segments, GPU root oracle + X/Z continuity verified, ` +
      `nested transform verified, slow mutant rejected, ` +
      `${(greenRatio * 100).toFixed(1)}% grass pixels, ` +
      `${(motionRatio * 100).toFixed(1)}% moving pixels, ` +
      `${(edgeGrassRatio * 100).toFixed(1)}% edge grass, ` +
      `7/7 GPU buffers released on remount, zero browser errors`,
  );
  console.log(`transform proof: ${JSON.stringify({
    counts: transformProbe.counts,
    worldOracle: transformProbe.worldOracle,
    identityOracle: transformProbe.identityOracle,
    worldCountError,
    identityWorldDifference,
    transformHash,
    transformHashDistance,
  })}`);
} finally {
  await browser.close();
}
