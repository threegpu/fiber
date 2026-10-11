import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
const root = fileURLToPath(new URL(".", import.meta.url)), repo = resolve(root, "../../..");
const artifacts = process.argv.find((arg) => arg.startsWith("--artifacts="))?.slice(12) ?? "/private/tmp/d13-diagnostics/repros";
await mkdir(artifacts, { recursive: true });
const server = await createServer({ configFile: false, root, optimizeDeps: { exclude: ["expo-asset"] }, server: { host: "127.0.0.1", port: 0 }, plugins: [{
  name: "metro-font-require-for-vite", enforce: "pre", transform(code, id) {
    if (!id.endsWith("/packages/d3/src/default-font.ts")) return;
    return `import robotoMetrics from "./fonts/Roboto-Regular.json";\nimport robotoAtlas from "./fonts/Roboto-msdf.png?url";\n${code.replace('require("./fonts/Roboto-Regular.json")', 'robotoMetrics').replace('require("./fonts/Roboto-msdf.png")', 'robotoAtlas')}`;
  },
}], resolve: { extensions: [".web.ts", ".web.tsx", ".web.js", ".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json"], alias: [
  { find: "three/webgpu", replacement: resolve(repo, "node_modules/three/build/three.webgpu.js") },
  { find: "three/tsl", replacement: resolve(repo, "node_modules/three/build/three.tsl.js") },
  { find: /^react-native$/, replacement: resolve(repo, "node_modules/react-native-web/dist/index.js") },
  { find: /^@react-native-three\/fiber$/, replacement: resolve(root, "text-fiber.ts") },
] } });
await server.listen();
const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true, args: ["--enable-unsafe-webgpu"] });
const timer = setTimeout(() => { browser.close(); server.close(); }, 120000);
try {
  const page = await browser.newPage(); await page.setViewport({ width: 400, height: 300, deviceScaleFactor: 1 });
  const results = [], errors = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  for (const name of ["axis-path", "line-stroke", "text-default", "text-roboto", "root-layout", "missing-glyph"]) {
    const captures = {};
    let renderError;
    for (const target of ["svg", "gpu"]) {
      await page.goto(`${server.resolvedUrls.local[0]}d13-repro.html?case=${name}&target=${target}`);
      await page.waitForFunction(() => window.d13ReproReady, { timeout: 30000 });
      if (target === "gpu") renderError = await page.evaluate(() => window.d13ReproError);
      captures[target] = await (await page.$("#capture")).screenshot({ type: "png" });
      await writeFile(resolve(artifacts, `${name}-${target}.png`), captures[target]);
    }
    const expected = await sharp(captures.svg).removeAlpha().raw().toBuffer(), actual = await sharp(captures.gpu).removeAlpha().raw().toBuffer();
    const coordinates = [];
    for (let y = 0; y < 300; y++) for (let x = 0; x < 400; x++) {
      const i = (y * 400 + x) * 3, reference = [...expected.subarray(i, i + 3)], gpu = [...actual.subarray(i, i + 3)];
      if (reference.some((value, c) => Math.abs(value - gpu[c]) > 128)) coordinates.push({ x, y, reference, gpu });
    }
    await writeFile(resolve(artifacts, `${name}-coordinates.json`), JSON.stringify(coordinates, null, 2));
    results.push({ name, differingPixels: coordinates.length, example: coordinates[0], renderError });
  }
  await writeFile(resolve(artifacts, "result.json"), JSON.stringify({ results, errors }, null, 2)); console.log(JSON.stringify({ results, errors }));
} finally { clearTimeout(timer); await browser.close(); await server.close(); }
