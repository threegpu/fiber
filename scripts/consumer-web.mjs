// Consumer check: what a web developer gets from npm. Packs the packages, installs the tarballs with npm in an
// empty app outside this workspace, and opens it in headless Chrome under `vite dev` and under `vite build`.
// The workspace hides these bugs: 0.1.0 passed every check here while the README's Vite config crashed `vite dev`,
// and `vite build` passed with the same config, so both modes run.
//
// The app also draws a @threegpu/d3 chart with a labelled axis, whose bundled font is an image and a JSON file.
// Each case must reach onCreated, size the canvas to its 900x600 box, keep drawing frames, load a model, load
// one copy of three, and report no page error. The app imports every web subpath export, so one that cannot load fails too.
//
// It also typechecks a small app that uses @threegpu/fiber and @threegpu/d3, under the compiler settings of Vite's
// own React template plus noUncheckedIndexedAccess and exactOptionalPropertyTypes, with no expo-asset and no @webgpu/types. An app's settings reach
// any TypeScript source a package points its types at, and skipLibCheck does not cover that. The wrong uses in it carry
// @ts-expect-error, and every export is tested for `any`. A name or file that is missing altogether is neither, so
// the packages' own .d.ts files are also checked for imports that do not resolve.
//
// On the first and last Vite's dev server it also checks how <Canvas> starts: in StrictMode, re-rendered every 5 ms
// while the GPU starts, and opened in a hidden tab then shown. The GPU is held back 300 ms, as on a slow device: on a
// fast desktop it starts in 3 ms, and a re-render almost never lands inside that.
//
// The control runs the same app without the plugin: `vite dev` must fail because it loaded the native Canvas, or the
// check proves nothing.
//
//   node scripts/consumer-web.mjs [--vite 6.4.6,7.3.8,8.4.4] [--typescript 5.9.3,6.0.3,7.1.2] [--keep]
//
// An empty list skips that half: --vite "" runs the types only.
//
// Needs Chrome (see chrome.mjs; on CI, run it under `xvfb-run -a`) and the npm registry.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify, parseArgs } from "node:util";
import { chrome } from "./chrome.mjs";

const run = promisify(execFile);
const repo = resolve(fileURLToPath(new URL("..", import.meta.url)));
const puppeteer = createRequire(join(repo, "packages/d3/package.json"))("puppeteer-core");
const { values: args } = parseArgs({ options: { vite: { type: "string", default: "6.4.6,7.3.8,8.4.4" }, typescript: { type: "string", default: "5.9.3,6.0.3,7.1.2" }, keep: { type: "boolean", default: false } } });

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


const VITES = args.vite.split(",").filter(Boolean);

const freePort = () => new Promise((done, fail) => {
  const server = createServer().once("error", fail).listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => done(port));
  });
});

const fiberExports = Object.keys(JSON.parse(readFileSync(join(repo, "packages/fiber/package.json"), "utf8")).exports);
const DEPENDENCIES = { "@react-three/fiber": "9.8.2", react: "19.3.1", "react-dom": "19.3.1", "react-native-web": "0.21.4", three: "0.185.0" };
// The older end, on the first Vite version. An app held at React 19.2 could not install 0.1.0: our react-native peer
// brought in the newest react-native, which wants React 19.3. @react-three/fiber 9.4 is the oldest we support, and
// calls the renderer factory again for every re-render while it is pending; 9.8 queues those itself.
const OLDER = { react: "19.2.8", "react-dom": "19.2.8", "@react-three/fiber": "9.4.0" };
// What a native app installs itself. A web app must not get them from us.
const NATIVE = { "react-native": "0.86.0", "react-native-webgpu": "0.5.16" };
const install = (dir) => run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline"], { cwd: dir, maxBuffer: 1 << 26 });

/** The compiler's error lines, or one line that starts with "tsc" when it did not do its job. TypeScript 7 is a native program under a node launcher, and on raw three-heavy source
 * it has grown past 3 GB without finishing, so a timeout kills the whole process group. */
