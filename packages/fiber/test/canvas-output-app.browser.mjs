// Compare existing default Canvas routes, including the real Effects component.
// Supply fresh exports before and after C1. Freeze the scene clock for identical
// camera/mesh positions; compare the whole canvas with no pixel tolerance.
import { createServer } from "node:http";
import { resolveDistFile } from "../../d3/test/dist-server.mjs";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import serveStatic from "serve-static";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import assert from "node:assert/strict";
const option = (name) =>
  process.argv
    .find((arg) => arg.startsWith(`--${name}=`))
    ?.slice(name.length + 3);
const reference = option("reference");
const candidate = option("candidate");
if (!reference || !candidate)
  throw new Error(
    "Pass --reference=<pre-C1 export> and --candidate=<C1 export>",
  );
const exports = [resolve(reference), resolve(candidate)];
const servers = [];
const artifact = option("artifacts") ?? "/private/tmp/canvas-output-proof";
mkdirSync(artifact, { recursive: true });
for (const root of exports) {
  const staticFiles = serveStatic(root);
  const server = createServer((request, response) =>
    staticFiles(request, response, () => {
      response.setHeader("Content-Type", "text/html");
      response.end(readFileSync(resolveDistFile(root, new URL(request.url, "http://localhost").pathname)));
    }),
  );
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
}
const browser = await puppeteer.launch({
  executablePath:
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
  args: ["--enable-unsafe-webgpu"],
});
const errors = [];
const results = [];
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 800, height: 600, deviceScaleFactor: 1 });

  await page.evaluateOnNewDocument(() =>
    Object.defineProperty(performance, "now", { value: () => 1000 }),
  );
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  for (const route of ["text", "env"]) {
    const images = [];
    for (let i = 0; i < servers.length; i++) {
      await page.goto(
        `http://127.0.0.1:${servers[i].address().port}/${route}`,
        { waitUntil: "networkidle0", timeout: 30000 },
      );
      await page.waitForFunction(
        () => document.querySelector("canvas")?.width > 0,
        { timeout: 30000 },
      );
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const image = Buffer.from(
        (
          await page.evaluate(() =>
            document.querySelector("canvas").toDataURL(),
          )
        ).split(",")[1],
        "base64",
      );
      writeFileSync(
        `${artifact}/app-${route}-${i === 0 ? "reference" : "composed"}.png`,
        image,
      );
      images.push(await sharp(image).raw().toBuffer());
    }
    assert.equal(images[0].length, images[1].length);
    let different = 0,
      maxDelta = 0;
    for (let i = 0; i < images[0].length; i++) {
      const d = Math.abs(images[0][i] - images[1][i]);
      if (d) different++;
      maxDelta = Math.max(maxDelta, d);
    }
    const result = { route, differingChannels: different, maxDelta };
    results.push(result);
    console.log(JSON.stringify(result));
    assert.equal(different, 0, `${route}: changed pixels`);
  }
  assert.deepEqual(errors, []);
  writeFileSync(
    `${artifact}/app-result.json`,
    JSON.stringify({ results, errors }, null, 2),
  );
} finally {
  await browser.close();
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
}
