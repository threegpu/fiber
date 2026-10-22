// This fixture covers the default build only; it does not cover flagged Bundle Mode worklets.
// gpu-motion M1b: the thread-stall worklets must run the way the UI runtime runs them, not only as plain
// JS. The worklets Babel plugin turns each 'worklet' function into a code string plus the outer names it
// captured (__closure). The UI runtime rebuilds the function from that string, with no module scope. A
// name the plugin did not capture, or one read before the body unpacks the closure, works in Node and
// throws on the device: on 2026-10-19 `createRecorder(cap = DEFAULT_CAP)` failed exactly that way,
// "Property 'DEFAULT_CAP' doesn't exist", because default parameters run before the body.
//
// So this compiles both modules with the real plugin and calls each worklet from its code string with
// only its closure, through panel B's whole path: start, frames, stall mode, summary and report.
//
// Mutant, applied for real before this file was believed:
//   uiState(): delete the 'worklet' directive -> every test that reaches it goes red (a non-worklet helper)
//   createRecorder(): restore `cap = DEFAULT_CAP` as a default parameter -> "createRecorder" goes red
// Run: node scripts/thread-stall-worklets.fixture.mjs
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const babel = require("@babel/core");
const options = {
  babelrc: false,
  configFile: false,
  presets: [require.resolve("@babel/preset-typescript")],
  plugins: [require.resolve("react-native-worklets/plugin"), require.resolve("@babel/plugin-transform-modules-commonjs")],
};

const out = mkdtempSync(join(tmpdir(), "thread-stall-worklets-"));
for (const name of ["thread-stall", "thread-stall-ui"]) {
  const src = new URL(`../src/components/${name}.ts`, import.meta.url).pathname;
  writeFileSync(join(out, `${name}.js`), babel.transformFileSync(src, { ...options, filename: src }).code);
}
const plain = require(join(out, "thread-stall.js"));
const ui = require(join(out, "thread-stall-ui.js"));

/** Rebuild a worklet the way the UI runtime does: from its code string, with only its closure. */
function onUi(fn) {
  assert.ok(fn.__initData?.code, `${fn.name} is not a worklet`);
  const rebuilt = new Function(`return (${fn.__initData.code})`)();
  const closure = {};
  for (const [k, v] of Object.entries(fn.__closure ?? {})) {
    if (typeof v === "function" && !v.__initData) assert.fail(`${fn.name} captures ${k}, a plain function: the UI runtime cannot call it`);
    closure[k] = typeof v === "function" ? onUi(v) : v;
  }
  return (...args) => rebuilt.apply({ __closure: closure }, args);
}

function test(name, fn) {
  fn();
  console.log(`ok  ${name}`);
}

test("every recorder and panel B export is a worklet", () => {
  for (const k of ["createRecorder", "recordPresent", "setStall", "clear", "summarize", "recentSummary", "report"]) onUi(plain[k]);
  for (const k of ["takeUiTicket", "startUiTriangle", "stopUiTriangle", "setUiStall", "clearUi", "uiSummary", "uiReport"]) onUi(ui[k]);
});

test("createRecorder runs on the UI runtime with its default cap", () => {
  const rec = onUi(plain.createRecorder)();
  assert.equal(rec.cap, plain.DEFAULT_CAP);
});

test("panel B's whole path runs on the UI runtime", () => {
  let queue = [];
  globalThis.requestAnimationFrame = (cb) => queue.push(cb);
  delete globalThis.__threadStallB;
  const first = onUi(ui.takeUiTicket)();
  const ticket = onUi(ui.takeUiTicket)();
  assert.deepEqual([first, ticket], [1, 2]);
  let presents = 0;
  const pass = { setPipeline() {}, setBindGroup() {}, draw() {}, end() {} };
  const gpu = {
    device: { queue: { writeBuffer() {}, submit() {} }, createCommandEncoder: () => ({ beginRenderPass: () => pass, finish: () => ({}) }) },
    context: { getCurrentTexture: () => ({ createView: () => ({}) }), present() { presents++; } },
    pipeline: {},
    bindGroup: {},
    uniform: {},
  };
  const frames = (n) => { for (let i = 0; i < n; i++) { const run = queue; queue = []; run.forEach((cb) => cb(0)); } };
  onUi(ui.startUiTriangle)(gpu, ticket);
  frames(3);
  onUi(ui.setUiStall)(true);
  frames(3);
  onUi(ui.stopUiTriangle)(ticket);
  frames(2);
  assert.equal(presents, 6);
  assert.equal(onUi(ui.uiSummary)("off", 100).n, 2);
  assert.equal(onUi(ui.uiSummary)("on", 100).n, 2);
  const r = onUi(ui.uiReport)({ platform: "ios", version: "26", dev: false, backend: "WebGPU" });
  assert.equal(r.raw.on.length, 2);
  onUi(ui.clearUi)();
  assert.equal(onUi(ui.uiSummary)("off", 100).n, 0);
});