async function tsc(dir, bin, options) {
  const child = spawn(process.execPath, [bin, "-p", ".", ...options], { cwd: dir, detached: true });
  let output = "", timedOut = false;
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const timer = setTimeout(() => { timedOut = true; process.kill(-child.pid, "SIGKILL"); }, READY_MS);
  const code = await new Promise((done) => child.once("close", done));
  clearTimeout(timer);
  if (timedOut) return [`tsc did not finish in ${READY_MS} ms`];
  if (code === 0) return [];
  const lines = output.trim().split("\n").filter((line) => !line.startsWith(" "));
  // tsc exits 1 or 2 when it found errors. Anything else, or a signal (null), is a crash, whatever it printed first.
  return (code === 1 || code === 2) && lines.some((line) => /error TS\d+/.test(line)) ? lines : [`tsc failed without a type error (exit ${code}): ${output.slice(0, 300)}`];
}

function writeTypesApp(dir, tarballs, typescript) {
  // voxel-offload and hover-physics need their optional peer's types.
  const subpaths = fiberExports.filter((key) => !NOT_WEB.has(key) || key === "." || key === "./vite");
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    name: "consumer-types", private: true, type: "module",
    dependencies: { "@threegpu/fiber": `file:${tarballs.fiber}`, "@threegpu/d3": `file:${tarballs.d3}`, ...DEPENDENCIES, react: OLDER.react, "react-dom": OLDER["react-dom"], ...NATIVE },
    devDependencies: { typescript, "@types/react": "19.2.18", "@types/react-dom": "19.2.7", "@types/three": "0.185.0" },
  }, null, 2));
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: {
    target: "es2023", lib: ["ES2023", "DOM"], module: "esnext", moduleResolution: "bundler", moduleDetection: "force",
    jsx: "react-jsx", strict: true, skipLibCheck: true, noEmit: true, types: [], allowImportingTsExtensions: true,
    verbatimModuleSyntax: true, noUnusedLocals: true, noUnusedParameters: true, erasableSyntaxOnly: true,
    noFallthroughCasesInSwitch: true, noUncheckedIndexedAccess: true, exactOptionalPropertyTypes: true,
  }, include: ["src"] }, null, 2));
  writeFileSync(join(dir, "src/app.tsx"), `import { Canvas, Effects, Sky, useGLTF } from "@threegpu/fiber";
function Model() {
  const { scene } = useGLTF("/model.glb");
  return <primitive object={scene} />;
}
export const good = (
  <Canvas camera={{ position: [0, 2, 5], fov: 50 }} dpr={[1, 2]} className="game" style={{ width: "100%", display: "block", position: "fixed" }} pauseOffscreen onCreated={(state) => state.gl.setSize(1, 1)}>
    <mesh position={[0, 0, 0]}><boxGeometry /><meshStandardMaterial color="red" /></mesh>
    <Sky /><Model /><Effects bloom={{ strength: 0.3 }} />
  </Canvas>
);
// @ts-expect-error a misspelled prop
export const misspelled = <Canvas camrea={{ position: [0, 2, 5] }} />;
// @ts-expect-error a wrong value
export const wrongDpr = <Canvas dpr="high" />;
// @ts-expect-error not a style at all
export const wrongStyle = <Canvas style={123} />;
// @ts-expect-error a style property that does not exist
export const misspelledStyle = <Canvas style={{ widht: "100%" }} />;
// @ts-expect-error a style property with a wrong value
export const wrongOpacity = <Canvas style={{ opacity: {} }} />;
// @ts-expect-error a wrong nested value
export const wrongBloom = <Effects bloom={{ strength: "high" }} />;
// @ts-expect-error an argument that is not an asset
export const wrongAsset = () => useGLTF(true);
`);
  // Only while react-native is installed: a native app passes values of its own types.
  writeFileSync(join(dir, "src/native.tsx"), `import type { ViewProps, ViewStyle } from "react-native";
import { Canvas } from "@threegpu/fiber";
export const styled = (style: ViewStyle) => <Canvas style={style} />;
export const forwarded = ({ children: _, style: __, ...props }: ViewProps) => <Canvas {...props} />;
`);
  writeFileSync(join(dir, "src/chart.tsx"), `import * as d3 from "@threegpu/d3";
import { Canvas } from "@threegpu/fiber";
export const good = (
  <Canvas>
    <d3.D3 width={320} height={180} draw={(svg) => {
      const x = d3.scaleLinear().domain([0, 1]).range([0, 320]);
      const root = d3.select(svg as unknown as SVGSVGElement);
      root.append("g").call(d3.axisBottom(x));
      root.append("rect").attr("width", x(0.5)).attr("z", 10);
      root.call(d3.orbit());
    }} />
  </Canvas>
);
// @ts-expect-error a missing required prop
export const noDraw = <d3.D3 width={320} height={180} />;
// @ts-expect-error a wrong value
export const wrongWidth = <d3.D3 width="wide" height={180} draw={() => {}} />;
// @ts-expect-error a wrong argument to a d3 function
export const wrongScale = d3.scaleLinear().domain("zero");
// @ts-expect-error a name d3 does not have
export const missing = d3.scaleLinaer;
`);
  writeFileSync(join(dir, "src/exports.ts"), `import * as d3 from "@threegpu/d3";
import * as stock from "d3";
${subpaths.map((key, i) => `import * as s${i} from "@threegpu/fiber${key.slice(1)}";`).join("\n")}
// The names of exports whose type is \`any\`. The compiler prints them when the list is not empty.
type AnyNames<T> = { [K in keyof T]: 0 extends 1 & T[K] ? K : never }[keyof T];
type Empty<T extends never> = T;
// The package's own names. Those it passes on from d3 are d3's to type.
export type AnyD3 = Empty<AnyNames<Omit<typeof d3, keyof typeof stock>>>;
${subpaths.map((key, i) => `export type Any${i} = Empty<AnyNames<typeof s${i}>>; // ${key}`).join("\n")}
`);
}

function writeApp(dir, tarballs, vite) {
  const subpaths = fiberExports.filter((key) => !NOT_WEB.has(key)).map((key) => key.slice(2));
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    name: "consumer", private: true, type: "module",
    dependencies: { "@threegpu/fiber": `file:${tarballs.fiber}`, "@threegpu/d3": `file:${tarballs.d3}`, ...DEPENDENCIES, ...(vite === VITES[0] ? OLDER : {}) },
    devDependencies: { vite, "@vitejs/plugin-react": REACT_PLUGIN[vite.split(".")[0]] },
  }, null, 2));
  writeFileSync(join(dir, "index.html"), `<!doctype html><html><head><link rel="icon" href="data:,"></head><body style="margin:0"><div id="root" style="width:900px;height:600px"></div><script type="module" src="/src/main.tsx"></script></body></html>`);
  writeFileSync(join(dir, "src/main.tsx"), `import { createRoot } from "react-dom/client";
import { useFrame } from "@react-three/fiber";
import { Mesh } from "three";
import { StrictMode, Suspense, useEffect, useState } from "react";
import { Canvas, Effects, useGLTF } from "@threegpu/fiber";
import * as d3 from "@threegpu/d3";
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
// LABELS in scripts/consumer-web.mjs is the strip under the axis line that holds only these labels.
const chart = (svg) => {
  d3.select(svg).append("g").attr("transform", "translate(0,500)")
    .call(d3.axisBottom(d3.scaleLinear([0, 10], [60, 840])).tickSize(0).tickPadding(12)).attr("font-size", 24);
};
// The startup cases: ?start=strict, ?start=rerender. Each draws a small scene in place of the full one.
const start = new URLSearchParams(location.search).get("start");
function Startup() {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (start !== "rerender") return;
    // Only while the GPU starts: a later re-render would resize the canvas and hide a bad start.
    const timer = setInterval(() => {
      if (window.check.created) return clearInterval(timer);
      window.check.early = (window.check.early ?? 0) + 1;
      setTick((n) => n + 1);
    }, 5);
    return () => clearInterval(timer);
  }, []);
  return (
    <Canvas camera={{ position: [0, 0, 5 + (tick % 2) / 1000] }} onCreated={() => { window.check.created = true; }}>
      <Count /><mesh><boxGeometry /><meshBasicMaterial color="red" /></mesh>
    </Canvas>
  );
}
if (start) createRoot(document.getElementById("root")).render(start === "strict" ? <StrictMode><Startup /></StrictMode> : <Startup />);
else createRoot(document.getElementById("root")).render(
  <Canvas onCreated={() => { window.check.created = true; }}>
    <color attach="background" args={["white"]} />
    <Count />
    <mesh ref={(mesh) => { if (mesh) window.check.sameThree = mesh instanceof Mesh; }}><boxGeometry /><meshBasicMaterial color="red" /></mesh>
    <Suspense fallback={null}><Model /></Suspense>
    <Effects />
    <d3.D3 width={900} height={600} draw={chart} />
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

// The chart's tick labels, in page pixels.
const LABELS = { x: 40, y: 508, width: 820, height: 32 };

/** The share of dark pixels in the label strip, read from a screenshot: 0 when no text was drawn. */
async function labelInk(page) {
  const png = await page.screenshot({ clip: LABELS, encoding: "base64" });
  return page.evaluate(async (data) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
    context.drawImage(image, 0, 0);
    const { data: rgba } = context.getImageData(0, 0, image.width, image.height);
    let dark = 0;
    for (let i = 0; i < rgba.length; i += 4) if (rgba[i] + rgba[i + 1] + rgba[i + 2] < 384) dark++;
    return dark / (rgba.length / 4);
  }, png);
}

