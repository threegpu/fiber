// Export apps/example first. This proof serves that export on an OS-assigned port.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import { startDistServer } from "./dist-server.mjs";
import { captureTwin } from "./twin-viewport.mjs";

const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((path) => path && existsSync(path));
assert.ok(executablePath, "Chrome is required; set CHROME_PATH");
const server = await startDistServer();
const browser = await puppeteer.launch({ executablePath, headless: true, args: ["--enable-unsafe-webgpu"] });
const artifacts = "/private/tmp/d3-opened";
mkdirSync(artifacts, { recursive: true });
try {
  const page = await browser.newPage();
  const errors = []; page.on("pageerror", (error) => errors.push(String(error)));
  await page.setViewport({ width: 400, height: 300, deviceScaleFactor: 1 });
  const { png } = await captureTwin(page, { fixture: "opened-projection", target: "gpu", url: server.url, width: 400, height: 300 });
  writeFileSync(`${artifacts}/opened.png`, png);
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const markers = [
    { mark: "rect", shade: 64, point: [68, 98, 40], xRange: [0, 130] },
    { mark: "path", shade: 128, point: [188, 138, 0], xRange: [130, 260] },
    // Roboto I: centre of its symmetric ink, from the pinned 64px atlas metrics:
    // xoffset=2, width=14, base=67.0625, yoffset=18.0625, height=54.
    { mark: "text", shade: 176, point: [314.5, 169, 0], xRange: [260, 400] },
  ];
  const rows = markers.map(({ mark, shade, point: [x, y, z], xRange }) => {
    let sumX = 0, sumY = 0, pixels = 0;
    for (let py = 0; py < 300; py++) for (let px = xRange[0]; px < xRange[1]; px++) {
      const offset = (py * 400 + px) * info.channels;
      if ([0, 1, 2].every((channel) => Math.abs(data[offset + channel] - shade) <= 2)) {
        sumX += px + 0.5; sumY += py + 0.5; pixels++;
      }
    }
    assert.ok(pixels >= 5, `${mark}: no measurable ink (${pixels} pixels)`);
    const angle = Math.PI / 6, c = Math.cos(angle), s = Math.sin(angle);
    const X = x - 200, Y = -c * (y - 150) + s * z, Z = s * (y - 150) + c * z;
    const d = 300 / (2 * Math.tan(50 * Math.PI / 360)), w = 1 - Z / d;
    const expected = [200 + X / w, 150 - Y / w], actual = [sumX / pixels, sumY / pixels];
    const error = actual.map((value, i) => Math.abs(value - expected[i]));
    assert.ok(error.every((value) => value <= 1), `${mark}: centroid ${actual} differs from formula ${expected} by ${error}`);
    return { mark, pixels, actual, expected, error };
  });
  assert.deepEqual(errors, []);
  writeFileSync(`${artifacts}/report.json`, JSON.stringify({ rows, errors }, null, 2));
  console.log(JSON.stringify({ rows, errors }, null, 2));
} finally {
  await browser.close(); await server.close();
}
