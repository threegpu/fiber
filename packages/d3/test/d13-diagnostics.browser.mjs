// Diagnostic only. Preserves the canonical draws and the frozen comparison.
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import sharp from "sharp";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const artifacts = process.argv.find((argument) => argument.startsWith("--artifacts="))?.slice(12) ?? "/private/tmp/d13-diagnostics";
await mkdir(artifacts, { recursive: true });
const dist = join(repo, "apps/example/dist");
const types = { ".js": "application/javascript", ".png": "image/png", ".json": "application/json", ".html": "text/html" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  try {
    let data;
    try { data = await readFile(join(dist, path)); } catch { data = await readFile(join(dist, "index.html")); }
    response.setHeader("Content-Type", types[extname(path)] ?? "text/html"); response.end(data);
  } catch (error) { response.statusCode = 500; response.end(String(error)); }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}`;
const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true, args: ["--enable-unsafe-webgpu"] });
const timeout = setTimeout(() => { browser.close(); server.close(); }, 120000);
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 400, height: 300, deviceScaleFactor: 1 });
  const results = [];
  for (const fixture of ["bar-chart", "line-chart", "scatterplot"]) {
    const errors = [];
    const onError = (error) => errors.push(error.stack ?? error.message);
    page.on("pageerror", onError);
    const captures = {};
    let elements;
    for (const target of ["svg", "gpu"]) {
      await page.goto(`${url}/d3-twin?fixture=${fixture}&target=${target}`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.__d3TwinReady === true);
      const capture = await page.$("#d3-twin-capture");
      captures[target] = await capture.screenshot({ type: "png" });
      await writeFile(join(artifacts, `${fixture}-${target}.png`), captures[target]);
      const metadata = await page.evaluate(() => {
        const host = document.querySelector("#d3-twin-capture"), hostRect = host.getBoundingClientRect();
        const rect = (element) => { const box = element.getBoundingClientRect(); return { x: box.x - hostRect.x, y: box.y - hostRect.y, width: box.width, height: box.height }; };
        const svg = host.querySelector("svg"), canvas = host.querySelector("canvas");
        return {
          svg: svg ? { markup: svg.outerHTML, rect: rect(svg) } : null,
          canvas: canvas ? { width: canvas.width, height: canvas.height, rect: rect(canvas) } : null,
          elements: svg ? Array.from(svg.querySelectorAll("text,rect,circle,path,line")).map((element, index) => ({ index, tag: element.tagName, text: element.textContent, rect: rect(element), font: getComputedStyle(element).font, markup: element.outerHTML })) : [],
        };
      });
      await writeFile(join(artifacts, `${fixture}-${target}.json`), JSON.stringify(metadata, null, 2));
      if (target === "svg") { elements = metadata.elements; await writeFile(join(artifacts, `${fixture}.svg`), metadata.svg.markup); }
    }
    page.off("pageerror", onError);
    const expected = await sharp(captures.svg).removeAlpha().raw().toBuffer();
    const actual = await sharp(captures.gpu).removeAlpha().raw().toBuffer();
    const image = Buffer.alloc(400 * 300 * 3, 255), coordinates = [], categories = { text: 0, geometry: 0, layout: 0, AA: 0 };
    for (let y = 0; y < 300; y++) for (let x = 0; x < 400; x++) {
      const offset = (y * 400 + x) * 3;
      const reference = Array.from(expected.subarray(offset, offset + 3)), gpu = Array.from(actual.subarray(offset, offset + 3));
      if (!reference.some((value, channel) => Math.abs(value - gpu[channel]) > 128)) continue;
      const nearby = elements.filter(({ rect: box }) => x + 0.5 >= box.x - 1 && x + 0.5 <= box.x + box.width + 1 && y + 0.5 >= box.y - 1 && y + 0.5 <= box.y + box.height + 1);
      const text = nearby.filter(({ tag }) => tag === "text");
      // Axis-path and line-stroke isolated repros establish binary GPU coverage
      // versus fractional SVG coverage at this scale. Scatter cannot establish
      // its geometry cause while the missing glyph aborts the overlay.
      const stroke = nearby.some(({ markup }) => /stroke=/.test(markup));
      const category = text.length ? "text" : nearby.length ? (fixture !== "scatterplot" && stroke ? "AA" : "geometry") : "layout";
      categories[category]++;
      coordinates.push({ x, y, reference, gpu, category, elements: (text.length ? text : nearby).map(({ index }) => index) });
      image[offset] = category === "text" || category === "AA" ? 255 : 0; image[offset + 1] = category === "layout" || category === "AA" ? 255 : 0; image[offset + 2] = category === "geometry" ? 255 : 0;
    }
    await sharp(image, { raw: { width: 400, height: 300, channels: 3 } }).png().toFile(join(artifacts, `${fixture}-diff.png`));
    await writeFile(join(artifacts, `${fixture}-coordinates.json`), JSON.stringify(coordinates, null, 2));
    const result = { fixture, differingPixels: coordinates.length, categories, errors };
    results.push(result); console.log(JSON.stringify(result));
  }
  await writeFile(join(artifacts, "result.json"), JSON.stringify(results, null, 2));
} finally { clearTimeout(timeout); await browser.close(); await new Promise((done) => server.close(done)); }