/** A browser has no require(): any the bundler left behind throws when its code path runs. fs and path are the
 * Draco decoder's Node-only branch, which a browser never enters. */
function rawRequires(assets) {
  const left = readdirSync(assets).filter((file) => file.endsWith(".js"))
    .flatMap((file) => readFileSync(join(assets, file), "utf8").match(/\brequire\(["'`][^"'`]+["'`]\)/g) ?? [])
    .filter((call) => !/["'`](fs|path)["'`]/.test(call));
  return left.length ? [`the bundle still calls ${[...new Set(left)].join(", ")}`] : [];
}

/**
 * Start Vite in the app and wait for it to answer. `failure` says why it did not. stop() ends the whole process
 * group and closes the pipes: a helper Vite started can outlive it and would keep this script from exiting.
 */
async function serve(dir, viteArgs) {
  const port = await freePort();
  const server = spawn(process.execPath, ["node_modules/vite/bin/vite.js", ...viteArgs, "--host", "127.0.0.1", "--port", String(port), "--strictPort"], { cwd: dir, detached: true, env: { ...process.env, NO_COLOR: "1" } });
  const vite = { url: `http://127.0.0.1:${port}/`, log: "", exited: false, failure: null };
  for (const stream of [server.stdout, server.stderr]) stream.on("data", (chunk) => { vite.log += chunk; });
  const gone = new Promise((done) => server.once("exit", () => { vite.exited = true; done(); }));
  vite.errors = (count) => vite.log.split("\n").filter((line) => /error/i.test(line)).slice(0, count).join(" | ");
  vite.stop = async () => {
    try { process.kill(-server.pid, "SIGKILL"); } catch {} // the group is already gone
    await gone;
    server.stdout.destroy();
    server.stderr.destroy();
  };
  for (const end = Date.now() + READY_MS; ;) {
    if (vite.exited) vite.failure = `vite exited: ${vite.errors(3)}`;
    else if (Date.now() > end) vite.failure = `no server after ${READY_MS} ms: ${vite.log.slice(-400)}`;
    if (vite.failure || await fetch(vite.url).then((response) => response.ok, () => false)) return vite;
    await new Promise((done) => setTimeout(done, 100));
  }
}

const launch = () => puppeteer.launch(chrome());

/** Chrome's crash handler and updater can outlive it by a minute or more, holding the pipes it gave them. */
async function close(browser) {
  const { stdio } = browser.process();
  await browser.close();
  for (const stream of stdio) stream?.destroy();
}

/** Serve the app, open it in its own browser (a hidden tab never sizes its canvas) and report what is wrong. */
async function measure(dir, viteArgs) {
  const vite = await serve(dir, viteArgs);
  let browser;
  try {
    if (vite.failure) return [vite.failure];
    browser = await launch();
    const [page] = await browser.pages();
    await page.setViewport({ width: 1000, height: 700 });
    const problems = [];
    page.on("pageerror", (error) => problems.push(`page error: ${String(error.message ?? error).slice(0, 300)}`));
    page.on("console", (message) => {
      if (message.type() === "error" || /Multiple instances of Three/.test(message.text())) problems.push(`console: ${message.text().slice(0, 300)}`);
    });
    const opened = await page.goto(vite.url).then(() => null, (error) => error);
    if (opened) return [`page did not open: ${opened.message}; ${vite.errors(2).slice(0, 400)}`];
    const drew = await page.waitForFunction(() => window.check?.created && window.check.frames > 10 && window.check.model, { timeout: READY_MS }).then(() => true, () => false);
    // The font atlas loads after the first frames. Labels are sparse ink, so a fully dark strip is not labels.
    let ink = 0;
    for (const end = Date.now() + (drew ? READY_MS : 0); ;) {
      ink = await labelInk(page);
      if ((ink > 0.01 && ink < 0.4) || Date.now() > end) break;
      await new Promise((done) => setTimeout(done, 100));
    }
    const state = await page.evaluate(() => {
      const canvas = document.querySelector("canvas");
      return { ...window.check, size: canvas && `${canvas.clientWidth}x${canvas.clientHeight}`, gpu: Boolean(navigator.gpu) };
    });
    if (!drew) problems.unshift(`did not draw the scene and its model: ${JSON.stringify(state)}${vite.exited ? `; vite exited: ${vite.log.slice(-400)}` : ""}`);
    if (!(ink > 0.01 && ink < 0.4)) problems.push(`the d3 chart's tick labels are missing: ${(ink * 100).toFixed(2)}% of their strip is dark`);
    if (state.size !== "900x600") problems.push(`canvas is ${state.size}, expected 900x600`);
    if (!state.sameThree) problems.push("a scene mesh is not an instance of the app's own three Mesh");
    if (state.empty?.length) problems.push(`subpaths with no exports: ${state.empty.join(", ")}`);
    return problems;
  } finally {
    if (browser) await close(browser);
    await vite.stop();
  }
}

/** How <Canvas> starts. Every case must end at full size and keep drawing. A browser per case, as above. */
async function measureStarts(dir) {
  const vite = await serve(dir, []);
  const settled = (page) => page.evaluate(async () => {
    const canvas = document.querySelector("canvas"), before = window.check?.frames ?? 0;
    await new Promise((done) => setTimeout(done, 400));
    return { size: canvas && `${canvas.clientWidth}x${canvas.clientHeight}`, buffer: canvas && `${canvas.width}x${canvas.height}`, drawing: (window.check?.frames ?? 0) > before, devices: window.devices, early: window.check?.early ?? 0 };
  });
  const one = async (start) => {
    const browser = await launch();
    try {
      const page = await browser.newPage(), problems = [];
      await page.setViewport({ width: 1000, height: 700 });
      page.on("pageerror", (error) => problems.push(`page error: ${String(error.message ?? error).slice(0, 300)}`));
      await page.evaluateOnNewDocument(() => {
        window.devices = 0;
        const { requestDevice } = GPUAdapter.prototype;
        GPUAdapter.prototype.requestDevice = function (...options) {
          window.devices++;
          return new Promise((done) => setTimeout(done, 300)).then(() => requestDevice.apply(this, options));
        };
      });
      const front = start === "hidden" ? await browser.newPage() : null;
      await front?.bringToFront();
      await page.goto(`${vite.url}?start=${start}`);
      if (front) {
        await page.waitForFunction(() => document.querySelector("canvas"), { timeout: READY_MS, polling: 100 });
        const hidden = await page.evaluate(() => document.visibilityState);
        // README: until it is shown, nothing starts. Longer than the GPU's 300 ms, so a start would be seen.
        await new Promise((done) => setTimeout(done, 600));
        const early = await page.evaluate(() => {
          const canvas = document.querySelector("canvas");
          return { created: window.check.created, devices: window.devices, buffer: `${canvas.width}x${canvas.height}` };
        });
        if (early.created || early.devices || early.buffer !== "300x150") problems.push(`while hidden it had ${JSON.stringify(early)}`);
        if (hidden !== "hidden") problems.push(`the page was ${hidden}, so this case tested nothing`);
        await page.bringToFront();
      }
      await page.waitForFunction(() => window.check?.created && window.check.frames > 10, { timeout: READY_MS, polling: 100 }).catch(() => problems.push("it never drew 10 frames"));
      const state = await settled(page);
      if (state.size !== "900x600" || state.buffer !== "900x600" || !state.drawing) problems.push(`canvas ended as ${JSON.stringify(state)}`);
      if (state.devices !== 1) problems.push(`it asked for ${state.devices} GPU devices, expected 1`);
      if (start === "rerender" && state.early < 20) problems.push(`only ${state.early} re-renders came before the first frame, so this case tested nothing`);
      return problems;
    } finally {
      await close(browser);
    }
  };
  try {
    if (vite.failure) return [["startup", [vite.failure]]];
    const results = [];
    for (const start of ["strict", "rerender", "hidden"]) results.push([`startup ${start}`, await one(start).catch((error) => [error.message])]);
    return results;
  } finally {
    await vite.stop();
  }
}

const work = mkdtempSync(join(tmpdir(), "threegpu-consumer-"));
let failed = false;
function report(name, problems) {
  if (problems.length) failed = true;
  console.log(`${problems.length ? "FAIL" : "ok  "} ${name}${problems.map((problem) => `\n       ${problem}`).join("")}`);
}
try {
  const pack = async (name) => {
    const { stdout } = await run("pnpm", ["pack", "--pack-destination", work], { cwd: join(repo, "packages", name) });
    return resolve(work, stdout.trim().split(/\r?\n/).pop());
  };
  const [tarball, d3] = await Promise.all([pack("fiber"), pack("d3")]);
  const check = async (vite) => {
    const major = vite.split(".")[0];
    assert.ok(REACT_PLUGIN[major], `no @vitejs/plugin-react version is set for Vite ${vite}`);
    const dir = join(work, `vite-${vite}`);
    writeApp(dir, { fiber: tarball, d3 }, vite);
    const refused = await install(dir).then(() => null, (error) => String(error.stderr).split("\n").filter((line) => line.startsWith("npm error")).slice(0, 12));
    if (refused) return report(`vite ${vite} npm install`, refused);
    const native = Object.keys(NATIVE).filter((name) => existsSync(join(dir, "node_modules", name)));
    report(`vite ${vite} npm install`, native.length ? [`a web app got ${native.join(" and ")}`] : []);
    const node = (...rest) => run(process.execPath, ["node_modules/vite/bin/vite.js", ...rest], { cwd: dir, maxBuffer: 1 << 26 });
    const [dev, build, control] = await Promise.all([
      measure(dir, []),
      node("build").then(async () => [...rawRequires(join(dir, "dist/assets")), ...await measure(dir, ["preview"])], (error) => [`vite build failed: ${String(error.stderr).slice(0, 600)}`]),
      measure(dir, ["--config", "vite.control.config.js"]),
    ]);
    report(`vite ${vite} dev`, dev);
    report(`vite ${vite} build`, build);
    // For the reason it guards: Vite loaded the native Canvas. Any other failure, such as no GPU, proves nothing.
    const known = control.some((problem) => problem.includes('Could not resolve "react-native-webgpu" imported by "@threegpu/fiber"'));
    report(`vite ${vite} control (no plugin, dev must fail)`, known ? [] : [control.length ? `it failed for another reason: ${control[0]}` : "it passed: this check cannot see the bug it guards"]);
    if (vite === VITES[0] || vite === VITES.at(-1)) for (const [name, problems] of await measureStarts(dir)) report(`vite ${vite} ${name}`, problems);
  };
  const checkTypes = async (typescript) => {
    const dir = join(work, `typescript-${typescript}`);
    writeTypesApp(dir, { fiber: tarball, d3 }, typescript);
    await install(dir);
    const { bin } = JSON.parse(readFileSync(join(dir, "node_modules/typescript/package.json"), "utf8"));
    const typecheck = async (name, options = [], keep = () => true) => {
      const problems = (await tsc(dir, join("node_modules/typescript", bin.tsc), options)).filter((line) => line.startsWith("tsc ") || keep(line));
      report(name, problems.length > 12 ? [...problems.slice(0, 12), `and ${problems.length - 12} more`] : problems);
    };
    await typecheck(`typescript ${typescript}`);
    // skipLibCheck hides a bad import inside a .d.ts. Errors in other packages, and our optional peers, are not ours.
    // One compiler is enough: whether a name exists does not depend on the version, and TypeScript 7 does not finish
    // three's own types without skipLibCheck.
    if (typescript === args.typescript.split(",")[0]) await typecheck(`typescript ${typescript} declarations resolve`, ["--skipLibCheck", "false"], (line) =>
      line.includes("@threegpu/") && /error TS(2305|2307|2614|2724)/.test(line) && !/'(cannon-es|react-native-worklets)'/.test(line));
    rmSync(join(dir, "src/native.tsx"));
    // A web app may not have the native packages. A prop type that extends a missing one must not accept anything.
    for (const name of Object.keys(NATIVE)) rmSync(join(dir, "node_modules", name), { recursive: true, force: true });
    await typecheck(`typescript ${typescript} without react-native`);
  };
  // A CI runner has few cores and no GPU: one version at a time there.
  const jobs = [
    ...VITES.map((vite) => () => check(vite)),
    ...args.typescript.split(",").filter(Boolean).map((version) => () => checkTypes(version)),
  ];
  if (process.env.CI) for (const job of jobs) await job();
  else await Promise.all(jobs.map((job) => job()));
} finally {
  if (args.keep) console.log(`kept ${work}`);
  else rmSync(work, { recursive: true, force: true });
}
if (failed) process.exit(1);
console.log("consumer web: OK");
