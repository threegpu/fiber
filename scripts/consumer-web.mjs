// Consumer check: what a web developer gets from npm. Packs @threegpu/fiber, installs the tarball with npm in an
// empty app outside this workspace, and opens it in headless Chrome under `vite dev` and under `vite build`.
// The workspace hides these bugs: 0.1.0 passed every check here while the README's Vite config crashed `vite dev`,
// and `vite build` passed with the same config, so both modes run.
//
// Each case must reach onCreated, size the canvas to its 900x600 box, keep drawing frames, load a model, load
// one copy of three, and report no page error. The app imports every web subpath export, so one that cannot load fails too.
// The control runs the same app without the plugin: `vite dev` must fail, or the check proves nothing.
//
//   node scripts/consumer-web.mjs [--vite 6.4.6,7.3.8,8.4.4] [--keep]
//
// Needs Chrome (CHROME_PATH, or a standard install path) and the npm registry.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify, parseArgs } from "node:util";

const run = promisify(execFile);
const repo = resolve(fileURLToPath(new URL("..", import.meta.url)));
const puppeteer = createRequire(join(repo, "packages/d3/package.json"))("puppeteer-core");
const { values: args } = parseArgs({ options: { vite: { type: "string", default: "6.4.6,7.3.8,8.4.4" }, keep: { type: "boolean", default: false } } });

// Exact versions: the check must not change under us. The plugin-react major follows the Vite major.
const REACT_PLUGIN = { 6: "4.7.0", 7: "5.2.0", 8: "6.3.1" };
// Left out of the page: config helpers, Metro's `three` alias target, the d3 package's private entry,
// voxel-offload (imports react-native-worklets, native only) and hover-physics (imports cannon-es, an optional
// peer the app does not install, so terrain and water are proved to load without it).
const NOT_WEB = new Set([".", "./metro", "./vite", "./three-compat", "./internal/text", "./voxel-offload", "./hover-physics"]);
// A CI runner draws with software WebGPU, so it gets longer.
const READY_MS = process.env.CI ? 45_000 : 15_000;

const TRIANGLE = {
  asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] }],
  bufferViews: [{ buffer: 0, byteLength: 36 }],
  buffers: [{ byteLength: 36, uri: `data:application/octet-stream;base64,${Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer).toString("base64")}` }],
};

const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((path) => path && existsSync(path));
assert.ok(executablePath, "consumer check needs Chrome: set CHROME_PATH");

const freePort = () => new Promise((done, fail) => {
  const server = createServer().once("error", fail).listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => done(port));
  });
});

function writeApp(dir, tarball, vite) {
  const manifest = JSON.parse(readFileSync(join(repo, "packages/fiber/package.json"), "utf8"));
  const subpaths = Object.keys(manifest.exports).filter((key) => !NOT_WEB.has(key)).map((key) => key.slice(2));
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    name: "consumer", private: true, type: "module",
    dependencies: { "@threegpu/fiber": `file:${tarball}`, "@react-three/fiber": "9.8.2", react: "19.3.1", "react-dom": "19.3.1", "react-native-web": "0.21.4", three: "0.185.0" },
    devDependencies: { vite, "@vitejs/plugin-react": REACT_PLUGIN[vite.split(".")[0]] },
  }, null, 2));
  writeFileSync(join(dir, "index.html"), `<!doctype html><html><head><link rel="icon" href="data:,"></head><body style="margin:0"><div id="root" style="width:900px;height:600px"></div><script type="module" src="/src/main.tsx"></script></body></html>`);
  writeFileSync(join(dir, "src/main.tsx"), `import { createRoot } from "react-dom/client";
import { useFrame } from "@react-three/fiber";
import { Mesh } from "three";
import { Suspense, useEffect } from "react";
import { Canvas, Effects, useGLTF } from "@threegpu/fiber";
${subpaths.map((name, i) => `import * as s${i} from "@threegpu/fiber/${name}";`).join("\n")}
window.check = { created: false, frames: 0, sameThree: false, model: false, empty: Object.entries({ ${subpaths.map((name, i) => `"${name}": s${i}`).join(", ")} }).filter(([, m]) => Object.keys(m).length === 0).map(([name]) => name) };
function Count() { useFrame(() => { window.check.frames++; }); return null; }
// One triangle. Loading any model sets up the Draco and KTX2 loaders, which the library reaches with require().
const MODEL = "data:model/gltf+json," + encodeURIComponent(JSON.stringify(${JSON.stringify(TRIANGLE)}));
function Model() {
  const { scene } = useGLTF(MODEL);
  useEffect(() => { scene.traverse((node) => { if (node instanceof Mesh) window.check.model = true; }); }, [scene]);
  return <primitive object={scene} />;
}
createRoot(document.getElementById("root")).render(
  <Canvas onCreated={() => { window.check.created = true; }}>
    <Count />
    <mesh ref={(mesh) => { if (mesh) window.check.sameThree = mesh instanceof Mesh; }}><boxGeometry /><meshBasicMaterial color="red" /></mesh>
    <Suspense fallback={null}><Model /></Suspense>
    <Effects />
  </Canvas>,
);
`);
  writeFileSync(join(dir, "vite.config.js"), `import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { threeFiber } from "@threegpu/fiber/vite";
export default defineConfig({ plugins: [react(), threeFiber()] });
`);
  // The config the 0.1.0 README gave.
  writeFileSync(join(dir, "vite.control.config.js"), `import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({ cacheDir: "node_modules/.vite-control", plugins: [react()], resolve: {
  extensions: [".web.tsx", ".web.ts", ".web.js", ".tsx", ".ts", ".mjs", ".js", ".jsx", ".json"],
  alias: { "react-native": "react-native-web" },
} });
`);
}

