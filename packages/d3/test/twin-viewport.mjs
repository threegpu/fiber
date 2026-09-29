import assert from "node:assert/strict";
import sharp from "sharp";

export function assertViewportSize(label, size, width, height) {
  assert.deepEqual({ width: size.width, height: size.height }, { width, height }, `${label}: expected ${width}x${height}`);
}

// Check the actual SVG/canvas, not only their fixed-size screenshot wrapper.
export async function captureTwin(page, { fixture, target, url, width, height, layer = "all" }) {
  await page.goto(`${url}/d3-twin?fixture=${fixture}&target=${target}&layer=${layer}`, { waitUntil: "domcontentloaded", timeout: 120_000 });
  await page.waitForFunction(() => window.__d3TwinReady === true || Boolean(window.__d3TwinFontError), { timeout: 120_000 });
  const fontError = await page.evaluate(() => window.__d3TwinFontError);
  if (fontError) throw new Error(`${fixture} ${target} reference font: ${fontError}`);
  const capture = await page.$("#d3-twin-capture");
  if (!capture) throw new Error("d3 twin capture region is missing");
  const viewport = await capture.evaluate((host, target) => {
    const element = host.querySelector(target === "svg" ? "svg" : "canvas");
    if (!element) throw new Error(`${target} render surface is missing`);
    const size = (node) => {
      const { width, height } = node.getBoundingClientRect();
      return { width, height };
    };
    return {
      host: size(host),
      surface: size(element),
      // Root transforms intentionally change the DOM bounds in the D8 fixtures.
      // Their CSS viewport remains nominal; do not mistake painted bounds for it.
      ...(target === "svg" && element.hasAttribute("transform") ? {
        svgViewport: { width: parseFloat(getComputedStyle(element).width), height: parseFloat(getComputedStyle(element).height) },
      } : {}),
      ...(target === "gpu" ? { drawingBuffer: { width: element.width, height: element.height } } : {}),
    };
  }, target);
  console.log(`${fixture} ${target} viewport: ${JSON.stringify(viewport)}`);
  assertViewportSize(`${fixture} ${target} capture bounds`, viewport.host, width, height);
  assertViewportSize(`${fixture} ${target} surface CSS bounds`, viewport.svgViewport ?? viewport.surface, width, height);
  if (viewport.drawingBuffer) assertViewportSize(`${fixture} ${target} drawing buffer`, viewport.drawingBuffer, width, height);
  const png = await capture.screenshot({ type: "png" });
  const metadata = await sharp(png).metadata();
  viewport.screenshot = { width: metadata.width, height: metadata.height };
  assertViewportSize(`${fixture} ${target} screenshot`, viewport.screenshot, width, height);
  console.log(`${fixture} ${target} screenshot: ${JSON.stringify(viewport.screenshot)}`);
  const textBounds = await page.evaluate(() => window.__d3TwinTextBounds ?? []);
  const fontProof = await page.evaluate(() => window.__d3TwinFontProof);
  return { png, viewport, textBounds, fontProof };
}