/** A browser has no require(): any the bundler left behind throws when its code path runs. fs and path are the
 * Draco decoder's Node-only branch, which a browser never enters. */
function rawRequires(assets) {
  const left = readdirSync(assets).filter((file) => file.endsWith(".js"))
    .flatMap((file) => readFileSync(join(assets, file), "utf8").match(/\brequire\(["'`][^"'`]+["'`]\)/g) ?? [])
    .filter((call) => !/["'`](fs|path)["'`]/.test(call));
  return left.length ? [`the bundle still calls ${[...new Set(left)].join(", ")}`] : [];
}

/** Serve the app, open it in its own browser (a hidden tab never sizes its canvas) and report what is wrong. */
async function measure(dir, viteArgs) {
  const port = await freePort();
  const server = spawn(process.execPath, ["node_modules/vite/bin/vite.js", ...viteArgs, "--host", "127.0.0.1", "--port", String(port), "--strictPort"], { cwd: dir, env: { ...process.env, NO_COLOR: "1" } });
  let log = "", exited = false;
  server.stdout.on("data", (chunk) => { log += chunk; });
  server.stderr.on("data", (chunk) => { log += chunk; });
  const gone = new Promise((done) => server.once("exit", () => { exited = true; done(); }));
  const url = `http://127.0.0.1:${port}/`;
  let browser;
  try {
    for (const end = Date.now() + READY_MS; ;) {
      if (exited) return [`vite exited: ${log.split("\n").filter((line) => /error/i.test(line)).slice(0, 3).join(" | ")}`];
      if (await fetch(url).then((r) => r.ok, () => false)) break;
      if (Date.now() > end) return [`no server after ${READY_MS} ms: ${log.slice(-400)}`];
      await new Promise((done) => setTimeout(done, 100));
    }
    browser = await puppeteer.launch({ executablePath, headless: true, args: [...(process.env.CI ? ["--no-sandbox"] : []), "--enable-unsafe-webgpu"] });
    const [page] = await browser.pages();
    await page.setViewport({ width: 1000, height: 700 });
    const problems = [];
    page.on("pageerror", (error) => problems.push(`page error: ${String(error.message ?? error).slice(0, 300)}`));
    page.on("console", (message) => {
      if (message.type() === "error" || /Multiple instances of Three/.test(message.text())) problems.push(`console: ${message.text().slice(0, 300)}`);
    });
    const opened = await page.goto(url).then(() => null, (error) => error);
    if (opened) return [`page did not open: ${opened.message}; ${log.split("\n").filter((line) => /error/i.test(line)).slice(0, 2).join(" | ").slice(0, 400)}`];
    const drew = await page.waitForFunction(() => window.check?.created && window.check.frames > 10 && window.check.model, { timeout: READY_MS }).then(() => true, () => false);
    const state = await page.evaluate(() => {
      const canvas = document.querySelector("canvas");
      return { ...window.check, size: canvas && `${canvas.clientWidth}x${canvas.clientHeight}`, gpu: Boolean(navigator.gpu) };
    });
    if (!drew) problems.unshift(`did not draw the scene and its model: ${JSON.stringify(state)}${exited ? `; vite exited: ${log.slice(-400)}` : ""}`);
    if (state.size !== "900x600") problems.push(`canvas is ${state.size}, expected 900x600`);
    if (!state.sameThree) problems.push("a scene mesh is not an instance of the app's own three Mesh");
    if (state.empty?.length) problems.push(`subpaths with no exports: ${state.empty.join(", ")}`);
    return problems;
  } finally {
    await browser?.close();
    server.kill();
    await gone;
  }
}

const work = mkdtempSync(join(tmpdir(), "threegpu-consumer-"));
let failed = false;
function report(name, problems) {
  if (problems.length) failed = true;
  console.log(`${problems.length ? "FAIL" : "ok  "} ${name}${problems.map((problem) => `\n       ${problem}`).join("")}`);
}
try {
  const { stdout } = await run("pnpm", ["pack", "--pack-destination", work], { cwd: join(repo, "packages/fiber") });
  const tarball = resolve(work, stdout.trim().split(/\r?\n/).pop());
  const check = async (vite) => {
    const major = vite.split(".")[0];
    assert.ok(REACT_PLUGIN[major], `no @vitejs/plugin-react version is set for Vite ${vite}`);
    const dir = join(work, `vite-${vite}`);
    writeApp(dir, tarball, vite);
    await run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline"], { cwd: dir, maxBuffer: 1 << 26 });
    const node = (...rest) => run(process.execPath, ["node_modules/vite/bin/vite.js", ...rest], { cwd: dir, maxBuffer: 1 << 26 });
    const [dev, build, control] = await Promise.all([
      measure(dir, []),
      node("build").then(async () => [...rawRequires(join(dir, "dist/assets")), ...await measure(dir, ["preview"])], (error) => [`vite build failed: ${String(error.stderr).slice(0, 600)}`]),
      measure(dir, ["--config", "vite.control.config.js"]),
    ]);
    report(`vite ${vite} dev`, dev);
    report(`vite ${vite} build`, build);
    report(`vite ${vite} control (no plugin, dev must fail)`, control.length ? [] : ["it passed: this check cannot see the bug it guards"]);
    if (control.length) console.log(`       failed as expected: ${control[0].slice(0, 200)}`);
  };
  // A CI runner has few cores and no GPU: one Vite version at a time there.
  const versions = args.vite.split(",");
  if (process.env.CI) for (const vite of versions) await check(vite);
  else await Promise.all(versions.map(check));
} finally {
  if (args.keep) console.log(`kept ${work}`);
  else rmSync(work, { recursive: true, force: true });
}
if (failed) process.exit(1);
console.log("consumer web: OK");
